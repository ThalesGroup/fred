// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { configureStore } from "@reduxjs/toolkit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CROSS_SESSION_REFRESH_INTERVAL_MS } from "@core/hooks/crossSessionRefresh";
import { readOnce } from "@core/utils/readOnce";
import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { reduceControlPlaneQueries } from "../../../../slices/controlPlane/sessionDetailsReducer";
import { useConversationAvailability } from "./useConversationAvailability";

vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { ensureFreshToken: async () => true, GetToken: () => undefined },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeStore() {
  return configureStore({
    reducer: { [api.reducerPath]: reduceControlPlaneQueries },
    middleware: (getDefault) => getDefault().concat(api.middleware),
  });
}

let store: ReturnType<typeof makeStore>;
let root: Root;
let availability: ReturnType<typeof useConversationAvailability>;
let responseStatus: number | "offline";
const request = vi.fn(async (input: Request) => {
  if (responseStatus === "offline") throw new TypeError("Failed to fetch");
  const sessionId = new URL(input.url).pathname.split("/").pop();
  const body =
    responseStatus === 200 ? { team_id: "team", agent_instance_id: "agent", session_id: sessionId } : { detail: "" };
  return new Response(JSON.stringify(body), {
    status: responseStatus,
    headers: { "Content-Type": "application/json" },
  });
});

function Host({ sessionId, locallyCreated }: { sessionId: string; locallyCreated: boolean }) {
  availability = useConversationAvailability("team", "agent", sessionId, locallyCreated);
  return null;
}

async function settle() {
  await act(async () => {
    await Promise.all(store.dispatch(api.util.getRunningQueriesThunk()));
  });
}

async function open(sessionId: string, locallyCreated = false) {
  act(() => {
    root.render(
      <Provider store={store}>
        <Host sessionId={sessionId} locallyCreated={locallyCreated} />
      </Provider>,
    );
  });
  await settle();
}

async function focus() {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
}

async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CROSS_SESSION_REFRESH_INTERVAL_MS);
  });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", request);
  request.mockClear();
  responseStatus = 200;
  store = makeStore();
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  store.dispatch(api.util.resetApiState());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("stops requests after a missing conversation and loads the next conversation", async () => {
  responseStatus = 404;
  await open("missing");
  expect(availability).toMatchObject({ sessionNotFound: true, executionDisabled: true });

  await focus();
  await poll();
  expect(request).toHaveBeenCalledTimes(1);
  expect(availability.sessionNotFound).toBe(true);

  responseStatus = 200;
  await open("available");
  expect(availability).toMatchObject({
    sessionNotFound: false,
    executionDisabled: false,
    sessionData: { session_id: "available" },
  });
});

it.each([503, "offline"] as const)("retries a temporary %s failure on focus and polling", async (failure) => {
  responseStatus = failure;
  await open("existing");
  expect(availability).toMatchObject({ sessionNotFound: false, sessionUnavailable: true });

  await focus();
  expect(request).toHaveBeenCalledTimes(2);
  responseStatus = 200;
  await poll();
  expect(request).toHaveBeenCalledTimes(3);
  expect(availability).toMatchObject({ sessionNotFound: false, sessionUnavailable: false, executionDisabled: false });
});

it("disables a conversation whose cached success is followed by a 404", async () => {
  await open("erased");
  expect(availability.executionDisabled).toBe(false);
  responseStatus = 404;
  await focus();
  expect(availability).toMatchObject({ sessionNotFound: true, executionDisabled: true });
  expect(availability.sessionData).toBeUndefined();
  await poll();
  expect(request).toHaveBeenCalledTimes(2);
});

it("remembers a 404 received while the conversation is closed", async () => {
  await open("existing");
  act(() => root.render(null));
  const endpoint = api.endpoints.getTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdGet;
  for (const status of [404, 503]) {
    responseStatus = status;
    const lookup = readOnce((options) =>
      store.dispatch(endpoint.initiate({ teamId: "team", sessionId: "existing" }, options)),
    );
    await expect(lookup).rejects.toMatchObject({ status });
  }
  await open("existing");
  expect(availability).toMatchObject({ sessionNotFound: true, executionDisabled: true });
  expect(availability.sessionData).toBeUndefined();
});

it.each([503, "offline"] as const)("keeps an initial 404 on re-entry during a %s failure", async (failure) => {
  responseStatus = 404;
  await open("missing");
  expect(availability.sessionNotFound).toBe(true);

  act(() => root.render(null));
  responseStatus = failure;
  await open("missing");
  expect(request).toHaveBeenCalledTimes(2);
  expect(availability).toMatchObject({ sessionNotFound: true, sessionUnavailable: false, executionDisabled: true });
  await focus();
  await poll();
  expect(request).toHaveBeenCalledTimes(2);

  responseStatus = 200;
  act(() => {
    store.dispatch(api.util.invalidateTags([{ type: "ControlPlaneSession", id: "missing" }]));
  });
  await settle();
  expect(availability).toMatchObject({ sessionNotFound: false, executionDisabled: false });
});

it("retries a temporary failure after the missing conversation's cache entry expires", async () => {
  responseStatus = 404;
  await open("missing");
  act(() => root.render(null));
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  responseStatus = 503;
  await open("missing");
  expect(availability).toMatchObject({ sessionNotFound: false, sessionUnavailable: true });
  await focus();
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([503, "offline"] as const)("keeps a confirmed 404 on re-entry when the lookup fails (%s)", async (failure) => {
  await open("existing");
  responseStatus = 404;
  await poll();
  expect(availability.sessionNotFound).toBe(true);

  act(() => root.render(null));
  responseStatus = failure;
  await open("existing");
  expect(request).toHaveBeenCalledTimes(3);
  expect(availability).toMatchObject({ sessionNotFound: true, executionDisabled: true });
  expect(availability.sessionData).toBeUndefined();
  await focus();
  await poll();
  expect(request).toHaveBeenCalledTimes(3);

  responseStatus = 200;
  act(() => {
    store.dispatch(api.util.invalidateTags([{ type: "ControlPlaneSession", id: "existing" }]));
  });
  await settle();
  expect(availability).toMatchObject({
    sessionNotFound: false,
    executionDisabled: false,
    sessionData: { session_id: "existing" },
  });
  responseStatus = failure;
  await focus();
  expect(availability.sessionNotFound).toBe(false);
  expect(availability.sessionData?.session_id).toBe("existing");
});

it("keeps a locally created conversation usable while its first lookup returns 404", async () => {
  responseStatus = 404;
  await open("new", true);
  expect(availability).toMatchObject({ sessionNotFound: false, sessionUnavailable: false, executionDisabled: false });

  responseStatus = 200;
  act(() => {
    store.dispatch(api.util.invalidateTags([{ type: "ControlPlaneSession", id: "new" }]));
  });
  await settle();
  expect(availability.sessionData?.session_id).toBe("new");
});
