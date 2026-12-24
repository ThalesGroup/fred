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

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let givenName: string | null = null;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key),
  }),
}));
vi.mock("../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ siteDisplayName: "Fred" }),
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: { GetUserGivenName: () => givenName },
}));
vi.mock("@shared/atoms/ButtonGroup/ButtonGroup.tsx", () => ({
  default: ({ items }: { items: { label: string }[] }) => items.map((item) => item.label).join(" "),
}));
vi.mock("@shared/atoms/Button/Button", () => ({
  default: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock("@rework/features/globalSearch/SearchLauncher", () => ({ default: () => "search-launcher" }));
vi.mock("./RecentAgents/RecentAgents.tsx", () => ({
  default: ({ agents = [] }: { agents?: unknown[] }) => `recent-agents:${agents.length}`,
}));
vi.mock("./ProjectProgress/ProjectProgress.tsx", () => ({ default: () => "project-progress" }));
vi.mock("./WhatsNewTile/WhatsNewTile.tsx", () => ({ default: () => "whats-new" }));
vi.mock("./ActivityCard/ActivityCard.tsx", () => ({ default: () => "activity-card" }));
vi.mock("./EcoCard/EcoCard.tsx", () => ({ default: () => "eco-card" }));
vi.mock("./ActivityKpis/ActivityKpis.tsx", () => ({ default: () => null }));
vi.mock("./ResponsibleAiSection/ResponsibleAiSection.tsx", () => ({ default: () => "responsible-ai-panel" }));
vi.mock("./TopAgents/TopAgents.tsx", () => ({ default: () => null }));
vi.mock("./TopTeams/TopTeams.tsx", () => ({ default: () => null }));
vi.mock("./MarketplaceTopPrompts/MarketplaceTopPrompts.tsx", () => ({ default: () => null }));
vi.mock("./AdvancedQuickAccess/AdvancedQuickAccess.tsx", () => ({
  default: ({ featured, askAgent }: { featured: unknown[]; askAgent?: { display_name: string } | null }) =>
    `advanced:${featured.length}:${askAgent?.display_name ?? "none"}`,
}));
const homeQuery = vi.hoisted(() => ({
  current: { currentData: undefined, isLoading: false } as {
    currentData: unknown;
    isLoading: boolean;
    isError?: boolean;
  },
  refetch: vi.fn(),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useOrganizationHomeQuery: () => ({ ...homeQuery.current, refetch: homeQuery.refetch }),
  useOrganizationHomeProjectsQuery: () => ({ currentData: [], isLoading: false, isError: false }),
}));

vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({
    organizationId: "org",
    loading: false,
    memberships: {
      currentData: [
        { id: "team", selectable: true },
        { id: "org", selectable: false },
      ],
    },
  }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useQueryAnalyticsQuery: () => ({ isUninitialized: true }),
}));
import HomePage from "./HomePage";

describe("HomePage mode", () => {
  beforeEach(() => {
    givenName = null;
  });

  it.each(["/home", "/marketplace/discovery"])("shows the featured and question agents on %s", (path) => {
    homeQuery.current = {
      currentData: {
        layout: "advanced",
        featured: [{ agent: { space_id: "team" } }, { agent: { space_id: "team" } }],
        ask_agent: { display_name: "Juriste", space_id: "team" },
      },
      isLoading: false,
    };
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <HomePage />
      </MemoryRouter>,
    );
    expect(html).toContain("advanced:2:Juriste");
    expect(html).not.toContain("rework.home.subtitle");
  });

  it("does not invent a layout before the configuration is available", () => {
    homeQuery.current = { currentData: undefined, isLoading: false };
    expect(
      renderToStaticMarkup(
        <MemoryRouter initialEntries={["/home"]}>
          <HomePage />
        </MemoryRouter>,
      ),
    ).not.toContain("project-progress");
  });

  it("renders neither home while the mode loads", () => {
    homeQuery.current = { currentData: undefined, isLoading: true };
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/home"]}>
        <HomePage />
      </MemoryRouter>,
    );
    expect(html).not.toContain("rework.home.subtitle");
    expect(html).not.toContain("advanced:");
  });
});

