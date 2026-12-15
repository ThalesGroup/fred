// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The activities of a phase card in the flow, as small cards: number, name and status,
// nothing more. Activities that come after others (`needs`) stand below them, joined by
// a short link; those of one row run in parallel. An activity holding activities shows
// them inside its own card, drawn by this same component. A card selects its activity;
// a tooltip gives its full name, cut short on the card. The tooltip stays out of the
// accessible description: the button's name already reads the number, name and status.

import Icon from "@shared/atoms/Icon/Icon";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import type { IconType } from "@shared/utils/Type";
import { layered, type ProcessActivity } from "./processYaml";
import type { ProcessWorkStatus } from "./processTypes";
import styles from "./ProcessMiniCards.module.css";

const STATUS_ICONS: Record<ProcessWorkStatus, IconType> = {
  todo: "radio_button_unchecked",
  in_progress: "pending",
  done: "check_circle",
  skipped: "do_not_disturb_on",
};

export interface ProcessMiniCardsProps {
  activities: ProcessActivity[];
  numberOf: (key: string) => string | undefined;
  statusOf: (key: string) => ProcessWorkStatus;
  statusLabel: (status: ProcessWorkStatus) => string;
  selected: string;
  onSelect: (key: string) => void;
}

export function ProcessMiniCards(props: ProcessMiniCardsProps) {
  const { activities, numberOf, statusOf, statusLabel, selected, onSelect } = props;
  return (
    <div className={styles.flow}>
      {layered(activities, (activity) => activity.needs).map((row, index) => (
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
                      onClick={() => onSelect(activity.key)}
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
