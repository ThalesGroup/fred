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

import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import { documentReadTraceSteps, type DocumentReadTraceStep } from "@rework/utils/toolDetailProjection";
import type { TraceEntry, TraceRow, TraceSummary } from "../../../../utils/traceUtils";
import {
  entryLabel,
  formatLatencyMs,
  groupTraceEntries,
  latestReasoningPreview,
  reasoningPreviewForEntry,
  skillLoadOf,
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
} from "../../../../utils/traceUtils";
import { resolveTraceExpansion, useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import type { TraceExpansionChoice } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import type { ToolStatusPresentation } from "./TraceEntryRow/TraceEntryRow";
import { ToolActivityLabel } from "./ToolActivityLabel";
import type { ToolActivityTiming } from "./ToolActivityLabel";
import { ToolCallGroupRow } from "./ToolCallGroupRow";
import { groupToolCallRows, latestToolRunCall } from "./toolCallGroups";
import type { GroupedTraceRow } from "./toolCallGroups";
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
  groupToolAttempts?: boolean;
  turnOpen?: boolean;
  showCollapsedReasoningPreview?: boolean;
  showInitialSkillPins?: boolean;
  getDocumentReadSteps?: () => ReadonlyMap<string, DocumentReadTraceStep>;
}

function useSummaryLabel(summary: TraceSummary, running: boolean, activeTool?: ChatMessage): string {
  const { t } = useTranslation();

  if (summary.awaitingConfirmation) return t("rework.chatTrace.toolStatus.awaitingConfirmation");
  if (activeTool) return entryLabel({ kind: "combo", call: activeTool }, (key) => t(key));
  if (running) return t("rework.chatTrace.thinking");

  const parts: string[] = [];
  if (summary.reasoningMs !== null) {
    parts.push(t("rework.chatTrace.summaryReasoning", { duration: formatLatencyMs(summary.reasoningMs) }));
  }
  if (summary.toolCount > 0) {
    parts.push(t("rework.chatTrace.summaryTools", { count: summary.toolCount }));
    if (summary.reasoningMs === null && summary.toolMs > 0) parts.push(formatLatencyMs(summary.toolMs));
  }

  return parts.length > 0 ? parts.join(" · ") : t("rework.chatTrace.details");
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
  groupToolAttempts = false,
  turnOpen,
  showCollapsedReasoningPreview = true,
  showInitialSkillPins = true,
  getDocumentReadSteps,
}: ThoughtTraceProps) {
  const { t } = useTranslation();
  // Memoized: this fold runs on every streamed delta, and the page re-renders
  // for reasons of its own on top of that.
  const entries = useMemo(() => groupTraceEntries(messages), [messages]);
  const initialSkillCount = useMemo(() => {
    if (!showInitialSkillPins) return 0;
    const nextActivity = entries.findIndex((entry) => {
      const load = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
      return !load || load.origin !== "user" || load.child;
    });
    return nextActivity < 0 ? entries.length : nextActivity;
  }, [entries, showInitialSkillPins]);
  const initialSkills = useMemo(() => traceRows(entries.slice(0, initialSkillCount)), [entries, initialSkillCount]);
  const summary = useMemo(() => traceSummary(entries, pendingToolCallIds), [entries, pendingToolCallIds]);
  const running = groupToolAttempts ? !done : summary.running;
  const showLiveActivity = groupToolAttempts && running && !summary.awaitingConfirmation;
  const activeTool = useMemo(
    () => (showLiveActivity ? latestToolRunCall(messages) : undefined),
    [messages, showLiveActivity],
  );
  // The header can become a disclosure button when the first reasoning arrives.
  const [thinkingStartedAt] = useState(() => new Date(Date.now()).toISOString());
  const label = useSummaryLabel(summary, running, activeTool);
  const traceId = useId();
  const labelId = `${traceId}-label`;
  const disclosureId = `${traceId}-disclosure`;
  const detailsId = `${traceId}-details`;
  const previewKey = `${traceId}-preview`;
  const { expanded: userExpanded, toggle } = useTraceExpansion(searchMatchCall?.key);
  const expanded = alwaysExpanded || userExpanded;
  const showLiveReasoning =
    groupToolAttempts && (running || summary.awaitingConfirmation) && (expanded || showCollapsedReasoningPreview);
  const latestReasoning = useMemo(
    () => (showLiveReasoning ? latestReasoningPreview(entries, initialSkillCount) : undefined),
    [entries, initialSkillCount, showLiveReasoning],
  );
  const [groupChoices, setGroupChoices] = useState(() => new Map<string, TraceExpansionChoice>());
  // The trace can close when a search match changes.
  if (!expanded && groupChoices.size > 0) setGroupChoices(new Map());
  // Only when open. `toThreadMessages` rebuilds every exchange's traceMessages
  // array on each streamed frame, so this memo is invalidated for the WHOLE
  // conversation on every token — and traceRows flattens markdown. Behind the
  // toggle, a long history's collapsed traces cost nothing per token.
  const rows = useMemo<GroupedTraceRow[]>(() => {
    if (!expanded) return EMPTY_ROWS;
    const timeline = traceRows(entries).slice(initialSkillCount);
    return groupToolAttempts ? groupToolCallRows(timeline, messages) : timeline;
  }, [entries, expanded, groupToolAttempts, initialSkillCount, messages]);
  const groupDisclosures = useMemo(() => {
    const disclosures = new Map<string, TraceExpansionChoice>();
    for (const { entry, toolGroup } of rows) {
      if (!toolGroup) continue;
      const key = traceEntryKey(entry);
      const revealKey =
        searchMatchCall && toolGroup.attempts.some(({ entry }) => toolCallId(entry.call) === searchMatchCall.callId)
          ? searchMatchCall.key
          : undefined;
      disclosures.set(key, { expanded: resolveTraceExpansion(groupChoices.get(key), revealKey), revealKey });
    }
    return disclosures;
  }, [groupChoices, rows, searchMatchCall]);
  const readSteps = useMemo(
    () => (expanded ? (getDocumentReadSteps?.() ?? documentReadTraceSteps(entries, partialHistory)) : undefined),
    [entries, expanded, partialHistory, getDocumentReadSteps],
  );
  const hasActivities = entries.length > initialSkillCount;
  const showHeader = hasActivities || (groupToolAttempts && running);
  const canExpand = hasActivities && !alwaysExpanded;
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const detachedFocus = useRef<{ key: string; previewFor?: string } | undefined>(undefined);
  const rememberFocus = useCallback((row: HTMLElement) => {
    const key = row.dataset.traceEntryKey;
    if (key && row === row.ownerDocument.activeElement) {
      detachedFocus.current = { key, previewFor: row.dataset.tracePreviewFor };
    }
  }, []);
  const trackFocus = useCallback(
    (row: HTMLElement | null) => {
      if (row) return () => rememberFocus(row);
    },
    [rememberFocus],
  );
  // Opening a group or changing tools can move a focused row.
  useLayoutEffect(() => {
    const focus = detachedFocus.current;
    detachedFocus.current = undefined;
    const root = rootRef.current;
    if (!focus || !root || root.ownerDocument.activeElement !== root.ownerDocument.body) return;
    const controls = [...root.querySelectorAll<HTMLElement>("[data-trace-entry-key]")];
    const control =
      (focus.previewFor ? controls.find((row) => row.dataset.tracePreviewFor === focus.previewFor) : undefined) ??
      controls.find((row) => row.dataset.traceEntryKey === focus.key);
    (control ?? headerRef.current)?.focus({ preventScroll: true });
  }, [groupDisclosures, rows, latestReasoning]);

  if (entries.length === 0 && !showHeader) return null;

  const renderEntry = (
    entry: TraceEntry,
    index: number | null | undefined,
    toolStatus?: ToolStatusPresentation,
    toolActivity?: ToolActivityTiming,
  ) => {
    const callId = entry.kind === "combo" ? toolCallId(entry.call) : undefined;
    return (
      <TraceEntryRow
        key={traceEntryKey(entry)}
        entry={entry}
        index={index}
        documentReadStep={callId ? readSteps?.get(callId) : undefined}
        selected={traceEntryKey(entry) === selectedEntryKey}
        pendingToolCallIds={pendingToolCallIds}
        searchMatch={callId !== undefined && callId === searchMatchCall?.callId}
        hitlAnswerSummary={callId === undefined ? undefined : hitlAnswerSummariesByCallId?.[callId]}
        toolStatus={toolStatus}
        toolActivity={toolActivity}
        onRowDetached={groupToolAttempts ? rememberFocus : undefined}
      />
    );
  };

  const renderReasoning = ({
    entry,
    reasoningText,
    restated,
    previewFor,
  }: Pick<GroupedTraceRow, "entry" | "reasoningText" | "restated" | "previewFor">) => {
    const liveReasoning = entry === latestReasoning?.entry ? latestReasoning : undefined;
    const text = liveReasoning
      ? liveReasoning.reasoningText
      : previewFor && (restated || !reasoningText)
        ? reasoningPreviewForEntry(entry)
        : reasoningText;
    return (
      <ReasoningRow
        key={previewFor === previewKey ? previewKey : traceEntryKey(entry)}
        ref={groupToolAttempts ? trackFocus : undefined}
        entry={entry}
        text={text ?? ""}
        restated={restated && !previewFor && !liveReasoning}
        previewFor={previewFor}
        focusReturnId={groupToolAttempts && canExpand ? disclosureId : undefined}
        selected={traceEntryKey(entry) === selectedEntryKey}
        showMarker={!groupToolAttempts}
      />
    );
  };

  const summaryText = showLiveActivity ? (
    <ToolActivityLabel
      key={activeTool ? `tool:${toolCallId(activeTool)}` : "thinking"}
      label={label}
      className={styles.summary}
      runStartedAt={activeTool?.timestamp ?? thinkingStartedAt}
      depth={0}
    />
  ) : (
    <span
      className={`${styles.summary} ${!groupToolAttempts && summary.running ? styles.summaryStreaming : ""}`}
      aria-hidden={groupToolAttempts || undefined}
    >
      {label}
    </span>
  );
  const headerContent = (
    <>
      {(canExpand || (groupToolAttempts && !alwaysExpanded)) && (
        <span className={styles.chevron} aria-hidden="true">
          {canExpand && <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />}
        </span>
      )}
      {summaryText}
    </>
  );

  return (
    <div
      ref={rootRef}
      className={styles.root}
      aria-label={t("rework.chatTrace.ariaLabel")}
      data-tour={canExpand ? TOUR_ANCHORS.chatTraceActivity : undefined}
    >
      {initialSkills.length > 0 && (
        <div className={styles.body}>
          {initialSkills.map(({ entry, index }) => (
            <TraceEntryRow
              key={traceEntryKey(entry)}
              entry={entry}
              index={groupToolAttempts ? undefined : index}
              selected={traceEntryKey(entry) === selectedEntryKey}
            />
          ))}
        </div>
      )}
      {showHeader &&
        (canExpand ? (
          <button
            ref={headerRef}
            id={disclosureId}
            type="button"
            className={`${styles.header} ${styles.toggle}`}
            onClick={toggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-labelledby={groupToolAttempts ? labelId : undefined}
            data-tour={TOUR_ANCHORS.chatTrace}
            title={t(expanded ? "rework.chatTrace.hide" : "rework.chatTrace.show")}
          >
            {headerContent}
          </button>
        ) : (
          <div className={styles.header}>{headerContent}</div>
        ))}
      {showHeader && groupToolAttempts && (
        <span id={labelId} className={styles.visuallyHidden} aria-live="polite" aria-atomic="true">
          {label}
        </span>
      )}
      {!expanded && latestReasoning && (
        <div className={styles.livePreview}>
          {renderReasoning({ ...latestReasoning, restated: false, previewFor: previewKey })}
        </div>
      )}

      {/* Groups stay at their first call's position as the trace streams. */}
      {hasActivities && (
        <div id={detailsId} className={styles.body} hidden={!expanded}>
          {rows.map((row) => {
            const { entry, lane, index, toolGroup, previewFor } = row;
            if (lane === "reasoning") {
              // An open group already renders this reasoning among its attempts.
              return previewFor && groupDisclosures.get(previewFor)?.expanded ? null : renderReasoning(row);
            }
            if (!toolGroup) return renderEntry(entry, groupToolAttempts ? undefined : index);
            const key = traceEntryKey(entry);
            const { expanded, revealKey } = groupDisclosures.get(key)!;
            return (
              <ToolCallGroupRow
                key={key}
                group={toolGroup}
                turnOpen={turnOpen ?? (!done || summary.awaitingConfirmation)}
                acceptsMoreAttempts={!done || summary.awaitingConfirmation}
                animateTools={showLiveActivity}
                pendingToolCallIds={pendingToolCallIds}
                expanded={expanded}
                onToggle={() =>
                  setGroupChoices((choices) => new Map(choices).set(key, { expanded: !expanded, revealKey }))
                }
                toggleRef={trackFocus}
                renderReasoning={renderReasoning}
                renderAttempt={renderEntry}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
