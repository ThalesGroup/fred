// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./SearchPanel", () => ({
  default: ({ onNavigate }: { onNavigate?: () => void }) => (
    <button type="button" data-result onClick={onNavigate}>
      result
    </button>
  ),
}));
import { GlobalSearchProvider } from "./GlobalSearch";
import SearchLauncher from "./SearchLauncher";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let navigate: NavigateFunction;

function Navigator() {
  navigate = useNavigate();
  return null;
}

async function render(enabled = true) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalSearchProvider enabled={enabled}>
          <Navigator />
          <SearchLauncher />
        </GlobalSearchProvider>
      </MemoryRouter>,
    ),
  );
}
const dialog = () => document.querySelector('[role="dialog"]');
const press = async (init: KeyboardEventInit) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("opens with Ctrl K or ⌘K from anywhere and closes with Escape", async () => {
  await render();
  expect(dialog()).toBeNull();
  await press({ key: "k", ctrlKey: true });
  expect(dialog()?.textContent).toContain("rework.globalSearch.title");
  await press({ key: "Escape" });
  expect(dialog()).toBeNull();
  await press({ key: "K", metaKey: true });
  expect(dialog()).not.toBeNull();
});

it("leaves Ctrl K to an editor that already handled it, and ignores other chords", async () => {
  await render();
  await act(async () => {
    const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
  });
  await press({ key: "k", ctrlKey: true, shiftKey: true });
  await press({ key: "k" });
  expect(dialog()).toBeNull();
});

it("opens from the launcher, which shows the shortcut", async () => {
  await render();
  const launcher = host.querySelector<HTMLButtonElement>("button[aria-haspopup='dialog']")!;
  expect(launcher.textContent).toContain("rework.globalSearch.launcher");
  expect(launcher.textContent).toContain("Ctrl K");
  await act(async () => launcher.click());
  expect(dialog()).not.toBeNull();
});

it("closes when a result navigates or the route changes", async () => {
  await render();
  await press({ key: "k", ctrlKey: true });
  await act(async () => document.querySelector<HTMLButtonElement>("[data-result]")!.click());
  expect(dialog()).toBeNull();
  await press({ key: "k", ctrlKey: true });
  await act(async () => navigate("/team/t/agents"));
  expect(dialog()).toBeNull();
});

it("neither listens nor offers a launcher where the search is not mounted", async () => {
  await render(false);
  await press({ key: "k", ctrlKey: true });
  expect(dialog()).toBeNull();
  expect(host.querySelector("button")).toBeNull();
});
