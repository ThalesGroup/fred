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

// Regression coverage: the window-level Enter handler used to call onConfirm
// for ANY Enter keydown it saw — including one that started on the Cancel
// button itself (reproduced: confirm=1, cancel=0 when pressing Enter on
// Cancel), on a field that had already committed its own Enter without
// stopping propagation (double-submit — the exact shape of
// SessionTitleEditor's own onKeyDown), or mid IME composition. Fixed to
// leave native button/link/select activation alone and to respect
// `defaultPrevented` and `isComposing`.

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog.tsx";
import styles from "./Dialog.module.css";
import Select from "@shared/molecules/Select/Select.tsx";
import type { OptionModel } from "@models/Option.model.ts";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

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
  // Dialog's Portal creates this lazily and only tears it down if IT created
  // it; across tests that both open a Dialog, the second reuses the first's
  // leftover node unless cleaned up here.
  document.getElementById("modal-portal")?.remove();
});

describe("Dialog focus and consumer-root portal", () => {
  it("ignores Escape and scrim clicks when not dismissible", () => {
    const onCancel = vi.fn();
    render(
      <div className="fred-ui">
        <Dialog open title="Edit" confirmLabel="Save" onConfirm={() => {}} onCancel={onCancel} dismissible={false}>
          <input aria-label="Field" />
        </Dialog>
      </div>,
    );
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    const scrim = document.querySelector('[role="dialog"]')?.parentElement as HTMLElement;
    act(() => scrim.click());
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("ignores scrim clicks but still closes on Escape when the scrim is not dismissible", () => {
    const onCancel = vi.fn();
    render(
      <div className="fred-ui">
        <Dialog open title="Edit" confirmLabel="Save" onConfirm={() => {}} onCancel={onCancel} scrimDismissible={false}>
          <input aria-label="Field" />
        </Dialog>
      </div>,
    );
    const scrim = document.querySelector('[role="dialog"]')?.parentElement as HTMLElement;
    act(() => scrim.click());
    expect(onCancel).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables Cancel and confirm and ignores Escape and scrim clicks while busy", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <div className="fred-ui">
        <Dialog open busy title="Edit" confirmLabel="Save" onConfirm={onConfirm} onCancel={onCancel}>
          <input aria-label="Field" />
        </Dialog>
      </div>,
    );
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')];
    expect(buttons.map((button) => [button.textContent, button.disabled])).toEqual([
      ["common.cancel", true],
      ["Save", true],
    ]);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    act(() => (document.querySelector('[role="dialog"]')?.parentElement as HTMLElement).click());
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps an inactive background dialog visible while only the foreground handles keys", () => {
    const closeHistory = vi.fn();
    function Harness() {
      const [confirm, setConfirm] = useState(false);
      return (
        <>
          <Dialog
            open
            inactive={confirm}
            title="Team links"
            hideCancel
            confirmLabel="Close"
            onConfirm={closeHistory}
            onCancel={closeHistory}
          >
            <button onClick={() => setConfirm(true)}>Review cleanup</button>
          </Dialog>
          <Dialog
            open={confirm}
            title="Confirm cleanup"
            confirmLabel="Delete links"
            cancelLabel="Cancel"
            onConfirm={() => {}}
            onCancel={() => setConfirm(false)}
          >
            Remove obsolete links?
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    const trigger = buttonNamed("Review cleanup");
    act(() => trigger.click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    expect(document.querySelector('[inert][aria-hidden="true"]')?.textContent).toContain("Team links");
    const confirm = buttonNamed("Delete links");
    act(() => {
      confirm.focus();
      confirm.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(buttonNamed("Cancel"));
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(closeHistory).not.toHaveBeenCalled();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("programmatic opening uses its originating root even when focus is outside", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    render(
      <div className="fred-ui" data-theme="light">
        <Dialog open title="Notice" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}}>
          Message
        </Dialog>
      </div>,
    );
    expect(container.querySelector(".fred-ui")?.contains(portal())).toBe(true);
    outside.remove();
  });

  it("rejects a caller portal that escapes its originating consumer root", () => {
    expect(() =>
      render(
        <div className="fred-ui">
          <Dialog
            open
            title="Edit"
            confirmLabel="Save"
            portalContainer={document.body}
            onConfirm={() => {}}
            onCancel={() => {}}
          >
            Message
          </Dialog>
        </div>,
      ),
    ).toThrow(/inside its originating .fred-ui root/);
  });

  it("skips hidden or negative-tabindex controls when choosing initial focus", () => {
    render(
      <Dialog open title="Edit" confirmLabel="Save" onConfirm={() => {}} onCancel={() => {}}>
        <button hidden>Hidden</button>
        <button tabIndex={-2}>Not tabbable</button>
        <input aria-label="Visible field" />
      </Dialog>,
    );
    expect(document.activeElement).toBe(portal().querySelector("input"));
  });

  it("renders actionsAddon in the action bar, before the buttons", () => {
    render(
      <Dialog
        open
        title="Notice"
        confirmLabel="Done"
        onConfirm={() => {}}
        onCancel={() => {}}
        actionsAddon={<input type="checkbox" aria-label="Addon" />}
      >
        Message
      </Dialog>,
    );
    const buttons = [...portal().querySelectorAll("button")];
    const actions = buttons[0].parentElement!;

    expect([...actions.querySelectorAll("input, button")]).toEqual([
      portal().querySelector('[aria-label="Addon"]'),
      ...buttons,
    ]);
  });

  it("focuses the dialog itself when initialFocus is dialog", () => {
    render(
      <Dialog open title="Notes" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}} initialFocus="dialog">
        <a href="https://example.com">Link</a>
      </Dialog>,
    );

    expect(document.activeElement).toBe(portal().querySelector('[role="dialog"]'));
  });

  it("renders no action bar when there is nothing to act on", () => {
    render(
      <Dialog open title="Wait" confirmLabel="" onConfirm={() => {}} onCancel={() => {}} hideConfirm hideCancel busy>
        Working
      </Dialog>,
    );
    const dialog = portal().querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("button")).toBeNull();
    expect(dialog.textContent).toContain("Working");
    expect(dialog.lastElementChild?.textContent).toContain("Working");
  });

  it("hideConfirm leaves Cancel as the only action and Enter inert", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Pick" confirmLabel="Done" onConfirm={onConfirm} onCancel={() => {}} hideConfirm>
        <input aria-label="Field" />
      </Dialog>,
    );
    const buttons = [...portal().querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["common.cancel"]);

    const field = portal().querySelector("input")!;
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("combines assistant slots and surface classes with announcement options", () => {
    render(
      <Dialog
        open
        title="Review"
        confirmLabel="Apply"
        onConfirm={() => {}}
        onCancel={() => {}}
        className="assistant-surface"
        titlePrefix={<button>Back</button>}
        footerStart={<span>Choose proposals</span>}
        actionsAddon={<input type="checkbox" aria-label="Hide at startup" />}
        dividers
        initialFocus="dialog"
      >
        Draft
      </Dialog>,
    );
    const dialog = portal().querySelector('[role="dialog"]')!;
    expect(dialog.className).toContain("assistant-surface");
    expect(dialog.className).toContain(styles.dividers);
    expect(document.activeElement).toBe(dialog);
    expect(dialog.textContent).toContain("Back");
    expect(dialog.textContent).toContain("Choose proposals");
    expect(dialog.querySelector('[aria-label="Hide at startup"]')).not.toBeNull();
  });

  it("adds dividers only when asked", () => {
    const dialog = (dividers?: boolean) => (
      <Dialog open title="Notice" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}} dividers={dividers}>
        Message
      </Dialog>
    );
    render(dialog());
    const classes = () => portal().querySelector('[role="dialog"]')!.className.split(" ");
    expect(classes()).toHaveLength(1);

    act(() => root.render(dialog(true)));
    expect(classes()).toHaveLength(2);
    expect(classes()[1]).toMatch(/dividers/);
  });

  it("keeps long-body measurements bounded across content and window changes", () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const dialog = (content: string) => (
      <Dialog open title="Long note" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}}>
        {content}
      </Dialog>
    );

    try {
      render(dialog("A long note"));
      const body = portal().querySelector(`.${styles.content}`)!;
      expect(body.getAttribute("tabindex")).toBe("0");
      expect(scrollHeight).toHaveBeenCalledTimes(2);

      act(() => root.render(dialog("An updated long note")));
      expect(scrollHeight).toHaveBeenCalledTimes(3);

      act(() => window.dispatchEvent(new Event("resize")));
      expect(scrollHeight).toHaveBeenCalledTimes(4);
    } finally {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    }
  });

  it("updates body focusability when the title changes but children stay the same", () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(80);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const content = <p>Stable content</p>;
    const dialog = (title: string) => (
      <Dialog open title={title} confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}}>
        {content}
      </Dialog>
    );

    try {
      render(dialog("Short title"));
      const body = portal().querySelector(`.${styles.content}`)!;
      expect(body.hasAttribute("tabindex")).toBe(false);

      scrollHeight.mockReturnValue(200);
      act(() => root.render(dialog("A much longer title that reduces the body height")));
      expect(body.getAttribute("tabindex")).toBe("0");
    } finally {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    }
  });

  it("puts footer-start controls first in the action bar without giving them the opening focus", () => {
    render(
      <Dialog
        open
        title="Details"
        confirmLabel="Import"
        cancelLabel="Close"
        onConfirm={() => {}}
        onCancel={() => {}}
        footerStart={<button>Remove</button>}
      >
        <p>Read-only text</p>
      </Dialog>,
    );
    const labels = [...portal().querySelectorAll("button")].map((b) => b.textContent);
    expect(labels).toEqual(["Remove", "Close", "Import"]);
    expect(document.activeElement?.textContent).toBe("Close");
  });

  it("focuses the first control, contains Tab, and restores the trigger after Escape", () => {
    const onCancel = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div className="fred-ui" data-theme="dark">
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          <Dialog
            open={open}
            title="Edit"
            confirmLabel="Save"
            cancelLabel="Cancel"
            onConfirm={() => setOpen(false)}
            onCancel={() => {
              onCancel();
              setOpen(false);
            }}
          >
            <input aria-label="Field" />
          </Dialog>
        </div>
      );
    }
    render(<Harness />);
    const trigger = container.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.click();
    });
    expect(container.querySelector(".fred-ui")?.contains(portal())).toBe(true);
    const field = portal().querySelector("input") as HTMLInputElement;
    const save = buttonNamed("Save");
    expect(document.activeElement).toBe(field);
    act(() => {
      save.focus();
      save.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(field);
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(save);
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("an open Select consumes the first Escape without dismissing its Dialog", () => {
    const onCancel = vi.fn();
    render(
      <Dialog open title="Edit" confirmLabel="Save" onConfirm={() => {}} onCancel={onCancel}>
        <Select options={[{ key: "a", value: "a", label: "A" }]} onChange={() => {}} size="medium" label="Choice" />
      </Dialog>,
    );
    const select = portal().querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
    act(() =>
      select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })),
    );
    expect(select.getAttribute("aria-expanded")).toBe("true");
    act(() => select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(select.getAttribute("aria-expanded")).toBe("false");
    expect(onCancel).not.toHaveBeenCalled();
    act(() => select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("closes Select on focus leaving it before Dialog handles Escape", () => {
    const onCancel = vi.fn();
    render(
      <Dialog open title="Edit" confirmLabel="Save" onConfirm={() => {}} onCancel={onCancel}>
        <Select options={[{ key: "a", value: "a", label: "A" }]} onChange={() => {}} size="medium" label="Choice" />
      </Dialog>,
    );
    const select = portal().querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
    act(() =>
      select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })),
    );
    expect(select.getAttribute("aria-expanded")).toBe("true");
    act(() => buttonNamed("Save").focus());
    expect(select.getAttribute("aria-expanded")).toBe("false");
    act(() =>
      buttonNamed("Save").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("drops the space under the title only when compactTitle is set", () => {
    const titleContainer = () => portal().querySelector('[role="dialog"] p')!.parentElement!;
    render(
      <Dialog open title="Notice" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}}>
        Message
      </Dialog>,
    );
    expect(titleContainer().classList.contains(styles.compactTitle)).toBe(false);
    act(() => {
      root.render(
        <Dialog open compactTitle title="Notice" confirmLabel="Done" onConfirm={() => {}} onCancel={() => {}}>
          Message
        </Dialog>,
      );
    });
    expect(titleContainer().classList.contains(styles.compactTitle)).toBe(true);
  });
});

