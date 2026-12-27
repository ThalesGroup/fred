// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { enhancedControlPlaneApi as api } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useManagerPlatformAdmin } from "./useManagerPlatformAdmin";

const session = vi.hoisted(() => ({ actor: "alice" }));
vi.mock("../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => session.actor,
    GetToken: () => "test-token",
    ensureFreshToken: async () => true,
    CallLogout: vi.fn(),
  },
}));
vi.mock("../../../common/platformAccess", () => ({ handlePlatformAccessDenial: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const NativeRequest = globalThis.Request;
let root: Root;
let store: ReturnType<typeof createStore>;
let authority: ReturnType<typeof useManagerPlatformAdmin>;
let requests: Request[];
let replies: ((value: Response) => void)[];
const createStore = () =>
  configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (defaults) => defaults().concat(api.middleware),
  });
function Probe() {
  authority = useManagerPlatformAdmin();
  return <span>{authority.isAdmin ? "admin" : "closed"}</span>;
}
const render = () =>
  act(async () => {
    root.render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
  });
const reply = async (value: unknown, status = 200) => {
  await act(async () => {
    replies.shift()!(new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
};
const me = (platform_roles: string[]) => ({ user_id: session.actor, username: session.actor, platform_roles });
beforeEach(() => {
  session.actor = "alice";
  requests = [];
  replies = [];
  vi.stubGlobal(
    "Request",
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost") : input, init);
      }
    },
  );
  vi.stubGlobal("fetch", (request: Request) => {
    requests.push(request);
    return new Promise<Response>((resolve) => replies.push(resolve));
  });
  store = createStore();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  store.dispatch(api.util.resetApiState());
  vi.unstubAllGlobals();
});

it("stays closed while loading, on initial failure, and after a failed refresh; retries the same authority", async () => {
  await render();
  expect(authority.isLoading).toBe(true);
  expect(authority.isAdmin).toBe(false);
  await reply({ detail: "unavailable" }, 503);
  expect(authority.isAdmin).toBe(false);
  expect(authority.isError).toBe(true);
  await act(async () => {
    void authority.refetch();
  });
  await reply(me(["platform_admin"]));
  expect(authority.isAdmin).toBe(true);
  await act(async () => {
    void authority.refetch();
  });
  await reply({ detail: "unavailable" }, 503);
  expect(authority.currentData?.platform_roles).toEqual(["platform_admin"]);
  expect(authority.isAdmin).toBe(false);
  expect(requests.every((request) => new URL(request.url).pathname.endsWith("/me"))).toBe(true);
});

it("never treats another platform role as platform administration", async () => {
  await render();
  await reply(me(["platform_observer", "feature_manager", "prompt_editor"]));
  expect(authority.isAdmin).toBe(false);
});

it("does not reuse Alice's rights when login mounts Bob's session", async () => {
  await render();
  await reply(me(["platform_admin"]));
  expect(authority.isAdmin).toBe(true);
  act(() => root.unmount());
  session.actor = "bob";
  root = createRoot(document.createElement("div"));
  await render();
  expect(authority.isAdmin).toBe(false);
  expect(authority.currentData).toBeUndefined();
  await reply(me([]));
  expect(authority.isAdmin).toBe(false);
  expect(authority.currentData?.user_id).toBe("bob");
});

it("refreshes the grants and /me after self-revocation using the generated DELETE path", async () => {
  await render();
  await reply(me(["platform_admin"]));
  const grants = store.dispatch(api.endpoints.listPlatformRoles.initiate());
  await act(async () => {
    await Promise.resolve();
  });
  await reply([{ user_id: "alice", role: "platform_admin" }]);
  await act(async () => {
    void store.dispatch(api.endpoints.revokePlatformRole.initiate({ user: "alice", role: "platform_admin" }));
  });
  expect(requests[requests.length - 1]?.method).toBe("DELETE");
  expect(new URL(requests[requests.length - 1]!.url).pathname).toBe(
    "/control-plane/v1/users/alice/platform-roles/platform_admin",
  );
  await reply(null);
  const refreshes = requests
    .slice(-2)
    .map((request) => new URL(request.url).pathname)
    .sort();
  expect(refreshes).toEqual(["/control-plane/v1/me", "/control-plane/v1/users/platform-roles"]);
  for (const request of requests.slice(-2)) await reply(request.url.endsWith("/me") ? me([]) : []);
  expect(authority.isAdmin).toBe(false);
  grants.unsubscribe();
});

it("rejects a late /me response from the prior identity", async () => {
  await render();
  const aliceReply = replies.shift()!;
  act(() => root.unmount());
  session.actor = "bob";
  root = createRoot(document.createElement("div"));
  await render();
  await act(async () => {
    aliceReply(
      new Response(JSON.stringify({ user_id: "alice", platform_roles: ["platform_admin"] }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
  });
  expect(authority.isAdmin).toBe(false);
  expect(authority.currentData).toBeUndefined();
  await reply(me([]));
  expect(authority.isAdmin).toBe(false);
  expect(authority.currentData?.user_id).toBe("bob");
});

it("sends generated candidate search and PUT arguments without a legacy grant body", async () => {
  const candidates = store.dispatch(api.endpoints.searchOrganizationCandidates.initiate({ query: "al" }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(new URL(requests[requests.length - 1]!.url).pathname).toBe("/control-plane/v1/admin/organizations/candidates");
  expect(new URL(requests[requests.length - 1]!.url).searchParams.get("query")).toBe("al");
  await reply([]);
  await act(async () => {
    void store.dispatch(api.endpoints.grantPlatformRole.initiate({ user: "alice", role: "feature_manager" }));
  });
  expect(requests[requests.length - 1]?.method).toBe("PUT");
  expect(new URL(requests[requests.length - 1]!.url).pathname).toBe(
    "/control-plane/v1/users/alice/platform-roles/feature_manager",
  );
  expect(await requests[requests.length - 1]!.clone().text()).toBe("");
  await reply(null);
  candidates.unsubscribe();
});
