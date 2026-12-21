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
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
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
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
  toolStatusKey,
} from "../../../../utils/traceUtils";
import { useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import { ToolActivityLabel } from "./ToolActivityLabel";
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
  replyTextVisible?: boolean;
  preparingContent?: ContentPreparation;
  showCollapsedReasoningPreview?: boolean;
  showInitialSkillPins?: boolean;
  showActivityTourAnchor?: boolean;
  getDocumentReadSteps?: () => ReadonlyMap<string, DocumentReadTraceStep>;
}

function formatTraceMetrics(summary: TraceSummary, t: TFunction): string {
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

function formatActivityMetrics(summary: TraceSummary, t: TFunction): string {
  const count = summary.toolCount > 0 ? t("rework.chatTrace.summaryTools", { count: summary.toolCount }) : "";
  const duration = summary.reasoningMs ?? (summary.toolMs > 0 ? summary.toolMs : null);
  return [count, duration === null ? "" : `(${formatLatencyMs(duration)})`].filter(Boolean).join(" ");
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
  replyTextVisible = false,
  preparingContent,
  showCollapsedReasoningPreview = true,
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
  const summary = useMemo(() => traceSummary(entries, pendingToolCallIds), [entries, pendingToolCallIds]);
  const activeTurn = turnOpen ?? (!done || summary.awaitingConfirmation);
  const toolRuns = useMemo(
    () => (activityMode && activeTurn ? toolActivityRuns(messages, pendingToolCallIds) : undefined),
    [messages, pendingToolCallIds, activityMode, activeTurn],
  );
  const hasRunningCalls = Boolean(toolRuns?.runningCallStarts.size);
  const running = activityMode ? !done || hasRunningCalls : summary.running;
  const showLiveActivity = activityMode && activeTurn && running && !summary.awaitingConfirmation;
  const preparing = showLiveActivity && !hasRunningCalls && !pendingToolCallIds?.length ? preparingContent : undefined;
  const liveRun = showLiveActivity && !preparing ? toolRuns?.header : undefined;
  const animateActivity =
    showLiveActivity && !pendingToolCallIds?.length && (hasRunningCalls || (!done && !replyTextVisible));
  const metrics = formatTraceMetrics(summary, t);
  const locale = i18n?.resolvedLanguage ?? i18n?.language ?? "en";
  const label = useMemo(() => {
    if (summary.awaitingConfirmation) return t("rework.chatTrace.toolStatus.awaitingConfirmation");
    if (preparing) {
      if (preparing.format === "diagram") return t("rework.chatTrace.preparingDiagram");
      return preparing.format
        ? t("rework.chatTrace.preparingFormat", { format: preparing.format })
        : t("rework.chatTrace.preparingContent");
    }
    if (liveRun) return entryLabel({ kind: "combo", call: liveRun.call }, (key) => t(key));
    if (running && !replyTextVisible) return t("rework.chatTrace.thinking");
    if (activityMode) return activitySummaryLabel(entries.slice(initialSkillCount), t, locale);
    return metrics || t("rework.chatTrace.details");
  }, [
    summary.awaitingConfirmation,
    preparing,
    liveRun,
    running,
    replyTextVisible,
    activityMode,
    entries,
    initialSkillCount,
    locale,
    metrics,
    t,
  ]);
  const traceId = useId();
  const labelId = `${traceId}-label`;
  const metricsId = `${traceId}-metrics`;
  const detailsId = `${traceId}-details`;
  const disclosureId = `${traceId}-disclosure`;
  const reasoningId = `${traceId}-reasoning`;
  const { expanded: userExpanded, toggle } = useTraceExpansion(searchMatchCall?.key);
  const expanded = alwaysExpanded || userExpanded;
  const activityMetrics = activityMode && (!running || expanded) ? formatActivityMetrics(summary, t) : "";
  const timingLabel =
    summary.reasoningMs !== null
      ? t("rework.chatTrace.summaryReasoning", { duration: formatLatencyMs(summary.reasoningMs) })
      : summary.toolMs > 0
        ? t("rework.chatTrace.executionTime", { duration: formatLatencyMs(summary.toolMs) })
        : undefined;
  const reasoningInPanel =
    reasoningScope &&
    (!reasoningScope.entryKey || entries.some((entry) => traceEntryKey(entry) === reasoningScope.entryKey));
  const showLiveReasoning =
    activityMode &&
    !reasoningInPanel &&
    !expanded &&
    showCollapsedReasoningPreview &&
    (running || summary.awaitingConfirmation);
  const latestReasoning = useMemo(
    () => (showLiveReasoning ? latestReasoningPreview(entries, initialSkillCount) : undefined),
    [entries, initialSkillCount, showLiveReasoning],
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
  const showHeader = entries.length > initialSkillCount || (activityMode && running && !replyTextVisible);
  const canExpand = activityEntries.length > 0 && !alwaysExpanded;
  const rememberFocus = useTraceRowFocusReturn(disclosureId, reasoningId);
  const trackPreviewFocus = useCallback(
    (row: HTMLButtonElement | null) => {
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

  const liveRunId = liveRun ? toolCallId(liveRun.firstCall) : undefined;
  const summaryText =
    liveRun || preparing ? (
      <span key={liveRunId ?? label} className={styles.liveTool} data-tool-run-id={liveRunId}>
        <span className={styles.toolIcon}>
          {liveRun ? <ToolTraceIcon entry={{ kind: "combo", call: liveRun.call }} /> : <ToolActionIcon type="edit" />}
        </span>
        {animateActivity ? (
          <ToolActivityLabel
            label={label}
            className={styles.summary}
            runStartedAt={liveRun?.firstCall.timestamp}
            depth={0}
          />
        ) : (
          <span className={styles.summary} aria-hidden="true">
            {label}
          </span>
        )}
      </span>
    ) : animateActivity ? (
      <ToolActivityLabel key={label} label={label} className={styles.summary} depth={0} />
    ) : (
      <span
        className={`${styles.summary} ${!activityMode && summary.running ? styles.summaryStreaming : ""}`}
        aria-hidden={activityMode || undefined}
      >
        {label}
      </span>
    );
  const headerContent = (
    <>
      {(canExpand || (activityMode && !alwaysExpanded)) && (
        <span className={styles.chevron} aria-hidden="true">
          {canExpand && <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />}
        </span>
      )}
      {summaryText}
      {activityMetrics && (
        <span id={metricsId} className={styles.activityMetrics} title={timingLabel}>
          {activityMetrics}
        </span>
      )}
    </>
  );
  const reasoningLabel = t("rework.chatTrace.openActivityReasoning");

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
        <div className={`${styles.headerLine}${activityMode ? ` ${styles.activityHeader}` : ""}`}>
          {canExpand ? (
            <button
              id={disclosureId}
              type="button"
              className={`${styles.header} ${styles.toggle}`}
              onClick={toggle}
              aria-expanded={expanded}
              aria-controls={detailsId}
              aria-labelledby={activityMode ? labelId : undefined}
              aria-describedby={activityMetrics ? metricsId : undefined}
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
          {firstReasoning && (
            <Tooltip text={reasoningLabel}>
              <IconButton
                id={reasoningId}
                variant="icon"
                size="2xs"
                icon={{ category: "outlined", type: "neurology" }}
                aria-label={reasoningLabel}
                data-tour={!canExpand ? TOUR_ANCHORS.chatTrace : undefined}
                onClick={() => openTrace(firstReasoning)}
              />
            </Tooltip>
          )}
        </div>
      )}
      {showHeader && activityMode && (
        <span id={labelId} className={styles.visuallyHidden} aria-live="polite" aria-atomic="true">
          {label}
        </span>
      )}
      {latestReasoning && (
        <ReasoningRow
          ref={trackPreviewFocus}
          entry={latestReasoning.entry}
          text={latestReasoning.reasoningText ?? ""}
          restated={false}
          focusReturnId={reasoningId}
          selected={traceEntryKey(latestReasoning.entry) === selectedEntryKey}
          showMarker={false}
        />
      )}
      {activityEntries.length > 0 && (
        <div id={detailsId} className={styles.body} hidden={!expanded}>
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
        </div>
      )}
    </div>
  );
}
