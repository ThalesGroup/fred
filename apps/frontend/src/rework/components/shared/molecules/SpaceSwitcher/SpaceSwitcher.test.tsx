// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import SpaceSwitcher from "./SpaceSwitcher";
import OrganizationNavPanel from "@shared/layouts/Sidebar/OrganizationNavPanel/OrganizationNavPanel";
import { startTour, stopTour } from "@rework/features/onboarding/runTour";
import { PERSONAL_SPACE_TOUR, TEAM_TOUR } from "@rework/features/onboarding/tours";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

const h = vi.hoisted(() => ({
  user: "alice",
  organizationId: "org",
  spaces: [] as MySpace[],
  error: false,
  open: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../security/KeycloakService", () => ({ KeyCloakService: { GetSessionIdentity: () => h.user } }));
vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({
    organizationId: h.organizationId,
    memberships: { currentData: h.spaces, isError: h.error, refetch: h.refetch },
  }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMeQuery: () => ({ currentData: { user_id: h.user } }),
  useCreatePersonalSpaceMutation: () => [h.open],
}));
const space = (id: string, kind: MySpace["kind"], roles = ["member"], organization_id = "org") =>
  ({ id, kind, name: id, roles, organization_id, selectable: true }) as MySpace;
let host: HTMLDivElement;
let root: Root;
function View() {
  const location = useLocation();
  const id = location.pathname.startsWith("/team/") ? location.pathname.split("/")[2] : undefined;
  return (
    <>
      {location.pathname.startsWith("/home") ? (
        <OrganizationNavPanel />
      ) : (
        <SpaceSwitcher
          spaceId={id}
          identity={
            id && {
              title: id,
              tourAnchor: id === "private" ? TOUR_ANCHORS.personalHeader : TOUR_ANCHORS.teamHeader,
            }
          }
        />
      )}
      <output>{location.pathname}</output>
    </>
  );
}
const render = (path = "/home") =>
  act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <View />
      </MemoryRouter>,
    );
  });
const trigger = () =>
  host.querySelector<HTMLButtonElement>(`[data-tour="${TOUR_ANCHORS.navHome}"] button[aria-expanded][aria-label]`)!;
