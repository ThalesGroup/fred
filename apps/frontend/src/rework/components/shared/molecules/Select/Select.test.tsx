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

// Regression coverage: Home/End previously jumped straight to index 0 / the
// last index regardless of whether that option was disabled. Confirmed
// mechanism: `handleTriggerKeyDown`'s Home/End cases called
// `setActiveIndex(0)` / `setActiveIndex(options.length - 1)` directly. Fixed
// to walk to the first/last *enabled* option, matching the arrow-key
// disabled-skip behavior that already existed.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import Select from "./Select.tsx";
import type { OptionModel } from "@models/Option.model.ts";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(ui);
  });
}

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function trigger(): HTMLButtonElement {
  return container.querySelector("button") as HTMLButtonElement;
}

function pressKey(key: string) {
  act(() => {
    trigger().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function mockMenuGeometry() {
  const original = Element.prototype.getBoundingClientRect;
  const rectangles = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("role") === "listbox") {
      Object.defineProperties(this, {
        clientHeight: { value: 100, configurable: true },
        clientTop: { value: 1, configurable: true },
      });
      return new DOMRect(0, 99, 200, 102);
    }
    if (this.parentElement?.getAttribute("role") === "listbox") {
      const list = this.parentElement;
      const index = [...list.children].indexOf(this);
      return new DOMRect(0, 100 + index * 60 - list.scrollTop, 200, 60);
    }
    return original.call(this);
  });
  const ancestorScroll = vi.spyOn(Element.prototype, "scrollIntoView");
  return {
    ancestorScroll,
    restore: () => {
      rectangles.mockRestore();
      ancestorScroll.mockRestore();
    },
  };
}

function activeDescendantLabel(options: OptionModel<string>[]): string | undefined {
  const id = trigger().getAttribute("aria-activedescendant");
  if (!id) return undefined;
  const value = id.split("-opt-")[1];
  return options.find((o) => String(o.value) === value)?.label;
}

describe("Select accessible name", () => {
  const OPTS: OptionModel<string>[] = [
    { value: "a", key: "a", label: "Alphabetical" },
    { value: "b", key: "b", label: "Recently created" },
  ];

  it("names the trigger from ariaLabel when no visible label is rendered", () => {
    // Without it the button falls back to its own content, so a screen reader
    // announces the current value with no hint of what the control does.
    render(<Select<string> size="small" options={OPTS} value="a" onChange={() => {}} ariaLabel="Sort" />);

    expect(container.querySelector("label")).toBeNull();
    expect(trigger().getAttribute("aria-label")).toBe("Sort");
  });

  it("sets no aria-label when the prop is omitted, leaving a visible label to name it", () => {
    render(<Select<string> size="small" options={OPTS} value="a" onChange={() => {}} label="Sort" />);

    expect(trigger().hasAttribute("aria-label")).toBe(false);
    expect(container.querySelector("label")?.getAttribute("for")).toBe(trigger().id);
  });
});