describe("HomePage classic layout", () => {
  beforeEach(() => {
    givenName = null;
  });

  it("titles the dashboard Home and keeps search and the existing summary blocks", () => {
    homeQuery.current = {
      currentData: { layout: "classic", featured: [], recent_agents: [{ space_id: "team" }, { space_id: "team" }] },
      isLoading: false,
    };
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/home"]}>
        <HomePage />
      </MemoryRouter>,
    );
    expect(html).toMatch(/<h1[^>]*>rework.home.title<\/h1>/);
    expect(html).not.toContain("rework.home.subtitle");
    expect(html).toContain("search-launcher");
    // Main column: recent agents, then project progress; side column: news, activity, footprint.
    expect(html.indexOf("recent-agents:2")).toBeLessThan(html.indexOf("project-progress"));
    expect(html.indexOf("project-progress")).toBeLessThan(html.indexOf("whats-new"));
    expect(html.indexOf("whats-new")).toBeLessThan(html.indexOf("activity-card"));
    expect(html.indexOf("activity-card")).toBeLessThan(html.indexOf("eco-card"));
    // No tab bar any more: the activity and trends open from the page.
    expect(html).not.toContain("rework.home.tabs.activity");
    expect(html).not.toContain("responsible-ai-panel");
  });
});

it("hides the eco card from saved settings and shows it when the setting is omitted", () => {
  homeQuery.current = {
    currentData: { layout: "classic", featured: [], show_trends: false, show_responsible_ai: false },
    isLoading: false,
  };
  let html = renderToStaticMarkup(
    <MemoryRouter initialEntries={["/home"]}>
      <HomePage />
    </MemoryRouter>,
  );
  expect(html).not.toContain("eco-card");
  homeQuery.current = { currentData: { layout: "classic", featured: [] }, isLoading: false };
  html = renderToStaticMarkup(
    <MemoryRouter initialEntries={["/home"]}>
      <HomePage />
    </MemoryRouter>,
  );
  expect(html).toContain("eco-card");
});

it.each(["/home", "/marketplace/discovery"])("handles loading, errors and retry on %s", async (path) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <HomePage />
        </MemoryRouter>,
      ),
    );
  homeQuery.refetch.mockClear();
  try {
    homeQuery.current = { currentData: undefined, isLoading: true };
    await render();
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    expect(host.textContent).not.toContain("advanced:");
    homeQuery.current = {
      currentData: { layout: "advanced", featured: [{ agent: { space_id: "team" } }, { agent: { space_id: "team" } }] },
      isLoading: false,
      isError: true,
    };
    await render();
    expect(host.textContent).toContain("rework.manager.unavailable");
    expect(host.textContent).not.toContain("advanced:");
    expect(host.querySelector("button")?.textContent).toBe("common.retry");
    await act(async () => host.querySelector("button")!.click());
    expect(homeQuery.refetch).toHaveBeenCalledOnce();
    homeQuery.current.isError = false;
    await render();
    expect(host.textContent).toContain("advanced:2:none");
    expect(host.textContent).not.toContain("rework.manager.unavailable");
  } finally {
    act(() => root.unmount());
  }
});

it("omits direct launches into a source-only organization while retaining team agents", () => {
  homeQuery.current = {
    currentData: {
      layout: "advanced",
      featured: [{ agent: { space_id: "org" } }, { agent: { space_id: "team" } }],
      ask_agent: { display_name: "Organization agent", space_id: "org" },
      recent_agents: [{ space_id: "org" }, { space_id: "team" }],
    },
    isLoading: false,
  };
  const html = renderToStaticMarkup(
    <MemoryRouter initialEntries={["/home"]}>
      <HomePage />
    </MemoryRouter>,
  );
  expect(html).toContain("advanced:1:none");
});