function portal(): HTMLElement {
  return document.getElementById("modal-portal") as HTMLElement;
}

function buttonNamed(label: string): HTMLButtonElement {
  const match = Array.from(portal().querySelectorAll("button")).find((b) => b.textContent === label);
  if (!match) throw new Error(`no button named "${label}"`);
  return match;
}

// happy-dom (unlike a real browser) does not synthesize a click from an
// Enter keydown on a focused button/link — the same gap
// @testing-library/user-event works around for jsdom. Reproducing that step
// explicitly is what lets a test on the real Dialog+Button pair observe the
// end-to-end contract: the window handler must not itself act AND must not
// block the native activation a real browser performs.
function pressEnter(target: HTMLElement, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
    if (!event.defaultPrevented && (target.tagName === "BUTTON" || target.tagName === "A")) {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
  });
  return event;
}

describe("Dialog Enter-key handling", () => {
  it("Enter on the Cancel button invokes only onCancel", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" cancelLabel="Cancel" onConfirm={onConfirm} onCancel={onCancel}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );

    pressEnter(buttonNamed("Cancel"));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Enter on the Confirm button invokes onConfirm exactly once", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" cancelLabel="Cancel" onConfirm={onConfirm} onCancel={onCancel}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );

    pressEnter(buttonNamed("Save"));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("Enter in the dialog's single-line text input confirms exactly once", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    const event = pressEnter(input);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("Enter in a textarea does not confirm", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Note" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <textarea aria-label="note" />
      </Dialog>,
    );
    const textarea = portal().querySelector("textarea") as HTMLTextAreaElement;

    pressEnter(textarea);

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Enter in a contentEditable surface does not confirm", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Note" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <div contentEditable data-testid="rich-text" />
      </Dialog>,
    );
    const editable = portal().querySelector("[contenteditable]") as HTMLElement;

    pressEnter(editable);

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Enter while choosing a Select option does not confirm the Dialog", () => {
    const onConfirm = vi.fn();
    const onChange = vi.fn();
    const options: OptionModel<string>[] = [
      { key: "a", value: "a", label: "A" },
      { key: "b", value: "b", label: "B" },
    ];
    render(
      <Dialog open title="Move" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <Select options={options} onChange={onChange} size="medium" />
      </Dialog>,
    );
    const trigger = portal().querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    expect(onChange).toHaveBeenCalledWith("a");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Enter does not confirm while the confirm action is disabled", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" confirmDisabled onConfirm={onConfirm} onCancel={() => {}}>
        <input aria-label="title" />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    pressEnter(input);

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Enter does not confirm while composing an IME candidate", () => {
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    pressEnter(input, { isComposing: true });

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("does not confirm a second time when a descendant already committed its own Enter", () => {
    // Mirrors SessionTitleEditor's real onKeyDown: preventDefault + its own
    // commit, with no stopPropagation. Before the fix, the same keydown
    // reached the window handler afterwards and fired onConfirm too.
    const onConfirm = vi.fn();
    const ownCommit = vi.fn();
    function FieldThatCommitsItsOwnEnter() {
      return (
        <input
          aria-label="title"
          defaultValue="x"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              ownCommit();
            }
          }}
        />
      );
    }
    render(
      <Dialog open title="Rename" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <FieldThatCommitsItsOwnEnter />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    pressEnter(input);

    expect(ownCommit).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("still confirms once from a plain input when no descendant intercepts the Enter", () => {
    // Guards against a fix broad enough to also swallow the legitimate case.
    const onConfirm = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" onConfirm={onConfirm} onCancel={() => {}}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    pressEnter(input);

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Escape still cancels regardless of focus, unaffected by the fix", () => {
    const onCancel = vi.fn();
    render(
      <Dialog open title="Rename" confirmLabel="Save" onConfirm={() => {}} onCancel={onCancel}>
        <input aria-label="title" defaultValue="x" />
      </Dialog>,
    );
    const input = portal().querySelector("input") as HTMLInputElement;

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
