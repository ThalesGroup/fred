// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { parseSseFrames } from "../../rework/core/utils/runtimeStream";
import { KeyCloakService } from "../../security/KeycloakService";

// The server sends only a wake-up hint. Never put a bearer token in an SSE URL.
// Keep standard polling as a fallback for proxies without streaming support.
export async function watchAccessEvents(url: string, removed: Promise<unknown>, refresh: () => void) {
  const identity = KeyCloakService.GetSessionIdentity();
  if (!identity) return;
  const controller = new AbortController();
  const { signal } = controller;
  const active = () => !signal.aborted && identity === KeyCloakService.GetSessionIdentity();
  void removed.then(() => controller.abort());
  let delay = 1000;
  let reconnecting = false;
  while (active()) {
    try {
      await KeyCloakService.ensureFreshToken(30);
      if (!active()) return;
      const token = KeyCloakService.GetToken();
      if (!token) return;
      const response = await fetch(url, {
        signal,
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
      });
      if (!active()) return;
      if (response.status === 401 || response.status === 403) {
        refresh();
        return;
      }
      if (response.ok && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        if (reconnecting) refresh();
        const opened = Date.now();
        for await (const event of parseSseFrames<boolean>(response.body)) {
          if (!active()) return;
          if (event === true) refresh();
        }
        if (Date.now() - opened > 30_000) delay = 1000;
      } else {
        await response.body?.cancel();
        if (response.status === 404) return;
      }
    } catch {
      // Interruption or temporary network failure. Retry only for the same session.
    }
    if (!active()) return;
    reconnecting = true;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener("abort", done, { once: true });
    });
    delay = Math.min(delay * 2, 60_000);
  }
}
