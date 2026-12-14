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

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import { documentReadTraceSteps } from "@rework/utils/toolDetailProjection";
import type { TraceRow, TraceSummary } from "../../../../utils/traceUtils";
import {
  formatLatencyMs,
  groupTraceEntries,
  skillLoadOf,
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
} from "../../../../utils/traceUtils";
import { useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import styles from "./ThoughtTrace.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

interface ThoughtTraceProps {
  messages: ChatMessage[];
  // False while the turn is still streaming; the trace auto-collapses once true.
  done?: boolean;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  hitlAnswerSummariesByCallId?: Record<string, HitlAnswerSummary>;
  searchMatchCall?: { callId: string; key: string };
  selectedEntryKey?: string;
  alwaysExpanded?: boolean;
  partialHistory?: boolean;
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
  const rows = useMemo(
    () => (expanded ? traceRows(entries).slice(initialSkillCount) : EMPTY_ROWS),
    [entries, expanded, initialSkillCount],
  );
  const readSteps = useMemo(
    () => (expanded ? documentReadTraceSteps(entries, partialHistory) : undefined),
    [entries, expanded, partialHistory],
  );
  const hasActivities = entries.length > initialSkillCount;

  if (entries.length === 0) return null;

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

      {/* One sequence, in the order the turn actually unfolded: reasoning and
          tool steps alternate rather than being stacked into two lanes. */}
      {expanded && hasActivities && (
        <div className={styles.body}>
          {rows.map(({ entry, lane, index, reasoningText, restated }) =>
            lane === "reasoning" ? (
              <ReasoningRow
                key={traceEntryKey(entry)}
                entry={entry}
                text={reasoningText ?? ""}
                restated={restated}
                selected={traceEntryKey(entry) === selectedEntryKey}
              />
            ) : (
              <TraceEntryRow
                key={traceEntryKey(entry)}
                entry={entry}
                index={index}
                documentReadStep={readSteps?.get(entry)}
                selected={traceEntryKey(entry) === selectedEntryKey}
                pendingToolCallIds={pendingToolCallIds}
                searchMatch={entry.kind === "combo" && toolCallId(entry.call) === searchMatchCall?.callId}
                hitlAnswerSummary={
                  entry.kind === "combo" ? hitlAnswerSummariesByCallId?.[toolCallId(entry.call)] : undefined
                }
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
