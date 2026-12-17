// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// What deleting a document does to the project's process: a document linked to a
// deliverable (of an activity or a checkpoint) leaves it with no linked document. Said the same way wherever a document
// can be deleted, by the person in Documents or on an agent's card.

import type { TFunction } from "i18next";
import type { FilledDeliverable } from "../../slices/controlPlane/controlPlaneOpenApi";

/** Whether a work number is a phase's: `2` is a phase, `2.1` and `2.1.1` activities. */
export const isPhaseNumber = (number: string) => !number.includes(".");

/** One sentence per deliverable the document `name` fills; none when it fills none. */
export function deletedDeliverables(name: string, filled: FilledDeliverable[] | undefined, t: TFunction): string[] {
  return (filled ?? []).map((deliverable) => {
    if (deliverable.checkpoint_name)
      return t("rework.processes.project.deletesCheckpointDeliverable", {
        name,
        deliverable: deliverable.deliverable_name,
        checkpoint: deliverable.checkpoint_name,
      });
    if (deliverable.activity_number) {
      const work = `${deliverable.activity_number} ${deliverable.activity_name ?? ""}`.trim();
      return isPhaseNumber(deliverable.activity_number)
        ? t("rework.processes.project.deletesPhaseDeliverable", {
            name,
            deliverable: deliverable.deliverable_name,
            phase: work,
          })
        : t("rework.processes.project.deletesDeliverable", {
            name,
            deliverable: deliverable.deliverable_name,
            activity: work,
          });
    }
    return t("rework.processes.project.deletesExpected", { name, deliverable: deliverable.deliverable_name });
  });
}
