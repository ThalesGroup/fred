// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ notes: [] as { id: string; title: string; markdown: string }[] }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@rework/features/announcements/usePatchNoteHistory", () => ({
  usePatchNoteHistory: () => ({ notes: h.notes }),
}));
vi.mock("@shared/molecules/PatchNoteDialog/PatchNoteDialog", () => ({
  PatchNoteDialog: ({ open, notes }: { open: boolean; notes: unknown[] }) =>
    open ? <div role="dialog">{notes.length}</div> : null,
}));
import WhatsNewTile from "./WhatsNewTile";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

it("shows the latest patch note and opens the whole history, as the profile menu does", async () => {
  h.notes = [
    { id: "2", title: "Search everywhere", markdown: "a" },
    { id: "1", title: "Older", markdown: "b" },
  ];
  await act(async () => root.render(<WhatsNewTile />));
  const tile = host.querySelector("button")!;
  expect(tile.textContent).toContain("rework.home.whatsNew");
  expect(tile.textContent).toContain("Search everywhere");
  expect(tile.textContent).not.toContain("Older");
  await act(async () => tile.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toBe("2");
});

it("is hidden without patch notes", async () => {
  h.notes = [];
  await act(async () => root.render(<WhatsNewTile />));
  expect(host.innerHTML).toBe("");
});