describe("Select option keys remain opaque DOM IDs", () => {
  it("opens and scrolls to a colon-bearing key, then navigates and selects the period-bearing key", () => {
    const onChange = vi.fn();
    const options: OptionModel<string>[] = [
      { key: "team:alpha", value: "alpha", label: "Alpha" },
      { key: "team.alpha", value: "beta", label: "Beta" },
    ];
    const scroll = mockMenuGeometry();
    try {
      render(<Select options={options} onChange={onChange} size="medium" />);
      expect(() => pressKey("ArrowDown")).not.toThrow();
      const firstId = trigger().getAttribute("aria-activedescendant");
      expect(firstId).toContain("team:alpha");
      const list = document.querySelector('ul[role="listbox"]') as HTMLUListElement;
      expect(list.contains(document.getElementById(firstId!))).toBe(true);
      expect(list.scrollTop).toBe(0);

      pressKey("ArrowDown");
      const secondId = trigger().getAttribute("aria-activedescendant");
      expect(secondId).toContain("team.alpha");
      expect(list.contains(document.getElementById(secondId!))).toBe(true);
      expect(list.scrollTop).toBe(20);
      pressKey("Home");
      expect(list.scrollTop).toBe(0);
      pressKey("End");
      expect(list.scrollTop).toBe(20);
      expect(scroll.ancestorScroll).not.toHaveBeenCalled();
      pressKey("Enter");
      expect(onChange).toHaveBeenCalledExactlyOnceWith("beta");
    } finally {
      scroll.restore();
    }
  });

  it("opens and scrolls to a period-bearing key before Enter selects its generic value", () => {
    const value = { team: "alpha" };
    const onChange = vi.fn();
    const scroll = mockMenuGeometry();
    try {
      render(<Select options={[{ key: "team.alpha", value, label: "Alpha" }]} onChange={onChange} size="small" />);
      expect(() => pressKey("ArrowDown")).not.toThrow();
      const activeId = trigger().getAttribute("aria-activedescendant");
      const list = document.querySelector('ul[role="listbox"]') as HTMLUListElement;
      expect(list.contains(document.getElementById(activeId!))).toBe(true);
      expect(list.scrollTop).toBe(0);
      expect(scroll.ancestorScroll).not.toHaveBeenCalled();
      pressKey("Enter");
      expect(onChange).toHaveBeenCalledExactlyOnceWith(value);
    } finally {
      scroll.restore();
    }
  });

  it("scrolls only the active option in each owning menu when two menus are mounted", () => {
    const scroll = mockMenuGeometry();
    try {
      render(
        <>
          <Select options={[{ key: "team.alpha", value: "first", label: "First" }]} onChange={() => {}} size="small" />
          <Select
            options={[{ key: "team.alpha", value: "second", label: "Second" }]}
            onChange={() => {}}
            size="small"
          />
        </>,
      );
      const triggers = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]')];
      for (const button of triggers) {
        act(() =>
          button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })),
        );
      }
      const lists = [...document.querySelectorAll<HTMLUListElement>('ul[role="listbox"]')];
      expect(lists).toHaveLength(2);
      expect(lists.map((list) => list.scrollTop)).toEqual([0, 0]);
      expect(scroll.ancestorScroll).not.toHaveBeenCalled();
      expect(lists[0].contains(document.getElementById(triggers[0].getAttribute("aria-activedescendant")!))).toBe(true);
      expect(lists[1].contains(document.getElementById(triggers[1].getAttribute("aria-activedescendant")!))).toBe(true);
    } finally {
      scroll.restore();
    }
  });
});

