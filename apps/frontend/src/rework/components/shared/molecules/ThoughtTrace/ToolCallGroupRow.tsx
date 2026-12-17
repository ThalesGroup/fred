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

import { Fragment, useId, useState } from "react";
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { entryLabel, toolCallId, traceEntryKey } from "@rework/utils/traceUtils";
import type { ToolEntry, TraceRow } from "@rework/utils/traceUtils";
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
  index: number | null;
  turnOpen: boolean;
  pendingToolCallIds?: readonly string[] | null;
  searchMatchCall?: { callId: string; key: string };
  toggleRef: Ref<HTMLButtonElement>;
  renderReasoning: (row: TraceRow) => ReactNode;
  renderAttempt: (entry: ToolEntry, index: number | null, toolStatus: ToolStatusPresentation) => ReactNode;
}

export function ToolCallGroupRow({
  group,
  index,
  turnOpen,
  pendingToolCallIds,
  searchMatchCall,
  toggleRef,
  renderReasoning,
  renderAttempt,
}: ToolCallGroupRowProps) {
  const { t } = useTranslation();
  const listId = useId();
  const [override, setOverride] = useState<{ expanded: boolean; revealKey?: string }>();
  const revealKey =
    searchMatchCall && group.attempts.some(({ entry }) => toolCallId(entry.call) === searchMatchCall.callId)
      ? searchMatchCall.key
      : undefined;
  const expanded = (revealKey !== undefined && revealKey !== override?.revealKey) || (override?.expanded ?? false);

  const [{ entry: first, reasoningAfter: firstReasoning }] = group.attempts;
  const statuses = group.attempts.map(({ entry }) => toolAttemptStatus(entry, turnOpen, pendingToolCallIds));
  const status = toolGroupStatus(statuses, group.last && turnOpen);
  const { dot, label: statusKey } = TOOL_STATUS[status];
  const statusLabel = t(`rework.chatTrace.toolStatus.${statusKey}`);
  const hasMultipleAttempts = group.attempts.length > 1;
  const hasDetails = hasMultipleAttempts || firstReasoning.length > 0;
  const label = hasDetails ? entryLabel(first, (key) => t(key)) : "";
  const count = hasMultipleAttempts ? t("rework.chatTrace.toolAttempts", { count: group.attempts.length }) : "";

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
          onClick={() => setOverride({ expanded: !expanded, revealKey })}
        >
          <span className={styles.marker} aria-hidden="true">
            <DotStatus status={dot} label={statusLabel} />
            <span className={styles.index}>{index}</span>
          </span>
          <span className={styles.label}>{label}</span>
          {count && <span className={styles.discriminator}>{count}</span>}
          {dot === "muted" && <span className={styles.discriminator}>{statusLabel}</span>}
          <span className={styles.groupChevron} aria-hidden="true">
            <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
          </span>
        </button>
      ) : (
        renderAttempt(first, index, { label: statusLabel, dot })
      )}
      {hasDetails && (
        <div id={listId} hidden={!expanded}>
          {expanded &&
            group.attempts.map(({ entry, reasoningAfter }, attemptIndex) => (
              <Fragment key={traceEntryKey(entry)}>
                {renderAttempt(entry, attemptIndex + 1, {
                  label: t(`rework.chatTrace.toolStatus.${TOOL_STATUS[statuses[attemptIndex]].label}`),
                })}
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
