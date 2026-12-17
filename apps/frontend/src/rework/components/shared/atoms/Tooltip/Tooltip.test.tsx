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

// Coverage: the tooltip content portals to the originating .fred-ui root, or
// retains document.body for legacy application callers without that root, instead of
// rendering as a descendant of its trigger, so an ancestor's
// `overflow: hidden`/`scroll` (e.g. DataTable's scroll body) can never clip
// it — this is the regression a trigger near the top of such a container hit
// (the content popped upward with nowhere to go and got cut to an
// unreadable sliver). Also covers show/hide on hover and focus, and that it
// isn't rendered at all beforehand (nothing to clip when not shown).
//
// React delegates onMouseEnter/onMouseLeave/onFocus/onBlur from the
// non-bubbling native events (mouseenter/mouseleave/focus/blur) onto
// bubbling ones (mouseover/mouseout/focusin/focusout) dispatched at the
// root — so tests drive those, not the non-bubbling events the JSX prop
// names suggest.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tooltip } from "./Tooltip";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function renderTooltip() {
  act(() => {
    root.render(
      <Tooltip text="Preview">
        <button>Trigger</button>
      </Tooltip>,
    );
  });
  return container.querySelector("button") as HTMLButtonElement;
}

describe("Tooltip", () => {
  // A hint too long for one line and a panel bringing its own layout need
  // opposite things from the container: the first keeps the standard padding
  // and wraps, the second gets out of the way. Callers used to restate the
  // first by hand, which is how one of them ended up red and 420px wide.
  it("tells a text hint apart from a panel that owns its layout", () => {
    const classesFor = (content: React.ReactNode) => {
      act(() => {
        root.render(
          <Tooltip content={content}>
            <button>Trigger</button>
          </Tooltip>,
        );
      });
      act(() => {
        (container.querySelector("button") as HTMLButtonElement).dispatchEvent(
          new MouseEvent("mouseover", { bubbles: true }),
        );
      });
      const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
      return panel.className;
    };

    expect(classesFor("A sentence that has to wrap")).toContain("prose");
    expect(classesFor(<div>A panel</div>)).toContain("rich");
  });

  it("does not render the tooltip content until hovered", () => {
    renderTooltip();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("portals the tooltip content onto document.body, outside the trigger's own subtree", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(container.contains(tooltip)).toBe(false);
    expect(document.body.contains(tooltip)).toBe(true);
  });

  it("hides the tooltip again on mouse leave", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("waits its open delay on hover, and never shows when the pointer leaves first", () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <Tooltip text="Preview" openDelayMs={600}>
            <button>Trigger</button>
          </Tooltip>,
        );
      });
      const trigger = container.querySelector("button") as HTMLButtonElement;
      const hover = () => act(() => void trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
      hover();
      act(() => void vi.advanceTimersByTime(300));
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      act(() => {
        trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
      });
      act(() => void vi.advanceTimersByTime(600));
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      hover();
      act(() => void vi.advanceTimersByTime(600));
      expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the tooltip on keyboard focus (Tab navigation) and links it via aria-describedby", () => {
    const trigger = renderTooltip();
    act(() => {
      // Real Tab navigation always fires a keydown before the resulting focus.
      trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(trigger.getAttribute("aria-describedby")).toBe(tooltip?.id);
  });

  it("hides the tooltip on blur", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("does not show the tooltip for the lingering focus a mouse click leaves behind", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("keeps the tooltip visible on mouse leave while keyboard focus remains", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("keeps the tooltip visible on blur while still hovered", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  // Regression (#2384): a rich content panel opening BELOW its trigger used to
  // be placed at `trigger.bottom + gap` with no lower bound, so a trigger near
  // the top of the page — which has no room above either — rendered the panel
  // past the viewport's bottom edge, its internal scrollbar out of reach.
  it("keeps a panel that opens below fully inside the viewport", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>A long failure detail</div>}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    // The WRAPPER span is what Tooltip measures, not the child.
    const wrapper = container.firstElementChild as HTMLElement;
    // No room above for a 300px panel, and not enough left below it either —
    // the squeeze a trigger high on a long page lands in.
    wrapper.getBoundingClientRect = () =>
      ({ top: 130, bottom: 150, left: 40, right: 100, width: 60, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;

    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 300 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // Unclamped this would sit at 154, putting its bottom edge at 454 in a
    // 400px viewport.
    expect(parseFloat(panel.style.top)).toBeLessThanOrEqual(400 - 4 - 300);
    expect(parseFloat(panel.style.top)).toBeGreaterThanOrEqual(4);
  });

  it("measures wrapping text from the same corner, so sibling triggers get panels at the same height", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 800, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });
    act(() => {
      root.render(
        <Tooltip content="A sentence long enough to wrap onto several short lines.">
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 300, bottom: 320, left: 400, right: 460, width: 60, height: 20 }) as DOMRect;
    act(() => {
      (container.querySelector("button") as HTMLButtonElement).dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true }),
      );
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    // Wrapped at the 250px limit from the measuring corner it is 60px tall; any
    // other limit or position would give another height.
    panel.getBoundingClientRect = () =>
      ({
        width: 250,
        height: panel.style.left === "0px" && panel.style.top === "0px" && panel.style.maxWidth === "250px" ? 60 : 140,
      }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    // 300 (trigger top) - 4 (gap) - 60 (height measured at the corner).
    expect(parseFloat(panel.style.top)).toBe(236);
    // Measured in place, then moved where it belongs, keeping the width it was measured at.
    expect(parseFloat(panel.style.left)).toBe(305);
    expect(panel.style.maxWidth).toBe("250px");
  });

  it("stays open while the pointer moves into an interactive panel", () => {
    vi.useFakeTimers();
    try {
      act(() => {
        root.render(
          <Tooltip interactive content={<button>Copy</button>}>
            <button>Trigger</button>
          </Tooltip>,
        );
      });
      const trigger = container.querySelector("button") as HTMLButtonElement;
      act(() => {
        trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
      expect(panel).not.toBeNull();

      // Leaving the trigger *for the panel* must not dismiss it — otherwise the
      // copy button inside could never be reached, which is the whole point of
      // the interactive mode.
      act(() => {
        trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: panel }));
        panel.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(1000);
      });
      expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

      // Leaving the panel itself does close it, after the grace delay.
      act(() => {
        panel.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
        vi.advanceTimersByTime(1000);
      });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still dismisses immediately when it is not interactive", () => {
    // The default stays a plain hint: no lingering, no swallowed clicks.
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("caps a panel taller than the screen instead of letting it spill", () => {
    // Clamping `top` cannot save a panel bigger than the viewport — it would
    // spill past whichever edge it was pushed toward. The cap is what makes the
    // clamp always solvable.
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 300, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Very long detail</div>}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 200, bottom: 220, left: 150, right: 200, width: 50, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 900, height: 900 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(parseFloat(panel.style.maxHeight)).toBe(400 - 8);
    expect(parseFloat(panel.style.maxWidth)).toBe(300 - 8);
    // A panel as wide as the viewport can only sit at the margin.
    expect(parseFloat(panel.style.left)).toBe(4);
  });

  it("anchors by the top edge even when opening above, so a bad measurement cannot clip it", () => {
    // Regression (#2384, found live): the panel used to be placed by its BOTTOM
    // edge via translateY(-100%). A height measured smaller than what finally
    // rendered then grew the panel upward, past the top of the window, with its
    // title and first lines unreachable. Anchoring the top makes `top >= margin`
    // structural rather than a consequence of measuring correctly.
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    // Room above for a 300px panel, so it opens upward.
    wrapper.getBoundingClientRect = () =>
      ({ top: 350, bottom: 370, left: 400, right: 460, width: 60, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 300 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // Both coordinates are the panel's own edges: no transform to reason about.
    expect(parseFloat(panel.style.top)).toBe(46);
    expect(panel.style.transform).toBe("");
    // Centred on the trigger: 400 + 60/2 - 200/2.
    expect(parseFloat(panel.style.left)).toBe(330);
  });

  it("centres on the trigger, and shifts only as far as the edge demands", () => {
    // The default placement. A wide panel on a small trigger near the edge was
    // the case the old left-aligned rule existed for: centring plus the clamp
    // handles it, and everywhere else the panel sits where it is expected.
    Object.defineProperty(document.documentElement, "clientHeight", { value: 800, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    const leftFor = (triggerLeft: number, triggerWidth: number) => {
      act(() => {
        root.render(
          <Tooltip content={<div>Detail</div>}>
            <button>Trigger</button>
          </Tooltip>,
        );
      });
      const wrapper = container.firstElementChild as HTMLElement;
      wrapper.getBoundingClientRect = () =>
        ({
          top: 400,
          bottom: 420,
          left: triggerLeft,
          right: triggerLeft + triggerWidth,
          width: triggerWidth,
          height: 20,
        }) as DOMRect;
      act(() => {
        (container.querySelector("button") as HTMLButtonElement).dispatchEvent(
          new MouseEvent("mouseover", { bubbles: true }),
        );
      });
      const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
      panel.getBoundingClientRect = () => ({ width: 250, height: 60 }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      return parseFloat(panel.style.left);
    };

    // Room on both sides: dead centre. 500 + 20/2 - 250/2.
    expect(leftFor(500, 20)).toBe(385);
    // A 12px marker hard against the left edge: shifted to the margin, never
    // off-screen, and no further than it has to be.
    expect(leftFor(6, 12)).toBe(4);
    // And against the right edge: 1000 - 4 - 250.
    expect(leftFor(982, 12)).toBe(746);
  });

  it("keeps a panel too tall to sit above fully on screen", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 350, bottom: 370, left: 400, right: 460, width: 60, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 380 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    const top = parseFloat(panel.style.top);
    expect(top).toBeGreaterThanOrEqual(4);
    expect(top + 380).toBeLessThanOrEqual(400 - 4);
  });

  it("places a right-placed panel beside the trigger, vertically centred", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>} placement="right" gapPx={12}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    // A trigger against the left edge — the outline rail's case.
    wrapper.getBoundingClientRect = () =>
      ({ top: 190, bottom: 210, left: 12, right: 44, width: 32, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 100 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // 12 (trigger left) + 32 (trigger width) + 12 (gap).
    expect(parseFloat(panel.style.left)).toBe(56);
    // 200 (trigger centre) - 50 (half the panel).
    expect(parseFloat(panel.style.top)).toBe(150);
  });

  it("flips a right-placed panel to the left when there is no room", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>} placement="right" gapPx={12}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 190, bottom: 210, left: 900, right: 932, width: 32, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 100 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // 900 - 12 - 200: to the left, since 944 + 200 overflows a 1000px viewport.
    expect(parseFloat(panel.style.left)).toBe(688);
  });

  // Leaving the window produces no mouseleave, so a tooltip hovered at the
  // moment of an alt-tab stayed open on return — and, its own leave event
  // having been lost, stayed open next to the next one hovered.
  it("closes when the window loses focus", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("closes when the page is hidden", () => {
    const trigger = renderTooltip();
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    hidden.mockRestore();
  });

  // `gapPx` exists for a panel that reads as its own card rather than a hint
  // stuck to its trigger — the conversation outline rail's preview tile.
  it("honours a custom gap on both axes of a left-placed panel", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>} placement="left" gapPx={12}>
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 190, bottom: 210, left: 400, right: 420, width: 20, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 100 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // 400 (trigger left) - 12 (gap) - 200 (panel width).
    expect(parseFloat(panel.style.left)).toBe(188);
    // Still vertically centred on the trigger: 200 (centre) - 50 (half height).
    expect(parseFloat(panel.style.top)).toBe(150);
  });

  it("keeps its default gap when none is given", () => {
    Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });

    act(() => {
      root.render(
        <Tooltip content={<div>Detail</div>} placement="left">
          <button>Trigger</button>
        </Tooltip>,
      );
    });
    const wrapper = container.firstElementChild as HTMLElement;
    wrapper.getBoundingClientRect = () =>
      ({ top: 190, bottom: 210, left: 400, right: 420, width: 20, height: 20 }) as DOMRect;
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    panel.getBoundingClientRect = () => ({ width: 200, height: 100 }) as DOMRect;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    // 400 - 4 - 200: the 4px default every other tooltip in the app relies on.
    expect(parseFloat(panel.style.left)).toBe(196);
  });

  it("preserves an existing description, portals to a themed root, and dismisses on Escape", () => {
    act(() =>
      root.render(
        <div className="fred-ui" data-theme="dark">
          <Tooltip text="Preview">
            <button aria-describedby="existing-help">Trigger</button>
          </Tooltip>
        </div>,
      ),
    );
    const trigger = container.querySelector("button") as HTMLButtonElement;
    expect(trigger.getAttribute("aria-describedby")?.split(" ")).toContain("existing-help");
    act(() => trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    const panel = document.querySelector('[role="tooltip"]') as HTMLElement;
    expect(container.querySelector(".fred-ui")?.contains(panel)).toBe(true);
    expect(trigger.getAttribute("aria-describedby")?.split(" ")).toContain(panel.id);
    act(() => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
});

it("attaches without a wrapper and preserves the trigger ref, handlers and existing description", () => {
  const onClick = vi.fn();
  const onMouseEnter = vi.fn();
  const cleanup = vi.fn();
  const ref = vi.fn(() => cleanup);
  act(() =>
    root.render(
      <Tooltip content="Details" asChild>
        <button ref={ref} onClick={onClick} onMouseEnter={onMouseEnter} aria-describedby="existing">
          Action
        </button>
      </Tooltip>,
    ),
  );
  const trigger = container.querySelector("button")!;
  expect(container.firstElementChild).toBe(trigger);
  expect(ref).toHaveBeenCalledWith(trigger);
  act(() => trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(onMouseEnter).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Details");
  expect(trigger.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
  expect(trigger.getAttribute("aria-describedby")).toContain("existing");
  act(() => trigger.click());
  expect(onClick).toHaveBeenCalledOnce();
  act(() => root.render(null));
  expect(cleanup).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it("cleans up an editor-owned trigger without replacing it or its description", () => {
  const trigger = document.createElement("button");
  trigger.setAttribute("aria-describedby", "existing");
  document.body.append(trigger);
  act(() => root.render(<Tooltip target={trigger} content="Skill details" />));
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
    trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Skill details");
  act(() => root.render(null));
  expect(trigger.getAttribute("aria-describedby")).toBe("existing");
  act(() => trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  trigger.remove();
});
