// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Protected } from "./Protected";

const h = vi.hoisted(() => ({
  admin: {
    isAdmin: false,
    isLoading: false,
    isFetching: false,
    isError: false,
    currentData: {} as object | undefined,
    refetch: vi.fn(),
  },
  owner: { isOwner: false, isLoading: false },
  traces: { canRead: false, canManage: false, isLoading: false },
}));
vi.mock("@core/hooks/useManagerPlatformAdmin", () => ({ useManagerPlatformAdmin: () => h.admin }));
vi.mock("@core/hooks/useOrganizationOwner", () => ({ useOrganizationOwner: () => h.owner }));
vi.mock("@core/hooks/useConversationTraceAccess", () => ({ useConversationTraceAccess: () => h.traces }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  h.admin = { isAdmin: false, isLoading: false, isFetching: false, isError: false, currentData: {}, refetch: vi.fn() };
  h.owner = { isOwner: false, isLoading: false };
  h.traces = { canRead: false, canManage: false, isLoading: false };
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));
const render = (requires: "admin" | "features" | "conversationTraces" | "conversationTraceSettings" = "admin") =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={["/protected"]}>
        <Routes>
          <Route
            path="/protected"
            element={
              <Protected requires={requires}>
                <div>protected page</div>
              </Protected>
            }
          />
          <Route path="/unauthorized" element={<div>denied</div>} />
        </Routes>
      </MemoryRouter>,
    ),
  );
it("waits for /me before deciding a direct URL", () => {
  h.admin.isLoading = true;
  h.admin.currentData = undefined;
  render();
  expect(host.textContent).toBe("");
  h.admin.isLoading = false;
  h.admin.currentData = {};
  h.admin.isAdmin = true;
  render();
  expect(host.textContent).toBe("protected page");
});
it("refuses a resolved non-administrator", () => {
  render();
  expect(host.textContent).toBe("denied");
});
it("closes on an authority error after success and offers retry", () => {
  h.admin.isAdmin = true;
  render();
  expect(host.textContent).toBe("protected page");
  h.admin.isAdmin = false;
  h.admin.isError = true;
  render();
  expect(host.textContent).not.toContain("protected page");
  expect(host.textContent).not.toContain("denied");
  act(() => host.querySelector("button")!.click());
  expect(h.admin.refetch).toHaveBeenCalledOnce();
});
it.each(["features", "conversationTraces", "conversationTraceSettings"] as const)(
  "never lets platform administration replace %s authority",
  (requires) => {
    h.admin.isAdmin = true;
    render(requires);
    expect(host.textContent).toBe("denied");
  },
);
it("retains organization ownership independently of platform administration", () => {
  h.owner.isOwner = true;
  render("features");
  expect(host.textContent).toBe("protected page");
});
