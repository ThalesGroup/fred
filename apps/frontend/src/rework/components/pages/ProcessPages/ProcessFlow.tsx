// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The one drawing of a flow, at every level: the process's phases on the band, and a
// phase's or an activity's own activities inside its card. Columns go left to right,
// joined by a link; the items of one column run in parallel, stacked, each with its own
// link to a bar on either side of the column that joins them, so they fan out from the
// column before and converge on the one after. A column that opens or closes the flow
// has nothing to join on that side: no bar, no link; its slots say so
// (`data-flow-start`, `data-flow-end`), so a diamond there draws no line on that side
// either. The links beside a column of checkpoint diamonds are short, as the diamond's
// own card carries them on.

import { Fragment, type ReactNode } from "react";
import styles from "./ProcessFlow.module.css";

export interface ProcessFlowItem {
  key: string;
  /** A card, or a checkpoint's diamond with its name. */
  node: ReactNode;
  checkpoint?: boolean;
}

export interface ProcessFlowProps {
  columns: ProcessFlowItem[][];
  /** Checkpoints drawn as diamonds, whose card carries the link on: the links beside
   *  them are short. Off where a checkpoint is a card like the others. */
  diamonds?: boolean;
}

export function ProcessFlow({ columns, diamonds: drawsDiamonds = true }: ProcessFlowProps) {
  const diamonds = (column?: ProcessFlowItem[]) =>
    drawsDiamonds && !!column?.length && column.every((item) => item.checkpoint);
  const stub = <span className={`${styles.link} ${styles.stub}`} aria-hidden="true" />;
  return (
    <div className={styles.flow}>
      {columns.map((column, index) => {
        const parallel = column.length > 1;
        const joinStart = parallel && index > 0;
        const joinEnd = parallel && index < columns.length - 1;
        const slot = [styles.slot, joinStart && styles.joinStart, joinEnd && styles.joinEnd].filter(Boolean).join(" ");
        return (
          <Fragment key={column[0].key}>
            {index > 0 && (
              <span
                className={
                  diamonds(columns[index - 1]) || diamonds(column) ? `${styles.link} ${styles.short}` : styles.link
                }
                aria-hidden="true"
              />
            )}
            <div className={styles.column}>
              {column.map((item) => (
                <div
                  key={item.key}
                  className={slot}
                  data-flow-start={index === 0 || undefined}
                  data-flow-end={index === columns.length - 1 || undefined}
                >
                  {joinStart && stub}
                  {item.node}
                  {joinEnd && stub}
                </div>
              ))}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
