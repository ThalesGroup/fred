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

function setup(initial: string[]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const state = { value: initial };
  function Harness() {
    const [value, setValue] = useState(initial);
    state.value = value;
    return <StarterPromptsField value={value} onChange={setValue} />;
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
  return { container, state, button, type, cleanup };
}

it("creates a card in edit mode and commits it only on save", () => {
  const { container, state, button, type, cleanup } = setup([]);
  act(() => button("add").click());
  const input = container.querySelector("textarea")!;
  expect(document.activeElement).toBe(input);
  expect(input.maxLength).toBe(120);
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
