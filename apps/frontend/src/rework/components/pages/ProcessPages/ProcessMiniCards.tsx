// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// What a phase card holds on the band, drawn as the band draws the phases: its
// activities as cards, left to right in their order, parallel ones stacked, and the
// checkpoints between them as diamonds on the links. An activity card reads its number
// above its name, its status at the end; an activity holding activities shows its
// status on its number's line, then its own activities drawn by this same component.
// A card selects its activity; the button's name reads its number, name and status.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import type { IconType } from "@shared/utils/Type";
import { ProcessFlow } from "./ProcessFlow";
import { PriorityBadge } from "./ProcessPriorities";
import {
  activityColumns,
  type PriorityLevel,
  isLeaf,
  type ProcessActivity,
  type ProcessCheckpoint,
  type ProcessWork,
} from "./processYaml";
import type { ProcessWorkStatus } from "./processTypes";
import styles from "./ProcessMiniCards.module.css";

const STATUS_ICONS: Record<ProcessWorkStatus, IconType> = {
  todo: "radio_button_unchecked",
  in_progress: "pending",
  done: "check_circle",
  skipped: "do_not_disturb_on",
};
/** On the band, work still to do stands out. */
const BAND_TONES: Record<ProcessWorkStatus, StatusBadgeTone> = {
  todo: "primary",
  in_progress: "info",
  done: "success",
  skipped: "neutral",
};

/** A small lock where a status would be; the decision it waits for in its name and tooltip. */
function ProcessLock({ label }: { label: string }) {
  return (
    <Tooltip text={label} asChild>
      <span className={styles.lock} role="img" aria-label={label}>
        <Icon category="outlined" type="lock" />
      </span>
    </Tooltip>
  );
}

/** The status of a card holding work, on its head line; while locked, the lock its
 *  activities show, naming the decision it waits for. */
export function ProcessWorkBadge({ status, label, lock }: { status: ProcessWorkStatus; label: string; lock?: string }) {
  return lock ? <ProcessLock label={lock} /> : <StatusBadge label={label} tone={BAND_TONES[status]} />;
}

export interface ProcessMiniCardsProps {
  /** The phase or activity whose activities and checkpoints are drawn. */
  work: ProcessWork;
  priorityOf?: (work: ProcessWork) => PriorityLevel | undefined;
  numberOf: (key: string) => string | undefined;
  statusOf: (key: string) => ProcessWorkStatus;
  /** What a card says while a checkpoint locks it, directly or through the work above it. */
  lockOf: (key: string) => string | undefined;
  /** The item open in the panel, if any. */
  selected: string | null;
  onSelect: (key: string) => void;
  /** A checkpoint's diamond, drawn as between phases. */
  renderCheckpoint: (checkpoint: ProcessCheckpoint) => ReactNode;
}

export function ProcessMiniCards(props: ProcessMiniCardsProps) {
  const { work, numberOf, statusOf, lockOf, selected, onSelect, renderCheckpoint } = props;
  const { t } = useTranslation();

  const renderCard = (activity: ProcessActivity) => {
    const priority = props.priorityOf?.(activity);
    const status = statusOf(activity.key);
    const statusLabel = t(`rework.processes.activityStatus.${status}`);
    const number = numberOf(activity.key) ?? "";
    const lock = lockOf(activity.key);
    const label = t("rework.processes.editor.activityNumber", { number });
    const parent = !isLeaf(activity);
    return (
      <div
        className={[styles.card, parent && styles.parent, selected === activity.key && styles.selected]
          .filter(Boolean)
          .join(" ")}
        data-status={status}
        data-locked={!!lock || undefined}
      >
        <button
          type="button"
          className={styles.head}
          data-item={activity.key}
          aria-pressed={selected === activity.key}
          aria-label={`${number} ${activity.name}, ${priority ? priority.name + ", " : ""}${lock ?? statusLabel}`}
          onClick={() => onSelect(activity.key)}
        >
          {parent ? (
            <>
              <span className={styles.labelLine}>
                <span className={styles.label}>{label}</span>
                <ProcessWorkBadge status={status} label={statusLabel} lock={lock} />
              </span>
              <span className={styles.title}>{activity.name}</span>
            </>
          ) : (
            <>
              <span className={styles.label}>{label}</span>
              <span className={styles.titleLine}>
                <span className={styles.title}>{activity.name}</span>
                {lock ? (
                  <ProcessLock label={lock} />
                ) : (
                  <span className={styles.icon} aria-hidden="true">
                    <Icon category="outlined" type={STATUS_ICONS[status]} />
                  </span>
                )}
              </span>
            </>
          )}
          <PriorityBadge level={priority} />
        </button>
        {parent && <ProcessMiniCards {...props} work={activity} />}
      </div>
    );
  };

  return (
    <ProcessFlow
      columns={activityColumns(work).map((column) =>
        column.map((step) =>
          step.kind === "activity"
            ? { key: step.key, node: renderCard(step.activity) }
            : { key: step.key, node: renderCheckpoint(step.checkpoint), checkpoint: true },
        ),
      )}
    />
  );
}
