// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// What deleting a document does to the project's process: a document linked to a
// deliverable leaves it with no linked document. Said the same way wherever a document
// can be deleted, by the person in Documents or on an agent's card.

import type { TFunction } from "i18next";
import type { FilledDeliverable } from "../../slices/controlPlane/controlPlaneOpenApi";

/** One sentence per deliverable the document `name` fills; none when it fills none. */
export function deletedDeliverables(name: string, filled: FilledDeliverable[] | undefined, t: TFunction): string[] {
  return (filled ?? []).map((deliverable) =>
    deliverable.activity_number
      ? t("rework.processes.project.deletesDeliverable", {
          name,
          deliverable: deliverable.deliverable_name,
          activity: `${deliverable.activity_number} ${deliverable.activity_name ?? ""}`.trim(),
        })
      : t("rework.processes.project.deletesExpected", { name, deliverable: deliverable.deliverable_name }),
  );
}
