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

import { useCallback, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import { entryLabel, toolCallId } from "@rework/utils/traceUtils";
import type { ToolEntry } from "@rework/utils/traceUtils";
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
  renderAttempt: (
    entry: ToolEntry,
    index: number | null,
    toolStatus: ToolStatusPresentation,
    onRowDetached?: (row: HTMLDivElement) => void,
  ) => ReactNode;
}

export function ToolCallGroupRow({
  group,
  index,
  turnOpen,
  pendingToolCallIds,
  searchMatchCall,
  renderAttempt,
}: ToolCallGroupRowProps) {
  const { t } = useTranslation();
  const listId = useId();
  const restoreFocus = useRef(false);
  // Another attempt can replace the focused singleton while events stream.
  const rememberFocus = useCallback((row: HTMLDivElement) => {
    restoreFocus.current = row.ownerDocument.activeElement === row;
  }, []);
  const focusToggle = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !restoreFocus.current) return;
    restoreFocus.current = false;
    button.focus({ preventScroll: true });
  }, []);
  const [override, setOverride] = useState<{ expanded: boolean; revealKey?: string }>();
  const revealKey =
    searchMatchCall && group.attempts.some((entry) => toolCallId(entry.call) === searchMatchCall.callId)
      ? searchMatchCall.key
      : undefined;
  const expanded = (revealKey !== undefined && revealKey !== override?.revealKey) || (override?.expanded ?? false);

  const [first] = group.attempts;
  const statuses = group.attempts.map((entry) => toolAttemptStatus(entry, turnOpen, pendingToolCallIds));
  const status = toolGroupStatus(statuses, group.last && turnOpen);
  const { dot, label: statusKey } = TOOL_STATUS[status];
  const statusLabel = t(`rework.chatTrace.toolStatus.${statusKey}`);
  if (group.attempts.length === 1) return renderAttempt(first, index, { label: statusLabel, dot }, rememberFocus);

  const label = entryLabel(first, (key) => t(key));
  const count = t("rework.chatTrace.toolAttempts", { count: group.attempts.length });
  return (
    <div className={styles.group}>
      <button
        ref={focusToggle}
        type="button"
        className={`${styles.row} ${styles.rowButton} ${styles.groupToggle}`}
        aria-expanded={expanded}
        aria-controls={listId}
        aria-label={[label, count, statusLabel].join(", ")}
        onClick={() => setOverride({ expanded: !expanded, revealKey })}
      >
        <span className={styles.marker} aria-hidden="true">
          <DotStatus status={dot} label={statusLabel} />
          <span className={styles.index}>{index}</span>
        </span>
        <span className={styles.label}>{label}</span>
        <span className={styles.discriminator}>{count}</span>
        {dot === "muted" && <span className={styles.discriminator}>{statusLabel}</span>}
        <span className={styles.groupChevron} aria-hidden="true">
          <Icon category="outlined" type={expanded ? "expand_less" : "expand_more"} />
        </span>
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded &&
          group.attempts.map((entry, attemptIndex) =>
            renderAttempt(entry, attemptIndex + 1, {
              label: t(`rework.chatTrace.toolStatus.${TOOL_STATUS[statuses[attemptIndex]].label}`),
            }),
          )}
      </div>
    </div>
  );
}