describe("Select keyboard navigation — disabled options", () => {
  it("Home selects the first enabled option when the literal first option is disabled", () => {
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A", disabled: true },
      { key: "b", value: "b", label: "B" },
      { key: "c", value: "c", label: "C" },
    ];
    render(<Select options={options} onChange={() => {}} size="medium" />);

    pressKey("ArrowDown"); // open
    pressKey("End");
    pressKey("Home");

    expect(activeDescendantLabel(options)).toBe("B");
  });

  it("End selects the last enabled option when the literal last option is disabled", () => {
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A" },
      { key: "b", value: "b", label: "B" },
      { key: "c", value: "c", label: "C", disabled: true },
    ];
    render(<Select options={options} onChange={() => {}} size="medium" />);

    pressKey("ArrowDown"); // open, active = A
    pressKey("End");

    expect(activeDescendantLabel(options)).toBe("B");
  });

  it("does not crash and leaves no active descendant when every option is disabled", () => {
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A", disabled: true },
      { key: "b", value: "b", label: "B", disabled: true },
    ];
    render(<Select options={options} onChange={() => {}} size="medium" />);

    expect(() => {
      pressKey("ArrowDown"); // open
      pressKey("Home");
      pressKey("End");
      pressKey("ArrowDown");
    }).not.toThrow();

    expect(trigger().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("opening with a disabled selected option activates the first enabled option instead", () => {
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A", disabled: true },
      { key: "b", value: "b", label: "B" },
    ];
    render(<Select options={options} value="a" onChange={() => {}} size="medium" />);

    pressKey("ArrowDown"); // open

    expect(activeDescendantLabel(options)).toBe("B");
  });

  it("Enter/Space cannot activate a disabled option", () => {
    const onChange = vi.fn();
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A", disabled: true },
      { key: "b", value: "b", label: "B" },
    ];
    render(<Select options={options} onChange={onChange} size="medium" />);

    pressKey("ArrowDown"); // open, active jumps to B (A is disabled)
    pressKey("ArrowUp"); // wrap back — still skips disabled A, stays on B
    pressKey("Enter");

    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("popover flipped upward anchors to the layout viewport, not window.innerHeight", () => {
    // Windows/Edge regression: with classic scrollbars, window.innerHeight
    // includes the horizontal scrollbar while position:fixed offsets exclude
    // it — computing `bottom` from innerHeight floats the menu ~17px above
    // the trigger. The popover must use documentElement.clientHeight.
    const options: OptionModel<string>[] = [
      { key: "20", value: "20", label: "20" },
      { key: "50", value: "50", label: "50" },
    ];
    render(<Select options={options} value="50" onChange={() => {}} size="small" />);

    const originalClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight");
    Object.defineProperty(document.documentElement, "clientHeight", { value: 700, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 717, configurable: true, writable: true });

    const anchor = trigger();
    anchor.getBoundingClientRect = () =>
      ({ top: 650, bottom: 690, left: 100, right: 180, width: 80, height: 40, x: 100, y: 650 }) as DOMRect;

    try {
      pressKey("ArrowDown"); // open — only 10px below the trigger, so the menu flips upward

      const popover = document.querySelector('[id$="-menu"]') as HTMLDivElement;
      expect(popover).not.toBeNull();
      // 700 (layout viewport) − 650 (trigger top) + 4 (gap); the buggy
      // innerHeight-based math would yield 71px.
      expect(popover.style.bottom).toBe("54px");
    } finally {
      delete (document.documentElement as { clientHeight?: number }).clientHeight;
      if (originalClientHeight) Object.defineProperty(Element.prototype, "clientHeight", originalClientHeight);
    }
  });

  it("Arrow navigation wraps around while skipping disabled options", () => {
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A" },
      { key: "b", value: "b", label: "B", disabled: true },
      { key: "c", value: "c", label: "C" },
    ];
    render(<Select options={options} onChange={() => {}} size="medium" />);

    pressKey("ArrowDown"); // open, active = A
    pressKey("ArrowDown"); // A -> C (B disabled)
    expect(activeDescendantLabel(options)).toBe("C");

    pressKey("ArrowDown"); // C -> A (wraps, B disabled)
    expect(activeDescendantLabel(options)).toBe("A");

    pressKey("ArrowUp"); // A -> C (wraps backward, B disabled)
    expect(activeDescendantLabel(options)).toBe("C");
  });
});

