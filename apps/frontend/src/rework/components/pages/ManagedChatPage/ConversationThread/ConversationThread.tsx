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

import { Fragment, memo, useMemo, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { RuntimeAwaitingHumanEvent } from "@hooks/useChatSse";
import { useAssistantCopyInterception } from "@hooks/useAssistantCopyInterception";
import type { CommandDescriptor } from "../../../../../slices/runtime/runtimeOpenApi";
import type { ThreadMessage } from "@rework/types/thread";
import { isImageAttachment, type SessionAttachment } from "@rework/types/attachments";
import type { AttachmentImagePreviewRequest } from "@core/utils/fetchAttachmentImagePreview";
import { chatFailureMessages, isInlineHttpFailure } from "@rework/utils/traceUtils";
import { HitlPrompt, type HitlQuestionState } from "@shared/molecules/HitlPrompt/HitlPrompt.tsx";
import { HitlAnswerSummary } from "@shared/molecules/HitlAnswerSummary/HitlAnswerSummary";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { useTurnContextCompacting } from "@rework/core/hooks/backgroundTurns";
import { UserTurn } from "@shared/organisms/UserTurn/UserTurn";
import { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import { ChatMessagesArea } from "@shared/organisms/ChatMessagesArea/ChatMessagesArea";
import type { SkillSummary } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { hitlResponseKey } from "../toThreadMessages";
import { TraceIncidentShare } from "../TraceIncidentShare";
import { ContentPolicyNotice, TechnicalFailureNotice } from "./ContentPolicyNotice";
import styles from "./ConversationThread.module.css";

function ContextCompactionNotice({ manual = false, inProgress = false }: { manual?: boolean; inProgress?: boolean }) {
  const { t } = useTranslation();
  const kind = manual ? "manual" : "automatic";
  return (
    <p className={styles.contextNotice} data-in-progress={inProgress} role="status">
      <span className={styles.contextNoticeLabel}>
        <span aria-hidden="true">
          {inProgress ? <Spinner size={16} decorative /> : <Icon category="outlined" type="summarize" />}
        </span>
        {t(`chatbot.contextUsage.${kind}${inProgress ? "Progress" : "Notice"}`)}
      </span>
    </p>
  );
}

interface ConversationThreadProps {
  readOnly?: boolean;
  traceConsentTeamId?: string;
  onRetryHitlAvailability?: () => void;
  onRetryPendingMessage?: (messageId: string) => void;
  messages: ThreadMessage[];
  searchMatch?: { rank: number; key: string };
  sessionId?: string | null;
  sessionAttachments?: readonly SessionAttachment[];
  hasAttachmentInventory?: boolean;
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
  manualCompacting?: boolean;
  emptyState?: ReactNode;
  forkAnchors?: ReadonlySet<string>;
  forkBusy?: boolean;
  onFork?: (exchangeId: string) => void;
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
  onOpenCommandPrompt?: (turn: { text: string; command: CommandDescriptor; promptIndex?: number }) => void;
}

// Memoized: ManagedChatPage re-renders on every composer keystroke (the input
// state lives above this tree). Without this boundary, every historical
// message — including its full markdown re-parse — re-rendered on every
// character typed, with cost scaling with conversation length (#2221).
export const ConversationThread = memo(function ConversationThread({
  readOnly = false,
  traceConsentTeamId,
  onRetryHitlAvailability,
  onRetryPendingMessage,
  messages,
  searchMatch,
  sessionId,
  sessionAttachments,
  hasAttachmentInventory = false,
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
  manualCompacting = false,
  emptyState,
  forkAnchors,
  forkBusy,
  onFork,
  scrollContainerRef,
  onHitlAnswer,
  onOpenCommandPrompt,
  onOpenSkill,
  skillSummaries,
  maxChatInputChars,
  hitlFreeText,
  onHitlFreeTextChange,
}: ConversationThreadProps) {
  const { t } = useTranslation();
  useAssistantCopyInterception(scrollContainerRef);
  const { imagePreviews, sessionAttachmentIds } = useMemo(() => {
    if (!sessionId || !sessionAttachments) return {};
    const previews = new Map<string, AttachmentImagePreviewRequest>();
    const ids = hasAttachmentInventory ? new Set<string>() : undefined;
    for (const attachment of sessionAttachments) {
      ids?.add(attachment.attachmentId);
      if (attachment.documentUid && isImageAttachment(attachment)) {
        previews.set(attachment.attachmentId, { documentUid: attachment.documentUid, sessionId });
      }
    }
    return { imagePreviews: previews, sessionAttachmentIds: ids };
  }, [sessionId, sessionAttachments, hasAttachmentInventory]);
  // The pending tool call(s) this HITL prompt gates, if the runtime reported
  // any (see build_tool_approval_request's HumanInputRequest.pending_calls —
  // #2177: one prompt can batch several calls at once) — lets the trace row
  // for each of those tools render "awaiting confirmation" instead of
  // "running" while the prompt below is still unanswered.
  const pendingToolCallIds =
    pendingHitl?.payload.pending_calls?.map((c) => c.tool_call_id).filter((id): id is string => !!id) ?? null;
  const automaticCompacting = useTurnContextCompacting(sessionId ?? null);
  const compactionInProgress = manualCompacting || automaticCompacting;

  return (
    <ChatMessagesArea
      isEmpty={messages.length === 0 && !isStreaming && !compactionInProgress}
      isLoading={isLoading}
      emptyState={emptyState}
    >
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
              key={`${sessionId ?? ""}/${msg.id}`}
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
              skillNames={msg.skillNames}
              builtinSkillNames={msg.builtinSkillNames}
              skillSummaries={skillSummaries}
              skillName={msg.skillName}
              skillDescription={msg.skillName ? skillSummaries?.get(msg.skillName)?.description : undefined}
              onOpenSkill={onOpenSkill}
              onOpenCommand={onOpenCommandPrompt}
              attachments={msg.attachments}
              imagePreviews={msg.attachments?.length ? imagePreviews : undefined}
              sessionAttachmentIds={msg.attachments?.length ? sessionAttachmentIds : undefined}
            />
          );
        }
        if (msg.role === "hitl_request") {
          const frozenEvent: RuntimeAwaitingHumanEvent = {
            session_id: "",
            exchange_id: msg.id,
            payload: { question: msg.text, choices: msg.hitlChoices, title: msg.hitlTitle },
          };
          return (
            <HitlPrompt
              key={msg.id}
              event={frozenEvent}
              onAnswer={() => {}}
              readonly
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
            {msg.contextCompactedBefore && <ContextCompactionNotice />}
            <AssistantTurn
              searchMatch={matched}
              searchMatchCall={searchMatch && matchedCall && { callId: matchedCall[0], key: searchMatch.key }}
              inheritedLocalDocuments={msg.inheritedLocalDocuments}
              forkExchangeId={
                !readOnly && msg.forkExchangeId && forkAnchors?.has(msg.forkExchangeId) ? msg.forkExchangeId : undefined
              }
              forkBusy={forkBusy}
              onFork={onFork}
              text={msg.text}
              traceMessages={
                policyError ? msg.traceMessages.filter((message) => message !== policyError) : msg.traceMessages
              }
              hitlAnswerSummariesByCallId={msg.hitlAnswerSummariesByCallId}
              sources={msg.sources}
              uiParts={msg.uiParts}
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
            {traceConsentTeamId && terminalError?.session_id && errorRef && (
              <TraceIncidentShare
                key={errorRef}
                teamId={traceConsentTeamId}
                sessionId={terminalError.session_id}
                errorRef={errorRef}
                turnPending={msg.isStreaming}
              />
            )}
            {msg.contextCompactedAfter && <ContextCompactionNotice manual />}
          </Fragment>
        );
      })}
      {compactionInProgress && <ContextCompactionNotice manual={manualCompacting} inProgress />}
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
