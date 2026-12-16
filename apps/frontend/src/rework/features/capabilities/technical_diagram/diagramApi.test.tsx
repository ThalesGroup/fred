// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { configureStore } from "@reduxjs/toolkit";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DiagramHistoryUrlContext } from "./diagramState";
import { useDiagramBaseUrl } from "./api/technicalDiagramQueries";
import { technicalDiagramCapabilityApi } from "./api/technicalDiagramCapabilityOpenApi";
import { capabilityRoutingSlice } from "../../../../common/capabilityRoutingSlice";
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetToken: () => "person", ensureFreshToken: async () => true, CallLogout: vi.fn() },
}));
vi.mock("../../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());
function Route() {
  return <span>{useDiagramBaseUrl()}</span>;
}
it("derives only relative history routes, independently from the current agent", () => {
  const route = (value: string | null) =>
    renderToStaticMarkup(
      <DiagramHistoryUrlContext.Provider value={value}>
        <Route />
      </DiagramHistoryUrlContext.Provider>,
    );
  expect(route("/old-pod/agents/sessions/fork/messages")).toContain("/old-pod/capabilities/technical_diagram");
  for (const bad of [
    null,
    "https://evil.invalid/agents/sessions/a/messages",
    "//evil.invalid/agents/sessions/a/messages",
    "/pod/agents/sessions/a/messages?override=yes",
  ])
    expect(route(bad)).toBe("<span></span>");
});
it("uses authenticated generated revision routes, isolates fork reads, rejects external overrides", async () => {
  const NativeRequest = globalThis.Request;
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" && input.startsWith("/") ? `https://fred.test${input}` : input, init);
      }
    },
  );
  const fetch = vi.fn(async (request: Request) => {
    expect(request.headers.get("Authorization")).toBe("Bearer person");
    return new Response("<mxfile/>", { headers: { "Content-Type": "application/vnd.jgraph.mxfile" } });
  });
  vi.stubGlobal("fetch", fetch);
  const store = configureStore({
    reducer: {
      capabilityRouting: capabilityRoutingSlice.reducer,
      [technicalDiagramCapabilityApi.reducerPath]: technicalDiagramCapabilityApi.reducer,
    },
    middleware: (get) => get().concat(technicalDiagramCapabilityApi.middleware),
  });
  const base = {
    diagramId: "11111111-1111-4111-8111-111111111111",
    revisionId: "a".repeat(64),
    capabilityBaseUrl: "/old-pod/capabilities/technical_diagram",
  };
  const queries = ["fork", "recursive-fork"].map((sessionId) =>
    store.dispatch(
      technicalDiagramCapabilityApi.endpoints.getTechnicalDiagramRevision.initiate({ ...base, sessionId }),
    ),
  );
  expect(await Promise.all(queries.map((q) => q.unwrap()))).toEqual(["<mxfile/>", "<mxfile/>"]);
  expect(fetch.mock.calls.map(([r]) => r.url)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("/sessions/fork/"),
      expect.stringContaining("/sessions/recursive-fork/"),
    ]),
  );
  const bad = store.dispatch(
    technicalDiagramCapabilityApi.endpoints.getTechnicalDiagramRevision.initiate({
      ...base,
      sessionId: "other",
      ...{ capabilityBaseUrl: "https://evil.invalid" },
    }),
  );
  await expect(bad.unwrap()).rejects.toMatchObject({ status: "CUSTOM_ERROR" });
  expect(fetch).toHaveBeenCalledTimes(2);
  [...queries, bad].forEach((q) => q.unsubscribe());
  store.dispatch(technicalDiagramCapabilityApi.util.resetApiState());
});
