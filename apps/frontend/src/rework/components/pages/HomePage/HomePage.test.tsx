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

import { act, type PropsWithChildren, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MainLayout from "@shared/layouts/MainLayout/MainLayout";
import i18n from "../../../../i18n";
import { ManagedChatWelcome } from "../ManagedChatPage/ManagedChatWelcome";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let givenName: string | null = null;

vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserGivenName: () => givenName },
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ siteDisplayName: "Example" }),
}));
vi.mock("@shared/layouts/Sidebar/Sidebar.tsx", () => ({ default: () => null }));
vi.mock("@shared/organisms/TeamAdminCharterGate/TeamAdminCharterGate.tsx", () => ({
  default: ({ children }: PropsWithChildren) => children,
}));
vi.mock("@rework/features/tasks/useTaskPolling.ts", () => ({ useTaskPolling: () => undefined }));
vi.mock("@rework/features/tasks/useTaskRehydration.ts", () => ({ useTaskRehydration: () => undefined }));
vi.mock("@rework/features/onboarding/TutorialHost.tsx", () => ({ default: () => null }));
vi.mock("@shared/atoms/ButtonGroup/ButtonGroup.tsx", () => ({
  default: ({
    items,
    selectedIndex,
    onSelectedIndexChange,
  }: {
    items: { label: string }[];
    selectedIndex: number;
    onSelectedIndexChange: (index: number) => void;
  }) => (
    <div>
      {`tabs:${items.map((i) => i.label).join(",")}`}
      {items.map((item, index) => (
        <button
          key={item.label}
          type="button"
          data-label={item.label}
          data-selected={index === selectedIndex}
          onClick={() => onSelectedIndexChange(index)}
        >
          {item.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("./HomeSearch/HomeSearch.tsx", () => ({ default: () => null }));
vi.mock("./RecentAgents/RecentAgents.tsx", () => ({ default: () => null }));
vi.mock("./ActivityKpis/ActivityKpis.tsx", () => ({ default: () => null }));
vi.mock("./ResponsibleAiSection/ResponsibleAiSection.tsx", () => ({
  default: ({ kpiAvailable = true }: { kpiAvailable?: boolean }) =>
    kpiAvailable ? "responsible:full" : "responsible:cleanup",
}));
vi.mock("./TopAgents/TopAgents.tsx", () => ({ default: () => null }));
vi.mock("./TopTeams/TopTeams.tsx", () => ({ default: () => null }));
vi.mock("./MarketplaceTopPrompts/MarketplaceTopPrompts.tsx", () => ({ default: () => null }));
vi.mock("./HomeActivity/HomeActivity.tsx", () => ({
  default: ({ period, periodControl }: { period: number; periodControl: ReactNode }) => (
    <>
      {`activity-view:${period}`}
      {periodControl}
    </>
  ),
}));
vi.mock("./AdvancedQuickAccess/AdvancedQuickAccess.tsx", () => ({
  default: ({
    featured,
    askAgent,
    greeting,
    onShowActivity,
    onShowTrends,
    showResponsibleAi,
  }: {
    featured: unknown[];
    askAgent?: { display_name: string } | null;
    greeting: string;
    onShowActivity?: () => void;
    onShowTrends?: () => void;
    showResponsibleAi?: boolean;
  }) => (
    <>
      {`advanced:${featured.length}:${askAgent?.display_name ?? "none"}`}
      {showResponsibleAi && "advanced-responsible"}
      <h1>{greeting}</h1>
      {onShowTrends && <button onClick={onShowTrends}>advanced-trends</button>}
      {onShowActivity && <button onClick={onShowActivity}>Your activity</button>}
    </>
  ),
}));
const kpi = vi.hoisted(() => ({ available: true }));
const homeQuery = vi.hoisted(() => ({ current: { data: undefined as unknown, isLoading: false } }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useMyHomeQuery: () => homeQuery.current,
}));
vi.mock("../../../../hooks/useFrontendBootstrap", () => ({
  useFrontendBootstrap: () => ({ bootstrap: { kpi_analytics_available: kpi.available }, isLoading: false }),
}));

import HomePage from "./HomePage";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  givenName = null;
  homeQuery.current = {
    data: { layout: "classic", featured: [], show_trends: true, show_responsible_ai: true },
    isLoading: false,
  };
  kpi.available = true;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("HomePage quick access", () => {
  it("respects the platform trends setting in both home modes", () => {
    homeQuery.current = { data: { layout: "classic", show_trends: false }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("Trending");
    homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: true }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).toContain("advanced-trends");
    homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: false }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("advanced-trends");
    homeQuery.current = { data: { layout: "advanced", featured: [] }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("advanced-trends");
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("advanced-responsible");
    homeQuery.current = { data: { layout: "advanced", featured: [], show_responsible_ai: true }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).toContain("advanced-responsible");
  });
  it("switches between advanced home and activity", () => {
    homeQuery.current = { data: { layout: "advanced", featured: [] }, isLoading: false };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HomePage />));
      const activity = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Your activity",
      );
      expect(activity).toBeDefined();
      act(() => activity?.click());
      expect(container.textContent).toContain("activity-view:30");
      expect(container.textContent).toContain("tabs:7d,30d,90d");
      expect(container.textContent).not.toContain("responsible:full");
      const home = [...container.querySelectorAll("button")].find((button) => button.textContent?.endsWith("Home"));
      expect(home).toBeDefined();
      act(() => home?.click());
      expect(container.textContent).toContain("advanced:0:none");
    } finally {
      act(() => root.unmount());
    }
  });

  it("opens trends from advanced home and returns home", () => {
    homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: true }, isLoading: false };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HomePage />));
      const trends = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "advanced-trends",
      );
      expect(trends).toBeDefined();
      act(() => trends?.click());
      const home = [...container.querySelectorAll("button")].find((button) => button.textContent?.endsWith("Home"));
      expect(home).toBeDefined();
      act(() => home?.click());
      expect(container.textContent).toContain("advanced:0:none");
    } finally {
      act(() => root.unmount());
    }
  });

  it("hides an open trends view when the setting is disabled", () => {
    homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: true }, isLoading: false };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HomePage />));
      const trends = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "advanced-trends",
      );
      act(() => trends?.click());
      homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: false }, isLoading: false };
      act(() => root.render(<HomePage />));
      expect(container.textContent).toContain("advanced:0:none");
      expect(container.textContent).not.toContain("advanced-trends");
    } finally {
      act(() => root.unmount());
    }
  });
  it("offers no activity view on the advanced home without a KPI store", () => {
    kpi.available = false;
    homeQuery.current = { data: { layout: "advanced", featured: [], show_trends: true }, isLoading: false };
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain("advanced-trends");
    expect(html).not.toContain("Your activity");
    expect(html).not.toContain("activity-view");
  });

  it("hides responsible AI when the platform setting is disabled", () => {
    kpi.available = false;
    expect(renderToStaticMarkup(<HomePage />)).toContain("responsible:cleanup");
    homeQuery.current = { data: { layout: "classic", featured: [], show_responsible_ai: false }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("responsible:");
    homeQuery.current = { data: { layout: "classic", featured: [] }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).not.toContain("responsible:");
  });

  it("drops activity metrics without a KPI store but keeps cleanup available", () => {
    expect(renderToStaticMarkup(<HomePage />)).toContain("tabs:Quick access,Your activity,Trending");
    kpi.available = false;
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain("tabs:Quick access,Trending");
    expect(html).toContain("responsible:cleanup");
    expect(html).not.toContain("responsible:full");
  });

  it("keeps Trends selected when KPI availability changes", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(<HomePage />));
      act(() => (container.querySelector('[data-label="Trending"]') as HTMLButtonElement).click());
      kpi.available = false;
      act(() => root.render(<HomePage />));
      expect(container.querySelector('[data-label="Trending"]')?.getAttribute("data-selected")).toBe("true");
    } finally {
      act(() => root.unmount());
    }
  });

  it.each([
    [6, "Sunday"],
    [7, "Monday"],
    [8, "Tuesday"],
    [9, "Wednesday"],
    [10, "Thursday"],
    [11, "Friday"],
    [12, "Saturday"],
  ])("localizes the preferred weekday salutation on December %i", async (day, english) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, day, 9));
    vi.spyOn(Math, "random").mockReturnValue(0.66);
    givenName = "Ada";

    expect(renderToStaticMarkup(<HomePage />)).toContain(`>Happy ${english}, Ada!</h1>`);

    await i18n.changeLanguage("fr");
    givenName = null;
    homeQuery.current = { data: { layout: "advanced", featured: [] }, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).toContain(">Bienvenue sur Example</h1>");
  });

  it.each([
    ["classic", "fr", 7, 9, "Ada", "Bon début de semaine, Ada !"],
    ["advanced", "en", 8, 9, "Ada", "Ada, welcome to Example"],
    ["classic", "fr", 8, 12, null, "Bienvenue !"],
    ["advanced", "en", 8, 2, "   ", "Welcome to Example"],
    ["classic", "fr", 11, 15, null, "Bonne fin de semaine !"],
    ["advanced", "en", 11, 15, "Ada", "Ada, welcome to Example"],
    ["classic", "fr", 6, 15, "Ada", "Bon week-end, Ada !"],
    ["advanced", "en", 12, 19, "Ada", "Ada, welcome to Example"],
  ])(
    "localizes the %s home greeting in %s on December %i at %i:00",
    async (layout, language, day, hour, name, expected) => {
      await i18n.changeLanguage(language);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, day, hour));
      vi.spyOn(Math, "random").mockReturnValue(0.67);
      givenName = name;
      homeQuery.current = { data: { layout, featured: [] }, isLoading: false };

      expect(renderToStaticMarkup(<HomePage />)).toContain(`>${expected}</h1>`);
    },
  );

  it("renders a theme's existing personalized home heading", () => {
    const key = "rework.home.greetingNamed";
    const shipped = i18n.getResource("en", "translation", key);
    i18n.addResource("en", "translation", key, "Welcome to your workspace, {{name}}.");
    givenName = "Ada";
    try {
      expect(renderToStaticMarkup(<HomePage />)).toContain(">Welcome to your workspace, Ada.</h1>");
    } finally {
      i18n.addResource("en", "translation", key, shipped);
    }
  });
});

