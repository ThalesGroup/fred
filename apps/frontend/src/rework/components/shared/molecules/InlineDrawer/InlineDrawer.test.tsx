// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { InlineDrawer } from "./InlineDrawer";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("sizes an opening on the parent width plus what onOpening frees", () => {
  localStorage.clear();
  window.innerWidth = 4000;
  const parent = document.createElement("div");
  Object.defineProperty(parent, "clientWidth", { value: 1000 });
  document.body.appendChild(parent);
  const root = createRoot(parent);
  const onOpening = vi.fn(() => 254);

  act(() =>
    root.render(
      <InlineDrawer
        open
        onClose={() => {}}
        title="Viewer"
        layout="push"
        resizable={{ persistKey: "test-drawer", openFraction: 0.5, maxViewportFraction: 1, onOpening }}
      >
        content
      </InlineDrawer>,
    ),
  );

  expect(onOpening).toHaveBeenCalledWith(1000);
  expect(parent.innerHTML).toContain("627px");
  act(() => root.unmount());
  parent.remove();
});

it("keeps a rail launcher available when its content is collapsed", () => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const root = createRoot(parent);
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const render = (open: boolean) =>
    act(() =>
      root.render(
        <InlineDrawer
          open={open}
          onOpen={onOpen}
          onClose={onClose}
          title="File browser"
          layout="rail"
          railExpandLabel="Open file browser"
          railCollapseLabel="Collapse file browser"
        >
          Folder tree
        </InlineDrawer>,
      ),
    );

  render(true);
  expect(parent.textContent).toContain("Folder tree");
  act(() => parent.querySelector<HTMLButtonElement>('button[aria-label="Collapse file browser"]')!.click());
  expect(onClose).toHaveBeenCalledOnce();

  render(false);
  expect(parent.querySelector("aside")?.hasAttribute("aria-hidden")).toBe(false);
  expect(parent.textContent).not.toContain("Folder tree");
  act(() => parent.querySelector<HTMLButtonElement>('button[aria-label="Open file browser"]')!.click());
  expect(onOpen).toHaveBeenCalledOnce();

  render(true);
  expect(parent.textContent).toContain("Folder tree");
  act(() => root.unmount());
  parent.remove();
});

function PanelHost() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" id="trigger" onClick={() => setOpen((value) => !value)}>
        See the exchange
      </button>
      <InlineDrawer open={open} onClose={() => setOpen(false)} title="Exchange" closeLabel="Close" layout="push">
        <button type="button">In the panel</button>
      </InlineDrawer>
    </div>
  );
}

it("moves focus into a push panel on open and gives it back to its trigger on close", () => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const root = createRoot(parent);
  act(() => root.render(<PanelHost />));
  const trigger = parent.querySelector<HTMLButtonElement>("#trigger")!;
  // Browsers ignore focus() on a body without tabindex; happy-dom moves focus to it, which
  // undoes the focus React restores after the close commit.
  const bodyFocus = vi.spyOn(document.body, "focus").mockImplementation(() => {});
  const focus = vi.spyOn(HTMLElement.prototype, "focus");

  // Opened by a click: focus lands on the panel's first control, its close button, without a ring.
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    trigger.focus();
    trigger.click();
  });
  const close = parent.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
  expect(document.activeElement).toBe(close);
  expect(focus.mock.lastCall?.[0]).toMatchObject({ focusVisible: false });
  act(() => close.click());
  expect(document.activeElement).toBe(trigger);

  // Opened from the keyboard: focus goes in and comes back with its ring.
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    trigger.click();
  });
  expect(document.activeElement).toBe(close);
  act(() => {
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(trigger);
  expect(focus.mock.lastCall?.[0]).toMatchObject({ focusVisible: true });

  focus.mockRestore();
  bodyFocus.mockRestore();
  act(() => root.unmount());
  parent.remove();
});

it("expands without resizing or remounting and restores the dragged width", () => {
  localStorage.clear();
  window.innerWidth = 2000;
  const parent = document.createElement("div");
  Object.defineProperty(parent, "clientWidth", { value: 1000 });
  document.body.appendChild(parent);
  const root = createRoot(parent);
  const onOpening = vi.fn(() => 0);
  const render = (fullWidth: boolean, open = true) =>
    act(() =>
      root.render(
        <InlineDrawer
          open={open}
          fullWidth={fullWidth}
          title="Document"
          onClose={() => {}}
          layout="push"
          resizable={{ persistKey: "expanded", openFraction: 0.5, maxViewportFraction: 1, onOpening }}
        >
          <input aria-label="Draft" defaultValue="Unsaved text" />
        </InlineDrawer>,
      ),
    );
  render(false);
  const aside = parent.querySelector("aside")!;
  const input = parent.querySelector("input")!;
  const handle = parent.querySelector<HTMLElement>('[role="separator"]')!;
  vi.spyOn(aside, "getBoundingClientRect").mockReturnValue({ right: 1000 } as DOMRect);
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  act(() => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
    handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 380 }));
    handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
  });
  const savedWidth = localStorage.getItem("inline-drawer:expanded:width");
  expect(aside.style.getPropertyValue("--drawer-width")).toContain("620px");
  render(true);
  expect(aside.dataset.fullWidth).toBe("true");
  expect(parent.querySelector('[role="separator"]')).toBeNull();
  expect(parent.querySelector("input")).toBe(input);
  render(false);
  expect(aside.dataset.fullWidth).toBeUndefined();
  expect(aside.style.getPropertyValue("--drawer-width")).toContain("620px");
  expect(localStorage.getItem("inline-drawer:expanded:width")).toBe(savedWidth);
  expect(onOpening).toHaveBeenCalledOnce();
  expect(parent.querySelector("input")).toBe(input);
  render(true, false);
  expect(aside.dataset.fullWidth).toBeUndefined();
  act(() => root.unmount());
  parent.remove();
});
