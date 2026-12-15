// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTraceInspectorNavigation } from "./useTraceInspectorNavigation";

it("leaves Tab and Shift+Tab to the browser across views and actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clicked = vi.fn();
  function Inspector() {
    const root = useRef<HTMLDivElement>(null);
    useTraceInspectorNavigation(root);
    return (
      <div ref={root}>
        <div data-trace-inspector-panel>
          <button data-trace-mode="details" aria-pressed="true" onClick={clicked}>
            Details
          </button>
          <button data-trace-mode="conversation" aria-pressed="false" onClick={clicked}>
            Conversation
          </button>
          <button onClick={clicked}>Export</button>
        </div>
      </div>
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Inspector />));
    for (const target of [document.body, ...host.querySelectorAll("button")]) {
      target.focus();
      for (const shiftKey of [false, true]) {
        const event = new KeyboardEvent("keydown", {
          key: "Tab",
          code: "Tab",
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(target);
      }
    }
    expect(clicked).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
