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

// The panel drawer: once a launcher opens a panel, the host mounts it in an
// InlineDrawer. A pane that renders its own header suppresses the drawer's title
// band so the two don't stack. (The launcher rail itself lives in
// CapabilityLauncherRail — see its own test.)

import { act, lazy } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CapabilitySidePanelHost } from "./CapabilitySidePanelHost";
import type { CapabilitySidePanelProps } from "./types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ entries: [] as unknown[] }));

const hasContent = vi.hoisted(() => ({ value: true }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// The restorer's three dependencies, so the drawer tests below are unaffected
// by it and the restore tests can drive it.
const dispatch = vi.hoisted(() => vi.fn());
const restore = vi.hoisted(() => ({ sessionId: "session-1", openPanels: [] as string[] }));

vi.mock("react-redux", () => ({ useDispatch: () => dispatch }));

vi.mock("./useOpenSessionId", () => ({ useOpenSessionId: () => restore.sessionId }));

vi.mock("./capabilityPanelMemory", () => ({
  wasPanelOpen: (_sessionId: string, panelKey: string) => restore.openPanels.includes(panelKey),
}));

vi.mock("./index", () => ({ capabilityUiPlugins: [] }));
vi.mock("./sidePanelRegistry", async (importActual) => ({
  ...(await importActual<typeof import("./sidePanelRegistry")>()),
  sidePanelsForCapabilities: () => state.entries,
}));

const navRoom = vi.hoisted(() => ({
  makeRoom: vi.fn(() => 254),
  releaseRoom: vi.fn(),
  onOpening: undefined as ((width: number) => number) | undefined,
}));
vi.mock("@core/hooks/useChatNavPanel", () => ({ useChatNavRoom: () => navRoom }));

vi.mock("@shared/atoms/IconButton/IconButton", () => ({
  default: ({
    icon,
    "aria-label": label,
    onClick,
    "aria-pressed": pressed,
  }: {
    icon: { type: string };
    "aria-label": string;
    onClick?: React.MouseEventHandler<HTMLButtonElement>;
    "aria-pressed"?: boolean;
  }) => <button data-icon={icon.type} aria-label={label} aria-pressed={pressed} onClick={onClick} />,
}));

vi.mock("@shared/molecules/InlineDrawer/InlineDrawer", () => ({
  // The real drawer keeps its children mounted while it animates closed.
  InlineDrawer: ({
    open,
    title,
    hideHeader,
    headerActions,
    fullWidth,
    onClose,
    resizable,
    children,
  }: {
    open: boolean;
    title: string;
    hideHeader?: boolean;
    headerActions?: React.ReactNode;
    fullWidth?: boolean;
    onClose: () => void;
    resizable: { onOpening: (width: number) => number };
    children: React.ReactNode;
  }) => {
    navRoom.onOpening = resizable.onOpening;
    return (
      <div data-drawer data-open={open} data-full-width={open && fullWidth}>
        {!hideHeader && (
          <div data-drawer-title>
            {title}
            {headerActions}
            <button aria-label="Close panel" onClick={onClose} />
          </div>
        )}
        {children}
      </div>
    );
  },
}));

function StubPanel({ headerActions }: CapabilitySidePanelProps) {
  return <div data-panel>{headerActions}</div>;
}

const entry = (
  capabilityId: string,
  icon: string,
  useHasContent: () => boolean = () => hasContent.value,
  ownsHeader = false,
) => ({
  capabilityId,
  widget: `${capabilityId}_pane`,
  Component: StubPanel,
  icon,
  useHasContent,
  ownsHeader,
});

const render = (activeKey: string | null = null) =>
  renderToStaticMarkup(
    <CapabilitySidePanelHost
      capabilityIds={["ppt_filler"]}
      activeKey={activeKey}
      onActiveKeyChange={() => undefined}
    />,
  );

describe("CapabilitySidePanelHost panel drawer", () => {
  beforeEach(() => {
    state.entries = [];
  });

  it("drops the drawer's own title band for a panel that renders one", () => {
    // Two stacked title rows - the drawer naming the panel, the pane naming the
    // artefact - said the same thing twice and ate the top of the column.
    state.entries = [entry("writable_document", "edit_document", () => true, true)];

    expect(render("writable_document:writable_document_pane")).not.toContain("data-drawer-title");
  });

  it("keeps the drawer's title band for a panel that has no header of its own", () => {
    state.entries = [entry("demo_echo", "chat", undefined, false)];

    expect(render("demo_echo:demo_echo_pane")).toContain("data-drawer-title");
  });

  it.each([false, true])("expands and restores the mounted file (pane owns header: %s)", (ownsHeader) => {
    state.entries = [entry("writable_document", "edit_document", () => true, ownsHeader), entry("demo_echo", "chat")];
    const key = "writable_document:writable_document_pane";
    const container = document.createElement("div");
    const root = createRoot(container);
    const show = (activeKey: string | null) =>
      act(() => {
        root.render(
          <CapabilitySidePanelHost
            capabilityIds={["writable_document"]}
            activeKey={activeKey}
            onActiveKeyChange={() => undefined}
          />,
        );
      });

    navRoom.makeRoom.mockClear();
    navRoom.releaseRoom.mockClear();
    show(key);
    const panel = container.querySelector("[data-panel]");
    const actions = ownsHeader ? panel : container.querySelector("[data-drawer-title]");
    const toggle = actions!.querySelector<HTMLButtonElement>('[aria-label="capability.expandPanelWidth"]')!;
    const drawer = container.querySelector("[data-drawer]");
    expect(container.querySelectorAll('[aria-label="capability.expandPanelWidth"]')).toHaveLength(1);
    expect(toggle.dataset.icon).toBe("fullscreen");

    act(() => toggle.click());
    expect(drawer?.getAttribute("data-full-width")).toBe("true");
    expect(toggle.dataset.icon).toBe("fullscreen_exit");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(navRoom.makeRoom).not.toHaveBeenCalled();
    expect(navRoom.releaseRoom).not.toHaveBeenCalled();
    expect(toggle.getAttribute("aria-label")).toBe("capability.restorePanelWidth");
    expect(container.querySelector("[data-panel]")).toBe(panel);

    act(() => toggle.click());
    expect(drawer?.getAttribute("data-full-width")).toBe("false");
    expect(container.querySelector("[data-panel]")).toBe(panel);

    act(() => toggle.click());
    restore.sessionId = "session-2";
    show(key);
    expect(drawer?.getAttribute("data-full-width")).toBe("false");
    restore.sessionId = "session-1";
    show("demo_echo:demo_echo_pane");
    expect(drawer?.getAttribute("data-full-width")).toBe("false");
    show(key);
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="capability.expandPanelWidth"]')!.click());
    show(null);
    show(key);
    expect(drawer?.getAttribute("data-full-width")).toBe("false");
    act(() => root.unmount());
  });
});

describe("CapabilitySidePanelHost — a widget shared by two capabilities", () => {
  it("opens the shared entry for the other capability's key, and renames the key to it", () => {
    state.entries = [{ ...entry("ppt_filler", "slideshow"), widget: "ppt_preview_pane" }];
    const onActiveKeyChange = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <CapabilitySidePanelHost
          capabilityIds={["ppt_filler", "ppt_builder"]}
          activeKey="ppt_builder:ppt_preview_pane"
          onActiveKeyChange={onActiveKeyChange}
        />,
      );
    });
    expect(container.querySelector('[data-drawer][data-open="true"]')).not.toBeNull();
    expect(onActiveKeyChange).toHaveBeenCalledWith("ppt_filler:ppt_preview_pane");
    act(() => root.unmount());
    container.remove();
  });
});

