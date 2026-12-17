// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatNavPanelProvider, useChatNavPanel, useChatNavRoom, usePageNavFold } from "./useChatNavPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let panel: ReturnType<typeof useChatNavPanel> & ReturnType<typeof useChatNavRoom>;
let pageFold: ReturnType<typeof usePageNavFold>;
let folding = false;
function Probe() {
  panel = { ...useChatNavPanel(), ...useChatNavRoom() };
  return folding ? <PageFold /> : null;
}
function PageFold() {
  pageFold = usePageNavFold();
  return null;
}

const root = createRoot(document.createElement("div"));

beforeEach(() => {
  localStorage.clear();
  folding = false;
  act(() =>
    root.render(
      <ChatNavPanelProvider key={Math.random()}>
        <Probe />
      </ChatNavPanelProvider>,
    ),
  );
});
afterEach(() => act(() => root.render(null)));

describe("useChatNavPanel beside a viewer", () => {
  it("folds on a narrow chat body, comes back on release and persists nothing", () => {
    let gained = 0;
    act(() => {
      gained = panel.makeRoom(1000);
    });
    expect(gained).toBe(254);
    expect(panel.collapsed).toBe(true);
    expect(localStorage.getItem("chat-nav-panel-collapsed")).not.toBe("true");

    act(() => panel.releaseRoom());
    expect(panel.collapsed).toBe(false);
  });

  it("stays open when the chat body is wide enough", () => {
    act(() => {
      expect(panel.makeRoom(1200)).toBe(0);
    });
    expect(panel.collapsed).toBe(false);
  });

  it("keeps a panel the user folded after the viewer closes", () => {
    act(() => panel.toggle());
    act(() => {
      expect(panel.makeRoom(1000)).toBe(0);
    });
    act(() => panel.releaseRoom());
    expect(panel.collapsed).toBe(true);
  });

  it("respects a panel reopened by hand beside the viewer", () => {
    act(() => {
      panel.makeRoom(1000);
    });
    act(() => panel.toggle());
    expect(panel.collapsed).toBe(false);
    act(() => panel.releaseRoom());
    expect(panel.collapsed).toBe(false);
  });
});

describe("usePageNavFold", () => {
  const render = (withFold: boolean) => {
    folding = withFold;
    act(() =>
      root.render(
        <ChatNavPanelProvider>
          <Probe />
        </ChatNavPanelProvider>,
      ),
    );
  };

  it("folds for the page, persists nothing and unfolds when the page leaves", () => {
    render(true);
    act(() => pageFold.toggle());
    expect(panel.pageFolded).toBe(true);
    expect(pageFold.folded).toBe(true);
    expect(panel.collapsed).toBe(false);
    expect(localStorage.getItem("chat-nav-panel-collapsed")).not.toBe("true");

    render(false);
    expect(panel.pageFolded).toBe(false);
  });
});
