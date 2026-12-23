// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import SpaceSwitcher from "./SpaceSwitcher";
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
      <SpaceSwitcher
        spaceId={id}
        identity={
          id
            ? {
                title: id,
                tourAnchor: id === "private" ? TOUR_ANCHORS.personalHeader : TOUR_ANCHORS.teamHeader,
              }
            : undefined
        }
      />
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
const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
const labelOf = (item: HTMLElement) => {
  const copy = item.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
  return copy.textContent;
};
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
async function choose(label: string) {
  await act(async () => trigger().click());
  const option = options().find((item) => labelOf(item) === label);
  expect(option, label).toBeDefined();
  await act(async () => option!.click());
}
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
])("allows switching spaces through the portaled menu during $tour.id", async ({ tour, from, to, label }) => {
  h.spaces.push(space("private", "personal"));
  const rectangles = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function () {
    return (this.isConnected ? [new DOMRect(0, 0, 100, 30)] : []) as unknown as DOMRectList;
  });
  try {
    await render(`/team/${from}`);
    await act(async () => {
      expect(startTour(tour, { t: (key) => key, onFinish: vi.fn() })).toBe(true);
    });
    await vi.waitFor(() => expect(document.querySelector(".driver-popover-title")?.textContent).toContain("open"));
    await act(async () => trigger().click());
    const option = options().find((item) => labelOf(item) === label)!;
    expect(host.contains(option)).toBe(false);
    // Programmatic clicks bypass CSS pointer-events; require the driver's live
    // interaction exemption before selecting the portaled option.
    await vi.waitFor(() => expect(option.closest(".driver-allowed-element")).not.toBeNull());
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

it.each(["/home", "/home/activity"])(
  "selects Home on %s and offers it first without type captions or creation controls",
  async (path) => {
    await render(path);
    expect(trigger().textContent).toContain("rework.mainNav.home");
    await act(async () => trigger().click());
    expect(options().map(labelOf)).toEqual(["rework.mainNav.home", "rework.home.personalSpace", "org", "team"]);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("input")).toBeNull();
    expect(h.open).not.toHaveBeenCalled();
  },
);
it("opens Home explicitly from a space and switches to an existing space", async () => {
  await render("/team/team/agents");
  expect(trigger().textContent).toContain("team");
  await choose("rework.mainNav.home");
  expect(path()).toBe("/home");
  await choose("team");
  expect(path()).toBe("/team/team");
  expect(h.open).not.toHaveBeenCalled();
});
it("reuses an existing personal space without creating it", async () => {
  h.spaces.push(space("private", "personal"));
  await render();
  await choose("rework.home.personalSpace");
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
  await render();
  await act(async () => trigger().click());
  expect(options().map(labelOf)).toEqual([
    "rework.mainNav.home",
    "rework.home.personalSpace",
    "org",
    "team / project",
    "team",
  ]);
  h.error = true;
  await render();
  await act(async () => {
    if (!document.querySelector('[role="option"]')) trigger().click();
  });
  expect(options().map(labelOf)).toEqual(["rework.mainNav.home"]);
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
  await choose("rework.home.personalSpace");
  expect(trigger().disabled).toBe(true);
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
    await choose("rework.home.personalSpace");
    expect(path()).toBe("/home");
    expect(host.textContent).toContain("rework.manager.unavailable");
    expect(trigger().disabled).toBe(false);
    h.open.mockReturnValue({ unwrap: async () => ({ id: "private" }) });
    h.refetch.mockReturnValue({ unwrap: async () => [space("private", "personal")] });
    await choose("rework.home.personalSpace");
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
  await choose("rework.home.personalSpace");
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
  await act(async () => trigger().click());
  expect(options().map(labelOf)).toEqual(["rework.mainNav.home"]);
});

it.each(["member", "owner", "editor", "analyst", "organization_admin"])(
  "offers first personal opening to a %s membership without requiring a redundant member role",
  async (role) => {
    h.spaces = [space("org", "organization", [role])];
    await render();
    await act(async () => trigger().click());
    expect(options().map(labelOf)).toContain("rework.home.personalSpace");
    expect(h.open).not.toHaveBeenCalled();
  },
);

it("offers working spaces but keeps a member-only organization out of the selector", async () => {
  h.spaces[0] = { ...h.spaces[0], roles: ["member"], selectable: false };
  await render();
  await act(async () => trigger().click());
  expect(options().map(labelOf)).toEqual(["rework.mainNav.home", "rework.home.personalSpace", "team"]);
});
