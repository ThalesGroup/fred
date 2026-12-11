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

import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { ChatMessage } from "../../../../../slices/runtime/runtimeOpenApi";
import type { HitlAnswerSummary } from "@rework/utils/hitlAnswerSummary";
import type { TraceRow, TraceSummary } from "../../../../utils/traceUtils";
import {
  formatLatencyMs,
  groupTraceEntries,
  skillLoadOf,
  traceEntryKey,
  traceRows,
  traceSummary,
  toolCallId,
  statusForEntry,
  isCancelledByUser,
} from "../../../../utils/traceUtils";
import { useTraceDrawer } from "./traceDrawerContext";
import { documentReadTraceSteps } from "../../../../utils/toolDetailProjection";
import { useTraceExpansion } from "../../../../core/hooks/useTraceExpansion";
import { ReasoningRow } from "./ReasoningRow/ReasoningRow";
import { TraceEntryRow } from "./TraceEntryRow/TraceEntryRow";
import styles from "./ThoughtTrace.module.css";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

interface ThoughtTraceProps {
  messages: ChatMessage[];
  // False while the turn is still streaming; the trace auto-collapses once true.
  done?: boolean;
  /** Keep diagnostic replay expanded and highlight its selected call. */
  alwaysExpanded?: boolean;
  selectedEntryKey?: string;
  partialHistory?: boolean;
  /** call_ids of every tool call currently gated behind an unanswered HITL prompt, if any — see statusForEntry(). */
  pendingToolCallIds?: readonly string[] | null;
  searchMatchCall?: { callId: string; key: string };
  hitlAnswerSummariesByCallId?: Record<string, HitlAnswerSummary>;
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
  alwaysExpanded = false,
  selectedEntryKey,
  partialHistory = false,
  pendingToolCallIds,
  hitlAnswerSummariesByCallId,
  searchMatchCall,
}: ThoughtTraceProps) {
  const { t } = useTranslation();
  // Memoized: this fold runs on every streamed delta, and the page re-renders
  // for reasons of its own on top of that.
  const entries = useMemo(() => groupTraceEntries(messages), [messages]);
  const { readSteps: sharedReadSteps, folded } = useTraceDrawer();
  const readSteps = useMemo(
    () => sharedReadSteps ?? documentReadTraceSteps(entries, partialHistory),
    [sharedReadSteps, entries, partialHistory],
  );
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
  const { expanded: userExpanded, toggle } = useTraceExpansion(done, searchMatchCall?.key, folded);
  const expanded = alwaysExpanded || userExpanded;
  const hasFailures = entries.some((entry) => statusForEntry(entry) === "error" && !isCancelledByUser(entry));
  // Failed exchanges keep their calls/results visible, including successful
  // retries. Collapsing reasoning must not hide a failure after a later success.
  // Avoid flattening reasoning for ordinary collapsed traces.
  const rows = useMemo(
    () =>
      expanded || hasFailures
        ? traceRows(entries)
            .slice(initialSkillCount)
            .filter(({ entry }) => expanded || entry.kind === "combo" || statusForEntry(entry) === "error")
        : EMPTY_ROWS,
    [entries, expanded, hasFailures, initialSkillCount],
  );
  const hasActivities = entries.length > initialSkillCount;

  if (entries.length === 0) return null;

  return (
    <div className={styles.root} aria-label={t("rework.chatTrace.ariaLabel")}>
      {initialSkills.length > 0 && (
        <div className={styles.body}>
          {initialSkills.map(({ entry, index }) => (
            <TraceEntryRow
              key={traceEntryKey(entry)}
              entry={entry}
              entries={entries}
              index={index}
              selected={traceEntryKey(entry) === selectedEntryKey}
            />
          ))}
        </div>
      )}
      {hasActivities && !alwaysExpanded && (
        <Tooltip content={t(expanded ? "rework.chatTrace.hide" : "rework.chatTrace.show")} asChild>
          <button
            type="button"
            className={styles.toggle}
            onClick={toggle}
            aria-expanded={expanded}
            data-tour={TOUR_ANCHORS.chatTrace}
          >
            <span className={styles.chevron} aria-hidden="true">
              <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
            </span>
            <span className={`${styles.summary} ${summary.running ? styles.summaryStreaming : ""}`}>{label}</span>
          </button>
        </Tooltip>
      )}

      {/* One sequence, in the order the turn actually unfolded: reasoning and
          tool steps alternate rather than being stacked into two lanes. */}
      {rows.length > 0 && hasActivities && (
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
                entries={entries}
                readStep={readSteps.get(traceEntryKey(entry))}
                index={index}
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