describe("HomePage mode", () => {
  it("shows the advanced quick access with the featured and question agents", () => {
    homeQuery.current = {
      data: { layout: "advanced", featured: [{}, {}], ask_agent: { display_name: "Juriste" } },
      isLoading: false,
    };
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain("advanced:2:Juriste");
    expect(html).not.toContain("Access any agent, team or prompt from here.");
  });

  it("keeps the classic home when the mode cannot be read", () => {
    homeQuery.current = { data: undefined, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).toContain("Access any agent, team or prompt from here.");
  });

  it("renders neither home while the mode loads", () => {
    homeQuery.current = { data: undefined, isLoading: true };
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).not.toContain("Access any agent, team or prompt from here.");
    expect(html).not.toContain("advanced:");
  });
});

describe("Home to empty chat", () => {
  it.each([
    ["classic", "fr", 9, 0.9, "Bonjour, Ada !", "ce mercredi", false],
    ["advanced", "en", 19, 0.9, "Ada, welcome to Example", "this evening", false],
    ["classic", "fr", 15, 0.4, "Bon mercredi, Ada !", "cet après-midi", false],
    ["classic", "fr", 9, 0.9, "Bonjour, que faisons-nous aujourd'hui ?", "ce matin", true],
  ])(
    "complements the %s greeting in %s at %i:00 after showing %s and %s",
    async (layout, language, hour, draw, heading, expression, themeOverride) => {
      await i18n.changeLanguage(language);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 9, hour));
      const random = vi.spyOn(Math, "random").mockReturnValue(draw);
      homeQuery.current = { data: { layout, featured: [] }, isLoading: false };
      givenName = themeOverride ? null : "Ada";
      sessionStorage.clear();

      const greetingKey = "rework.home.greeting";
      const shipped = i18n.getResource(language, "translation", greetingKey);
      if (themeOverride) i18n.addResource(language, "translation", greetingKey, heading);
      const container = document.createElement("div");
      const root = createRoot(container);
      const router = createMemoryRouter(
        [
          {
            element: <MainLayout />,
            children: [
              { path: "home", element: <HomePage /> },
              { path: "chat", element: <ManagedChatWelcome /> },
            ],
          },
          { path: "settings", element: <p>Settings</p> },
        ],
        { initialEntries: ["/home"] },
      );
      try {
        act(() => root.render(<RouterProvider router={router} />));
        expect(container.querySelector("h1")?.textContent).toBe(heading);

        random.mockReturnValue(0.31);
        await act(() => router.navigate("/chat"));
        expect(container.textContent).toContain(expression);
        expect(container.textContent).not.toContain("Ada");

        await act(() => router.navigate("/settings"));
        random.mockReturnValue(0.99);
        await act(() => router.navigate(-1));
        expect(container.textContent).toContain(expression);
      } finally {
        act(() => root.unmount());
        router.dispose();
        if (themeOverride) i18n.addResource(language, "translation", greetingKey, shipped);
        sessionStorage.clear();
      }
    },
  );
});
