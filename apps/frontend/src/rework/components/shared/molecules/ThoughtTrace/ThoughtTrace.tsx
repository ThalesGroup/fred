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

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import type { TraceEntry, TraceRow, TraceSummary } from "../../../../utils/traceUtils";
import {
  formatLatencyMs,
  groupTraceEntries,
  reasoningPreviewForEntry,
  skillLoadOf,
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
} from "../../../../utils/traceUtils";
import { useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import type { ToolStatusPresentation } from "./TraceEntryRow/TraceEntryRow";
import { ToolCallGroupRow } from "./ToolCallGroupRow";
import { groupToolCallRows } from "./toolCallGroups";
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
}

/**
 * Header text: "Reasoning 16.4s · 4 tools".
 *
 * Built from {@link traceSummary} rather than the old `thoughtSummaryLabel`,
 * which announced "Thought for 856ms" — the sum of *tool* latencies — directly
 * above a reasoning row reading 16.4s (#2172).
 */
function useSummaryLabel(summary: TraceSummary): string {
  const { t } = useTranslation();

  if (summary.awaitingConfirmation) return t("rework.chatTrace.awaitingConfirmation");
  if (summary.running) return t("rework.chatTrace.thinking");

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
}: ThoughtTraceProps) {
  const { t } = useTranslation();
  // Memoized: this fold runs on every streamed delta, and the page re-renders
  // for reasons of its own on top of that.
  const entries = useMemo(() => groupTraceEntries(messages), [messages]);
  const initialSkillCount = useMemo(() => {
    const nextActivity = entries.findIndex((entry) => {
      const load = entry.kind === "solo" ? skillLoadOf(entry.message) : null;
      return !load || load.origin !== "user" || load.child;
    });
    return nextActivity < 0 ? entries.length : nextActivity;
  }, [entries]);
  const initialSkills = useMemo(() => traceRows(entries.slice(0, initialSkillCount)), [entries, initialSkillCount]);
  const summary = useMemo(() => traceSummary(entries, pendingToolCallIds), [entries, pendingToolCallIds]);
  const label = useSummaryLabel(summary);
  const { expanded: userExpanded, toggle } = useTraceExpansion(done, searchMatchCall?.key);
  const expanded = alwaysExpanded || userExpanded;
  // Only when open. `toThreadMessages` rebuilds every exchange's traceMessages
  // array on each streamed frame, so this memo is invalidated for the WHOLE
  // conversation on every token — and traceRows flattens markdown. Behind the
  // toggle, a long history's collapsed traces cost nothing per token.
  const rows = useMemo<GroupedTraceRow[]>(() => {
    if (!expanded) return EMPTY_ROWS;
    const timeline = traceRows(entries).slice(initialSkillCount);
    return groupToolAttempts ? groupToolCallRows(timeline, messages, initialSkillCount) : timeline;
  }, [entries, expanded, groupToolAttempts, initialSkillCount, messages]);
  const readSteps = useMemo(
    () => (expanded ? documentReadTraceSteps(entries, partialHistory) : undefined),
    [entries, expanded, partialHistory],
  );
  const hasActivities = entries.length > initialSkillCount;
  const bodyRef = useRef<HTMLDivElement>(null);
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
  // A tool change can move a focused row out of its group.
  useLayoutEffect(() => {
    const focus = detachedFocus.current;
    detachedFocus.current = undefined;
    const body = bodyRef.current;
    if (!focus || !body || body.ownerDocument.activeElement !== body.ownerDocument.body) return;
    const controls = [...body.querySelectorAll<HTMLElement>("[data-trace-entry-key]")];
    const control =
      (focus.previewFor ? controls.find((row) => row.dataset.tracePreviewFor === focus.previewFor) : undefined) ??
      controls.find((row) => row.dataset.traceEntryKey === focus.key);
    control?.focus({ preventScroll: true });
  }, [rows]);

  if (entries.length === 0) return null;

  const renderEntry = (entry: TraceEntry, index: number | null, toolStatus?: ToolStatusPresentation) => {
    const callId = entry.kind === "combo" ? toolCallId(entry.call) : undefined;
    return (
      <TraceEntryRow
        key={traceEntryKey(entry)}
        entry={entry}
        index={index}
        documentReadStep={readSteps?.get(entry)}
        selected={traceEntryKey(entry) === selectedEntryKey}
        pendingToolCallIds={pendingToolCallIds}
        searchMatch={callId !== undefined && callId === searchMatchCall?.callId}
        hitlAnswerSummary={callId === undefined ? undefined : hitlAnswerSummariesByCallId?.[callId]}
        toolStatus={toolStatus}
        onRowDetached={groupToolAttempts ? rememberFocus : undefined}
      />
    );
  };

  const renderReasoning = ({ entry, reasoningText, restated, previewFor }: GroupedTraceRow) => (
    <ReasoningRow
      key={traceEntryKey(entry)}
      ref={groupToolAttempts ? trackFocus : undefined}
      entry={entry}
      text={previewFor && (restated || !reasoningText) ? reasoningPreviewForEntry(entry) : (reasoningText ?? "")}
      restated={restated && !previewFor}
      previewFor={previewFor}
      selected={traceEntryKey(entry) === selectedEntryKey}
    />
  );

  const summaryText = (
    <span className={`${styles.summary} ${summary.running ? styles.summaryStreaming : ""}`}>{label}</span>
  );

  return (
    <div
      className={styles.root}
      aria-label={t("rework.chatTrace.ariaLabel")}
      data-tour={hasActivities && !alwaysExpanded ? TOUR_ANCHORS.chatTraceActivity : undefined}
    >
      {initialSkills.length > 0 && (
        <div className={styles.body}>
          {initialSkills.map(({ entry, index }) => (
            <TraceEntryRow
              key={traceEntryKey(entry)}
              entry={entry}
              index={index}
              selected={traceEntryKey(entry) === selectedEntryKey}
            />
          ))}
        </div>
      )}
      {hasActivities &&
        (alwaysExpanded ? (
          <div className={styles.header}>{summaryText}</div>
        ) : (
          <button
            type="button"
            className={`${styles.header} ${styles.toggle}`}
            onClick={toggle}
            aria-expanded={expanded}
            data-tour={TOUR_ANCHORS.chatTrace}
            title={t(expanded ? "rework.chatTrace.hide" : "rework.chatTrace.show")}
          >
            <span className={styles.chevron} aria-hidden="true">
              <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
            </span>
            {summaryText}
          </button>
        ))}

      {/* Groups stay at their first call's position as the trace streams. */}
      {expanded && hasActivities && (
        <div className={styles.body} ref={bodyRef}>
          {rows.map((row) => {
            const { entry, lane, index, toolGroup } = row;
            if (lane === "reasoning") return renderReasoning(row);
            if (!toolGroup) return renderEntry(entry, index);
            return (
              <ToolCallGroupRow
                key={traceEntryKey(entry)}
                group={toolGroup}
                index={index}
                turnOpen={!done || summary.awaitingConfirmation}
                pendingToolCallIds={pendingToolCallIds}
                searchMatchCall={searchMatchCall}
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
