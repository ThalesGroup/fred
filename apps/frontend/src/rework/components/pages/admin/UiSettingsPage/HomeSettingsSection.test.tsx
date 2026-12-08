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

// The admin edits a local draft and saves the whole home in one request.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  query: {
    data: undefined as unknown,
    isLoading: false,
    isError: false,
  },
  save: vi.fn(),
  listeners: new Set<() => void>(),
  // Publishes a refetch the way RTK Query would, re-rendering the subscribed section.
  refetch(data: unknown) {
    h.query = { ...h.query, data };
    h.listeners.forEach((listener) => listener());
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }),
}));

vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    h.listeners.add(listener);
    return () => h.listeners.delete(listener);
  };
  return {
    usePlatformHomeQuery: () => useSyncExternalStore(subscribe, () => h.query),
    useSetPlatformHomeMutation: () => [h.save, { isLoading: false }],
  };
});

import HomeSettingsSection from "./HomeSettingsSection";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
// The leave guard needs a data router around the section.
const render = () => act(() => root.render(<RouterProvider router={router} />));

const stored = () => ({
  layout: "advanced",
  featured: [
    { agent_instance_id: "gen", display_name: "Généraliste", team_name: "Groupe", available: true, highlights: [] },
    {
      agent_instance_id: "ppt",
      display_name: "PowerPoint",
      team_name: "Groupe",
      available: false,
      badge: "Nouveau",
      highlights: ["Plan", "Charte"],
    },
  ],
  ask_agent: { agent_instance_id: "old", display_name: "Ancien", team_id: "g", available: false } as unknown,
  candidates: [{ agent_instance_id: "word", display_name: "Word", team_id: "g" }],
});

const items = () => Array.from(container.querySelectorAll("li"));
const button = (label: string, scope: ParentNode = container) =>
  Array.from(scope.querySelectorAll("button")).find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.includes(label),
  ) as HTMLButtonElement;
const saveButton = () => button("rework.uiSettings.home.save");

