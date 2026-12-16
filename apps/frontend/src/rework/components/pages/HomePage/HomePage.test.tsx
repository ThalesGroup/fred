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
vi.mock("./HomeSearch/HomeSearch.tsx", () => ({ default: () => null }));
vi.mock("./RecentAgents/RecentAgents.tsx", () => ({ default: () => null }));
vi.mock("./ActivityKpis/ActivityKpis.tsx", () => ({ default: () => null }));
vi.mock("./ResponsibleAiSection/ResponsibleAiSection.tsx", () => ({ default: () => "responsible-ai-panel" }));
vi.mock("./TopAgents/TopAgents.tsx", () => ({ default: () => null }));
vi.mock("./TopTeams/TopTeams.tsx", () => ({ default: () => null }));
vi.mock("./MarketplaceTopPrompts/MarketplaceTopPrompts.tsx", () => ({ default: () => null }));
vi.mock("./AdvancedQuickAccess/AdvancedQuickAccess.tsx", () => ({
  default: ({ featured, askAgent }: { featured: unknown[]; askAgent?: { display_name: string } | null }) =>
    `advanced:${featured.length}:${askAgent?.display_name ?? "none"}`,
}));
const homeQuery = vi.hoisted(() => ({ current: { currentData: undefined as unknown, isLoading: false } }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useOrganizationHomeQuery: () => homeQuery.current,
}));

vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({ organizationId: "org", loading: false }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useQueryAnalyticsQuery: () => ({ isUninitialized: true }),
}));
import HomePage from "./HomePage";

describe("HomePage greeting", () => {
  beforeEach(() => {
    givenName = null;
    homeQuery.current = { currentData: { layout: "classic", featured: [] }, isLoading: false };
  });

  it("greets with the token given name, like the chat welcome does", () => {
    givenName = "Ada";
    expect(renderToStaticMarkup(<HomePage />)).toContain("rework.home.greetingNamed:Ada");
  });

  it("falls back to the unnamed greeting rather than showing an identifier", () => {
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain("rework.home.greeting<");
    expect(html).not.toContain("greetingNamed");
  });
});

describe("HomePage mode", () => {
  beforeEach(() => {
    givenName = null;
  });

  it("shows the advanced quick access with the featured and question agents", () => {
    homeQuery.current = {
      currentData: { layout: "advanced", featured: [{}, {}], ask_agent: { display_name: "Juriste" } },
      isLoading: false,
    };
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain("advanced:2:Juriste");
    expect(html).not.toContain("rework.home.subtitle");
  });

  it("keeps the classic home when the mode cannot be read", () => {
    homeQuery.current = { currentData: undefined, isLoading: false };
    expect(renderToStaticMarkup(<HomePage />)).toContain("rework.home.subtitle");
  });

  it("renders neither home while the mode loads", () => {
    homeQuery.current = { currentData: undefined, isLoading: true };
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).not.toContain("rework.home.subtitle");
    expect(html).not.toContain("advanced:");
  });
});

it("hides optional sections from saved settings and defaults omitted settings to visible", () => {
  homeQuery.current = {
    currentData: { layout: "classic", featured: [], show_trends: false, show_responsible_ai: false },
    isLoading: false,
  };
  let html = renderToStaticMarkup(<HomePage />);
  expect(html).not.toContain("rework.home.tabs.trending");
  expect(html).not.toContain("responsible-ai-panel");
  homeQuery.current = { currentData: { layout: "classic", featured: [] }, isLoading: false };
  html = renderToStaticMarkup(<HomePage />);
  expect(html).toContain("rework.home.tabs.trending");
  expect(html).toContain("responsible-ai-panel");
});