// A Dialog listens for Enter and Escape on `window` to confirm and cancel. A
// select inside one used to let both through: Enter opened the options AND
// saved the dialog (with the pre-selection value still in the handler's
// closure), Escape closed the menu AND threw away the user's edits.
describe("Select does not leak the keys it handles to its host", () => {
  const OPTS: OptionModel<string>[] = [
    { value: "a", key: "a", label: "A" },
    { value: "b", key: "b", label: "B" },
  ];

  function countingHost() {
    const seen: string[] = [];
    const handler = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener("keydown", handler);
    return { seen, stop: () => window.removeEventListener("keydown", handler) };
  }

  it("keeps Enter from reaching the host, open or closed", () => {
    const onChange = vi.fn();
    render(<Select options={OPTS} value="a" onChange={onChange} size="medium" />);
    const host = countingHost();

    pressKey("Enter"); // opens the menu
    pressKey("ArrowDown");
    pressKey("Enter"); // picks the active option

    host.stop();
    expect(host.seen).toEqual([]);
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("keeps Escape from reaching the host while the menu is open", () => {
    render(<Select options={OPTS} value="a" onChange={() => {}} size="medium" />);
    trigger().focus();
    pressKey("ArrowDown"); // open
    const host = countingHost();

    act(() => {
      trigger().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });

    host.stop();
    expect(host.seen).toEqual([]);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("still lets Escape through once the menu is closed, so the host can act on it", () => {
    render(<Select options={OPTS} value="a" onChange={() => {}} size="medium" />);
    const host = countingHost();

    act(() => {
      trigger().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });

    host.stop();
    expect(host.seen).toEqual(["Escape"]);
  });
});

describe("Select search", () => {
  const options = [
    { value: "a", key: "a", label: "Élève" },
    { value: "b", key: "b", label: "Onboarding" },
    { value: "c", key: "c", label: "Outillage" },
  ];
  const search = { placeholder: "Search", noMatchMessage: "Nothing" };

  function searchField(): HTMLInputElement {
    return document.querySelector('input[aria-label="Search"]') as HTMLInputElement;
  }

  function type(text: string) {
    act(() => {
      const input = searchField();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function labels(): string[] {
    return [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "");
  }

  it("filters ignoring case and accents, and focuses the field on open", () => {
    render(<Select size="small" options={options} search={search} onChange={vi.fn()} />);
    act(() => trigger().click());
    expect(document.activeElement).toBe(searchField());
    type("ELEVE");
    expect(labels()).toEqual(["Élève"]);
  });

  it("selects the first match with Enter and gives focus back to the trigger", () => {
    const onChange = vi.fn();
    render(<Select size="small" options={options} search={search} onChange={onChange} />);
    act(() => trigger().click());
    type("out");
    act(() => {
      searchField().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith("c");
    expect(document.activeElement).toBe(trigger());
  });

  it("without the prop, adds no field and never moves focus when it closes", () => {
    const onChange = vi.fn();
    render(<Select size="small" options={options} onChange={onChange} />);
    act(() => trigger().focus());
    const focus = vi.spyOn(trigger(), "focus");

    pressKey("Enter");
    expect(document.querySelector("input")).toBeNull();
    pressKey("Enter");
    expect(onChange).toHaveBeenCalledWith("a");

    pressKey("Enter");
    pressKey("Escape");
    pressKey("Enter");
    act(() => (document.querySelector('[role="option"]') as HTMLElement).click());
    expect(focus).not.toHaveBeenCalled();
  });

  it("says when nothing matches", () => {
    render(<Select size="small" options={options} search={search} onChange={vi.fn()} />);
    act(() => trigger().click());
    type("zzz");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Nothing");
  });
});

it("shows no tooltip on the selected value by default", () => {
  render(
    <Select
      size="medium"
      value="long"
      options={[{ key: "long", value: "long", label: "A long selected label" }]}
      onChange={vi.fn()}
    />,
  );
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    trigger().focus();
  });
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(trigger().hasAttribute("title")).toBe(false);
});

it("shows the full value from the trigger focus when opted in, without an extra tab stop inside the control", () => {
  render(
    <Select
      size="medium"
      value="long"
      valueTooltip
      options={[{ key: "long", value: "long", label: "A long selected label" }]}
      onChange={vi.fn()}
    />,
  );
  const button = trigger();
  expect(button.querySelector('[tabindex="0"]')).toBeNull();
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    button.focus();
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("A long selected label");
  pressKey("ArrowDown");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it("removes an already open portaled menu when the select becomes disabled", () => {
  const onChange = vi.fn();
  const props = { size: "small" as const, options: [{ key: "a", value: "a", label: "Alpha" }], onChange };
  render(<Select {...props} />);
  act(() => trigger().click());
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  act(() => root.render(<Select {...props} disabled />));
  expect(trigger().disabled).toBe(true);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  pressKey("Enter");
  expect(onChange).not.toHaveBeenCalled();
});
