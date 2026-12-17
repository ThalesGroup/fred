// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DraftAutosave } from "./useDraftAutosave";
import { useProcessAssistant } from "./useProcessAssistant";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let assistant: ReturnType<typeof useProcessAssistant>;
const reload = vi.fn(() => Promise.resolve());

function Probe({ engine }: { engine: DraftAutosave }) {
  assistant = useProcessAssistant(engine, reload);
  return null;
}

const savedEngine = (save = vi.fn().mockResolvedValue({ draft_revision: 4, draft_valid: true, diagnostics: [] })) => {
  const engine = new DraftAutosave(save, { onSaved: vi.fn(), onConflict: vi.fn(), onError: vi.fn() }, 800);
  engine.reset(3);
  return { engine, save };
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  reload.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("reloads the draft when a turn ends", () => {
  act(() => root.render(<Probe engine={savedEngine().engine} />));
  act(() => assistant.onBusyChange(true));
  act(() => assistant.onBusyChange(false));
  expect(reload).toHaveBeenCalledOnce();
});

it("does not reload when the editor closes during a turn", () => {
  act(() => root.render(<Probe engine={savedEngine().engine} />));
  act(() => assistant.onBusyChange(true));
  act(() => assistant.leave());
  expect(assistant.busy).toBe(false);
  act(() => assistant.onBusyChange(false));
  expect(reload).not.toHaveBeenCalled();
});

it("saves the last typing before a turn is sent", async () => {
  const { engine, save } = savedEngine();
  act(() => root.render(<Probe engine={engine} />));
  engine.change("typed", false);
  expect(await assistant.beforeTurn()).toBe(true);
  expect(save).toHaveBeenCalledWith("typed", 3);
});
