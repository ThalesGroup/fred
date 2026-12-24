// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import WorkspaceGuard from "./WorkspaceGuard";
const h = vi.hoisted(() => ({
  memberships: {
    currentData: undefined as { id: string; selectable?: boolean }[] | undefined,
    fulfilledTimeStamp: undefined as number | undefined,
    refetch: vi.fn(),
    isFetching: false,
    isError: false,
    error: undefined as { status: number | string } | undefined,
  },
}));
vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({ memberships: h.memberships, organizationId: "org" }),
}));
vi.mock("../../../security/KeycloakService", () => ({ KeyCloakService: { GetSessionIdentity: () => "alice" } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let root: Root;
let host: HTMLDivElement;
let navigate: ReturnType<typeof useNavigate>;
function Draft() {
  navigate = useNavigate();
  const [value, setValue] = useState("");
  return <button onClick={() => setValue("unsaved draft")}>{value || "editor"}</button>;
}
function View() {
  return (
    <MemoryRouter initialEntries={["/team/org/wiki"]}>
      <Routes>
        <Route
          path="/team/:teamId/*"
          element={
            <WorkspaceGuard>
              <Draft />
            </WorkspaceGuard>
          }
        />
        <Route path="/home" element={<p>Home</p>} />
      </Routes>
    </MemoryRouter>
  );
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  h.memberships = {
    error: undefined,
    fulfilledTimeStamp: undefined,
    refetch: vi.fn(),
    currentData: [{ id: "org", selectable: true }],
    isFetching: false,
    isError: false,
  };
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
});
it.each([false, undefined])("blocks a direct source URL when selectable is %s", async (selectable) => {
  h.memberships.currentData = [{ id: "org", selectable }];
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("Home");
});
it("waits for membership loading and then refuses an unknown source", async () => {
  h.memberships.currentData = undefined;
  await act(async () => root.render(<View />));
  expect(host.textContent).not.toContain("editor");
  h.memberships.currentData = [];
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("Home");
});
it("checks a cached workspace on entry, then reuses that check between its tabs", async () => {
  h.memberships.fulfilledTimeStamp = 1;
  await act(async () => root.render(<View />));
  expect(h.memberships.refetch).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("editor");
  h.memberships.fulfilledTimeStamp = Date.now();
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("editor");
  await act(async () => navigate("/team/org/agents"));
  expect(h.memberships.refetch).toHaveBeenCalledOnce();
  expect(host.textContent).toBe("editor");
});

it("preserves a mounted draft through refresh, then closes the workspace after revocation", async () => {
  await act(async () => root.render(<View />));
  await act(async () => host.querySelector("button")!.click());
  h.memberships.isFetching = true;
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("unsaved draft");
  h.memberships = {
    error: undefined,
    fulfilledTimeStamp: undefined,
    refetch: vi.fn(),
    currentData: [{ id: "org", selectable: false }],
    isFetching: false,
    isError: false,
  };
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("Home");
});

it("preserves a mounted draft through a 503 and recovery, but not after confirmed refusal", async () => {
  await act(async () => root.render(<View />));
  await act(async () => host.querySelector("button")!.click());
  h.memberships.isError = true;
  h.memberships.error = { status: 503 };
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("unsaved draft");
  h.memberships.isError = false;
  h.memberships.error = undefined;
  await act(async () => root.render(<View />));
  expect(host.textContent).toBe("unsaved draft");
  h.memberships.isError = true;
  h.memberships.error = { status: 403 };
  await act(async () => root.render(<View />));
  expect(host.textContent).not.toContain("unsaved draft");
  expect(host.textContent).toContain("rework.manager.unavailable");
});
it("does not admit a first load or another workspace through cached memberships during a 503", async () => {
  h.memberships.currentData!.push({ id: "other", selectable: true });
  h.memberships.isError = true;
  h.memberships.error = { status: 503 };
  await act(async () => root.render(<View />));
  expect(host.textContent).not.toContain("editor");
  h.memberships.isError = false;
  h.memberships.error = undefined;
  await act(async () => root.render(<View />));
  await act(async () => host.querySelector("button")!.click());
  h.memberships.isError = true;
  h.memberships.error = { status: 503 };
  await act(async () => navigate("/team/other/wiki"));
  expect(host.textContent).not.toContain("unsaved draft");
  expect(host.textContent).not.toContain("editor");
});

it("does not turn a cached first load into admission before its refresh succeeds", async () => {
  h.memberships.isFetching = true;
  await act(async () => root.render(<View />));
  expect(host.textContent).not.toContain("editor");
  h.memberships.isFetching = false;
  h.memberships.isError = true;
  h.memberships.error = { status: 503 };
  await act(async () => root.render(<View />));
  expect(host.textContent).not.toContain("editor");
});
