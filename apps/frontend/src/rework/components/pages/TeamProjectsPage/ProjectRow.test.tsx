// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { ProjectCard } from "../../../../slices/controlPlane/controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  joined: vi.fn(),
  join: vi.fn(() => ({ unwrap: async () => undefined })),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key),
  }),
}));
vi.mock("@shared/molecules/SpaceAvatar/SpaceAvatar", () => ({ default: () => <span data-avatar /> }));
vi.mock("@shared/molecules/AvatarGroup/AvatarGroup", () => ({
  default: ({ avatars }: { avatars: { name: string }[] }) => <span>{avatars.map((a) => a.name).join(",")}</span>,
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useJoinTeamMutation: () => [h.join, { isLoading: false }],
}));
import ProjectRow from "./ProjectRow";

let container: HTMLDivElement;
let root: Root;
const base: ProjectCard = {
  id: "atlas",
  name: "Atlas",
  description: "Purchasing processes before the ERP migration.",
  visibility: "visible",
  joining_mode: "open",
  is_member: false,
  can_join: true,
  member_count: 6,
  owner_count: 1,
  owners: [{ id: "paul", display_name: "Paul Girard" }],
  agent_count: 3,
  document_count: 210,
  wiki_page_count: 0,
  created_at: "2026-11-01T10:00:00Z",
  last_activity_at: null,
};
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  h.joined.mockClear();
  h.join.mockReset().mockReturnValue({ unwrap: async () => undefined });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const render = async (project = base, roles?: string[]) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ProjectRow project={project} roles={roles} onJoined={h.joined} />
      </MemoryRouter>,
    ),
  );

it("shows what a project holds and lets an outsider join it without a link", async () => {
  await render();
  expect(container.querySelector("a")).toBeNull();
  for (const text of [
    "rework.teamProjects.row.agents:3",
    "rework.teamProjects.row.documents:210",
    "rework.teamProjects.row.wikiPages:0",
    "rework.teamCard.memberCount:6",
    base.description!,
  ]) {
    expect(container.textContent).toContain(text);
  }
  expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "rework.teamCard.owners:Paul Girard",
  );
  await act(async () => container.querySelector("button")!.click());
  expect(h.join).toHaveBeenCalledWith({ id: "atlas" });
  expect(h.joined).toHaveBeenCalledOnce();
});

it("makes a member's row one link with the roles beyond membership and the last activity", async () => {
  await render({ ...base, is_member: true, can_join: false, last_activity_at: new Date().toISOString() }, [
    "member",
    "owner",
  ]);
  const link = container.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("/team/atlas");
  expect(link.textContent).toContain("rework.teamRoles.team_owner");
  expect(link.textContent).toContain("rework.teamProjects.row.lastActivity:rework.tasks.time.justNow");
  expect(container.querySelector("button")).toBeNull();
  // Plain membership goes without saying, and an untouched project shows no activity.
  await render({ ...base, is_member: true, can_join: false }, ["member"]);
  expect(container.textContent).not.toContain("rework.teamRoles");
  expect(container.textContent).not.toContain("lastActivity");
});

it("speaks of the parent team when joining is not offered or fails", async () => {
  await render({ ...base, can_join: false });
  expect(container.textContent).toContain("rework.projectParameters.card.notEligible");
  await render({ ...base, can_join: false, joining_mode: "invite_only" });
  expect(container.textContent).toContain("rework.teamCard.inviteOnly");
  h.join.mockReturnValue({
    unwrap: async () => {
      throw new Error("closed");
    },
  });
  await render();
  await act(async () => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("rework.projectParameters.card.joinFailed");
});
