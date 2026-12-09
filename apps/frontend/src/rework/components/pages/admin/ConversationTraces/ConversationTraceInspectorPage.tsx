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

import { Fragment, type ReactElement, useEffect, useId, useMemo, useRef, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import Chip from "@shared/atoms/Chip/Chip";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import { formatLocalTime } from "@rework/utils/formatDateTime";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  type ConversationTraceTurn,
  type OtlpTraceSpan,
  type TraceHttpAttempt,
  type TraceModelCall,
  type TraceToolCall,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { ConversationTraceModelCall } from "./ConversationTraceHttp";
import { ConversationTraceSse } from "./ConversationTraceSse";
import { ConversationTraceHistory } from "./ConversationTraceHistory";
import { ConversationTraceOverview, ConversationTraceTitle } from "./ConversationTraceOverview";
import { ConversationTraceReplay } from "./ConversationTraceReplay";
import {
  ConversationTraceTiming,
  useTraceTimingEvidence,
  traceCallTimings,
  orderTraceCalls,
  type TraceCall,
} from "./ConversationTraceTiming";
import { useTraceInspectorNavigation } from "./useTraceInspectorNavigation";
import { ConversationTraceTool } from "./ConversationTraceTool";
import { RecordTraceConsent } from "./RecordTraceConsent";
import { ContactTraceOwner } from "./ContactTraceOwner";
import { TraceDeleteButton } from "./TraceDeleteButton";
import { TraceExportButton } from "./TraceExportButton";
import { formatTraceDate, traceDayHeadingFormatter } from "./traceDateTime";
import {
  TRACE_LIST_PATH,
  TRACE_TRANSLATION_PREFIX,
  TraceEvidenceTabs,
  TraceFact,
  TraceIdentifier,
  TraceInspectorLink,
  TraceOutcomeBadge,
  TracePageButtons,
  traceElapsedFormatter,
  traceInspectorOrigin,
} from "./traceControls";
import styles from "./ConversationTraces.module.css";
import { useRefetchOnWindowFocus } from "@rework/core/hooks/crossSessionRefresh";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

type Call = TraceCall;

type CallNode = { call: Call; children: CallNode[] };

const refresh = { refetchOnMountOrArgChange: true };
const callsPerPage = 50;

function indexCallTree(roots: CallNode[]) {
  const positions = new Map<string, { start: number; end: number }>();
  let count = 0;
  function index(node: CallNode) {
    const start = count++;
    node.children.forEach(index);
    positions.set(node.call.ref, { start, end: count });
  }
  roots.forEach(index);
  return { count, positions };
}

function callTreePage(roots: CallNode[], positions: ReturnType<typeof indexCallTree>["positions"], page: number) {
  const start = page * callsPerPage;
  const end = start + callsPerPage;
  function select(node: CallNode): CallNode[] {
    const position = positions.get(node.call.ref);
    if (!position || position.start >= end || position.end <= start) return [];
    return [{ call: node.call, children: node.children.flatMap(select) }];
  }
  return roots.flatMap(select);
}

function lastFailedModelCall(calls: Call[]) {
  for (let index = calls.length - 1; index >= 0; index--) {
    const call = calls[index];
    if (call.kind === "llm" && (call.attempt?.failure_stage || (call.attempt?.status ?? 0) >= 400)) {
      return call;
    }
  }
}

function isFailedTurn(turn: ConversationTraceTurn) {
  return turn.outcome === "failed" || Boolean(turn.failure_category);
}

function capturedEvidenceState(turn: ConversationTraceTurn) {
  return turn.capture_status === "complete" ? "captured" : (turn.capture_status ?? turn.availability);
}

function turnCalls(
  attempts: TraceHttpAttempt[],
  models: TraceModelCall[],
  tools: TraceToolCall[],
  spans: OtlpTraceSpan[],
): { calls: Call[]; roots: CallNode[] } {
  const modelByCall = new Map(models.map((model) => [model.call_id, model]));
  const callsWithHttp = new Set(attempts.map(({ call_id }) => call_id));
  const modelCalls = [
    ...attempts.map((attempt) => ({
      kind: "llm" as const,
      ref: attempt.ref,
      attempt,
      model: modelByCall.get(attempt.call_id),
      callId: attempt.call_id,
    })),
    ...models
      .filter((model) => !callsWithHttp.has(model.call_id))
      .map((model) => ({
        kind: "llm" as const,
        ref: model.ref,
        model,
        callId: model.call_id,
      })),
  ];
  const calls = orderTraceCalls([...modelCalls, ...tools.map((tool): Call => ({ kind: "tool", ref: tool.ref, tool }))]);
  return { calls, roots: spans.length ? spanTree(calls, spans) : calls.map((call) => ({ call, children: [] })) };
}

function spanTree(calls: Call[], spans: OtlpTraceSpan[]): CallNode[] {
  const modelCalls = new Map<string, Call[]>();
  const tools = new Map<string, Call>();
  for (const call of calls) {
    if (call.kind === "tool") {
      tools.set(call.ref, call);
    } else {
      const id = call.attempt?.call_id ?? call.model?.call_id;
      if (id) {
        const attempts = modelCalls.get(id) ?? [];
        attempts.push(call);
        modelCalls.set(id, attempts);
      }
    }
  }
  const key = (traceId: string, spanId: string) => `${traceId}:${spanId}`;
  const byId = new Map(spans.map((span) => [key(span.traceId, span.spanId), span]));
  const ordered = [...spans].sort((a, b) => {
    const left = a.startTimeUnixNano;
    const right = b.startTimeUnixNano;
    return left.length - right.length || left.localeCompare(right);
  });
  const displayed = new Set<string>();
  const bySpan = new Map<string, CallNode[]>();
  for (const span of ordered) {
    const attributes = new Map(span.attributes?.map(({ key, value }) => [key, value.stringValue]));
    const toolRef = attributes.get("fred.evidence.ref");
    const modelId = attributes.get("fred.call.id");
    const tool = toolRef ? tools.get(toolRef) : undefined;
    const matches = tool ? [tool] : modelId ? (modelCalls.get(modelId) ?? []) : [];
    const nodes = matches.flatMap((call) => {
      if (displayed.has(call.ref)) return [];
      displayed.add(call.ref);
      return [{ call, children: [] }];
    });
    if (nodes.length) bySpan.set(key(span.traceId, span.spanId), nodes);
  }

  const roots: CallNode[] = [];
  for (const [id, nodes] of bySpan) {
    let span = byId.get(id);
    let parent: CallNode | undefined;
    const visited = new Set([id]);
    // Runtime spans with no visible call can still carry the parent relationship.
    while (span?.parentSpanId) {
      const ancestor = key(span.traceId, span.parentSpanId);
      if (visited.has(ancestor)) {
        parent = undefined;
        break;
      }
      visited.add(ancestor);
      const parentNodes = bySpan.get(ancestor);
      parent ??= parentNodes?.[parentNodes.length - 1];
      span = byId.get(ancestor);
    }
    (parent?.children ?? roots).push(...nodes);
  }
  for (const call of calls) {
    if (!displayed.has(call.ref)) roots.push({ call, children: [] });
  }
  return roots;
}

function useTurnCalls(sessionId: string | undefined, turn?: ConversationTraceTurn) {
  const args =
    sessionId && turn && turn.availability !== "history_only" ? { sessionId, exchangeId: turn.exchange_id } : skipToken;
  const http = enhancedControlPlaneApi.useListConversationTraceHttpAttemptsQuery(args, refresh);
  const models = enhancedControlPlaneApi.useListConversationTraceModelCallsQuery(args, refresh);
  const tools = enhancedControlPlaneApi.useListConversationTraceToolCallsQuery(args, refresh);
  const spans = enhancedControlPlaneApi.useListConversationTraceSpansQuery(args, refresh);
  const attempts = http.error ? undefined : http.currentData;
  const modelCalls = models.error ? undefined : models.currentData;
  const toolCalls = tools.error ? undefined : tools.currentData;
  const spanData = spans.error ? undefined : spans.currentData;
  const tree = useMemo(
    () => turnCalls(attempts ?? [], modelCalls ?? [], toolCalls ?? [], spanData ?? []),
    [attempts, modelCalls, toolCalls, spanData],
  );
  return {
    ...tree,
    spans: spanData,
    loading: [http, models, tools].some((query) => query.isFetching && !query.currentData),
    failed: Boolean(http.error || models.error || tools.error),
    refetch: () => {
      if (args === skipToken) return;
      void http.refetch();
      void models.refetch();
      void tools.refetch();
      void spans.refetch();
    },
  };
}

function pageCursor(params: URLSearchParams) {
  const cursor = params.get("cursor");
  if (cursor) {
    const separator = cursor.indexOf("|");
    const rank = cursor.slice(0, separator);
    const exchange = cursor.slice(separator + 1);
    if (
      separator > 0 &&
      /^[0-9]{1,10}$/.test(rank) &&
      +rank < 2 ** 31 &&
      exchange.length >= 1 &&
      exchange.length <= 255
    ) {
      return cursor;
    }
  }
  const rank = params.get("rank");
  if (rank && /^[0-9]{1,10}$/.test(rank) && +rank > 0 && +rank < 2 ** 31) {
    return String(+rank - 1) + "|_";
  }
}

export default function ConversationTraceInspectorPage() {
  const { sessionId } = useParams();
  return <ConversationTraceInspector key={sessionId} sessionId={sessionId} />;
}

function ConversationTraceInspector({ sessionId }: { sessionId?: string }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const origin = traceInspectorOrigin(state);
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const [params, setParams] = useSearchParams();
  const inspector = useRef<HTMLDivElement>(null);
  useTraceInspectorNavigation(inspector);
  const presentation = params.get("presentation");
  const mode =
    presentation === "details" || presentation === "conversation"
      ? presentation
      : params.has("view") || params.has("call") || params.has("turn")
        ? "details"
        : "conversation";
  function setMode(nextMode: typeof mode) {
    if (nextMode === mode) return;
    const next = new URLSearchParams(params);
    next.set("presentation", nextMode);
    setParams(next, { replace: true, preventScrollReset: true, state: origin });
  }
  const [tabs, setTabs] = useState<Record<"turn" | "llm" | "tool", string>>(() => {
    const initial = params.get("view");
    const isTurn = initial === "turn-info" || initial === "chronology" || initial === "history";
    return {
      turn: isTurn ? initial : "turn-sse",
      llm: initial === "langchain" || (initial === "sse" && params.has("call")) ? initial : "http",
      tool: "tool",
    };
  });
  const treeId = useId();
  const [expandedTurns, setExpandedTurns] = useState<Record<string, boolean>>({});
  const [previousPages, setPreviousPages] = useState(new Map<string, string | undefined>());
  const cursor = pageCursor(params);
  const trace = enhancedControlPlaneApi.useGetConversationTraceQuery(
    sessionId ? { sessionId, cursor } : skipToken,
    refresh,
  );
  useRefetchOnWindowFocus(trace.refetch, !sessionId);
  // RTK Query keeps the last error during retries. Never redisplay data from before it.
  const traceError = trace.error;
  const conversation = traceError ? undefined : trace.currentData;
  const turns = conversation?.turns;
  const requestedTurn = params.get("turn");
  const turn = requestedTurn
    ? turns?.find(({ exchange_id }) => exchange_id === requestedTurn)
    : turns?.[turns.length - 1];
  const callData = useTurnCalls(sessionId, turn);
  useRefetchOnWindowFocus(callData.refetch, !sessionId || !turn || turn.availability === "history_only");
  const { calls, loading: loadingCalls } = callData;
  const failedCall = turn && isFailedTurn(turn) ? lastFailedModelCall(calls) : undefined;
  const requestedCall = params.get("call");
  const view = params.get("view");
  const selectedCall = requestedCall
    ? (calls.find(({ ref }) => requestedCall === ref) ??
      calls.find(
        (call) =>
          call.kind === "llm" &&
          (requestedCall === call.model?.ref ||
            requestedCall === call.model?.call_id ||
            requestedCall === call.attempt?.call_id),
      ))
    : (failedCall ?? calls.find((call) => call.kind === "llm" && (call.attempt?.status ?? 0) >= 400) ?? calls[0]);
  const turnView =
    ["turn-info", "history", "chronology", "turn-sse"].includes(view ?? "") || (view === "sse" && !requestedCall);
  const showTurn = turnView || !selectedCall;
  const technicalView = view ?? (showTurn ? tabs.turn : tabs[selectedCall?.kind ?? "llm"]);
  const linkTabs = {
    ...tabs,
    [showTurn ? "turn" : (selectedCall?.kind ?? "llm")]:
      showTurn && technicalView === "sse" ? "turn-sse" : technicalView,
  };
  const cutoff = conversation?.consent_cutoff;
  const chronologyRequest =
    mode === "details" &&
    ((showTurn && (technicalView === "chronology" || technicalView === "turn-info")) ||
      (!showTurn && selectedCall?.kind === "llm" && technicalView === "info"));
  const timingEvidence = useTraceTimingEvidence(
    sessionId,
    chronologyRequest ? turn : undefined,
    calls,
    technicalView === "chronology",
  );
  const timings = useMemo(
    () =>
      turn
        ? traceCallTimings(turn, calls, callData.spans, {
            lanes: timingEvidence.lanes,
            segments: timingEvidence.segments,
          })
        : [],
    [turn, calls, callData.spans, timingEvidence.lanes, timingEvidence.segments],
  );
  const modelCalls = calls.filter((call) => call.kind === "llm");
  const replayAttempt = selectedCall?.kind === "llm" ? selectedCall.attempt : undefined;
  const replayCallId =
    selectedCall?.kind === "llm" ? (replayAttempt?.call_id ?? selectedCall.model?.call_id) : undefined;
  const hasLaterAttempt =
    replayAttempt &&
    modelCalls.some(
      ({ attempt }) => attempt?.call_id === replayAttempt.call_id && attempt.attempt > replayAttempt.attempt,
    );
  const requestedToolCallIds =
    replayCallId && !hasLaterAttempt && !replayAttempt?.failure_stage && (replayAttempt?.status ?? 0) < 400
      ? calls.flatMap((call) =>
          call.kind === "tool" &&
          call.tool.call_id &&
          call.tool.model_calls?.some((link) => link.relation === "requested" && link.call_id === replayCallId)
            ? [call.tool.call_id]
            : [],
        )
      : [];
  const isTerminalModel =
    selectedCall?.kind === "llm" &&
    requestedToolCallIds.length === 0 &&
    modelCalls[modelCalls.length - 1]?.ref === selectedCall.ref &&
    (turn?.outcome === "completed"
      ? selectedCall.attempt?.status === 200
      : modelCalls.length === 1 && Boolean(selectedCall.attempt?.failure_stage || turn?.chat_stream_end));
  const formatDayHeading = traceDayHeadingFormatter(i18n.language);
  const missing = traceError && "status" in traceError && traceError.status === 404;

  function callSearch(exchange: string, ref?: string, tab?: string) {
    const next = new URLSearchParams(params);
    next.set("turn", exchange);
    next.set("presentation", mode);
    if (ref) next.set("call", ref);
    else next.delete("call");
    if (tab) next.set("view", tab);
    else next.delete("view");
    return next;
  }

  function selectPage(anchor?: string) {
    setParams(anchor ? { cursor: anchor, presentation: mode } : { presentation: mode }, {
      preventScrollReset: true,
      state: origin,
    });
  }

  const pager = {
    cursor,
    next: (anchor: string) => {
      setPreviousPages((pages) => new Map(pages).set(anchor, cursor));
      selectPage(anchor);
    },
    previous: () => selectPage(cursor ? previousPages.get(cursor) : undefined),
  };

  function selectView(tab: string, ref?: string) {
    if (turn) {
      const kind = ref ? selectedCall?.kind : "turn";
      if (kind) setTabs((previous) => ({ ...previous, [kind]: tab === "sse" && kind === "turn" ? "turn-sse" : tab }));
      setParams(callSearch(turn.exchange_id, ref, tab), {
        replace: true,
        preventScrollReset: true,
        state: origin,
      });
    }
  }

  const breadcrumb = (
    <Link
      className={styles.traceBreadcrumbLink}
      to={{ pathname: TRACE_LIST_PATH, search: origin?.listSearch }}
      state={origin?.listHistory}
      replace
    >
      <Icon category="outlined" type="arrow_back" />
      <span className={styles.traceBreadcrumbLabel}>{t("title")}</span>
    </Link>
  );

  return (
    <div className={styles.page} ref={inspector}>
      <header className={styles.traceHeader}>
        <div className={styles.traceBreadcrumb}>
          {breadcrumb}
          <Icon category="outlined" type="chevron_right" />
          <span>{t("inspectorTitle")}</span>
        </div>
        <div className={styles.traceHeaderMain}>
          {conversation ? <ConversationTraceTitle conversation={conversation} /> : <h1>{t("inspectorTitle")}</h1>}
          {conversation && (
            <div className={styles.traceActions}>
              {turn?.capture_status === "saving" && (
                <Button
                  size="small"
                  color="secondary"
                  variant="outlined"
                  disabled={trace.isFetching || loadingCalls}
                  onClick={() => {
                    void trace.refetch();
                    callData.refetch();
                  }}
                >
                  {t("refresh")}
                </Button>
              )}
              {conversation.has_failed_turn &&
                conversation.agent_instance_id &&
                !conversation.consent_cutoff &&
                !conversation.consent_version &&
                !conversation.retained_after_delete && <ContactTraceOwner conversation={conversation} />}
              {!conversation.retained_after_delete && (
                <RecordTraceConsent
                  conversation={conversation}
                  selectedExchange={turn?.exchange_id}
                  onConflict={() => void trace.refetch()}
                />
              )}
              <TraceExportButton
                single
                sessionIds={[conversation.session_id]}
                hasSharedContent={Boolean(conversation.consent_cutoff || conversation.local_content_access)}
              />
              <TraceDeleteButton
                mode="selected"
                single
                sessionIds={[conversation.session_id]}
                onDeleted={() => navigate(TRACE_LIST_PATH)}
              />
            </div>
          )}
        </div>
      </header>
      {traceError ? (
        missing ? (
          <PageEmptyState message={t("notFound")} icon="search" />
        ) : (
          <p role="alert" className={styles.error}>
            {t("inspectorError")}
          </p>
        )
      ) : !conversation ? (
        <p role="status" className={styles.empty}>
          {t("loading")}
        </p>
      ) : conversation.turns.length === 0 && !cursor ? (
        <PageEmptyState message={t("historyUnavailable")} icon="search" />
      ) : (
        <div className={styles.inspector}>
          <aside className={styles.traceSidebar}>
            <ConversationTraceOverview conversation={conversation} />
            <nav className={styles.tree} aria-label={t("callTree")}>
              <header>
                <h2>{t("callTree")}</h2>
                <small>{t("turnCount", { count: conversation.turns.length })}</small>
              </header>
              {conversation.turns.map((item, index) => {
                const current = item.exchange_id === turn?.exchange_id;
                const startedAt = new Date(item.started_at);
                const previous = conversation.turns[index - 1];
                const startsDay =
                  !previous || startedAt.toDateString() !== new Date(previous.started_at).toDateString();
                const turnLabel =
                  item.turn_number != null ? t("turnNumber", { number: item.turn_number }) : t("capturedTurn");
                const evidenceState = capturedEvidenceState(item);
                const manuallyExpanded = expandedTurns[item.exchange_id];
                const open = manuallyExpanded ?? true;
                const callsId = treeId + "-" + index;
                const toggleLabel = t("toggleTurnCalls", { turn: turnLabel });
                return (
                  <Fragment key={item.exchange_id}>
                    {startsDay && (
                      <h3 className={styles.turnDate}>
                        <Icon category="outlined" type="schedule" />
                        <span>{formatDayHeading(startedAt)}</span>
                      </h3>
                    )}
                    <section className={styles.treeTurn}>
                      <div className={styles.turnHeader}>
                        <button
                          type="button"
                          className={styles.turnToggle}
                          aria-expanded={open}
                          aria-controls={callsId}
                          aria-label={toggleLabel}
                          onClick={() => setExpandedTurns((previous) => ({ ...previous, [item.exchange_id]: !open }))}
                        >
                          <Icon category="outlined" type={open ? "expand_more" : "chevron_right"} />
                        </button>
                        <TraceInspectorLink
                          className={styles.turnLink}
                          search={callSearch(item.exchange_id, undefined, linkTabs.turn).toString()}
                          aria-current={current && (showTurn || !open) ? "true" : undefined}
                          data-trace-current-turn={current ? "" : undefined}
                          data-trace-sidebar-row
                        >
                          <span className={styles.turnLinkLabel}>
                            <strong>{turnLabel}</strong>
                            {item.access !== "shared" && item.access !== "local" && (
                              <Icon category="outlined" type="lock" />
                            )}
                            <time dateTime={item.started_at}>{formatLocalTime(startedAt, true)}</time>
                          </span>
                          <TraceOutcomeBadge
                            outcome={item.failure_category ?? item.outcome}
                            streamEnd={item.chat_stream_end}
                            contentPolicyHttpStatus={item.content_policy_http_status}
                          />
                        </TraceInspectorLink>
                      </div>
                      {evidenceState !== "captured" && (
                        <div className={styles.turnOutcome}>
                          <small role={current && evidenceState === "saving" ? "status" : undefined}>
                            {t(`evidence.${evidenceState}`)}
                          </small>
                          {evidenceState === "partial" && item.degradation_reason && (
                            <small>{t(`degradation.${item.degradation_reason}`)}</small>
                          )}
                        </div>
                      )}
                      <div id={callsId} hidden={!open}>
                        {open && (
                          <TurnTreeLinks
                            sessionId={conversation.session_id}
                            turn={item}
                            eager={current || manuallyExpanded === true}
                            metadata={current ? callData : undefined}
                            selectedRef={current && !showTurn ? selectedCall?.ref : undefined}
                            failedRef={current ? failedCall?.ref : undefined}
                            tabs={linkTabs}
                            callSearch={callSearch}
                          />
                        )}
                      </div>
                    </section>
                  </Fragment>
                );
              })}
              <TracePageButtons pager={pager} nextCursor={conversation.next_cursor} disabled={trace.isFetching} />
            </nav>
          </aside>
          <div
            className={styles.tracePanel}
            data-trace-inspector-panel
            data-tour={TOUR_ANCHORS.conversationTraceInspector}
          >
            <div className={styles.traceModes} role="group" aria-label={t("inspectionViews")}>
              <Button
                size="small"
                color="primary"
                variant={mode === "details" ? "filled" : "outlined"}
                icon={{ category: "outlined", type: "article" }}
                data-trace-mode="details"
                aria-pressed={mode === "details"}
                onClick={() => setMode("details")}
              >
                {t(showTurn ? "turnDetails" : "callDetails")}
              </Button>
              <Button
                size="small"
                color="primary"
                variant={mode === "conversation" ? "filled" : "outlined"}
                icon={{ category: "outlined", type: "forum" }}
                data-trace-mode="conversation"
                aria-pressed={mode === "conversation"}
                onClick={() => setMode("conversation")}
              >
                {t("overviewConversation")}
              </Button>
            </div>
            {mode === "conversation" ? (
              <ConversationTraceReplay
                conversation={conversation}
                selectedExchangeId={turn?.exchange_id}
                selectedCallRef={requestedCall ?? undefined}
                seekSelection={Boolean(requestedCall)}
                selection={
                  !showTurn && selectedCall
                    ? selectedCall.kind === "tool"
                      ? { kind: "tool", callId: selectedCall.tool.call_id, ref: selectedCall.ref }
                      : {
                          kind: "llm",
                          callId: replayCallId,
                          ref: selectedCall.ref,
                          isTerminal: isTerminalModel,
                          requestedToolCallIds,
                        }
                    : undefined
                }
              />
            ) : !turn ? (
              <p className={styles.evidence} role="status">
                {t("turnUnavailable")}
              </p>
            ) : !turnView && loadingCalls && (!requestedCall || !selectedCall) ? (
              <p className={styles.evidence} role="status">
                {t("loadingCalls")}
              </p>
            ) : !turnView && requestedCall && !selectedCall ? (
              <p className={styles.evidence} role="status">
                {t("callUnavailable")}
              </p>
            ) : turnView || !selectedCall ? (
              <TurnEvidence
                key={turn.exchange_id}
                sessionId={conversation.session_id}
                turn={turn}
                cutoffRank={cutoff?.last_rank}
                consentVersion={conversation.consent_version}
                calls={calls}
                timings={timings}
                timingEvidence={timingEvidence}
                view={technicalView}
                onView={selectView}
              />
            ) : selectedCall.kind === "tool" ? (
              <ConversationTraceTool
                key={selectedCall.ref}
                sessionId={conversation.session_id}
                turn={turn}
                tool={selectedCall.tool}
                cutoffRank={cutoff?.last_rank}
                view={technicalView}
                onView={(tab) => selectView(tab, selectedCall.ref)}
              />
            ) : (
              <ConversationTraceModelCall
                key={selectedCall.ref}
                sessionId={conversation.session_id}
                turn={turn}
                attempt={selectedCall.attempt}
                model={selectedCall.model}
                llmGapMs={timings.find((timing) => timing.ref === selectedCall.ref)?.llmGapMs}
                cutoffRank={cutoff?.last_rank}
                consentVersion={conversation.consent_version}
                view={technicalView}
                onView={(tab) => selectView(tab, selectedCall.ref)}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function TurnTreeLinks({
  sessionId,
  turn,
  eager,
  metadata,
  selectedRef,
  failedRef,
  tabs,
  callSearch,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  eager: boolean;
  metadata?: ReturnType<typeof useTurnCalls>;
  selectedRef?: string;
  failedRef?: string;
  tabs: Record<Call["kind"], string>;
  callSearch: (exchange: string, ref?: string, tab?: string) => URLSearchParams;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const elapsed = traceElapsedFormatter(i18n.language);
  const placeholder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  const load = eager || visible || typeof IntersectionObserver === "undefined";
  useEffect(() => {
    const node = placeholder.current;
    if (load || !node) return;
    // Expand every turn without fetching every offscreen call tree at once.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [load]);
  const inactive = useTurnCalls(sessionId, !metadata && load ? turn : undefined);
  const { roots, loading, failed } = metadata ?? inactive;
  const search = (ref?: string, view?: string) => callSearch(turn.exchange_id, ref, view).toString();
  const [pageChoice, setPageChoice] = useState<{ selectedRef?: string; page: number }>();
  const { count, positions } = useMemo(() => indexCallTree(roots), [roots]);
  const selectionPage = Math.floor((positions.get(selectedRef ?? "")?.start ?? 0) / callsPerPage);
  const lastPage = Math.max(0, Math.ceil(count / callsPerPage) - 1);
  const page = Math.min(
    lastPage,
    pageChoice && pageChoice.selectedRef === selectedRef ? pageChoice.page : selectionPage,
  );
  const visibleRoots = callTreePage(roots, positions, page);
  const selectPage = (page: number) => setPageChoice({ selectedRef, page });

  if (!load && turn.availability !== "history_only") {
    return (
      <div ref={placeholder} className={styles.treeStatus}>
        {t("loadingCalls")}
      </div>
    );
  }

  function renderCall({ call, children }: CallNode): ReactElement {
    const model = call.kind === "llm";
    const name = model
      ? (call.attempt?.model ?? call.model?.model ?? t("http.modelCall"))
      : (call.tool.tool_name ?? t("tool.unnamed"));
    const duration = model ? call.attempt?.duration_ms : call.tool.duration_ms;
    const detail = model ? t("llm") : t("timing.tool");
    const attempts = call.kind === "tool" ? call.tool.http_attempts : undefined;
    const status = model ? call.attempt?.status : attempts?.[attempts.length - 1]?.status;
    const failureStage = model ? call.attempt?.failure_stage : undefined;
    return (
      <li key={call.ref}>
        <TraceInspectorLink
          className={styles.callLink}
          data-kind={call.kind}
          search={search(call.ref, tabs[call.kind])}
          aria-current={call.ref === selectedRef ? "true" : undefined}
          data-trace-sidebar-row
        >
          <Icon category="outlined" type={model ? "smart_toy" : "build"} />
          <span className={styles.callKind} data-kind={call.kind}>
            {detail}
          </span>
          <span className={styles.callLabel}>
            <strong title={name}>{name}</strong>
            {duration != null && <span>{elapsed(duration)}</span>}
          </span>
          {status != null ? (
            <span
              className={styles.callStatus}
              data-tone={status === 429 ? "warning" : status >= 400 ? "error" : "success"}
            >
              {status}
            </span>
          ) : failureStage ? (
            <span className={styles.callStatus} data-tone="error">
              {t("http.noStatus")}
            </span>
          ) : call.kind === "tool" ? (
            <span className={styles.callStatus} data-tone={call.tool.outcome === "success" ? "success" : "error"}>
              {t(`tool.outcomes.${call.tool.outcome}`)}
            </span>
          ) : null}
        </TraceInspectorLink>
        {children.length > 0 && <ul>{children.map(renderCall)}</ul>}
      </li>
    );
  }

  return (
    <>
      {failed && (
        <p role="status" className={styles.treeStatus}>
          {t("callsUnavailable")}
        </p>
      )}
      {loading && (
        <p role="status" className={styles.treeStatus}>
          {t("loadingCalls")}
        </p>
      )}
      <ul>
        {failedRef && failedRef !== selectedRef && (
          <li>
            <TraceInspectorLink className={styles.callLink} search={search(failedRef, tabs.llm)}>
              <Icon category="outlined" type="error_outline" />
              {t("jumpToFailedCall")}
            </TraceInspectorLink>
          </li>
        )}
        {visibleRoots.map(renderCall)}
      </ul>
      <TracePageButtons
        label={t("callPages")}
        pager={{
          cursor: page > 0 ? String(page) : undefined,
          previous: () => selectPage(page - 1),
          next: (cursor) => selectPage(Number(cursor)),
        }}
        nextCursor={page < lastPage ? String(page + 1) : null}
        disabled={loading}
      />
    </>
  );
}

function TurnEvidence({
  sessionId,
  turn,
  cutoffRank,
  consentVersion,
  calls,
  timings,
  timingEvidence,
  view,
  onView,
}: {
  sessionId: string;
  turn: ConversationTraceTurn;
  cutoffRank?: number;
  consentVersion?: string | null;
  calls: Call[];
  timings: ReturnType<typeof traceCallTimings>;
  timingEvidence: ReturnType<typeof useTraceTimingEvidence>;
  view: string | null;
  onView: (tab: string) => void;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const evidenceState = capturedEvidenceState(turn);
  const hasTimeline = turn.availability !== "history_only";
  const tab =
    view === "history"
      ? "history"
      : hasTimeline && view === "chronology"
        ? "chronology"
        : hasTimeline && (view === "sse" || view === "turn-sse")
          ? "turn-sse"
          : !hasTimeline && view !== "turn-info"
            ? "history"
            : "turn-info";
  const elapsed = traceElapsedFormatter(i18n.language);
  const gaps = timings.flatMap(({ llmGapMs }) => (llmGapMs != null && llmGapMs > 0 ? [elapsed(llmGapMs)] : []));
  const technicalTabs = [
    { key: "turn-info", label: t("information") },
    { key: "history", label: t("savedHistory") },
    ...(hasTimeline
      ? [
          { key: "chronology", label: t("timing.title") },
          { key: "turn-sse", label: t("sse.turnTimeline") },
        ]
      : []),
  ];
  return (
    <article className={styles.evidence} aria-label={t("turnSummary")}>
      <header className={styles.evidenceHeader}>
        <h2>{turn.turn_number != null ? t("turnNumber", { number: turn.turn_number }) : t("capturedTurn")}</h2>
        <div className={styles.chips}>
          <TraceOutcomeBadge
            outcome={turn.failure_category ?? turn.outcome}
            streamEnd={turn.chat_stream_end}
            contentPolicyHttpStatus={turn.content_policy_http_status}
          />
          {evidenceState !== "captured" && (
            <Chip
              label={t(`evidence.${evidenceState}`)}
              leading={evidenceState === "saving" ? undefined : <Icon type="warning" />}
            />
          )}
        </div>
      </header>
      <TraceEvidenceTabs label={t("turnEvidenceTabs")} tabs={technicalTabs} selected={tab} onSelect={onView} />
      {tab === "turn-info" ? (
        <dl className={styles.callSummary}>
          <TraceFact label={t("startedAt")}>
            <time dateTime={turn.started_at}>{formatTraceDate(new Date(turn.started_at), true)}</time>
          </TraceFact>
          <TraceFact label={t("duration")}>
            {turn.duration_ms != null ? elapsed(turn.duration_ms) : t("unavailable")}
          </TraceFact>
          <TraceFact label={t("timing.llmGap")}>{gaps.length > 0 ? gaps.join(" · ") : t("unavailable")}</TraceFact>
          {evidenceState === "partial" && turn.degradation_reason && (
            <TraceFact label={t("evidence.partial")}>{t(`degradation.${turn.degradation_reason}`)}</TraceFact>
          )}
          {[
            ["exchangeId", turn.exchange_id],
            ["traceId", turn.trace_id],
            ["spanId", turn.span_id],
            [
              "supportErrorRef",
              turn.reported_failures?.some(({ support_error_ref }) => support_error_ref === turn.support_error_ref)
                ? null
                : turn.support_error_ref,
            ],
          ].map(
            ([label, id]) =>
              id &&
              label && (
                <TraceFact key={label} label={t(label)}>
                  <TraceIdentifier label={t(label)} value={id} />
                </TraceFact>
              ),
          )}
          {turn.reported_failures?.map(({ support_error_ref, failure_category, content_policy_http_status }) => (
            <TraceFact key={support_error_ref} label={t("supportErrorRef")}>
              <TraceIdentifier label={t("supportErrorRef")} value={support_error_ref} />
              <TraceOutcomeBadge
                outcome={failure_category ?? "failed"}
                contentPolicyHttpStatus={content_policy_http_status}
              />
            </TraceFact>
          ))}
        </dl>
      ) : tab === "chronology" ? (
        <ConversationTraceTiming turn={turn} timings={timings} evidence={timingEvidence} />
      ) : tab === "turn-sse" ? (
        <ConversationTraceSse
          sessionId={sessionId}
          turn={turn}
          cutoffRank={cutoffRank}
          consentVersion={consentVersion}
        />
      ) : (
        <ConversationTraceHistory
          key={JSON.stringify([turn.access, cutoffRank, consentVersion])}
          sessionId={sessionId}
          turn={turn}
          cutoffRank={cutoffRank}
          consentVersion={consentVersion}
        />
      )}
      {tab === "turn-info" && turn.call_ids.length > 0 && <TurnCallIdentifiers ids={turn.call_ids} calls={calls} />}
    </article>
  );
}

function TurnCallIdentifiers({ ids, calls }: { ids: string[]; calls: Call[] }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const byId = new Map(
    calls.flatMap((call) => {
      const id = call.kind === "tool" ? call.tool.call_id : (call.attempt?.call_id ?? call.model?.call_id);
      return id ? [[id, call] as const] : [];
    }),
  );
  return (
    <details className={styles.turnCallIdentifiers}>
      <summary>{t("callIds", { count: ids.length })}</summary>
      <ul>
        {ids.map((id) => {
          const call = byId.get(id);
          const name = call?.kind === "tool" ? call.tool.tool_name : (call?.attempt?.model ?? call?.model?.model);
          return (
            <li key={id}>
              <span className={styles.turnCallName}>
                {call ? (
                  <span className={styles.callKind} data-kind={call.kind}>
                    {t(`timing.${call.kind}`)}
                  </span>
                ) : (
                  t("unidentifiedCall")
                )}
                {name && <span>{name}</span>}
              </span>
              <TraceIdentifier label={t("callId")} value={id} truncate />
            </li>
          );
        })}
      </ul>
    </details>
  );
}
