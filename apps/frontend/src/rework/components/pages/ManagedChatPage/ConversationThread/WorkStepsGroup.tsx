// Copyright Thales 2026. Licensed under the Apache License, Version 2.0.

import { Fragment, useId, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useTraceExpansion } from "@hooks/useTraceExpansion";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import type { ThreadMessage } from "@rework/types/thread";
import { isTraceTurnOpen } from "@rework/utils/activitySections";
import { isCompletedAssistantProgress } from "@rework/utils/assistantProgress";
import { groupTraceEntries, isReasoningEntry } from "@rework/utils/traceUtils";
import Icon from "@shared/atoms/Icon/Icon";
import type { AssistantWorkDisclosure } from "@shared/organisms/AssistantTurn/AssistantTurn";
import styles from "./WorkStepsGroup.module.css";

export function groupWorkSteps(messages: ThreadMessage[]): { id: string; rows: ThreadMessage[] }[] {
  const groups: { id: string; rows: ThreadMessage[] }[] = [];
  for (const message of messages) {
    const id = message.workGroupId ?? message.id;
    const last = groups[groups.length - 1];
    if (last?.id === id) last.rows.push(message);
    else groups.push({ id, rows: [message] });
  }
  return groups;
}

interface WorkStepsGroupProps {
  rows: ThreadMessage[];
  pendingToolCallIds?: readonly string[] | null;
  searchMatch?: { rank: number; key: string };
  renderMessage: (row: ThreadMessage, work?: AssistantWorkDisclosure) => ReactNode;
}

export function WorkStepsGroup({ rows, pendingToolCallIds, searchMatch, renderMessage }: WorkStepsGroupProps) {
  const { t } = useTranslation();
  const id = useId();
  const toggleId = `${id}-toggle`;
  const contentId = (row: ThreadMessage) => `${id}-${row.id}`;
  const { completionRank, workRows } = useMemo(() => {
    const assistants = rows.filter((row) => row.role === "assistant");
    const rank = assistants.find((row) => row.completedReplyRank != null)?.completedReplyRank ?? null;
    const anchored = new Set(rows.flatMap((row) => (row.activityAnchor ? [row.activityAnchor.assistantId] : [])));
    const terminal =
      rank != null &&
      !assistants.some(
        (row) =>
          isTraceTurnOpen(row.traceMessages, row.isStreaming, pendingToolCallIds) ||
          row.traceMessages.some((message) => message.channel === "error"),
      );
    const workRows = assistants.filter((row) => {
      if (anchored.has(row.id) || (row.isIntermediateReply && (row.text || row.sources.length || row.uiParts.length)))
        return true;
      if (!terminal) return row.traceMessages.length > 0;
      // Progress shares the thought channel, but remains part of the visible work history.
      return groupTraceEntries(row.traceMessages).some(
        (entry) => !isReasoningEntry(entry) || isCompletedAssistantProgress(entry.message),
      );
    });
    return { completionRank: terminal ? rank : null, workRows };
  }, [rows, pendingToolCallIds]);
  const workIds = useMemo(() => new Set(workRows.map((row) => row.id)), [workRows]);
  const revealKey =
    searchMatch &&
    rows.some(
      (row) =>
        (row.activityAnchor &&
          workIds.has(row.activityAnchor.assistantId) &&
          row.historyRanks?.includes(searchMatch.rank)) ||
        (workIds.has(row.id) &&
          ((row.isIntermediateReply && row.historyRanks?.includes(searchMatch.rank)) ||
            row.traceMessages.some(
              (message) => message.rank === searchMatch.rank && isCompletedAssistantProgress(message),
            ) ||
            Object.values(row.hitlAnswerSummariesByCallId ?? {}).some(
              (answer) => answer.historyRank === searchMatch.rank,
            ))),
    )
      ? searchMatch.key
      : undefined;
  const { expanded, revealedBySearch, toggle } = useTraceExpansion(revealKey, completionRank);
  const [startedLive] = useState(completionRank == null);
  // Search measures its target after both the old and new work groups have settled.
  const [previousRevealKey, setPreviousRevealKey] = useState(revealKey);
  const navigating = revealedBySearch || previousRevealKey !== revealKey;
  useLayoutEffect(() => {
    if (previousRevealKey !== revealKey) setPreviousRevealKey(revealKey);
  }, [previousRevealKey, revealKey]);
  const finalReply =
    completionRank == null || workRows.length === 0
      ? undefined
      : rows.find((row) => row.role === "assistant" && row.historyRanks?.includes(completionRank));
  return (
    <>
      {rows.map((row) => (
        <Fragment key={row.id}>
          {finalReply?.id === row.id && (
            <div
              className={styles.header}
              data-started-live={startedLive || undefined}
              data-expanded={(expanded && workIds.has(row.id)) || undefined}
              data-navigating={navigating || undefined}
              data-tour={TOUR_ANCHORS.chatTraceActivity}
            >
              <button
                id={toggleId}
                type="button"
                className={styles.toggle}
                aria-expanded={expanded}
                aria-controls={workRows.map(contentId).join(" ")}
                onClick={toggle}
                data-tour={TOUR_ANCHORS.chatWorkSteps}
              >
                <span className={styles.chevron} aria-hidden="true">
                  <Icon type={expanded ? "expand_less" : "expand_more"} />
                </span>
                {t("rework.chatTrace.workSteps")}
              </button>
            </div>
          )}
          {renderMessage(
            row,
            row.role === "assistant"
              ? {
                  hasWork: workIds.has(row.id),
                  foldable: finalReply !== undefined && workIds.has(row.id),
                  collapsed: finalReply !== undefined && workIds.has(row.id) && !expanded,
                  navigating,
                  toggleId,
                  contentId: contentId(row),
                }
              : undefined,
          )}
        </Fragment>
      ))}
    </>
  );
}
