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

import { type RouteObject } from "react-router-dom";
import { isValidElement } from "react";
import { Protected } from "@core/guards/Protected";
import { describe, expect, it, vi } from "vitest";
import { isWeaverContentRoute } from "@core/utils/weaverContentRoute";
import { PageError, RouteError } from "@components/pages/PageError/PageError";

// router.tsx reads getConfig() at module scope (for `basename`), which
// throws unless loadConfig() already ran — stub it the same way the real
// bootstrap does, without pulling in the network call.
vi.mock("./config", () => ({
  getConfig: () => ({ frontend_basename: "/" }),
}));

// Build the same route tree with in-memory history for this DOM-less test.
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, createBrowserRouter: actual.createMemoryRouter };
});

const { router, routes } = await import("./router");

// The sidebar layout's pages sit under one pathless Suspense route.
function mainPages(): RouteObject[] | undefined {
  return routes[0].children?.find((route) => route.path === "/")?.children?.[0]?.children;
}

function collectPaths(items: RouteObject[]): string[] {
  return items.flatMap((route) => [
    ...(route.path !== undefined ? [route.path] : []),
    ...(route.children ? collectPaths(route.children) : []),
  ]);
}

describe("Fred UI parity during manager reconstruction", () => {
  it("registers the error screen above all routes", () => {
    expect(router.routes).toHaveLength(1);
    expect(router.routes[0].errorElement).toEqual(<RouteError />);
  });
  it("retains all product routes instead of removing features without Rust APIs", () => {
    expect(collectPaths(routes)).toEqual([
      "/platform-access-denied",
      "/join/:token",
      "/",
      "home",
      "home/activity",
      "marketplace/discovery",
      "marketplace/trending",
      "home/discovery",
      "home/trending",
      "team/:teamId/agents",
      "team/:teamId/managed-chat/:agentInstanceId",
      "team/:teamId/processes",
      "team/:teamId/processes/:processId",
      "team/:teamId/overview",
      "team/:teamId/projects",
      "team/:teamId/skills",
      "team/:teamId/prompts",
      "team/:teamId/resources",
      "team/:teamId/knowledge-bases",
      "team/:teamId/knowledge-bases/:instanceId",
      "team/:teamId/wiki",
      "team/:teamId/wiki/:slug",
      "team/:teamId/apps",
      "team/:teamId/apps/:appId/*",
      "team/:teamId/usage",
      "team/:teamId/settings",
      "team/:teamId/settings/:section",
      "team/:teamId",
      "marketplace",
      "marketplace/teams",
      "marketplace/prompts",
      "marketplace/agents",
      "marketplace/skills",
      "admin",
      "admin/supervision",
      "admin/organizations",
      "admin/monitor",
      "admin/provisioning",
      "admin/platform-prompt",
      "admin/teams",
      "admin/platform-access",
      "admin/platform-roles",
      "admin/tasks",
      "admin/conversation-traces/settings",
      "admin/observers",
      "admin/conversation-traces",
      "admin/conversation-traces/:sessionId",
      "admin/analytics",
      "admin/features",
      "admin/annonces",
      "admin/interface",
      "admin/home-settings",
      "admin/marketplaces",
      "admin/self-test",
      "admin/corpus-audit",
      "admin/migration",
      "dev/tasks",
      "dev/library",
      "*",
      "/bootstrap",
      "/documents/:uid",
      "/gcu",
      "/gdpr",
      "/release-notes",
      "/help",
      "/help/:lang/:sectionId?/:pageId?",
      "/ppt-filler-help",
      "/settings",
      "unauthorized",
    ]);
  });
  it("keeps account/legal pages outside the sidebar while retaining admission guards", () => {
    const guarded = routes[0];
    expect(guarded.element).toBeDefined();
    const pages = mainPages();
    for (const path of ["/settings", "/gcu", "/gdpr", "/release-notes"]) {
      expect(guarded.children?.some((route) => route.path === path)).toBe(true);
      expect(pages?.some((route) => route.path === path)).toBe(false);
    }
    expect(pages?.find((route) => route.path === "*")?.element).toEqual(<PageError />);
  });
});

it("keeps invitation entry behind Weaver admission without legacy announcement or charter queries", () => {
  expect(isWeaverContentRoute("/join/invitation-token")).toBe(true);
});

it("serves a team's projects page under Weaver admission only", () => {
  expect(isWeaverContentRoute("/team/team-1/projects")).toBe(true);
});

it("activates diagnostic routes under their distinct native organization guards", () => {
  const pages = mainPages();
  for (const [path, requires] of [
    ["admin/conversation-traces", "conversationTraces"],
    ["admin/conversation-traces/:sessionId", "conversationTraces"],
    ["admin/conversation-traces/settings", "conversationTraceSettings"],
    ["admin/observers", "conversationTraceSettings"],
  ]) {
    const element = pages?.find((route) => route.path === path)?.element;
    expect(isValidElement<{ requires: string }>(element) && element.type).toBe(Protected);
    expect(isValidElement<{ requires: string }>(element) && element.props.requires).toBe(requires);
  }
});
