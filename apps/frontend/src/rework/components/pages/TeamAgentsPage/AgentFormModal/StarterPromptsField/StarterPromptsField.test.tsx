// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { StarterPromptsField } from "./StarterPromptsField";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));

const key = (name: string) => `rework.teams.formAgent.starterPrompts.${name}`;

function setup(initial: string[], { auto = false, canGenerate = true, assistant = true } = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onGenerate = vi.fn();
  const state = { value: initial, auto };
  function Harness() {
    const [value, setValue] = useState(initial);
    const [isAuto, setAuto] = useState(auto);
    state.value = value;
    state.auto = isAuto;
    return (
      <StarterPromptsField
        value={value}
        onChange={(next) => {
          setValue(next);
          setAuto(false);
        }}
        assistant={assistant}
        auto={isAuto}
        onAutoChange={setAuto}
        canGenerate={canGenerate}
        onGenerate={onGenerate}
      />
    );
  }
  act(() => root.render(<Harness />));
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.endsWith(key(name))) as HTMLButtonElement;
  const type = (text: string) => {
    const input = container.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  return { container, state, button, type, cleanup, onGenerate };
}

it("creates a card in edit mode and commits it only on save", () => {
  const { container, state, button, type, cleanup } = setup([]);
  act(() => button("add").click());
  const input = container.querySelector("textarea")!;
  expect(document.activeElement).toBe(input);
  expect(input.maxLength).toBe(200);
  expect(button("save").disabled).toBe(true);
  type("  Quel temps ?  ");
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(state.value).toEqual([]);
  act(() => button("save").click());
  expect(state.value).toEqual(["Quel temps ?"]);
  expect(container.querySelector("textarea")).toBeNull();
  expect(document.activeElement?.getAttribute("data-starter-card")).toBe("0");
  expect(document.activeElement?.textContent).toContain("Quel temps ?");
  cleanup();
});

it("cancels an edit, deletes a card and stops adding at three", () => {
  const { container, state, button, type, cleanup } = setup(["A", "B", "C"]);
  expect(button("add").disabled).toBe(true);
  act(() => container.querySelector<HTMLButtonElement>('[data-starter-card="1"]')!.click());
  type("Changed");
  act(() => button("cancel").click());
  expect(state.value).toEqual(["A", "B", "C"]);
  act(() => container.querySelector<HTMLButtonElement>('[data-starter-card="1"]')!.click());
  act(() => button("remove").click());
  expect(state.value).toEqual(["A", "C"]);
  expect(button("add").disabled).toBe(false);
  cleanup();
});

it("offers generation only in manual mode and leaves auto mode on any edit", () => {
  const { container, state, button, type, cleanup, onGenerate } = setup(["A"], { auto: true });
  expect(button("generate")).toBeUndefined();
  act(() => container.querySelector<HTMLButtonElement>('[data-starter-card="0"]')!.click());
  type("B");
  act(() => button("save").click());
  expect(state).toEqual({ value: ["B"], auto: false });
  act(() => button("generate").click());
  expect(onGenerate).toHaveBeenCalledOnce();
  const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  act(() => toggle.click());
  expect(state.auto).toBe(true);
  expect(button("generate")).toBeUndefined();
  cleanup();
});

it("explains auto mode when empty and needs a system prompt to generate", () => {
  const auto = setup([], { auto: true });
  expect(auto.container.textContent).toContain(key("autoHint"));
  expect(auto.button("add").disabled).toBe(true);
  auto.cleanup();
  const manual = setup([], { canGenerate: false });
  expect(manual.button("generate").disabled).toBe(true);
  manual.cleanup();
});

it("stays manual without the creation assistant", () => {
  const { container, button, cleanup } = setup([], { assistant: false });
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  expect(button("generate")).toBeUndefined();
  expect(button("add").disabled).toBe(false);
  cleanup();
});
