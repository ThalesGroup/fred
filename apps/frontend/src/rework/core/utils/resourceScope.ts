// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { MySpace } from "../../../slices/controlPlane/controlPlaneOpenApi";

/** Navigation eligibility is a server fact, distinct from reading a source. */
export const isSelectableWorkspace = (space: MySpace) => space.selectable === true;

/** Current space, then its readable ancestors, nearest first. Roles never descend. */
export function resourceScope(space: MySpace, memberships: readonly MySpace[]): MySpace[] {
  return [
    space,
    ...(space.kind === "personal"
      ? []
      : memberships
          .filter(
            (parent) =>
              parent.id !== space.id &&
              parent.organization_id === space.organization_id &&
              parent.roles.length > 0 &&
              space.path.includes(parent.id),
          )
          .sort((a, b) => space.path.indexOf(b.id) - space.path.indexOf(a.id))),
  ];
}
