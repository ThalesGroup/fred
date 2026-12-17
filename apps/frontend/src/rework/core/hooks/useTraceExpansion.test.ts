// @vitest-environment happy-dom
// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { localStorageKey } from "../../../hooks/useLocalStorageState";
import { TRACE_EXPANDED_PREFERENCE_KEY, resolveTraceExpanded, useTraceExpansion } from "./useTraceExpansion";

describe("resolveTraceExpanded", () => {
  it("opens while the turn streams, and a block that never streamed opens collapsed", () => {
    expect(resolveTraceExpanded(null, null, false)).toBe(true);
    // A history row: mounted already finished, so it stays out of the way.
    expect(resolveTraceExpanded(null, null, true)).toBe(false);
  });

  // Collapsing on `done` contracted the layout by tens of pixels just as the
  // reader started on the answer, every turn.
  it("keeps a block open after its own turn ends", () => {
    expect(resolveTraceExpanded(null, null, true, true)).toBe(true);
  });

  it("still lets an explicit collapse win over having streamed here", () => {
    expect(resolveTraceExpanded(false, null, true, true)).toBe(false);
    expect(resolveTraceExpanded(null, false, true, true)).toBe(false);
  });

  it("lets the stored preference override the auto behaviour in both directions", () => {
    // Collapsed for good: even a streaming turn stays hidden.
    expect(resolveTraceExpanded(null, false, false)).toBe(false);
    // Always shown: a finished turn stays open.
    expect(resolveTraceExpanded(null, true, true)).toBe(true);
  });

  it("gives this block's own toggle precedence over the stored preference", () => {
    expect(resolveTraceExpanded(true, false, true)).toBe(true);
    expect(resolveTraceExpanded(false, true, false)).toBe(false);
  });
});

it("keeps trace expansion in browser storage across a remount", () => {
  localStorage.clear();
  localStorage.setItem(localStorageKey(TRACE_EXPANDED_PREFERENCE_KEY), "false");
  const container = document.createElement("div");
  document.body.appendChild(container);
  let current: ReturnType<typeof useTraceExpansion>;
  const Host = () => {
    current = useTraceExpansion(false);
    return null;
  };
  let root = createRoot(container);
  act(() => root.render(createElement(Host)));
  expect(current!.expanded).toBe(false);
  act(() => current!.toggle());
  expect(localStorage.getItem(localStorageKey(TRACE_EXPANDED_PREFERENCE_KEY))).toBe("true");
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(createElement(Host)));
  expect(current!.expanded).toBe(true);
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

it("folds a trace while it streams and never stores a folded trace's toggle", () => {
  localStorage.clear();
  const container = document.createElement("div");
  document.body.appendChild(container);
  let current: ReturnType<typeof useTraceExpansion>;
  const Host = () => {
    current = useTraceExpansion(false, undefined, true);
    return null;
  };
  const root = createRoot(container);
  act(() => root.render(createElement(Host)));
  expect(current!.expanded).toBe(false);
  act(() => current!.toggle());
  expect(current!.expanded).toBe(true);
  expect(localStorage.getItem(localStorageKey(TRACE_EXPANDED_PREFERENCE_KEY))).toBeNull();
  act(() => root.unmount());
  container.remove();
});
