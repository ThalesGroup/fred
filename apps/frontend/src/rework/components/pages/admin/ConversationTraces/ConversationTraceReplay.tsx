// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { memo, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { useDispatch } from "react-redux";
import { useTranslation } from "react-i18next";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useAssistantCopyInterception } from "@hooks/useAssistantCopyInterception";
import Button from "@shared/atoms/Button/Button";
import { HitlAnswerSummary } from "@shared/molecules/HitlAnswerSummary/HitlAnswerSummary";
import { HitlPrompt } from "@shared/molecules/HitlPrompt/HitlPrompt";
import { ThoughtTrace } from "@shared/molecules/ThoughtTrace/ThoughtTrace";
import { TraceDetailDrawer } from "@shared/molecules/ThoughtTrace/TraceDetailDrawer/TraceDetailDrawer";
import { TraceDrawerProvider } from "@shared/molecules/ThoughtTrace/traceDrawerContext";
import { AssistantTurn } from "@shared/organisms/AssistantTurn/AssistantTurn";
import { UserTurn } from "@shared/organisms/UserTurn/UserTurn";
import { builtinPartRenderers } from "@rework/features/capabilities/builtinPartRenderers";
import { safeHttpUrl } from "@rework/utils/externalUrl";
import { formatLocalTime } from "@rework/utils/formatDateTime";
import {
  type TraceEntry,
  chatFailureMessages,
  findTraceEntry,
  groupTraceEntries,
  isInlineHttpFailure,
  skillLoadOf,
  thoughtExtras,
  toolCallId,
  toolResultId,
  traceEntryKey,
} from "@rework/utils/traceUtils";
import {
  enhancedControlPlaneApi,
  useGetConversationTraceHistoryQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { store } from "../../../../../common/store";
import type {
  ConversationTraceDetail,
  ConversationTraceTurn,
  GetConversationTraceHistoryApiArg,
  TraceHistoryTranscript,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  ContentPolicyNotice,
  TechnicalFailureNotice,
} from "../../ManagedChatPage/ConversationThread/ContentPolicyNotice";
import { hitlResponseKey, reconstructPendingHitls, toThreadMessages } from "../../ManagedChatPage/toThreadMessages";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";
import styles from "./ConversationTraceReplay.module.css";

type ReplaySelection =
  | { kind: "tool"; ref: string; callId?: string | null }
  | {
      kind: "llm";
      ref: string;
      callId?: string | null;
      requestedToolCallIds?: readonly string[];
      isTerminal?: boolean;
    };

const EMPTY_MESSAGES: ChatMessage[] = [];
const maxReplayPages = 4;

function selectedToolIds(selection: ReplaySelection | undefined) {
  if (!selection) return [];
  const ids = selection.kind === "tool" ? [selection.callId] : selection.requestedToolCallIds;
  return ids?.filter(Boolean) ?? [];
}

function activityForSelection(messages: ChatMessage[], selection: ReplaySelection) {
  const callIds = new Set(selectedToolIds(selection));
  if (!callIds.size) return;
  if (selection.kind === "llm") {
    const toolIndex = messages.findIndex((message) => callIds.has(toolCallId(message)));
    // Keep tool boundaries that the display groups or hides. The native thought
    // can be followed by a second block for the same call's text preamble.
    let reasoning: ChatMessage | undefined;
    for (let index = toolIndex - 1; index >= 0; index--) {
      const message = messages[index];
      if (message.channel !== "thought") break;
      const { phase, source } = thoughtExtras(message);
      if (phase === "tool_use") continue;
      if (source !== "model_native") break;
      reasoning = message;
    }
    if (reasoning) return traceEntryKey({ kind: "solo", message: reasoning });
  }
  const tool = groupTraceEntries(messages).find((candidate) =>
    candidate.kind === "combo"
      ? callIds.has(toolCallId(candidate.call))
      : callIds.has(toolResultId(candidate.message)) || callIds.has(skillLoadOf(candidate.message)?.load_id ?? ""),
  );
  return tool ? traceEntryKey(tool) : undefined;
}

function scrollToSelection(viewport: HTMLDivElement, target: HTMLElement) {
  const area = viewport.getBoundingClientRect();
  const selected = target.getBoundingClientRect();
  if (selected.top >= area.top && selected.bottom <= area.bottom) return;
  viewport.scrollTop += selected.top - area.top - Math.max(0, (area.height - selected.height) / 2);
}

function SavedThread({
  history,
  selection,
  highlightQuestion,
  partialHistory,
}: {
  history: ChatMessage[];
  selection?: ReplaySelection;
  highlightQuestion: boolean;
  partialHistory: boolean;
}) {
  const { t } = useTranslation();
  const rows = useMemo(() => toThreadMessages(history, false), [history]);
  const pending = useMemo(() => reconstructPendingHitls(history), [history]);
  const [detailKey, setDetailKey] = useState<string>();
  const allTraceMessages = useMemo(() => rows.flatMap((message) => message.traceMessages), [rows]);
  const entries = useMemo(() => groupTraceEntries(allTraceMessages), [allTraceMessages]);
  const readSteps = useMemo(() => documentReadTraceSteps(entries, partialHistory), [entries, partialHistory]);
  const drawerEntry = detailKey ? findTraceEntry(allTraceMessages, detailKey) : null;
  const questionIndex = highlightQuestion ? rows.findIndex(({ role }) => role === "user") : -1;
  const activityKeys = selection ? rows.map((row) => activityForSelection(row.traceMessages, selection)) : [];
  const activeActivityIndex = activityKeys.findIndex(Boolean);
  const activeAnswerIndex =
    activeActivityIndex < 0 && selection?.kind === "llm" && selection.isTerminal
      ? rows.reduce((last, row, index) => {
          if (row.role !== "assistant") return last;
          const hasReply = row.text || row.sources.length || row.uiParts.some(isReadOnlyPart);
          const { policyError, terminalError } = chatFailureMessages(row.traceMessages);
          const hasError = policyError || isInlineHttpFailure(terminalError?.metadata?.trace_failure_category);
          return hasReply || hasError ? index : last;
        }, -1)
      : -1;

  return (
    <TraceDrawerProvider
      value={{
        entries,
        readSteps,
        messages: history,
        openTrace: (entry: TraceEntry) => setDetailKey(traceEntryKey(entry)),
      }}
    >
      {rows.map((row, index) => {
        if (row.role === "hitl_response" && row.hitlAnswerSummary) {
          return <HitlAnswerSummary key={row.id} summary={row.hitlAnswerSummary} />;
        }
        if (row.role === "user" || row.role === "hitl_response") {
          const key = row.hitlSkipped
            ? "rework.hitlPrompt.skipped"
            : row.role === "hitl_response"
              ? hitlResponseKey(row.text)
              : null;
          return (
            <div className={styles.question} key={row.id} aria-current={index === questionIndex || undefined}>
              <UserTurn
                text={key ? t(key) : row.text}
                command={row.command}
                skillNames={row.skillNames}
                builtinSkillIds={row.builtinSkillIds}
                skillInvocations={row.skillInvocations}
                mentions={row.mentions}
                attachments={row.attachments}
              />
            </div>
          );
        }
        if (row.role === "hitl_request") {
          return (
            <HitlPrompt
              key={row.id}
              event={{
                session_id: "",
                exchange_id: row.id,
                payload: row.hitlRequest ?? { question: row.text },
              }}
              onAnswer={() => {}}
              readonly
              resumeStatus={row.hitlResumeStatus}
            />
          );
        }

        const { policyError, terminalError } = chatFailureMessages(row.traceMessages);
        const notice = policyError?.metadata?.content_notice;
        const visibleTrace = notice
          ? row.traceMessages.filter((message) => message !== policyError)
          : row.traceMessages;
        const activeEntry = index === activeActivityIndex ? activityKeys[index] : undefined;
        const uiParts = row.uiParts.filter(isReadOnlyPart);
        return (
          <div className={styles.reply} key={row.id}>
            <ThoughtTrace
              messages={visibleTrace}
              done
              selectedEntryKey={activeEntry}
              alwaysExpanded
              partialHistory={partialHistory}
              hitlAnswerSummariesByCallId={row.hitlAnswerSummariesByCallId}
            />
            <div className={styles.answer} aria-current={index === activeAnswerIndex || undefined}>
              <AssistantTurn
                text={row.text}
                traceMessages={EMPTY_MESSAGES}
                sources={row.sources}
                uiParts={uiParts}
                isStreaming={false}
                localLinksAsText
              />
              {notice ? (
                <ContentPolicyNotice
                  notice={notice}
                  context={policyError.metadata?.content_context}
                  reason={policyError.metadata?.content_policy_reason}
                  explanation={policyError.metadata?.content_policy_explanation}
                />
              ) : isInlineHttpFailure(terminalError?.metadata?.trace_failure_category) ? (
                <TechnicalFailureNotice category={terminalError.metadata.trace_failure_category} />
              ) : null}
            </div>
          </div>
        );
      })}
      {pending.map((event) => (
        <HitlPrompt
          key={event.payload.occurrence_id ?? event.payload.interrupt_id ?? event.payload.question}
          event={event}
          onAnswer={() => {}}
          readonly
        />
      ))}
      {drawerEntry && (
        <TraceDetailDrawer
          localLinksAsText
          entry={drawerEntry}
          messages={history}
          entries={entries}
          onClose={() => setDetailKey(undefined)}
        />
      )}
    </TraceDrawerProvider>
  );
}

function isReadOnlyPart(part: { type: string; kind?: unknown; href?: unknown }) {
  // Capability cards can register objects in the active chat workspace.
  // File grants do not follow a trace grant, including links labeled as citations.
  if (part.type === "link") {
    const href = typeof part.href === "string" && safeHttpUrl(part.href);
    return part.kind === "citation" && Boolean(href && new URL(href).origin !== window.location.origin);
  }
  return Object.prototype.hasOwnProperty.call(builtinPartRenderers, part.type);
}

type ReplayHistoryArgs = GetConversationTraceHistoryApiArg & {
  access: ConversationTraceTurn["access"];
  cutoffRank?: number;
  consentVersion?: string | null;
};

type HistoryExtension = {
  first: TraceHistoryTranscript;
  refreshedAt: number | undefined;
  pages: { afterRank: number; response: TraceHistoryTranscript }[];
  failure?: "historyMasked" | "historyUnavailable";
  retryCursor?: number;
};

function historyFailure(error: unknown) {
  if (!error || typeof error !== "object" || !("status" in error)) return;
  const status = error.status === "PARSING_ERROR" && "originalStatus" in error ? error.originalStatus : error.status;
  if (status === 401 || status === 403) return "historyMasked";
  if (status === 404) return "historyUnavailable";
}

function useReplayHistory(args: ReplayHistoryArgs | typeof skipToken, current: boolean, selection?: ReplaySelection) {
  const dispatch = useDispatch<typeof store.dispatch>();
  const saved = useGetConversationTraceHistoryQuery(args, { refetchOnMountOrArgChange: true });
  useRefetchOnWindowFocus(saved.refetch, args === skipToken || !current);
  const first = !saved.error && saved.currentData?.available ? saved.currentData : undefined;
  const refreshedAt = saved.fulfilledTimeStamp;
  const [extensions, setExtensions] = useState<HistoryExtension>();
  const [manualCursor, setManualCursor] = useState<number>();
  const loaded = extensions?.first === first && extensions?.refreshedAt === refreshedAt ? extensions : undefined;
  if (extensions && !loaded) setExtensions(undefined);
  const entries = loaded?.pages;
  const last = entries?.[entries.length - 1];
  const next = last ? last.response.next_rank : first?.next_rank;
  const lastStart = last?.afterRank ?? (args === skipToken ? undefined : args.afterRank) ?? -1;
  const more = next != null && next > lastStart;
  const count = 1 + (entries?.length ?? 0);
  const full = count >= maxReplayPages;
  const history = useMemo(() => {
    if (!first || loaded?.failure) return;
    // Control Plane proxies the runtime-owned saved messages without reinterpreting their parts.
    // Use the same generated runtime contract as the native conversation renderer.
    return (
      entries?.length ? [...first.messages, ...entries.flatMap(({ response }) => response.messages)] : first.messages
    ) as ChatMessage[];
  }, [entries, first, loaded?.failure]);

  const targetIds = selectedToolIds(selection);
  const foundResult =
    targetIds.length > 0 &&
    history?.some((message) => targetIds.includes(toolResultId(message) || skillLoadOf(message)?.load_id));
  const seek = Boolean(
    current && ((selection?.kind === "llm" && selection.isTerminal) || (targetIds.length && !foundResult)),
  );
  const canLoad = history && more && !full && !saved.isFetching;
  const requestedCursor =
    canLoad && (manualCursor === next || (seek && loaded?.retryCursor !== next)) ? next : undefined;

  useEffect(() => {
    if (args === skipToken || !first || requestedCursor == null) return;
    let active = true;
    const pending = dispatch(
      enhancedControlPlaneApi.endpoints.getConversationTraceHistory.initiate(
        { ...args, afterRank: requestedCursor },
        { forceRefetch: true },
      ),
    );
    void pending
      .then(({ data, error }) => {
        if (!active) return;
        setManualCursor((selected) => (selected === requestedCursor ? undefined : selected));
        setExtensions((previous) => {
          const pages = previous?.first === first && previous?.refreshedAt === refreshedAt ? previous.pages : [];
          if (error || !data || !data.available) {
            const failure = data?.available === false ? "historyUnavailable" : historyFailure(error);
            return { first, refreshedAt, pages: failure ? [] : pages, failure, retryCursor: requestedCursor };
          }
          return { first, refreshedAt, pages: [...pages, { afterRank: requestedCursor, response: data }] };
        });
      })
      .finally(pending.unsubscribe);
    return () => {
      active = false;
    };
  }, [args, dispatch, first, refreshedAt, requestedCursor]);

  const state =
    loaded?.failure ??
    historyFailure(saved.error) ??
    (saved.error || saved.currentData?.available === false
      ? "historyUnavailable"
      : args !== skipToken && (!history || requestedCursor != null)
        ? "historyLoading"
        : undefined);
  return {
    history,
    state,
    more,
    busy: saved.isFetching || requestedCursor != null,
    nextWindow: full ? last?.afterRank : undefined,
    tailError: loaded?.retryCursor != null && !loaded.failure && requestedCursor == null,
    loadMore: () => setManualCursor(next ?? undefined),
  };
}

const ReplayTurn = memo(function ReplayTurn({
  conversation,
  turn,
  viewport,
  visible,
  current,
  selection,
  selectedCallRef,
  seekSelection,
}: {
  conversation: ConversationTraceDetail;
  turn: ConversationTraceTurn;
  viewport: RefObject<HTMLDivElement | null>;
  visible: boolean;
  current: boolean;
  selection?: ReplaySelection;
  selectedCallRef?: string;
  seekSelection: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const row = useRef<HTMLLIElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const revealed = useRef<{ key: string | undefined; matched: boolean }>(undefined);
  const [windows, setWindows] = useState<(number | undefined)[]>([undefined]);
  const afterRank = windows[windows.length - 1];
  const { organizationId } = useConversationTraceAccess();
  const canRead = turn.access === "shared";
  const loadHistory = canRead && (visible || current);
  const args = useMemo(
    () =>
      loadHistory
        ? {
            organizationId,
            sessionId: conversation.session_id,
            exchangeId: turn.exchange_id,
            afterRank,
            access: turn.access,
            cutoffRank: conversation.consent_cutoff?.last_rank,
            consentVersion: conversation.consent_version,
          }
        : skipToken,
    [
      organizationId,
      afterRank,
      conversation.consent_cutoff?.last_rank,
      conversation.consent_version,
      conversation.session_id,
      loadHistory,
      turn.access,
      turn.exchange_id,
    ],
  );
  const cutoff = conversation.consent_cutoff;
  const sharedThroughPartialTurn =
    turn.access === "shared" &&
    cutoff?.exchange_id === turn.exchange_id &&
    turn.retained_cutoff &&
    turn.retained_cutoff.last_rank > cutoff.last_rank;
  const wanted =
    selection?.kind === "llm" && selection.isTerminal && sharedThroughPartialTurn
      ? { ...selection, isTerminal: false }
      : selection;
  const replay = useReplayHistory(args, current, seekSelection ? wanted : undefined);
  const state = canRead ? replay.state : "historyMasked";
  const replaySelection =
    wanted?.kind === "llm" && wanted.isTerminal && replay.more ? { ...wanted, isTerminal: false } : wanted;
  const selectionKey = selectedCallRef ?? wanted?.ref;
  const selectionDetails = JSON.stringify(replaySelection);
  useLayoutEffect(() => {
    if (!current) {
      revealed.current = undefined;
      return;
    }
    if (!viewport.current || !row.current) return;
    const match = row.current.querySelector<HTMLElement>('[aria-current="true"]');
    const previous = revealed.current;
    const target = match ?? heading.current;
    if (!target || (previous && previous.key === selectionKey && (previous.matched || !match))) return;
    // A match can appear after more history loads. Later refreshes should leave
    // the reader at their current scroll position.
    revealed.current = { key: selectionKey, matched: Boolean(match) };
    scrollToSelection(viewport.current, target);
  }, [current, replay.history, selectionDetails, selectionKey, viewport]);

  return (
    <li className={styles.turn} ref={row} data-replay-turn={turn.exchange_id} data-current={current || undefined}>
      <div className={styles.turnHeading} ref={heading}>
        <strong>{turn.turn_number == null ? t("capturedTurn") : t("turnNumber", { number: turn.turn_number })}</strong>
        <time dateTime={turn.started_at}>{formatLocalTime(new Date(turn.started_at), true)}</time>
      </div>
      {state && (
        <p className={styles.state} role={current && state === "historyLoading" ? "status" : undefined}>
          {t(state)}
        </p>
      )}
      {replay.history && (
        <SavedThread
          key={afterRank}
          history={replay.history}
          partialHistory={afterRank != null}
          selection={replaySelection}
          highlightQuestion={current && !replaySelection && !selectedCallRef && afterRank == null}
        />
      )}
      {replay.tailError && <p className={styles.state}>{t("historyUnavailable")}</p>}
      {replay.history && (windows.length > 1 || replay.more) && (
        <div className={styles.pager}>
          <Button
            color="secondary"
            size="small"
            variant="outlined"
            disabled={windows.length === 1 || replay.busy}
            onClick={() => setWindows((previous) => previous.slice(0, -1))}
          >
            {t("previous")}
          </Button>
          <Button
            color="secondary"
            size="small"
            variant="outlined"
            disabled={!replay.more || replay.busy}
            onClick={() => {
              const nextWindow = replay.nextWindow;
              if (nextWindow == null) replay.loadMore();
              else setWindows((previous) => [...previous, nextWindow]);
            }}
          >
            {t(replay.nextWindow == null ? "historyMore" : "next")}
          </Button>
        </div>
      )}
    </li>
  );
});

export function ConversationTraceReplay({
  conversation,
  selectedExchangeId,
  selection,
  selectedCallRef,
  seekSelection = true,
}: {
  conversation: ConversationTraceDetail;
  selectedExchangeId?: string;
  selection?: ReplaySelection;
  selectedCallRef?: string;
  seekSelection?: boolean;
}) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<{ page: string; turns: ReadonlySet<string> }>();
  useAssistantCopyInterception(viewport);
  // Only request transcripts that the operator scrolls to. The selected turn
  // loads independently of visibility, including when opened from a deep link.
  const turnIds = JSON.stringify(conversation.turns.map((turn) => turn.exchange_id));
  const scope = JSON.stringify([conversation.consent_version, conversation.consent_cutoff?.last_rank]);
  const access = conversation.turns.map((turn) => turn.access ?? "masked").join(",");
  useEffect(() => {
    if (!viewport.current) return;
    const turns = viewport.current.querySelectorAll<HTMLElement>("[data-replay-turn]");
    if (typeof IntersectionObserver === "undefined") {
      setVisible({ page: turnIds, turns: new Set([...turns].map((turn) => turn.dataset.replayTurn ?? "")) });
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const viewed = entries.flatMap((entry) => {
          const exchange = (entry.target as HTMLElement).dataset.replayTurn;
          return entry.isIntersecting && exchange ? [exchange] : [];
        });
        if (!viewed.length) return;
        setVisible((previous) => ({
          page: turnIds,
          turns: new Set([...(previous?.page === turnIds ? previous.turns : []), ...viewed]),
        }));
        entries.forEach((entry) => {
          if (entry.isIntersecting) observer.unobserve(entry.target);
        });
      },
      { root: viewport.current, rootMargin: "80px 0px" },
    );
    turns.forEach((turn) => observer.observe(turn));
    return () => observer.disconnect();
  }, [access, scope, turnIds]);

  return (
    <div
      className={styles.viewport}
      ref={viewport}
      role="region"
      aria-label={t("chatbot.conversationAriaLabel")}
      tabIndex={0}
      data-trace-scroll=""
    >
      <ol className={styles.thread}>
        {conversation.turns.map((turn) => (
          <ReplayTurn
            key={JSON.stringify([turn.exchange_id, turn.access, scope])}
            conversation={conversation}
            turn={turn}
            viewport={viewport}
            visible={visible?.page === turnIds && visible.turns.has(turn.exchange_id)}
            current={turn.exchange_id === selectedExchangeId}
            selection={turn.exchange_id === selectedExchangeId ? selection : undefined}
            selectedCallRef={turn.exchange_id === selectedExchangeId ? selectedCallRef : undefined}
            seekSelection={seekSelection}
          />
        ))}
      </ol>
    </div>
  );
}
