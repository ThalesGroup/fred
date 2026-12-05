// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { StarterPromptTiles } from "./StarterPromptTiles";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("renders one tile per starter prompt and hands its text back on click", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onPick = vi.fn();
  act(() => root.render(<StarterPromptTiles prompts={["Quel temps ?", "Et demain ?"]} onPick={onPick} />));
  const tiles = container.querySelectorAll("button");
  expect([...tiles].map((tile) => tile.lastElementChild?.textContent)).toEqual(["Quel temps ?", "Et demain ?"]);
  act(() => tiles[1].click());
  expect(onPick).toHaveBeenCalledWith("Et demain ?");

  act(() => root.render(<StarterPromptTiles prompts={[]} onPick={onPick} />));
  expect(container.innerHTML).toBe("");
  act(() => root.unmount());
});
