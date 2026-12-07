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

// Members see the agent's active notes from the chat, read-only.

import type { PropsWithChildren } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ notes: [] as unknown[], args: [] as unknown[] }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: { user?: string }) => `${key}${options?.user ?? ""}` }),
}));
vi.mock("@shared/molecules/ChatSidePanel/ChatSidePanel", () => ({
  default: ({ open, children }: PropsWithChildren<{ open: boolean }>) => (open ? <div>{children}</div> : null),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useAgentMemoryQuery: (...args: unknown[]) => {
    state.args = args;
    return { currentData: { notes: state.notes }, isLoading: false, isError: false, refetch: vi.fn() };
  },
}));

const { MemoryPanel } = await import("./MemoryPanel");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const note = (id: string, content: string, forgottenAt: string | null = null) => ({
  note_id: id,
  content,
  created_by: "u-1",
  created_by_name: "Alice",
  created_at: "2026-12-07T10:00:00Z",
  revises_note_id: null,
  forgotten_at: forgottenAt,
});

const render = (open = true) =>
  act(() => root.render(<MemoryPanel open={open} onClose={vi.fn()} spaceId="space" agentInstanceId="agent" />));

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it("lists the active notes only, with their author and no actions", () => {
  state.notes = [note("n1", "Short reports"), note("n2", "Old choice", "2026-12-07T11:00:00Z")];
  render();
  const items = [...container.querySelectorAll("li")];
  expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining("Short reports")]);
  expect(items[0].textContent).toContain("capability.memory.manage.addedByAlice");
  expect(container.querySelector("button")).toBeNull();
});

it("says the memory is empty", () => {
  state.notes = [];
  render();
  expect(container.textContent).toBe("capability.memory.manage.empty");
});

it("does not fetch the memory while closed", () => {
  render(false);
  expect(state.args[1]).toMatchObject({ skip: true });
});
