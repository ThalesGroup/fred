// Copyright Thales 2026. Licensed under the Apache License, Version 2.0.

import { Fragment, useId, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useTraceExpansion } from "@hooks/useTraceExpansion";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import type { ThreadMessage } from "@rework/types/thread";
import { isTraceTurnOpen } from "@rework/utils/activitySections";
import { isCompletedAssistantProgress } from "@rework/utils/assistantProgress";
import { groupTraceEntries, isReasoningEntry, isToolCall } from "@rework/utils/traceUtils";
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
  const { completionRank, segments, previewReply, exchangeOpen } = useMemo(() => {
    // Completion belongs to the exchange, but each user message starts its own disclosure.
    const segments: ThreadMessage[][] = [];
    for (const row of rows) {
      const current = segments[segments.length - 1];
      if (!current || row.role === "user") segments.push([row]);
      else current.push(row);
    }
    const assistants = rows.filter((row) => row.role === "assistant");
    const rank = assistants.find((row) => row.completedReplyRank != null)?.completedReplyRank ?? null;
    const reply = rank == null ? undefined : assistants.find((row) => row.historyRanks?.includes(rank));
    // A pending prompt belongs to the whole exchange, even when it has no tool ID.
    const streaming = assistants.some((row) => row.isStreaming);
    const exchangeOpen = pendingToolCallIds != null || streaming;
    const terminal =
      reply &&
      !exchangeOpen &&
      !assistants.some((row) => row.traceMessages.some((message) => message.channel === "error"));
    // A tool may belong to an earlier activity or precede a queued clarification.
    let previewReply = terminal && !assistants.some((row) => row.traceMessages.some(isToolCall)) ? reply : undefined;
    // A prompt without a matching tool has no call row to carry its paused preview.
    if (
      pendingToolCallIds != null &&
      !streaming &&
      !assistants.some((row) => isTraceTurnOpen(row.traceMessages, false, pendingToolCallIds))
    ) {
      previewReply = assistants[assistants.length - 1];
    }
    return { completionRank: terminal ? rank : null, segments, previewReply, exchangeOpen };
  }, [rows, pendingToolCallIds]);

  return segments.map((segment) => (
    <WorkSegment
      key={segment[0].id}
      rows={segment}
      completionRank={completionRank}
      exchangeOpen={exchangeOpen}
      previewReply={previewReply}
      searchMatch={searchMatch}
      renderMessage={renderMessage}
    />
  ));
}

function WorkSegment({
  rows,
  completionRank,
  exchangeOpen,
  previewReply,
  searchMatch,
  renderMessage,
}: Omit<WorkStepsGroupProps, "pendingToolCallIds"> & {
  completionRank: number | null;
  exchangeOpen: boolean;
  previewReply?: ThreadMessage;
}) {
  const { t } = useTranslation();
  const id = useId();
  const toggleId = `${id}-toggle`;
  const contentId = (row: ThreadMessage) => `${id}-${row.id}`;
  const { workRows, foldable } = useMemo(() => {
    const anchored = new Set(rows.flatMap((row) => (row.activityAnchor ? [row.activityAnchor.assistantId] : [])));
    let hasSteps = false;
    const workRows = rows.filter((row) => {
      if (row.role !== "assistant") return false;
      if (anchored.has(row.id) || (row.isIntermediateReply && (row.text || row.sources.length || row.uiParts.length))) {
        hasSteps = true;
        return true;
      }
      if (completionRank == null) return row.traceMessages.length > 0;
      const entries = groupTraceEntries(row.traceMessages);
      // Reasoning alone needs no work disclosure. A progress message is a work step.
      hasSteps ||= entries.some((entry) => !isReasoningEntry(entry) || isCompletedAssistantProgress(entry.message));
      return entries.length > 0;
    });
    return { workRows, foldable: completionRank != null && hasSteps };
  }, [rows, completionRank]);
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
  return (
    <>
      {rows.map((row) => (
        <Fragment key={row.id}>
          {foldable && row === workRows[0] && (
            <div
              className={styles.header}
              data-started-live={startedLive || undefined}
              data-expanded={expanded || undefined}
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
                  exchangeOpen,
                  keepReasoningPreview: row === previewReply,
                  foldable: foldable && workIds.has(row.id),
                  collapsed: foldable && workIds.has(row.id) && !expanded,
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
