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

it("adds up to three focused cards and removes one", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let latest: string[] = [];
  function Harness() {
    const [value, setValue] = useState<string[]>([]);
    latest = value;
    return <StarterPromptsField value={value} onChange={setValue} />;
  }
  act(() => root.render(<Harness />));
  const add = () => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(".add"));

  for (let count = 1; count <= 3; count += 1) {
    act(() => add()!.click());
    const inputs = container.querySelectorAll("input");
    expect(inputs).toHaveLength(count);
    expect(document.activeElement).toBe(inputs[count - 1]);
    expect(inputs[count - 1].maxLength).toBe(120);
  }
  expect(add()).toBeUndefined();

  const remove = container.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="rework.teams.formAgent.starterPrompts.remove"]',
  );
  act(() => remove[0].click());
  expect(latest).toHaveLength(2);
  expect(add()).toBeDefined();
  act(() => root.unmount());
  container.remove();
});
