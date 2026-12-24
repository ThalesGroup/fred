// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { afterEach, expect, it, vi } from "vitest";
import { watchAccessEvents } from "./accessEvents";

const session = vi.hoisted(() => ({ identity: "one" }));
vi.mock("../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetSessionIdentity: () => session.identity,
    ensureFreshToken: async () => true,
    GetToken: () => "test-token",
  },
}));

afterEach(() => {
  session.identity = "one";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const events = (data: string) => new Response(data, { headers: { "content-type": "text/event-stream" } });

it("revalidates on a hint and on reconnect, then aborts and stops retrying", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(events(": ping\n\ndata: false\n\ndata: true\n\n"))
    .mockResolvedValueOnce(events(""));
  vi.stubGlobal("fetch", fetch);
  let stop!: () => void;
  const removed = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const watching = watchAccessEvents("/events", removed, refresh);
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe("/events");
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer test-token");
  await vi.advanceTimersByTimeAsync(1000);
  expect(refresh).toHaveBeenCalledTimes(2);
  stop();
  await watching;
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("ignores a late response from another account", async () => {
  const refresh = vi.fn();
  vi.stubGlobal("fetch", async () => {
    session.identity = "two";
    return events("data: true\n\n");
  });
  await watchAccessEvents("/events", new Promise(() => {}), refresh);
  expect(refresh).not.toHaveBeenCalled();
});

it.each([401, 403, 404])("ends the stream after HTTP %s, rechecking only denials", async (status) => {
  const refresh = vi.fn();
  vi.stubGlobal("fetch", async () => new Response(null, { status }));
  await watchAccessEvents("/events", new Promise(() => {}), refresh);
  expect(refresh).toHaveBeenCalledTimes(status === 404 ? 0 : 1);
});