const labelOf = (item: HTMLElement) => {
  if (item.hasAttribute("aria-label")) return item.getAttribute("aria-label");
  const copy = item.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return copy.textContent;
};
const openMenu = () => act(async () => trigger().click());
const menu = () => host.querySelector<HTMLElement>('[role="navigation"]');
const path = () => host.querySelector("output")?.textContent;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  h.user = "alice";
  h.organizationId = "org";
  h.error = false;
  h.spaces = [space("org", "organization"), space("team", "team")];
  h.open.mockReset();
  h.refetch.mockReset();
  h.refetch.mockImplementation(() => ({ unwrap: async () => [space("private", "personal")] }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it.each([
  { tour: PERSONAL_SPACE_TOUR, from: "team", to: "private", label: "rework.home.personalSpace" },
  { tour: TEAM_TOUR, from: "private", to: "team", label: "team" },
  { tour: TEAM_TOUR, from: "home", to: "team", label: "team" },
])("allows switching spaces from $from during $tour.id", async ({ tour, from, to, label }) => {
  h.spaces.push(space("private", "personal"));
  const rectangles = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function () {
    return (this.isConnected ? [new DOMRect(0, 0, 100, 30)] : []) as unknown as DOMRectList;
  });
  try {
    await render(from === "home" ? "/home" : `/team/${from}`);
    await act(async () => {
      expect(startTour(tour, { t: (key) => key, onFinish: vi.fn() })).toBe(true);
    });
    await vi.waitFor(() => expect(document.querySelector(".driver-popover-title")?.textContent).toContain("open"));
    if (from !== "home") await openMenu();
    if (tour === TEAM_TOUR) await toggleTeams();
    const option = tour === TEAM_TOUR ? results().find((item) => labelOf(item) === label)! : personalButton();
    await vi.waitFor(() =>
      expect(option.closest(from === "home" ? ".driver-active-element" : ".driver-allowed-element")).not.toBeNull(),
    );
    await act(async () => option.click());
    expect(path()).toBe(`/team/${to}`);
    await vi.waitFor(() =>
      expect(document.querySelector(".driver-popover-title")?.textContent).toBe(
        `rework.onboarding.${tour.id}.header.title`,
      ),
    );
  } finally {
    await act(async () => stopTour(tour.id));
    rectangles.mockRestore();
  }
});

const shortcut = (key: string) => Array.from(host.querySelectorAll("button")).find((button) => labelOf(button) === key);
const personalButton = () => shortcut("rework.home.personalSpace")!;
const teamsButton = () => shortcut("rework.home.spaces.teams")!;
const projectsButton = () => shortcut("rework.home.spaces.projects")!;
const toggleTeams = () => act(async () => teamsButton().click());
const toggleProjects = () => act(async () => projectsButton().click());
async function searchSpaces(value: string) {
  const input = host.querySelector<HTMLInputElement>('[role="group"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const results = () => Array.from(host.querySelectorAll<HTMLAnchorElement>('[role="group"] a'));

it.each(["/home", "/home/activity"])("offers direct shortcuts and one team entry on %s", async (location) => {
  h.spaces.push(
    space("another", "team"),
    space("foreign", "team", ["member"], "other"),
    { ...space("revoked", "team"), selectable: false },
    space("project", "project"),
  );
  await render(location);
  expect(trigger()).toBeNull();
  expect(personalButton()).toBeTruthy();
  expect(host.querySelectorAll('a[href="/team/org"]')).toHaveLength(1);
  expect(host.querySelectorAll('a[href="/team/team"]')).toHaveLength(0);
  expect(h.open).not.toHaveBeenCalled();
  await toggleTeams();
  expect(results().map(labelOf)).toEqual(["another", "team"]);
  await searchSpaces("TEA");
  expect(results().map(labelOf)).toEqual(["team"]);
  await act(async () => results()[0].click());
  expect(path()).toBe("/team/team");
});
it("expands and collapses teams and projects independently in the sidebar", async () => {
  h.spaces.push(space("project", "project"));
  await render();
  expect(teamsButton().getAttribute("aria-expanded")).toBe("false");
  await toggleTeams();
  expect(teamsButton().getAttribute("aria-expanded")).toBe("true");
  expect(teamsButton().nextElementSibling?.textContent).toContain("team");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await toggleProjects();
  expect(projectsButton().nextElementSibling?.textContent).toContain("project");
  expect(results().map(labelOf)).toEqual(["team", "project"]);
  await toggleTeams();
  expect(results().map(labelOf)).toEqual(["project"]);
  await toggleProjects();
  expect(projectsButton().getAttribute("aria-expanded")).toBe("false");
  expect(results()).toHaveLength(0);
});
it("opens Home explicitly from a space and shows an empty team list after withdrawal", async () => {
  await render("/team/team/agents");
  expect(trigger().textContent).toContain("team");
  await openMenu();
  await act(async () => menu()!.querySelector<HTMLAnchorElement>('a[href="/home"]')!.click());
  expect(path()).toBe("/home");
  await toggleTeams();
  h.spaces = [space("org", "organization")];
  await render();
  expect(results()).toHaveLength(0);
  expect(host.querySelector('[role="group"]')?.textContent).toContain("rework.home.spaces.noTeams");
  expect(h.open).not.toHaveBeenCalled();
});
it("retains project access without exposing a member-only organization", async () => {
  h.spaces[0] = { ...h.spaces[0], selectable: false };
  h.spaces.push({ ...space("project", "project"), parent_id: "team" });
  await render();
  expect(host.querySelector('a[href="/team/org"]')).toBeNull();
  await toggleProjects();
  expect(results().map(labelOf)).toEqual(["team / project"]);
  expect(results()[0].getAttribute("href")).toBe("/team/project");
  expect(results()[0].querySelector("small")?.textContent).toBe("team");
});
it("reuses an existing personal space without creating it", async () => {
  h.spaces.push(space("private", "personal"));
  await render();
  await act(async () => personalButton().click());
  expect(path()).toBe("/team/private");
  expect(h.open).not.toHaveBeenCalled();
});
it("filters by working organization and direct membership, including projects with their parent name", async () => {
  h.spaces.push(
    space("foreign", "team", ["member"], "other"),
    { ...space("revoked", "team", []), selectable: false },
    {
      ...space("project", "project"),
      parent_id: "team",
    },
  );
  await render("/marketplace");
  await openMenu();
  await toggleTeams();
  await toggleProjects();
  expect(results().map(labelOf)).toEqual(["team", "team / project"]);
  expect(menu()!.querySelector('a[href="/team/org"]')).not.toBeNull();
  h.error = true;
  await render("/marketplace");
  expect(Array.from(menu()!.querySelectorAll("a")).map(labelOf)).toEqual(["rework.mainNav.home"]);
  expect(personalButton()).toBeUndefined();
});
it.each(["org", "team", "project"])("keeps groups collapsed when switching from %s", async (id) => {
  h.spaces.push(space("other", "team"), { ...space("project", "project"), parent_id: "team" });
  await render(`/team/${id}/agents`);
  expect(trigger().textContent).toContain(id);
  await openMenu();
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(results()).toHaveLength(0);
  expect(personalButton()).toBeTruthy();
  await toggleTeams();
  expect(results().map(labelOf)).toEqual(["other", "team"]);
  await toggleProjects();
  expect(results().map(labelOf)).toEqual(["other", "team", "team / project"]);
  const current = menu()!.querySelector<HTMLAnchorElement>("a[aria-current]")!;
  expect(current.getAttribute("href")).toBe(`/team/${id}`);
  await act(async () => current.click());
  expect(path()).toBe(`/team/${id}/agents`);
  expect(menu()).toBeNull();
  await openMenu();
  await toggleTeams();
  await act(async () => results()[0].click());
  expect(path()).toBe("/team/other");
  expect(menu()).toBeNull();
});
it("finds a project by its team and closes after switching", async () => {
  h.spaces.push(
    space("design", "team"),
    { ...space("alpha", "project"), parent_id: "team" },
    { ...space("beta", "project"), parent_id: "design" },
  );
  await render("/team/team/agents");
  await openMenu();
  await toggleProjects();
  await searchSpaces("DESIGN");
  expect(results().map(labelOf)).toEqual(["design / beta"]);
  await act(async () => results()[0].click());
  expect(path()).toBe("/team/beta");
  expect(menu()).toBeNull();
});
it("closes on Escape or an outside click without navigating", async () => {
  await render("/team/team/agents");
  await openMenu();
  await toggleTeams();
  await act(async () => {
    results()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger());
  await openMenu();
  await act(async () => {
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  expect(menu()).toBeNull();
  expect(path()).toBe("/team/team/agents");
});
it("creates only on explicit action and waits for refreshed membership before navigation", async () => {
  let finish!: (value: { id: string }) => void;
  let refreshed!: (value: MySpace[]) => void;
  h.open.mockReturnValue({
    unwrap: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  h.refetch.mockReturnValue({
    unwrap: () =>
      new Promise((resolve) => {
        refreshed = resolve;
      }),
  });
  await render();
  expect(h.open).not.toHaveBeenCalled();
  await act(async () => personalButton().click());
  expect(personalButton().closest("fieldset")?.disabled).toBe(true);
  expect(h.open).toHaveBeenCalledExactlyOnceWith({ createPersonalSpace: { organization_id: "org" } });
  await act(async () => finish({ id: "private" }));
  expect(path()).toBe("/home");
  await act(async () => refreshed([space("private", "personal")]));
  expect(path()).toBe("/team/private/agents");
});
it.each(["creation", "refresh", "absent", "revoked"])(
  "does not navigate on %s failure and permits a deliberate retry",
  async (failure) => {
    h.open.mockReturnValue({
      unwrap: async () => {
        if (failure === "creation") throw Error("unavailable");
        return { id: "private" };
      },
    });
    h.refetch.mockReturnValue({
      unwrap: async () => {
        if (failure === "refresh") throw Error("unavailable");
        return failure === "absent" ? [] : [{ ...space("private", "personal", []), selectable: false }];
      },
    });
    await render();
    await act(async () => personalButton().click());
    expect(path()).toBe("/home");
    expect(host.textContent).toContain("rework.manager.unavailable");
    expect(personalButton().closest("fieldset")?.disabled).toBe(false);
    h.open.mockReturnValue({ unwrap: async () => ({ id: "private" }) });
    h.refetch.mockReturnValue({ unwrap: async () => [space("private", "personal")] });
    await act(async () => personalButton().click());
    expect(path()).toBe("/team/private/agents");
  },
);
it.each(["account", "organization"])("ignores personal creation after a change of %s", async (context) => {
  let finish!: (value: { id: string }) => void;
  h.open.mockReturnValue({
    unwrap: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await render();
  await act(async () => personalButton().click());
  if (context === "account") h.user = "bob";
  else h.organizationId = "other";
  await render();
  await act(async () => finish({ id: "private" }));
  expect(h.refetch).not.toHaveBeenCalled();
  expect(path()).toBe("/home");
});
it("requires membership before offering first personal-space creation", async () => {
  h.spaces = [];
  await render();
  expect(personalButton()).toBeUndefined();
});

it.each(["member", "owner", "editor", "analyst", "organization_admin"])(
  "offers first personal opening to a %s membership without requiring a redundant member role",
  async (role) => {
    h.spaces = [space("org", "organization", [role])];
    await render();
    expect(personalButton()).toBeTruthy();
    expect(h.open).not.toHaveBeenCalled();
  },
);

it("offers working spaces but keeps a member-only organization out of the selector", async () => {
  h.spaces[0] = { ...h.spaces[0], roles: ["member"], selectable: false };
  await render("/marketplace");
  await openMenu();
  expect(menu()!.querySelector('a[href="/team/org"]')).toBeNull();
  await toggleTeams();
  expect(results().map(labelOf)).toEqual(["team"]);
});
