// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { Protected } from "./Protected";

const context = vi.hoisted(() => ({ organizationId: "one", roles: [] as string[], isError: false }));
vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({
    organizationId: context.organizationId,
    loading: false,
    memberships: {
      isError: context.isError,
      isLoading: false,
      currentData: [
        { id: "one", kind: "organization", roles: context.roles },
        { id: "two", kind: "organization", roles: [] },
      ],
    },
  }),
}));
vi.mock("@hooks/useUserCapabilities.ts", () => ({ useUserCapabilities: () => ({ canAdmin: true, isLoading: false }) }));

it("uses only current direct organization grants and hides the page after organization or authority loss", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (requires: "conversationTraces" | "conversationTraceSettings") =>
    act(async () =>
      root.render(
        <MemoryRouter
          key={`${requires}:${context.organizationId}:${context.roles.join()}:${context.isError}`}
          initialEntries={["/trace"]}
        >
          <Routes>
            <Route
              path="/trace"
              element={
                <Protected requires={requires}>
                  <p>Evidence</p>
                </Protected>
              }
            />
            <Route path="/unauthorized" element={<p>Denied</p>} />
          </Routes>
        </MemoryRouter>,
      ),
    );
  try {
    context.roles = ["owner", "organization_admin"];
    await render("conversationTraces");
    expect(host.textContent).toBe("Denied");
    await render("conversationTraceSettings");
    expect(host.textContent).toBe("Evidence");
    context.roles = ["organization_observer"];
    await render("conversationTraces");
    expect(host.textContent).toBe("Evidence");
    await render("conversationTraceSettings");
    expect(host.textContent).toBe("Denied");
    context.organizationId = "two";
    await render("conversationTraces");
    expect(host.textContent).toBe("Denied");
    context.organizationId = "one";
    context.isError = true;
    await render("conversationTraces");
    expect(host.textContent).toBe("Denied");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
