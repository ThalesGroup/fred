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

import { Fragment, useId } from "react";
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { entryLabel, traceEntryKey } from "@rework/utils/traceUtils";
import type { ToolEntry, TraceRow } from "@rework/utils/traceUtils";
import { ToolActivityLabel } from "./ToolActivityLabel";
import type { ToolActivityTiming } from "./ToolActivityLabel";
import { DotStatus } from "./TraceEntryRow/TraceEntryRow";
import type { ToolStatusPresentation } from "./TraceEntryRow/TraceEntryRow";
import { toolAttemptStatus, toolGroupStatus } from "./toolCallGroups";
import type { ToolCallGroup, ToolCallStatus } from "./toolCallGroups";
import styles from "./TraceEntryRow/TraceEntryRow.module.css";

const TOOL_STATUS = {
  running: { dot: "active", label: "running" },
  awaiting_confirmation: { dot: "active", label: "awaitingConfirmation" },
  ok: { dot: "ok", label: "success" },
  error: { dot: "error", label: "failure" },
  cancelled: { dot: "muted", label: "cancelled" },
  interrupted: { dot: "muted", label: "interrupted" },
  unavailable: { dot: "muted", label: "unavailable" },
  unknown: { dot: "muted", label: "unknown" },
} as const satisfies Record<ToolCallStatus, { dot: ToolStatusPresentation["dot"]; label: string }>;

interface ToolCallGroupRowProps {
  group: ToolCallGroup;
  turnOpen: boolean;
  acceptsMoreAttempts: boolean;
  animateTools: boolean;
  pendingToolCallIds?: readonly string[] | null;
  expanded: boolean;
  onToggle: () => void;
  toggleRef: Ref<HTMLButtonElement>;
  renderReasoning: (row: TraceRow) => ReactNode;
  renderAttempt: (
    entry: ToolEntry,
    index: number | undefined,
    toolStatus: ToolStatusPresentation,
    toolActivity?: ToolActivityTiming,
  ) => ReactNode;
}

export function ToolCallGroupRow({
  group,
  turnOpen,
  acceptsMoreAttempts,
  animateTools,
  pendingToolCallIds,
  expanded,
  onToggle,
  toggleRef,
  renderReasoning,
  renderAttempt,
}: ToolCallGroupRowProps) {
  const { t } = useTranslation();
  const listId = useId();

  const [{ entry: first, reasoningAfter: firstReasoning }] = group.attempts;
  const statuses = group.attempts.map(({ entry }) => toolAttemptStatus(entry, turnOpen, pendingToolCallIds));
  const status = toolGroupStatus(statuses, group.last && acceptsMoreAttempts);
  const { dot } = TOOL_STATUS[status];
  const labelForStatus = (value: ToolCallStatus) => t(`rework.chatTrace.toolStatus.${TOOL_STATUS[value].label}`);
  const statusLabel = labelForStatus(status);
  const firstStatus = statuses[0];
  const hasMultipleAttempts = group.attempts.length > 1;
  const hasDetails = hasMultipleAttempts || firstReasoning.length > 0;
  const label = hasDetails ? entryLabel(first, (key) => t(key)) : "";
  const count = hasMultipleAttempts ? t("rework.chatTrace.toolAttempts", { count: group.attempts.length }) : "";
  const runStartedAt = group.runStart.timestamp;
  const attemptActivity = (entry: ToolEntry, attemptIndex: number): ToolActivityTiming | undefined =>
    animateTools && statuses[attemptIndex] === "running"
      ? { runStartedAt, attemptStartedAt: entry.call.timestamp, depth: hasDetails ? 2 : 1 }
      : undefined;

  return (
    <div className={styles.group}>
      {hasDetails ? (
        <button
          ref={toggleRef}
          type="button"
          className={`${styles.row} ${styles.rowButton}`}
          data-trace-entry-key={traceEntryKey(first)}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={[label, count, statusLabel].filter(Boolean).join(", ")}
          onClick={onToggle}
        >
          <span className={styles.marker} aria-hidden="true">
            <DotStatus status={dot} label={statusLabel} />
          </span>
          {animateTools && statuses.includes("running") ? (
            <ToolActivityLabel label={label} className={styles.label} runStartedAt={runStartedAt} depth={1} />
          ) : (
            <span className={styles.label}>{label}</span>
          )}
          {count && <span className={styles.discriminator}>{count}</span>}
          {dot !== "active" && <span className={`${styles.discriminator} ${styles.toolStatus}`}>{statusLabel}</span>}
          <span className={styles.groupChevron} aria-hidden="true">
            <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
          </span>
        </button>
      ) : (
        renderAttempt(
          first,
          undefined,
          {
            label: labelForStatus(firstStatus),
            dot,
            showInline: firstStatus === "ok" || firstStatus === "error" || firstStatus === "cancelled",
          },
          attemptActivity(first, 0),
        )
      )}
      {hasDetails && (
        <div id={listId} hidden={!expanded}>
          {expanded &&
            group.attempts.map(({ entry, reasoningAfter }, attemptIndex) => (
              <Fragment key={traceEntryKey(entry)}>
                {renderAttempt(
                  entry,
                  attemptIndex + 1,
                  { label: labelForStatus(statuses[attemptIndex]), showInline: true },
                  attemptActivity(entry, attemptIndex),
                )}
                {reasoningAfter.length > 0 && (
                  <div className={styles.groupReasoning}>{reasoningAfter.map(renderReasoning)}</div>
                )}
              </Fragment>
            ))}
        </div>
      )}
    </div>
  );
}
