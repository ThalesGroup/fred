// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The activities of a phase card in the flow, as small cards: number, name and status,
// nothing more. Activities that come after others (`needs`) stand below them, joined by
// a short link; those of one row run in parallel. An activity holding activities shows
// them inside its own card, drawn by this same component. A card selects its activity;
// a tooltip gives its full name, cut short on the card. The tooltip stays out of the
// accessible description: the button's name already reads the number, name and status.

import type { MouseEvent } from "react";
import Icon from "@shared/atoms/Icon/Icon";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import type { IconType } from "@shared/utils/Type";
import type { ProcessActivity } from "./processYaml";
import type { ProcessWorkStatus } from "./processTypes";
import styles from "./ProcessMiniCards.module.css";

const STATUS_ICONS: Record<ProcessWorkStatus, IconType> = {
  todo: "radio_button_unchecked",
  in_progress: "pending",
  done: "check_circle",
  skipped: "do_not_disturb_on",
};

/** Activities in rows: each one row below the furthest activity beside it it needs. */
export function activityRows(activities: ProcessActivity[]): ProcessActivity[][] {
  const byKey = new Map(activities.map((activity) => [activity.key, activity]));
  const depth = new Map<string, number>();
  const visit = (activity: ProcessActivity, trail: Set<string>): number => {
    const known = depth.get(activity.key);
    if (known !== undefined) return known;
    trail.add(activity.key);
    let level = 0;
    for (const need of activity.needs) {
      const before = byKey.get(need);
      if (before && !trail.has(need)) level = Math.max(level, visit(before, trail) + 1);
    }
    trail.delete(activity.key);
    depth.set(activity.key, level);
    return level;
  };
  const rows: ProcessActivity[][] = [];
  for (const activity of activities) (rows[visit(activity, new Set())] ??= []).push(activity);
  return rows.filter(Boolean);
}

export interface ProcessMiniCardsProps {
  activities: ProcessActivity[];
  numberOf: (key: string) => string | undefined;
  statusOf: (key: string) => ProcessWorkStatus;
  statusLabel: (status: ProcessWorkStatus) => string;
  selected: string;
  onSelect: (key: string, event: MouseEvent) => void;
}

export function ProcessMiniCards(props: ProcessMiniCardsProps) {
  const { activities, numberOf, statusOf, statusLabel, selected, onSelect } = props;
  return (
    <div className={styles.flow}>
      {activityRows(activities).map((row, index) => (
        <div key={row[0].key} className={styles.step}>
          {index > 0 && <span className={styles.link} aria-hidden="true" />}
          <div className={styles.row}>
            {row.map((activity) => {
              const status = statusOf(activity.key);
              const number = numberOf(activity.key) ?? "";
              return (
                <div
                  key={activity.key}
                  className={`${styles.card} ${selected === activity.key ? styles.selected : ""}`}
                  data-status={status}
                >
                  <Tooltip
                    asChild
                    content={
                      <span className={styles.tip} aria-hidden="true">
                        {activity.name}
                      </span>
                    }
                  >
                    <button
                      type="button"
                      className={styles.head}
                      aria-pressed={selected === activity.key}
                      aria-label={`${number} ${activity.name}, ${statusLabel(status)}`}
                      onClick={(event) => onSelect(activity.key, event)}
                    >
                      <span className={styles.number}>{number}</span>
                      <span className={styles.name}>{activity.name}</span>
                      <span className={styles.icon} aria-hidden="true">
                        <Icon category="outlined" type={STATUS_ICONS[status]} />
                      </span>
                    </button>
                  </Tooltip>
                  {activity.activities.length > 0 && <ProcessMiniCards {...props} activities={activity.activities} />}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