// A pane's first render can be a long synchronous task — the writable-document
// editor parses the whole document at mount — and anything synchronous while
// the drawer is sliding stops the slide dead: a large document made the panel
// snap open instead of animating. So the drawer animates empty, and the panel
// mounts once it has landed.
describe("CapabilitySidePanelHost — the drawer animates before the panel mounts", () => {
  let container: HTMLDivElement;
  let root: Root;

  const KEY = "writable_document:writable_document_pane";
  const OTHER = "demo_echo:demo_echo_pane";

  const show = (activeKey: string | null) =>
    act(() => {
      root.render(
        <CapabilitySidePanelHost
          capabilityIds={["writable_document"]}
          activeKey={activeKey}
          onActiveKeyChange={() => undefined}
        />,
      );
    });

  const slideEnds = () =>
    act(() => {
      vi.advanceTimersByTime(250);
    });

  const drawerIsOpen = () => container.querySelector('[data-drawer][data-open="true"]') !== null;
  const panelIsMounted = () => container.querySelector("[data-panel]") !== null;
  const isLoadingShown = () => container.querySelector("[data-pane-loading]") !== null;

  beforeEach(() => {
    vi.useFakeTimers();
    state.entries = [entry("writable_document", "edit_document", () => true, true), entry("demo_echo", "chat")];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    show(null);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it("opens the drawer empty, then mounts the panel once the slide has landed", () => {
    show(KEY);

    expect(drawerIsOpen()).toBe(true);
    expect(panelIsMounted()).toBe(false);

    slideEnds();

    expect(panelIsMounted()).toBe(true);
  });

  // The Suspense fallback only covers a chunk in flight — the first open of a
  // page load. Every open after that resolves without suspending, so without a
  // placeholder of its own the drawer would slide open showing nothing at all.
  it("shows the loading placeholder for the whole slide, whether or not a chunk is in flight", () => {
    show(KEY);

    expect(isLoadingShown()).toBe(true);

    slideEnds();

    expect(isLoadingShown()).toBe(false);
    expect(panelIsMounted()).toBe(true);
  });

  it("shows nothing at all while the drawer is closed", () => {
    expect(isLoadingShown()).toBe(false);
  });

  it("swaps immediately between two panels — the drawer is already open, nothing is sliding", () => {
    show(KEY);
    slideEnds();

    show(OTHER);

    expect(panelIsMounted()).toBe(true);
  });

  it("keeps the panel mounted through the closing slide, then drops it", () => {
    show(KEY);
    slideEnds();

    show(null);
    expect(panelIsMounted()).toBe(true);

    slideEnds();
    expect(panelIsMounted()).toBe(false);
  });

  it("makes room for a viewer the user opens, and gives it back on close", () => {
    navRoom.makeRoom.mockClear();
    navRoom.releaseRoom.mockClear();
    show(KEY);
    expect(navRoom.onOpening?.(1000)).toBe(254);
    expect(navRoom.makeRoom).toHaveBeenCalledWith(1000);

    show(null);
    expect(navRoom.releaseRoom).toHaveBeenCalledOnce();
  });

  it("keeps the nav panel for a viewer coming back with its conversation", () => {
    navRoom.makeRoom.mockClear();
    restore.openPanels = [KEY];
    show(KEY);
    expect(navRoom.onOpening?.(1000)).toBe(0);
    expect(navRoom.makeRoom).not.toHaveBeenCalled();
    restore.openPanels = [];
  });

  it("does not mount the panel if the drawer is closed again mid-slide", () => {
    show(KEY);
    show(null);
    slideEnds();

    expect(panelIsMounted()).toBe(false);
  });
});

// Restoring a panel used to be one capability's private business: writable_document
// shipped a `sessionProbes` entry and nothing else did, so the HTML viewer's open
// state was recorded and never read back. The host restores every declared panel
// from the same record, over the `useHasContent` each one already declares.
describe("CapabilitySidePanelHost — restoring whichever panel was left open", () => {
  let container: HTMLDivElement;
  let root: Root;

  const TEXT = "writable_document:writable_document_pane";
  const HTML = "html_artifact:html_artifact_pane";

  const mount = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <CapabilitySidePanelHost
          capabilityIds={["writable_document"]}
          activeKey={null}
          onActiveKeyChange={() => undefined}
        />,
      );
    });
  };

  const rerender = () =>
    act(() => {
      root.render(
        <CapabilitySidePanelHost
          capabilityIds={["writable_document"]}
          activeKey={null}
          onActiveKeyChange={() => undefined}
        />,
      );
    });

  const requestedPanels = () =>
    dispatch.mock.calls.map(
      ([action]: [{ payload: { capabilityId: string; widget: string } }]) =>
        `${action.payload.capabilityId}:${action.payload.widget}`,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    dispatch.mockClear();
    restore.sessionId = "session-1";
    restore.openPanels = [];
    hasContent.value = true;
    state.entries = [entry("writable_document", "edit_document"), entry("html_artifact", "html")];
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it("restores the HTML viewer from the same record as the text one — no per-capability wiring", () => {
    restore.openPanels = [HTML];
    mount();

    expect(requestedPanels()).toEqual([HTML]);
  });

  it("restores only the panel that was left open", () => {
    restore.openPanels = [TEXT];
    mount();

    expect(requestedPanels()).toEqual([TEXT]);
  });

  it("restores nothing for a conversation with no record", () => {
    mount();

    expect(requestedPanels()).toEqual([]);
  });

  // Content arrives asynchronously — a list that has not landed, a card that has
  // not replayed. Concluding "nothing to show" on the first render would mean
  // never restoring anything.
  it("waits for the content rather than concluding it is absent", () => {
    restore.openPanels = [TEXT];
    hasContent.value = false;
    mount();

    expect(requestedPanels()).toEqual([]);

    hasContent.value = true;
    rerender();

    expect(requestedPanels()).toEqual([TEXT]);
  });

  it("decides once per conversation — a later content change does not re-open it", () => {
    restore.openPanels = [TEXT];
    mount();
    dispatch.mockClear();

    hasContent.value = false;
    rerender();
    hasContent.value = true;
    rerender();

    expect(requestedPanels()).toEqual([]);
  });

  // The detour matters: an intervening conversation that never had content takes
  // no decision, so remembering only which session was decided would leave the
  // marker on the first one and read the return as already handled.
  it("restores again on the way back, after a conversation that had nothing", () => {
    restore.openPanels = [TEXT];
    mount();
    dispatch.mockClear();

    restore.sessionId = "session-2";
    hasContent.value = false;
    rerender();

    restore.sessionId = "session-1";
    hasContent.value = true;
    rerender();

    expect(requestedPanels()).toEqual([TEXT]);
  });

  it("decides again for another conversation", () => {
    restore.openPanels = [TEXT];
    mount();
    dispatch.mockClear();

    restore.sessionId = "session-2";
    rerender();

    expect(requestedPanels()).toEqual([TEXT]);
  });
});

