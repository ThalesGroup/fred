// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, createRef, type KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePaneResize } from "./usePaneResize";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let resize: ReturnType<typeof usePaneResize>;
function Probe() {
  resize = usePaneResize({
    storageKey: "test:width",
    initialWidth: 400,
    minWidth: 320,
    maxWidth: 600,
    maxViewportFraction: 1,
    paneRef: createRef<HTMLElement>(),
  });
  return null;
}

const root = createRoot(document.createElement("div"));
const press = (key: string) =>
  act(() => resize.handleProps.onKeyDown({ key, preventDefault: () => undefined } as KeyboardEvent));

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1600;
  act(() => root.render(<Probe />));
});
afterEach(() => act(() => root.render(null)));

describe("usePaneResize from the keyboard", () => {
  it("widens a right-anchored pane with ArrowLeft and narrows it with ArrowRight", () => {
    press("ArrowLeft");
    expect(resize.width).toBe(416);
    press("ArrowRight");
    press("ArrowRight");
    expect(resize.width).toBe(384);
  });

  it("goes to the bounds with Home and End", () => {
    press("End");
    expect(resize.width).toBe(600);
    expect(resize.max).toBe(600);
    press("Home");
    expect(resize.width).toBe(320);
  });
});
