// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Page-local composition of organisms for ManagedChatPage.
// Lives under pages/ so it may import from shared/organisms freely.

import { Fragment, memo, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { RuntimeAwaitingHumanEvent } from "@hooks/useChatSse";
import { useAssistantCopyInterception } from "@hooks/useAssistantCopyInterception";
import type { CommandDescriptor } from "../../../../../slices/runtime/runtimeOpenApi";
import type { ThreadMessage } from "@rework/types/thread";
import type { SessionAttachment } from "@rework/types/attachments";
import { chatFailureMessages, isInlineHttpFailure } from "@rework/utils/traceUtils";
import { HitlPrompt, type HitlQuestionState } from "@shared/molecules/HitlPrompt/HitlPrompt.tsx";
import { HitlAnswerSummary } from "@shared/molecules/HitlAnswerSummary/HitlAnswerSummary";
import { UserTurn } from "@shared/organisms/UserTurn/UserTurn";
import { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import { ChatMessagesArea } from "@shared/organisms/ChatMessagesArea/ChatMessagesArea";
import type { SkillSummary } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { hitlResponseKey } from "../toThreadMessages";
import { TraceIncidentShare } from "../TraceIncidentShare";
import { ContentPolicyNotice, TechnicalFailureNotice } from "./ContentPolicyNotice";
import type { MentionableAgent } from "@rework/utils/agentMentions";

interface ConversationThreadProps {
  readOnly?: boolean;
  onFork?: (exchangeId: string) => void;
  forkBusy?: boolean;
  traceConsentSpaceId?: string;
  onRetryHitlAvailability?: () => void;
  onRetryPendingMessage?: (messageId: string) => void;
  messages: ThreadMessage[];
  searchMatch?: { rank: number; key: string };
  sessionAttachments?: readonly SessionAttachment[];
  pendingHitl: RuntimeAwaitingHumanEvent | null;
  pendingHitlTabs?: RuntimeAwaitingHumanEvent[];
  onSelectHitlTab?: (event: RuntimeAwaitingHumanEvent) => void;
  hitlBusy?: boolean;
  stagedHitlAnswer?: { answer: string | boolean | undefined; freeText?: string; skipped: boolean };
  canSendAllHitl?: boolean;
  hitlTabStates?: HitlQuestionState[];
  onStageHitlAnswer?: (answer: string | boolean | undefined, freeText?: string, skipped?: boolean) => void;
  onSendAllHitl?: () => void;
  onSkipAllHitl?: () => void;
  isLoading: boolean;
  isStreaming: boolean;
  emptyState?: ReactNode;
  scrollContainerRef: RefObject<HTMLDivElement>;
  onHitlAnswer: (
    answer: string | boolean | undefined,
    freeText?: string,
    skipped?: boolean,
    rememberApproval?: boolean,
  ) => void;
  maxChatInputChars?: number;
  hitlFreeText: string;
  onHitlFreeTextChange: (value: string) => void;
  /** Opens the prompt a command turn sent. Omit to render those turns inert.
   *  Must keep a stable identity: it is handed to every memoized row. */
  onOpenSkill?: (name: string) => void;
  skillSummaries?: ReadonlyMap<string, SkillSummary>;
  /** The agents a user turn can have mentioned; keep one identity. */
  mentionableAgents?: readonly MentionableAgent[];
  onOpenCommandPrompt?: (turn: { text: string; command: CommandDescriptor; promptIndex?: number }) => void;
}

// Memoized: ManagedChatPage re-renders on every composer keystroke (the input
// state lives above this tree). Without this boundary, every historical
// message — including its full markdown re-parse — re-rendered on every
// character typed, with cost scaling with conversation length (#2221).
export const ConversationThread = memo(function ConversationThread({
  readOnly = false,
  onFork,
  forkBusy,
  traceConsentSpaceId,
  onRetryHitlAvailability,
  onRetryPendingMessage,
  messages,
  searchMatch,
  sessionAttachments,
  pendingHitl,
  pendingHitlTabs = [],
  onSelectHitlTab,
  hitlBusy = false,
  stagedHitlAnswer,
  canSendAllHitl,
  hitlTabStates,
  onStageHitlAnswer,
  onSendAllHitl,
  onSkipAllHitl,
  isLoading,
  isStreaming,
  emptyState,
  scrollContainerRef,
  onHitlAnswer,
  onOpenCommandPrompt,
  onOpenSkill,
  skillSummaries,
  mentionableAgents,
  maxChatInputChars,
  hitlFreeText,
  onHitlFreeTextChange,
}: ConversationThreadProps) {
  const { t } = useTranslation();
  useAssistantCopyInterception(scrollContainerRef);
  // The pending tool call(s) this HITL prompt gates, if the runtime reported
  // any (see build_tool_approval_request's HumanInputRequest.pending_calls —
  // #2177: one prompt can batch several calls at once) — lets the trace row
  // for each of those tools render "awaiting confirmation" instead of
  // "running" while the prompt below is still unanswered.
  const pendingToolCallIds =
    pendingHitl?.payload.pending_calls?.map((c) => c.tool_call_id).filter((id): id is string => !!id) ?? null;

  return (
    <ChatMessagesArea isEmpty={messages.length === 0 && !isStreaming} isLoading={isLoading} emptyState={emptyState}>
      {messages.map((msg) => {
        const matched = searchMatch != null && msg.historyRanks?.includes(searchMatch.rank);
        if (msg.role === "hitl_response" && msg.hitlAnswerSummary) {
          return <HitlAnswerSummary key={msg.id} summary={msg.hitlAnswerSummary} searchMatch={matched} />;
        }
        if (msg.role === "user" || msg.role === "hitl_response") {
          // hitl_response's `text` is the raw persisted choice_id ("proceed" /
          // "cancel") — the backend never localizes it (see hitlResponseKey's
          // docstring) — so translate it here; an unrecognized id falls back
          // to showing the raw text rather than nothing.
          const key = msg.hitlSkipped
            ? "rework.hitlPrompt.skipped"
            : msg.role === "hitl_response"
              ? hitlResponseKey(msg.text)
              : null;
          const retryId = msg.pendingMessageId;
          // Only a real user turn anchors the outline rail — a hitl_response
          // renders through UserTurn but is a reply to the agent, not a turn
          // anyone navigates back to.
          return (
            <UserTurn
              key={msg.id}
              turnId={msg.role === "user" ? msg.id : undefined}
              searchMatch={matched}
              text={key ? t(key) : msg.text}
              steeringState={msg.steeringState}
              onRetryPending={
                !readOnly && !isStreaming && !pendingHitl && retryId && onRetryPendingMessage
                  ? () => onRetryPendingMessage(retryId)
                  : undefined
              }
              command={msg.command}
              mentions={msg.mentions}
              mentionableAgents={mentionableAgents}
              skillNames={msg.skillNames}
              skillInvocations={msg.skillInvocations}
              builtinSkillIds={msg.builtinSkillIds}
              skillSummaries={skillSummaries}
              skillName={msg.skillName}
              skillDescription={
                msg.skillName ? skillSummaries?.get(msg.skillInvocations?.[0]?.skill_id ?? "")?.description : undefined
              }
              onOpenSkill={onOpenSkill}
              onOpenCommand={onOpenCommandPrompt}
              attachments={msg.attachments}
            />
          );
        }
        if (msg.role === "hitl_request") {
          const frozenEvent: RuntimeAwaitingHumanEvent = {
            session_id: "",
            exchange_id: msg.id,
            payload: msg.hitlRequest ?? { question: msg.text },
          };
          return (
            <HitlPrompt
              key={msg.id}
              event={frozenEvent}
              onAnswer={() => {}}
              readonly
              decision={msg.hitlDecision}
              resumeStatus={msg.hitlResumeStatus}
              onRetryAvailability={onRetryHitlAvailability}
            />
          );
        }
        const { policyError, terminalError } = chatFailureMessages(msg.traceMessages);
        const errorRef = terminalError?.metadata?.support_error_ref;
        const contentNotice = policyError?.metadata?.content_notice;
        const matchedCall =
          searchMatch &&
          Object.entries(msg.hitlAnswerSummariesByCallId ?? {}).find(
            ([, answer]) => answer.historyRank === searchMatch.rank,
          );
        return (
          <Fragment key={msg.id}>
            <AssistantTurn
              searchMatch={matched}
              searchMatchCall={searchMatch && matchedCall && { callId: matchedCall[0], key: searchMatch.key }}
              text={msg.text}
              forkExchangeId={msg.forkExchangeId}
              onFork={onFork}
              forkBusy={forkBusy}
              traceMessages={
                policyError ? msg.traceMessages.filter((message) => message !== policyError) : msg.traceMessages
              }
              hitlAnswerSummariesByCallId={msg.hitlAnswerSummariesByCallId}
              sources={msg.sources}
              uiParts={msg.uiParts}
              modelLabel={msg.modelLabel}
              tokenUsage={msg.tokenUsage}
              marginalTokenUsage={msg.marginalTokenUsage}
              isStreaming={msg.isStreaming}
              pendingToolCallIds={pendingToolCallIds}
            />
            {contentNotice && policyError && (
              <ContentPolicyNotice
                notice={contentNotice}
                context={policyError.metadata?.content_context}
                reason={policyError.metadata?.content_policy_reason}
                explanation={policyError.metadata?.content_policy_explanation}
                sessionAttachments={sessionAttachments}
              />
            )}
            {!contentNotice && terminalError && isInlineHttpFailure(terminalError.metadata?.trace_failure_category) && (
              <TechnicalFailureNotice category={terminalError.metadata?.trace_failure_category} />
            )}
            {traceConsentSpaceId && terminalError?.session_id && errorRef && (
              <TraceIncidentShare
                key={errorRef}
                spaceId={traceConsentSpaceId}
                sessionId={terminalError.session_id}
                errorRef={errorRef}
                turnPending={isStreaming}
              />
            )}
          </Fragment>
        );
      })}
      {pendingHitl &&
        readOnly &&
        (pendingHitlTabs.length ? pendingHitlTabs : [pendingHitl]).map((event) => (
          <HitlPrompt
            key={event.payload.occurrence_id ?? event.payload.interrupt_id ?? event.payload.question}
            event={event}
            readonly
            onAnswer={() => {}}
          />
        ))}
      {pendingHitl && !readOnly && (
        <HitlPrompt
          event={pendingHitl}
          siblingQuestions={pendingHitlTabs}
          onSelectQuestion={onSelectHitlTab}
          busy={hitlBusy}
          stagedAnswer={stagedHitlAnswer}
          canSendAll={canSendAllHitl}
          questionStates={hitlTabStates}
          onStageAnswer={onStageHitlAnswer}
          onSendAll={onSendAllHitl}
          onSkipAll={onSkipAllHitl}
          onAnswer={onHitlAnswer}
          maxChatInputChars={maxChatInputChars}
          freeTextValue={hitlFreeText}
          onFreeTextChange={onHitlFreeTextChange}
        />
      )}
    </ChatMessagesArea>
  );
});
