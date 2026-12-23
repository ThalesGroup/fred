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

import { useCallback, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import type { ContentPreparation } from "@rework/types/thread";
import { documentReadTraceSteps, type DocumentReadTraceStep } from "@rework/utils/toolDetailProjection";
import { activitySummaryLabel } from "@rework/utils/toolActivitySummary";
import type { TraceEntry, TraceRow, TraceSummary } from "../../../../utils/traceUtils";
import {
  entryLabel,
  formatLatencyMs,
  groupTraceEntries,
  latestReasoningPreview,
  isReasoningEntry,
  toolActivityRuns,
  skillLoadOf,
  statusForEntry,
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
  toolStatusKey,
} from "../../../../utils/traceUtils";
import { useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import { ToolActivityIcon, ToolActivityLabel } from "./ToolActivityLabel";
import { ToolActionIcon, ToolTraceIcon } from "./ToolTraceIcon";
import { useTraceDrawer } from "./traceDrawerContext";
import { useTraceRowFocusReturn } from "./useTraceRowFocusReturn";
import styles from "./ThoughtTrace.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

interface ThoughtTraceProps {
  messages: ChatMessage[];
  // False while the turn is streaming. Approval pauses can end the stream.
  done?: boolean;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummariesByCallId?: Record<string, HitlAnswerSummary>;
  searchMatchCall?: { callId: string; key: string };
  selectedEntryKey?: string;
  alwaysExpanded?: boolean;
  partialHistory?: boolean;
  /** The managed chat presents tools in a flat list, with reasoning in its side panel. */
  activityMode?: boolean;
  turnOpen?: boolean;
  exchangeOpen?: boolean;
  keepReasoningPreview?: boolean;
  replyTextVisible?: boolean;
  preparingContent?: ContentPreparation;
  showInitialSkillPins?: boolean;
  showActivityTourAnchor?: boolean;
  getDocumentReadSteps?: () => ReadonlyMap<string, DocumentReadTraceStep>;
}

function formatReplayMetrics(summary: TraceSummary, t: TFunction): string {
  const parts: string[] = [];
  if (summary.reasoningMs !== null) {
    parts.push(t("rework.chatTrace.summaryReasoning", { duration: formatLatencyMs(summary.reasoningMs) }));
  }
  if (summary.toolCount > 0) {
    parts.push(t("rework.chatTrace.summaryTools", { count: summary.toolCount }));
    if (summary.reasoningMs === null && summary.toolMs > 0) parts.push(formatLatencyMs(summary.toolMs));
  }

  return parts.join(" · ");
}

/** Stable empty identity, so the collapsed memo never yields a new array. */
const EMPTY_ROWS: TraceRow[] = [];

export function ThoughtTrace({
  messages,
  done = false,
  pendingToolCallIds,
  hitlAnswerSummariesByCallId,
  searchMatchCall,
  selectedEntryKey,
  alwaysExpanded = false,
  partialHistory = false,
  activityMode = false,
  turnOpen,
  exchangeOpen,
  keepReasoningPreview = false,
  replyTextVisible = false,
  preparingContent,
  showInitialSkillPins = true,
  showActivityTourAnchor = true,
  getDocumentReadSteps,
}: ThoughtTraceProps) {
  const { t, i18n } = useTranslation();
  const { openTrace, reasoningScope } = useTraceDrawer();
  const entries = useMemo(() => groupTraceEntries(messages), [messages]);
  const initialSkillCount = useMemo(() => {
    if (!showInitialSkillPins) return 0;
    const nextActivity = entries.findIndex((entry) => {
      const load = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
      return !load || load.origin !== "user" || load.child;
    });
    return nextActivity < 0 ? entries.length : nextActivity;
  }, [entries, showInitialSkillPins]);
  const initialSkills = useMemo(() => entries.slice(0, initialSkillCount), [entries, initialSkillCount]);
  const activityEntries = useMemo(
    () => entries.slice(initialSkillCount).filter((entry) => !activityMode || !isReasoningEntry(entry)),
    [entries, initialSkillCount, activityMode],
  );
  const firstReasoning = activityMode ? entries.find(isReasoningEntry) : undefined;
  const replaySummary = useMemo(
    () => (activityMode ? null : traceSummary(entries, pendingToolCallIds)),
    [activityMode, entries, pendingToolCallIds],
  );
  const awaitingConfirmation =
    replaySummary?.awaitingConfirmation ??
    Boolean(
      pendingToolCallIds?.length &&
        entries.some((entry) => statusForEntry(entry, pendingToolCallIds) === "awaiting_confirmation"),
    );
  const activeTurn = turnOpen ?? (!done || awaitingConfirmation);
  const toolRuns = useMemo(
    () => (activityMode && activeTurn ? toolActivityRuns(messages, pendingToolCallIds) : undefined),
    [messages, pendingToolCallIds, activityMode, activeTurn],
  );
  const hasRunningCalls = Boolean(toolRuns?.runningCallStarts.size);
  const running = replaySummary?.running ?? (!done || hasRunningCalls);
  const showLiveActivity = activityMode && activeTurn && running && !awaitingConfirmation;
  const preparing = showLiveActivity && !hasRunningCalls && !pendingToolCallIds?.length ? preparingContent : undefined;
  const liveRun = showLiveActivity && (!preparing || replyTextVisible) ? toolRuns?.header : undefined;
  const animateActivity =
    showLiveActivity && !pendingToolCallIds?.length && (hasRunningCalls || (!done && !replyTextVisible));
  const locale = i18n?.resolvedLanguage ?? i18n?.language ?? "en";
  const preparationLabel = useMemo(() => {
    if (!preparing) return;
    if (preparing.format === "diagram") return t("rework.chatTrace.preparingDiagram");
    return preparing.format
      ? t("rework.chatTrace.preparingFormat", { format: preparing.format })
      : t("rework.chatTrace.preparingContent");
  }, [preparing, t]);
  // When prose follows the tools, ReplyWaitStatus already announces the phase below it.
  const headerPreparation = !replyTextVisible && preparationLabel;
  const label = useMemo(() => {
    if (awaitingConfirmation) return t("rework.chatTrace.toolStatus.awaitingConfirmation");
    if (headerPreparation) return headerPreparation;
    if (liveRun) return entryLabel({ kind: "combo", call: liveRun.call }, (key) => t(key));
    if (running && !replyTextVisible) return t("rework.chatTrace.thinking");
    if (replaySummary) return formatReplayMetrics(replaySummary, t) || t("rework.chatTrace.details");
    return activitySummaryLabel(entries.slice(initialSkillCount), t, locale);
  }, [
    awaitingConfirmation,
    replaySummary,
    headerPreparation,
    liveRun,
    running,
    replyTextVisible,
    entries,
    initialSkillCount,
    locale,
    t,
  ]);
  const traceId = useId();
  const labelId = `${traceId}-label`;
  const detailsId = `${traceId}-details`;
  const disclosureId = `${traceId}-disclosure`;
  const reasoningId = `${traceId}-reasoning`;
  const { expanded: userExpanded, toggle } = useTraceExpansion(searchMatchCall?.key);
  const expanded = alwaysExpanded || userExpanded;
  const reasoningOnly = firstReasoning && activityEntries.length === 0;
  // Late parallel results can animate an earlier activity. Only the current one owns the preview.
  const panelOpen = reasoningScope && entries.some((entry) => traceEntryKey(entry) === reasoningScope.entryKey);
  const showReasoningPreview = activityMode && (!done || awaitingConfirmation || keepReasoningPreview) && !panelOpen;
  const latestReasoning = useMemo(
    () => (showReasoningPreview ? latestReasoningPreview(entries, initialSkillCount) : undefined),
    [entries, initialSkillCount, showReasoningPreview],
  );
  // The replay keeps its numbered timeline. Only an opened replay needs semantic preview reduction.
  const rows = useMemo<TraceRow[]>(
    () => (!activityMode && expanded ? traceRows(entries).slice(initialSkillCount) : EMPTY_ROWS),
    [entries, expanded, activityMode, initialSkillCount],
  );
  const readSteps = useMemo(
    () => (expanded ? (getDocumentReadSteps?.() ?? documentReadTraceSteps(entries, partialHistory)) : undefined),
    [entries, expanded, partialHistory, getDocumentReadSteps],
  );
  const showHeader = activityEntries.length > 0 || (activityMode && running && !replyTextVisible);
  const canExpand = activityEntries.length > 0 && !alwaysExpanded;
  const standalonePreparation = preparing && !canExpand;
  const rememberFocus = useTraceRowFocusReturn(disclosureId, reasoningId);
  const trackPreviewFocus = useCallback(
    (row: HTMLElement | null) => {
      if (row) return () => rememberFocus(row);
    },
    [rememberFocus],
  );

  if (entries.length === 0 && !showHeader) return null;

  const renderEntry = (entry: TraceEntry, index?: number | null) => {
    const callId = entry.kind === "combo" ? toolCallId(entry.call) : undefined;
    const toolActivity =
      activityMode &&
      entry.kind === "combo" &&
      activeTurn &&
      !pendingToolCallIds?.length &&
      toolStatusKey(entry, activeTurn, pendingToolCallIds) === "running"
        ? {
            runStartedAt: toolRuns?.runningCallStarts.get(toolCallId(entry.call)) ?? entry.call.timestamp,
            attemptStartedAt: entry.call.timestamp,
            depth: 1 as const,
          }
        : undefined;
    return (
      <TraceEntryRow
        key={traceEntryKey(entry)}
        entry={entry}
        index={index}
        presentation={activityMode ? "flat" : "timeline"}
        turnOpen={activeTurn}
        documentReadStep={callId ? readSteps?.get(callId) : undefined}
        selected={traceEntryKey(entry) === selectedEntryKey}
        pendingToolCallIds={pendingToolCallIds}
        searchMatch={callId !== undefined && callId === searchMatchCall?.callId}
        hitlAnswerSummary={callId === undefined ? undefined : hitlAnswerSummariesByCallId?.[callId]}
        toolActivity={toolActivity}
        focusReturnId={activityMode ? (canExpand ? disclosureId : firstReasoning ? reasoningId : undefined) : undefined}
        onRowDetached={activityMode ? rememberFocus : undefined}
      />
    );
  };

  const completedTools =
    activityMode &&
    !running &&
    !awaitingConfirmation &&
    activityEntries.some((entry) => entry.kind === "combo" || skillLoadOf(entry.message));
  const renderLiveTool = (text: string, depth: 0 | 1, run?: typeof liveRun) => {
    const liveRunId = run ? toolCallId(run.firstCall) : undefined;
    const liveIcon = run ? <ToolTraceIcon entry={{ kind: "combo", call: run.call }} /> : <ToolActionIcon type="edit" />;
    const motion = { label: text, runStartedAt: run?.firstCall.timestamp ?? preparing?.startedAt, depth };
    const animate = !run || animateActivity;
    return (
      <span key={liveRunId ?? text} className={styles.liveTool} data-tool-run-id={liveRunId}>
        <span className={standalonePreparation ? styles.leadingIcon : styles.toolIcon}>
          {animate ? <ToolActivityIcon {...motion}>{liveIcon}</ToolActivityIcon> : liveIcon}
        </span>
        {animate ? (
          <ToolActivityLabel className={styles.summary} {...motion} />
        ) : (
          <span className={styles.summary} aria-hidden="true">
            {text}
          </span>
        )}
      </span>
    );
  };
  const summaryText =
    liveRun || headerPreparation ? (
      renderLiveTool(label, 0, liveRun)
    ) : animateActivity ? (
      <ToolActivityLabel key={label} label={label} className={styles.summary} depth={0} />
    ) : (
      <span
        className={`${styles.summary} ${completedTools ? styles.completedTools : ""} ${replaySummary?.running ? styles.summaryStreaming : ""}`}
        aria-hidden={activityMode || undefined}
      >
        {label}
      </span>
    );
  const headerContent = (
    <>
      {canExpand && (
        <span className={styles.leadingIcon} aria-hidden="true">
          <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
        </span>
      )}
      {summaryText}
    </>
  );
  const reasoningLabel = t("rework.chatTrace.openActivityReasoning");
  const reasoningAction = !(exchangeOpen ?? activeTurn) && firstReasoning && (
    <button
      ref={trackPreviewFocus}
      id={reasoningOnly ? disclosureId : reasoningId}
      type="button"
      className={`${styles.toggle} ${styles.reasoningAction}`}
      aria-label={reasoningLabel}
      data-tour={reasoningOnly ? TOUR_ANCHORS.chatTrace : undefined}
      data-focus-return-id={reasoningOnly || canExpand ? disclosureId : undefined}
      onClick={() => openTrace(firstReasoning)}
    >
      <Icon category="outlined" type="notes" />
      {reasoningLabel}
    </button>
  );

  const detailStyle = canExpand && activityMode ? styles.details : "";

  return (
    <div
      className={styles.root}
      aria-label={t("rework.chatTrace.ariaLabel")}
      data-tour={showActivityTourAnchor && (canExpand || firstReasoning) ? TOUR_ANCHORS.chatTraceActivity : undefined}
    >
      {initialSkills.length > 0 && (
        <div className={styles.body}>
          {initialSkills.map((entry, index) => renderEntry(entry, activityMode ? undefined : index + 1))}
        </div>
      )}
      {showHeader && (
        <div className={activityMode ? styles.activityHeader : undefined}>
          {canExpand ? (
            <button
              id={disclosureId}
              type="button"
              className={`${styles.header} ${styles.toggle}`}
              onClick={toggle}
              aria-expanded={expanded}
              aria-controls={detailsId}
              aria-labelledby={activityMode ? labelId : undefined}
              data-tour={TOUR_ANCHORS.chatTrace}
              title={t(
                activityMode
                  ? expanded
                    ? "rework.chatTrace.hideTools"
                    : "rework.chatTrace.showTools"
                  : expanded
                    ? "rework.chatTrace.hide"
                    : "rework.chatTrace.show",
              )}
            >
              {headerContent}
            </button>
          ) : (
            <div className={styles.header}>{headerContent}</div>
          )}
        </div>
      )}
      {showHeader && activityMode && (
        <span id={labelId} className={styles.visuallyHidden} aria-live="polite" aria-atomic="true">
          {label}
        </span>
      )}
      {/* The drawer needs the preview's focus target even when reply text has replaced the status. */}
      {reasoningOnly && panelOpen && !reasoningAction && (
        <span
          ref={trackPreviewFocus}
          id={disclosureId}
          data-focus-return-id={disclosureId}
          tabIndex={-1}
          className={styles.visuallyHidden}
        >
          {t("chatbot.fullReasoning.activityTitle")}
        </span>
      )}
      {reasoningOnly && !latestReasoning && reasoningAction}
      {activityEntries.length > 0 && (
        <div id={detailsId} className={`${styles.body} ${detailStyle}`} hidden={!expanded}>
          {expanded && reasoningAction}
          {activityMode
            ? expanded && activityEntries.map((entry) => renderEntry(entry))
            : rows.map(({ entry, lane, index, reasoningText, restated }) =>
                lane === "reasoning" ? (
                  <ReasoningRow
                    key={traceEntryKey(entry)}
                    entry={entry}
                    text={reasoningText ?? ""}
                    restated={restated}
                    selected={traceEntryKey(entry) === selectedEntryKey}
                  />
                ) : (
                  renderEntry(entry, index)
                ),
              )}
          {expanded && preparationLabel && (
            <div className={styles.preparationRow} aria-hidden="true">
              {renderLiveTool(preparationLabel, 1)}
            </div>
          )}
        </div>
      )}
      {latestReasoning && (
        <ReasoningRow
          ref={trackPreviewFocus}
          standaloneId={reasoningOnly ? disclosureId : undefined}
          entry={latestReasoning.entry}
          text={latestReasoning.reasoningText ?? ""}
          restated={false}
          focusReturnId={disclosureId}
          selected={traceEntryKey(latestReasoning.entry) === selectedEntryKey}
          preview={!done && !pendingToolCallIds?.length && !replyTextVisible ? "live" : "static"}
        />
      )}
    </div>
  );
}