function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  act(() => {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  h.query = { data: stored(), isLoading: false, isError: false };
  h.save.mockReset();
  h.save.mockReturnValue({ unwrap: () => Promise.resolve({}) });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  router = createMemoryRouter(
    [
      { path: "/admin/ui", element: <HomeSettingsSection /> },
      { path: "/elsewhere", element: <p>elsewhere</p> },
    ],
    { initialEntries: ["/admin/ui"] },
  );
  render();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("HomeSettingsSection", () => {
  it("shows the saved order, greys hidden agents and saves nothing until edited", () => {
    expect(items().map((li) => li.textContent?.includes("Généraliste"))).toEqual([true, false]);
    expect(items()[1].getAttribute("data-available")).toBe("false");
    expect(items()[1].textContent).toContain("rework.uiSettings.home.unavailable");
    expect(saveButton().disabled).toBe(true);
  });

  it("reorders, edits extras and switches mode in one request", async () => {
    act(() => button("rework.uiSettings.home.moveDown", items()[0]).click());
    const [first, second] = items();
    type(first.querySelector("input") as HTMLInputElement, "  ");
    type(second.querySelector("input") as HTMLInputElement, " Populaire ");
    type(second.querySelector("textarea") as HTMLTextAreaElement, " Résume \n\n Traduit ");
    act(() => button("rework.uiSettings.home.layouts.classic").click());
    await act(async () => saveButton().click());

    expect(h.save).toHaveBeenCalledWith({
      setPlatformHomeRequest: {
        layout: "classic",
        show_trends: true,
        show_responsible_ai: true,
        ask_agent_instance_id: "old",
        featured: [
          { agent_instance_id: "ppt", badge: null, highlights: ["Plan", "Charte"] },
          { agent_instance_id: "gen", badge: "Populaire", highlights: ["Résume", "Traduit"] },
        ],
      },
    });
  });

  it("blocks saving with too many highlights and removes an agent", async () => {
    type(items()[0].querySelector("textarea") as HTMLTextAreaElement, "a\nb\nc\nd\ne");
    expect(saveButton().disabled).toBe(true);
    act(() => button("rework.uiSettings.home.remove", items()[0]).click());
    expect(saveButton().disabled).toBe(false);
    await act(async () => saveButton().click());
    expect(h.save).toHaveBeenCalledWith({
      setPlatformHomeRequest: {
        layout: "advanced",
        show_trends: true,
        show_responsible_ai: true,
        ask_agent_instance_id: "old",
        featured: [{ agent_instance_id: "ppt", badge: "Nouveau", highlights: ["Plan", "Charte"] }],
      },
    });
  });

  it("saves the platform-wide trends switch", async () => {
    const toggle = container.querySelector<HTMLInputElement>('input[aria-labelledby="home-trends-label"]');
    expect(toggle?.checked).toBe(true);
    act(() => toggle?.click());
    await act(async () => saveButton().click());
    expect(h.save).toHaveBeenCalledWith({ setPlatformHomeRequest: expect.objectContaining({ show_trends: false }) });
  });

  it("saves the platform-wide responsible AI switch", async () => {
    const toggle = container.querySelector<HTMLInputElement>('input[aria-labelledby="home-responsible-ai-label"]');
    expect(toggle?.checked).toBe(true);
    act(() => toggle?.click());
    await act(async () => saveButton().click());
    expect(h.save).toHaveBeenCalledWith({
      setPlatformHomeRequest: expect.objectContaining({ show_trends: true, show_responsible_ai: false }),
    });
  });

  it("hides the advanced-only fields on the simple home and keeps their saved values", async () => {
    act(() => button("rework.uiSettings.home.layouts.classic").click());
    expect(items()).toHaveLength(0);
    expect(container.textContent).not.toContain("rework.uiSettings.home.askLabel");
    expect(container.textContent).not.toContain("rework.uiSettings.home.featuredLabel");
    expect(container.querySelector("#home-trends-hint")?.textContent).toBe("rework.uiSettings.home.showTrendsHint");
    await act(async () => saveButton().click());
    expect(h.save).toHaveBeenCalledWith({
      setPlatformHomeRequest: expect.objectContaining({
        layout: "classic",
        ask_agent_instance_id: "old",
        featured: [
          { agent_instance_id: "gen", badge: null, highlights: [] },
          { agent_instance_id: "ppt", badge: "Nouveau", highlights: ["Plan", "Charte"] },
        ],
      }),
    });
  });

  it("asks before leaving with unsaved changes and stays on cancel", async () => {
    act(() => button("rework.uiSettings.home.layouts.classic").click());
    await act(async () => void router.navigate("/elsewhere"));
    expect(document.body.textContent).toContain("rework.uiSettings.home.leaveDialog.title");
    act(() => button("rework.uiSettings.home.leaveDialog.cancel", document.body).click());
    expect(router.state.location.pathname).toBe("/admin/ui");

    await act(async () => void router.navigate("/elsewhere"));
    await act(async () => button("rework.uiSettings.home.leaveDialog.confirm", document.body).click());
    expect(router.state.location.pathname).toBe("/elsewhere");
  });

  it("leaves without asking when nothing was edited", async () => {
    await act(async () => void router.navigate("/elsewhere"));
    expect(router.state.location.pathname).toBe("/elsewhere");
    expect(document.body.textContent).not.toContain("rework.uiSettings.home.leaveDialog.title");
  });

  it("takes a refetch as is while nothing was edited", () => {
    const next = stored();
    next.featured = [next.featured[1]];
    act(() => h.refetch(next));
    expect(items()).toHaveLength(1);
    expect(items()[0].textContent).toContain("PowerPoint");
  });

  it("keeps the admin's edits on a refetch and refreshes visibility only", () => {
    act(() => button("rework.uiSettings.home.moveDown", items()[0]).click());
    const next = stored();
    next.featured[0].available = false;
    next.featured[1].available = true;
    act(() => h.refetch(next));
    expect(items().map((li) => li.textContent?.includes("PowerPoint"))).toEqual([true, false]);
    expect(items().map((li) => li.getAttribute("data-available"))).toEqual(["true", "false"]);
    expect(saveButton().disabled).toBe(false);
  });

  it("keeps a hidden question agent listed and saves another choice", async () => {
    const select = button("rework.uiSettings.home.askLabel");
    expect(select.textContent).toContain("Ancien");
    act(() => select.click());
    const option = Array.from(document.body.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("Word"),
    ) as HTMLElement;
    expect(document.body.textContent).toContain("rework.uiSettings.home.unavailable");
    act(() => option.click());
    await act(async () => saveButton().click());
    expect(h.save).toHaveBeenCalledWith({
      setPlatformHomeRequest: expect.objectContaining({ ask_agent_instance_id: "word" }),
    });
  });
});
