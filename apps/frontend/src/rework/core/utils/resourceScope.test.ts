// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { MySpace } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { isSelectableWorkspace, resourceScope } from "./resourceScope";

const org: MySpace = {
  id: "org",
  name: "Organization",
  kind: "organization",
  organization_id: "org",
  parent_id: null,
  path: ["org"],
  personal_owner: null,
  description: null,
  has_process: false,
  roles: ["member"],
  selectable: false,
};
const team: MySpace = {
  ...org,
  id: "team",
  name: "Team",
  kind: "team",
  parent_id: "org",
  path: ["org", "team"],
  selectable: true,
};
const project: MySpace = {
  ...team,
  id: "project",
  name: "Project",
  kind: "project",
  parent_id: "team",
  path: ["org", "team", "project"],
};

describe("resource scope and workspace selection", () => {
  it("keeps a non-selectable organization readable and orders local, nearest parent, organization", () => {
    expect(resourceScope(project, [org, project, team]).map((space) => space.id)).toEqual(["project", "team", "org"]);
    expect(isSelectableWorkspace(org)).toBe(false);
  });
  it("never adds siblings, unreadable ancestors or another organization's spaces", () => {
    const sibling = { ...team, id: "sibling" };
    expect(resourceScope(project, [sibling, { ...team, roles: [] }, { ...org, organization_id: "other" }])).toEqual([
      project,
    ]);
  });
  it("keeps a personal space alone even if a stale path contains its organization", () => {
    const personal = { ...team, kind: "personal" as const };
    expect(resourceScope(personal, [org, team])).toEqual([personal]);
  });
  it("fails closed without the server selection fact instead of deriving it from roles", () => {
    expect(isSelectableWorkspace({ ...org, roles: ["owner"], selectable: undefined } as unknown as MySpace)).toBe(
      false,
    );
    expect(isSelectableWorkspace({ ...org, selectable: true })).toBe(true);
  });
});