// After a deploy, an old tab's pane chunk is gone: the failure must stay in the
// drawer instead of replacing the whole chat page with the router's error page.
describe("CapabilitySidePanelHost — a pane that fails to load", () => {
  let container: HTMLDivElement;
  let root: Root;

  const KEY = "writable_document:writable_document_pane";
  const OTHER = "demo_echo:demo_echo_pane";

  const onActiveKeyChange = vi.fn();
  const show = (activeKey: string | null) =>
    act(async () => {
      root.render(
        <CapabilitySidePanelHost
          capabilityIds={["writable_document"]}
          activeKey={activeKey}
          onActiveKeyChange={onActiveKeyChange}
        />,
      );
    });

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = lazy<typeof StubPanel>(() =>
      Promise.reject(new Error("Failed to fetch dynamically imported module")),
    );
    state.entries = [{ ...entry("writable_document", "edit_document"), Component: Broken }, entry("demo_echo", "chat")];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("shows the load-failure message inside the drawer", async () => {
    await show(KEY);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toBe("capability.panelLoadFailed");
    expect(container.querySelector("[data-drawer]")).not.toBeNull();
  });

  it("restores a closable drawer when an expanded pane owning its header fails", async () => {
    let fail = false;
    function FailingPane(props: CapabilitySidePanelProps) {
      if (fail) throw new Error("Pane render failed");
      return <StubPanel {...props} />;
    }
    state.entries = [{ ...entry("writable_document", "edit_document", () => true, true), Component: FailingPane }];
    await show(KEY);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="capability.expandPanelWidth"]')!.click(),
    );
    expect(container.querySelector("[data-drawer]")?.getAttribute("data-full-width")).toBe("true");
    fail = true;
    await show(KEY);
    expect(container.querySelector("[data-drawer]")?.getAttribute("data-full-width")).toBe("false");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="common.close"]')!.click());
    expect(onActiveKeyChange).toHaveBeenCalledWith(null);

    fail = false;
    restore.sessionId = "session-after-failure";
    await show(KEY);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("[data-panel]")).not.toBeNull();
    restore.sessionId = "session-1";
  });

  it("keeps a close action when a pane owning its header fails on its first render", async () => {
    function BrokenPane() {
      throw new Error("Unavailable chunk");
    }
    state.entries = [{ ...entry("writable_document", "edit_document", () => true, true), Component: BrokenPane }];
    await show(KEY);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="common.close"]')!.click());
    expect(onActiveKeyChange).toHaveBeenCalledWith(null);
  });

  it("recovers when another panel is opened", async () => {
    await show(KEY);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    await show(OTHER);

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("[data-panel]")).not.toBeNull();
  });
});
