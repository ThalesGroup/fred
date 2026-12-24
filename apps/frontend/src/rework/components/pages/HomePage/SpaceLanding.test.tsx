// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SpaceLanding from "./SpaceLanding";
const h = vi.hoisted(() => ({
  spaces: [] as { id: string; organization_id: string; roles: string[]; selectable?: boolean }[],
  recency: {} as Record<string, number>,
  denied: [] as string[],
  pending: false,
  error: false,
  fetching: false,
  membershipError: false,
  accessRetry: vi.fn(),
  membershipRetry: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@core/hooks/useWorkingOrganization", () => ({ useWorkingOrganization: () => ({ organizationId: "org" }) }));
vi.mock("@shared/utils/teamRecency", () => ({ getTeamRecency: () => h.recency }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMySpacesQuery: () => ({
    currentData: h.spaces,
    isFetching: h.fetching,
    isError: h.membershipError,
    refetch: h.membershipRetry,
  }),
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: (id?: string) => ({
    settled: !h.pending,
    allowed: !!id && !h.pending && !h.error && !h.denied.includes(id),
    error: h.error,
    refetch: h.accessRetry,
  }),
}));
let host: HTMLDivElement;
let root: Root;
function Destination() {
  return <output>{useLocation().pathname}</output>;
}
const render = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<SpaceLanding />} />
          <Route path="*" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  h.spaces = [
    { id: "a", organization_id: "org", selectable: true, roles: ["member"] },
    { id: "b", organization_id: "org", selectable: true, roles: ["owner"] },
  ];
  h.recency = { a: 1, b: 2 };
  h.denied = [];
  h.error = h.pending = h.fetching = h.membershipError = false;
  h.accessRetry.mockClear();
  h.membershipRetry.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
});
it("resumes the most recently visited accessible space", async () => {
  await render();
  expect(host.textContent).toBe("/team/b");
});
it("skips a denied recent space and uses the next accessible visit", async () => {
  h.denied = ["b"];
  await render();
  expect(host.textContent).toBe("/team/a");
});
it.each(["no-history", "denied", "revoked", "other-organization"])(
  "opens Home when there is no eligible history: %s",
  async (reason) => {
    if (reason === "no-history") h.recency = {};
    if (reason === "denied") h.denied = ["a", "b"];
    if (reason === "revoked")
      h.spaces.forEach((space) => {
        space.roles = [];
        space.selectable = false;
      });
    if (reason === "other-organization")
      h.spaces.forEach((space) => {
        space.organization_id = "other";
      });
    await render();
    expect(host.textContent).toBe("/home");
  },
);
it.each(["membership", "permission"])("waits for the %s refresh before navigation", async (boundary) => {
  h.fetching = boundary === "membership";
  h.pending = boundary === "permission";
  await render();
  expect(host.querySelector("output")).toBeNull();
  h.fetching = h.pending = false;
  await render();
  expect(host.textContent).toBe("/team/b");
});
it.each(["membership", "permission"])(
  "offers retry for a %s service error instead of silently resuming another space",
  async (boundary) => {
    h.membershipError = boundary === "membership";
    h.error = boundary === "permission";
    await render();
    expect(host.querySelector("output")).toBeNull();
    expect(host.textContent).toContain("rework.manager.unavailable");
    await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    expect(boundary === "membership" ? h.membershipRetry : h.accessRetry).toHaveBeenCalledOnce();
    h.error = h.membershipError = false;
    await render();
    expect(host.textContent).toBe("/team/b");
  },
);
