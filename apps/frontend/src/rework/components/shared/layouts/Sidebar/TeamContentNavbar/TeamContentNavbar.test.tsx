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

import { type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  working: { organizationId: "org" as string | undefined, loading: false, error: undefined as unknown },
  navigate: vi.fn(),
  membershipError: false,
  canManage: false,
  canRead: true,
  accessPending: false,
  accessError: undefined as unknown,
  refetchAccess: vi.fn(),
  memberships: [] as {
    id: string;
    kind: string;
    name: string;
    roles: string[];
    selectable?: boolean;
    parent_id?: string;
    organization_id?: string;
  }[],
  isPersonalTeam: false,
  pathname: "/team/team-1/resources",
  relations: ["team_member"] as string[],
  charterEnabled: undefined as boolean | undefined,
  result: { data: undefined, isError: false } as {
    data?: Array<Record<string, unknown>>;
    isError: boolean;
  },
  refetchKnowledgeBases: vi.fn(),
  knowledgeBasesQuery: vi.fn(),
  avatarQuery: vi.fn(),
  wiki: vi.fn(),
  applications: vi.fn(),
  canUseKnowledgeBases: true,
  knowledgeBases: { currentData: undefined, isError: false } as {
    currentData?: { definition_id: string; name: string; description: string }[];
    isError: boolean;
  },
  wikiEnabled: undefined as boolean | undefined,
  wikiError: false,
  defaultTeamAvatarFile: "",
  teamAvatarImageUrl: undefined as string | undefined,
  userPictureUrl: undefined as string | undefined,
}));

vi.mock("@core/hooks/useWorkingOrganization", () => ({ useWorkingOrganization: () => h.working }));

vi.mock("../../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSpaceKnowledgeBasesQuery: (args: unknown, options: unknown) => {
    h.knowledgeBasesQuery(args, options);
    return { ...h.knowledgeBases, refetch: h.refetchKnowledgeBases };
  },
  useMarketplaceProposalSpacesQuery: () => ({ currentData: { items: [], next_cursor: null }, isError: false }),
  useGetTeamAvatarQuery: () => ({ currentData: h.teamAvatarImageUrl }),
  useGetMyAvatarQuery: (_arg: undefined, { skip }: { skip: boolean }) => {
    h.avatarQuery(skip);
    return { currentData: skip ? undefined : h.userPictureUrl };
  },
  useMySpacesQuery: () => ({
    currentData: h.memberships.map((space) => ({ selectable: true, ...space })),
    isError: h.membershipError,
  }),
  useWikiAvailabilityQuery: (
    args: { spaceId: string },
    options: { skip: boolean; refetchOnMountOrArgChange: boolean },
  ) => {
    h.wiki(args, options);
    return {
      currentData: options.skip || h.wikiEnabled === undefined ? undefined : { enabled: h.wikiEnabled },
      isError: !options.skip && h.wikiError,
    };
  },
}));

vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: (_id: string, permission: string) => ({
    offered: !h.accessError && (permission === "manage" ? h.canManage : h.canRead),
    allowed: !h.accessError && !h.accessPending && (permission === "manage" ? h.canManage : h.canRead),
    error: h.accessError,
    refetch: () => h.refetchAccess(permission),
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, o?: { name?: string }) => (o?.name ? `${key}:${o.name}` : key) }),
}));
vi.mock("react-router-dom", () => ({
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  useLocation: () => ({ pathname: h.pathname }),
  useNavigate: () => h.navigate,
  useParams: () => ({ teamId: h.pathname.split("/")[2] }),
  NavLink: ({ to, children }: { to: string; children: ReactNode | ((args: { isActive: boolean }) => ReactNode) }) => (
    <a href={to}>{typeof children === "function" ? children({ isActive: false }) : children}</a>
  ),
}));
vi.mock("../../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({
    agentIconName: "smart_toy",
    agentsNicknamePlural: "agents",
    defaultTeamAvatarFile: h.defaultTeamAvatarFile,
  }),
}));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({
  useTeamCapabilities: () => ({
    canUpdateAgents: true,
    canUpdateInfo: false,
    canUseTeamKnowledgeBases: h.canUseKnowledgeBases,
  }),
}));
vi.mock("@hooks/teamCapabilities.ts", () => ({ hasElevatedTeamRole: () => false }));
vi.mock("@rework/features/applications/useTeamApplications.ts", () => ({
  useTeamApplications: (teamId: string, skip: boolean) => {
    h.applications(teamId, skip);
    return h.result;
  },
}));
vi.mock("../../../../../../slices/legacyControlPlane/legacyControlPlaneApiEnhancements", () => ({
  useKnowledgeBaseDefinitionsQuery: (args: unknown, options: unknown) => {
    h.knowledgeBasesQuery(args, options);
    return { ...h.knowledgeBases, refetch: h.refetchKnowledgeBases };
  },
}));
vi.mock("@shared/molecules/SpaceSwitcher/SpaceSwitcher", () => ({
  default: ({ identity }: { identity?: { title: string; action?: ReactNode } }) => (
    <header data-space-switcher>
      {identity?.title}
      {identity?.action}
    </header>
  ),
}));
vi.mock("@shared/organisms/ChatList/ChatList.tsx", () => ({ default: () => <div data-chat-list /> }));

import TeamContentNavbar from "./TeamContentNavbar.tsx";

beforeEach(() => {
  h.working = { organizationId: "org", loading: false, error: undefined };
  h.navigate.mockClear();
  h.membershipError = false;
  h.relations = ["team_member"];
  h.canManage = false;
  h.pathname = "/team/team-1/resources";
  h.memberships = [{ id: "team-1", kind: "team", name: "Team One", organization_id: "org", roles: ["member"] }];
  h.knowledgeBases = { currentData: [], isError: false };
  h.result = { data: undefined, isError: false };
  h.canRead = true;
  h.accessPending = false;
  h.accessError = undefined;
  h.refetchAccess.mockClear();
  h.isPersonalTeam = false;
  h.wikiEnabled = undefined;
  h.wikiError = false;
  h.wiki.mockClear();
});

const application = {
  id: "example",
  version: "1.0.0",
  name: { en: "Example" },
  description: { en: "An example application" },
  icon: "extension",
  ui_prefix: "/apps/example",
};

it.each(["team", "organization"])("keeps %s chat history until access is refused", (kind) => {
  h.memberships = [{ id: "team-1", kind, name: "Research", roles: ["editor"] }];
  h.canManage = true;
  h.knowledgeBases.currentData = [{ definition_id: "source", name: "Source", description: "" }];
  h.wikiEnabled = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    flushSync(() => root.render(<TeamContentNavbar />));
    const chatList = container.querySelector("[data-chat-list]");
    expect(chatList).not.toBeNull();
    h.accessPending = true;
    flushSync(() => root.render(<TeamContentNavbar />));
    for (const route of ["agents", "resources", "skills", "prompts", "knowledge-bases", "wiki"]) {
      expect(container.querySelector(`a[href="/team/team-1/${route}"]`)).not.toBeNull();
    }
    expect(container.querySelector("[data-chat-list]")).toBe(chatList);
    expect(container.querySelector('button[aria-label="rework.teamSettings.navigation.settings"]')).not.toBeNull();
    h.accessPending = false;
    h.canRead = h.canManage = false;
    flushSync(() => root.render(<TeamContentNavbar />));
    expect(container.querySelector('a[href="/team/team-1/agents"]')).toBeNull();
    expect(container.querySelector("[data-chat-list]")).toBeNull();
    expect(container.querySelector('button[aria-label="rework.teamSettings.navigation.settings"]')).toBeNull();
  } finally {
    flushSync(() => root.unmount());
  }
});

it("offers a local retry after access checks fail and restores navigation when they succeed", () => {
  h.accessError = { status: 503 };
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    flushSync(() => root.render(<TeamContentNavbar />));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("rework.sidebar.team.accessError");
    expect(container.querySelector('a[href="/team/team-1/agents"]')).toBeNull();
    container.querySelector<HTMLButtonElement>('button[aria-label="common.retry"]')!.click();
    expect(h.refetchAccess.mock.calls).toEqual([["read"], ["manage"]]);
    h.accessError = undefined;
    flushSync(() => root.render(<TeamContentNavbar />));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('a[href="/team/team-1/agents"]')).not.toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
  } finally {
    flushSync(() => root.unmount());
  }
});

describe("TeamContentNavbar applications entry", () => {
  beforeEach(() => {
    h.isPersonalTeam = false;
    h.result = { data: undefined, isError: false };
  });

  it("adds exactly one generic Apps entry when an authorized app is available", () => {
    h.result.data = [application];
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html.match(/href="\/team\/team-1\/apps"/g)).toHaveLength(1);
    expect(html).toContain("rework.sidebar.team.menu.apps");
    expect(html).not.toContain(application.id);
  });

  it("hides Apps when the catalog is unavailable, empty, or failed", () => {
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/apps"');

    h.result = { data: [], isError: false };
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/apps"');

    h.result = { data: [application], isError: true };
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/apps"');
  });

  // Fred no longer compiles application code, so an app version Fred has never
  // heard of is ordinary — it must not suppress the entry the way a build-time
  // registry miss once did.
  it("shows Apps for an application version this Fred build predates", () => {
    h.result = { data: [{ ...application, version: "2.0.0" }], isError: false };
    expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain('href="/team/team-1/apps"');
  });

  it("never shows Apps for a personal space", () => {
    h.isPersonalTeam = true;
    h.memberships[0].kind = "personal";
    h.result = { data: [application], isError: false };
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/apps"');
  });

  it("uses the authorized catalog without a deployment switch", () => {
    h.result.data = [application];
    expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain('href="/team/team-1/apps"');
  });
});

// WIKI-03: the wiki exists for a team only where an admin enabled the
// `team_wiki` capability. The entry has to follow that, or a member clicks
// into a page the control-plane refuses.
describe("TeamContentNavbar — the wiki entry", () => {
  beforeEach(() => {
    h.isPersonalTeam = false;
    h.result = { data: undefined, isError: false };
    h.wikiEnabled = undefined;
    h.pathname = "/team/team-1/agents";
    h.memberships = [{ id: "team-1", kind: "team", name: "Team One", roles: ["member"] }];
  });

  it.each(["agents", "resources", "prompts", "wiki", "managed-chat/session-1"])(
    "offers the enabled wiki to a reader on %s",
    (route) => {
      h.pathname = `/team/team-1/${route}`;
      h.wikiEnabled = true;
      expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain('href="/team/team-1/wiki"');
      expect(h.wiki).toHaveBeenLastCalledWith({ spaceId: "team-1" }, { skip: false, refetchOnMountOrArgChange: true });
    },
  );

  it("skips availability and hides the wiki without content read access", () => {
    h.canRead = false;
    h.canManage = true;
    try {
      h.wikiEnabled = true;
      expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/wiki"');
      expect(h.wiki).toHaveBeenLastCalledWith({ spaceId: "team-1" }, { skip: true, refetchOnMountOrArgChange: true });
    } finally {
      h.canManage = false;
    }
  });

  it.each(["personal", "project", "organization"])("keeps the wiki available for an authorized %s space", (kind) => {
    h.memberships = [{ id: "team-1", kind, name: "Workspace", roles: ["member"] }];
    h.wikiEnabled = true;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain('href="/team/team-1/wiki"');
    expect(h.wiki).toHaveBeenLastCalledWith({ spaceId: "team-1" }, { skip: false, refetchOnMountOrArgChange: true });
  });

  it.each([undefined])("skips availability for unsupported space kind %s", (kind) => {
    h.memberships = kind ? [{ id: "team-1", kind, name: "Unsupported", roles: ["member"] }] : [];
    h.wikiEnabled = true;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/wiki"');
    expect(h.wiki).toHaveBeenLastCalledWith(
      { spaceId: kind ? "team-1" : "" },
      { skip: true, refetchOnMountOrArgChange: true },
    );
  });

  it("hides the wiki when availability fails despite a previous enabled response", () => {
    h.wikiEnabled = true;
    h.wikiError = true;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/wiki"');
  });

  it.each(["team", "personal", "project"])("hides it in a %s space when the capability is off", (kind) => {
    h.memberships = [{ id: "team-1", kind, name: "Workspace", roles: ["member"] }];
    h.wikiEnabled = false;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/team/team-1/wiki");
  });

  it("hides it while the answer is still unknown", () => {
    // Showing it optimistically means an entry that appears and then vanishes
    // on a slow answer — worse than one that arrives a moment late.
    h.wikiEnabled = undefined;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/team/team-1/wiki");
  });
});

describe("TeamContentNavbar — knowledge bases and beta badges", () => {
  beforeEach(() => {
    h.canManage = true;
    h.knowledgeBases = { currentData: undefined, isError: false };
    h.wikiEnabled = true;
  });

  it("shows existing space knowledge bases without a beta badge", () => {
    h.memberships = [{ id: "team-1", kind: "team", name: "Team One", roles: ["member"] }];
    h.knowledgeBases.currentData = [{ definition_id: "source", name: "Source", description: "" }];
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    const entry = (route: string) => html.split(`href="/team/team-1/${route}"`)[1]?.split("</a>")[0];
    const knowledgeBases = entry("knowledge-bases");
    expect(knowledgeBases).toContain("rework.sidebar.team.menu.knowledgeBases");
    expect(knowledgeBases).not.toContain("aria-label=");
    const wiki = entry("wiki");
    expect(wiki).toBeDefined();
    expect(wiki).not.toContain("aria-label=");
  });

  it.each([
    { currentData: undefined, isError: false },
    { currentData: undefined, isError: true },
    { currentData: [], isError: false },
  ])("hides knowledge bases when the space list is empty or unavailable: %j", (result) => {
    h.knowledgeBases = result;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/team/team-1/knowledge-bases");
  });

  it("hides cached knowledge bases when a refresh fails", () => {
    h.knowledgeBases = {
      currentData: [{ definition_id: "source", name: "Source", description: "" }],
      isError: true,
    };
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/team/team-1/knowledge-bases");
  });

  it("requires team permission even with cached enabled definitions", () => {
    h.canManage = false;
    h.knowledgeBases.currentData = [{ definition_id: "source", name: "Source", description: "" }];
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/team/team-1/knowledge-bases");
  });
});

describe("TeamContentNavbar — pending knowledge base entry", () => {
  it("skips the space knowledge-base list without Manage", () => {
    h.knowledgeBasesQuery.mockClear();
    h.refetchKnowledgeBases.mockClear();
    h.canUseKnowledgeBases = true;
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).not.toContain("/weaver/features");
    expect(h.knowledgeBasesQuery).toHaveBeenLastCalledWith(
      { spaceId: "team-1" },
      expect.objectContaining({ skip: true, pollingInterval: 0 }),
    );
    expect(h.refetchKnowledgeBases).not.toHaveBeenCalled();
  });
});

it("skips legacy sidebar reads and shows the Weaver chat list on agent management", () => {
  h.pathname = "/team/team-1/agents";
  h.memberships = [{ id: "team-1", kind: "team", name: "Team One", roles: ["member"] }];
  const html = renderToStaticMarkup(<TeamContentNavbar />);
  expect(h.avatarQuery).not.toHaveBeenCalled();
  expect(h.applications).toHaveBeenLastCalledWith("team-1", false);
  expect(h.wiki).toHaveBeenLastCalledWith({ spaceId: "team-1" }, { skip: false, refetchOnMountOrArgChange: true });
  expect(h.knowledgeBasesQuery).toHaveBeenLastCalledWith(
    { spaceId: "team-1" },
    expect.objectContaining({ skip: true, pollingInterval: 0 }),
  );
  expect(html).toContain("data-chat-list");
  expect(html).not.toContain("rework.weaverAgents.chatUnavailable");
});

it("offers a team's settings to its members only, never to someone the server denies reading", () => {
  h.canManage = false;
  h.canRead = true;
  h.pathname = "/team/team-1/agents";
  h.memberships = [{ id: "team-1", kind: "team", name: "Pilote", roles: ["member"] }];
  try {
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).toContain("rework.teamSettings.navigation.settings");
    expect(html).toContain("data-chat-list");
    h.canRead = false;
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("rework.teamSettings.navigation.settings");
    h.pathname = "/team/team-1/settings/members";
    renderToStaticMarkup(<TeamContentNavbar />);
  } finally {
    h.memberships = [];
    h.canManage = false;
    h.canRead = true;
  }
});

it.each(["organization", "team", "project"])("offers the same prompts entry for a %s reader", (kind) => {
  h.pathname = "/team/team-1/prompts";
  h.memberships = [{ id: "team-1", kind, name: "Space", roles: ["member"] }];
  h.canRead = true;
  const html = renderToStaticMarkup(<TeamContentNavbar />);
  expect(html).toContain('href="/team/team-1/prompts"');
  expect(html).toContain('href="/team/team-1/agents"');
  expect(html).toContain("data-chat-list");
  h.canRead = false;
  expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/prompts"');
});

it("keeps the selector above the action that closes space settings", () => {
  h.memberships = [
    { id: "org", kind: "organization", name: "Acme", roles: ["member"] },
    { id: "team-1", kind: "team", name: "Research", organization_id: "org", roles: ["owner"] },
  ];
  expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain("data-space-switcher");
  h.pathname = "/team/team-1/settings/members";
  const settings = renderToStaticMarkup(<TeamContentNavbar />);
  // Leaving settings stays below the space selector.
  expect(settings).not.toContain("rework.backTo:");
  expect(settings.indexOf("rework.teamSettings.navigation.closeSettings")).toBeGreaterThan(
    settings.indexOf("Research"),
  );
  expect(settings).not.toContain(">rework.teamSettings.navigation.settings<");
});

describe("TeamContentNavbar — the projects entry", () => {
  const research = { id: "team-1", kind: "team", name: "Research", organization_id: "org", roles: ["member"] };
  const atlas = {
    id: "atlas",
    kind: "project",
    name: "Atlas",
    organization_id: "org",
    parent_id: "team-1",
    roles: ["member"],
  };
  beforeEach(() => {
    h.pathname = "/team/team-1/resources";
    h.canRead = true;
    h.canManage = false;
  });

  it("keeps projects after primary resources without listing individual projects", () => {
    h.memberships = [research, atlas];
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    const agents = html.indexOf('href="/team/team-1/agents"');
    const projects = html.indexOf('href="/team/team-1/projects"');
    expect(projects).toBeGreaterThan(-1);
    expect(projects).toBeGreaterThan(agents);
    expect(html).not.toContain('href="/team/atlas"');
  });

  it("offers the entry to the team's members only", () => {
    h.canRead = false;
    h.memberships = [research, atlas];
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/projects"');
  });

  it("never offers projects in a project's panel", () => {
    h.memberships = [{ ...atlas, id: "team-1", parent_id: "research" }];
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).toContain('href="/team/team-1/resources"');
    expect(html).not.toContain("/projects");
  });
});

describe("TeamContentNavbar — project parameters", () => {
  beforeEach(() => {
    h.canRead = true;
    h.memberships = [
      { id: "team-1", kind: "project", name: "Atlas", organization_id: "org", parent_id: "research", roles: ["owner"] },
    ];
  });

  it("lists parameters first in a managed project's settings, never in its content navigation", () => {
    h.canManage = true;
    h.pathname = "/team/team-1/resources";
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain("/settings/parameters");
    h.pathname = "/team/team-1/settings/members";
    const settings = renderToStaticMarkup(<TeamContentNavbar />);
    const parameters = settings.indexOf('href="/team/team-1/settings/parameters"');
    expect(parameters).toBeGreaterThan(-1);
    expect(parameters).toBeLessThan(settings.indexOf('href="/team/team-1/settings/members"'));
    // The business context sits between the parameters and the members.
    const context = settings.indexOf('href="/team/team-1/settings/context"');
    expect(context).toBeGreaterThan(parameters);
    expect(context).toBeLessThan(settings.indexOf('href="/team/team-1/settings/members"'));
  });

  it("hides parameters and context from a project reader without Manage", () => {
    h.canManage = false;
    h.pathname = "/team/team-1/settings/members";
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).not.toContain("/settings/parameters");
    expect(html).not.toContain("/settings/context");
  });
});

describe("TeamContentNavbar collective usage", () => {
  beforeEach(() => {
    h.pathname = "/team/team-1/agents";
    h.canRead = false;
    h.canManage = false;
    h.memberships = [{ id: "team-1", kind: "team", name: "Research", organization_id: "org", roles: ["analyst"] }];
  });

  it.each([
    { kind: "team", role: "owner", manage: true },
    { kind: "team", role: "owner", manage: false },
    { kind: "team", role: "analyst", manage: false },
    { kind: "project", role: "owner", manage: true },
    { kind: "project", role: "analyst", manage: false },
  ])("opens $kind consumption through settings for $role (Manage: $manage)", ({ kind, role, manage }) => {
    h.memberships[0] = { ...h.memberships[0], kind, roles: ["member", role] };
    h.canManage = manage;
    // An owner is a member: managing a space comes with reading it.
    h.canRead = manage;
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      flushSync(() => root.render(<TeamContentNavbar />));
      expect(container.querySelector('a[href="/team/team-1/usage"]')).toBeNull();
      expect(!!container.querySelector('a[href="/team/team-1/agents"]')).toBe(manage);
      container
        .querySelector<HTMLButtonElement>('button[aria-label="rework.teamSettings.navigation.settings"]')!
        .click();
      const landing = manage ? "settings/parameters" : "usage";
      expect(h.navigate).toHaveBeenCalledWith(`/team/team-1/${landing}`, {
        state: { focusPanel: true },
      });
      h.pathname = manage ? "/team/team-1/settings/members" : "/team/team-1/usage";
      flushSync(() => root.render(<TeamContentNavbar />));
      const links = container.querySelectorAll('a[href="/team/team-1/usage"]');
      expect(links).toHaveLength(1);
      expect(links[0].textContent).toContain("rework.teamSettings.navigation.usage");
      expect(container.querySelector('button[aria-label="rework.teamSettings.navigation.settings"]')).toBeNull();
      expect(!!container.querySelector('a[href="/team/team-1/settings/members"]')).toBe(manage);
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it.each(["member", "editor", "organization_admin"])("does not infer usage from %s or legacy roles", (role) => {
    h.memberships[0].roles = [role];
    h.canRead = h.canManage = true;
    h.relations = ["team_admin", "team_analyst"];
    h.pathname = "/team/team-1/settings/members";
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/usage"');
  });

  it.each(["owner", "organization_admin"])("does not inherit the parent %s role", (role) => {
    h.memberships[0].roles = ["member"];
    h.memberships.push({ id: "org", kind: "organization", name: "Acme", organization_id: "org", roles: [role] });
    h.pathname = "/team/team-1/usage";
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/usage"');
  });

  it.each(["loading", "error", "missing", "other-organization", "membership-error", "revoked"])(
    "hides the entry for %s context despite previously available roles",
    (state) => {
      expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain(
        'aria-label="rework.teamSettings.navigation.settings"',
      );
      h.pathname = "/team/team-1/usage";
      expect(renderToStaticMarkup(<TeamContentNavbar />)).toContain('href="/team/team-1/usage"');
      if (state === "loading") h.working.loading = true;
      if (state === "error") h.working.error = new Error("unavailable");
      if (state === "missing") h.working.organizationId = undefined;
      if (state === "other-organization") h.working.organizationId = "other";
      if (state === "membership-error") h.membershipError = true;
      if (state === "revoked") h.memberships[0].roles = ["member"];
      expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/usage"');
      h.pathname = "/team/team-1/agents";
      expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain(
        'aria-label="rework.teamSettings.navigation.settings"',
      );
    },
  );

  it.each(["usage", "settings/members"])(
    "offers the roster but keeps Analyst out of management links on %s",
    (route) => {
      h.canRead = true;
      h.pathname = `/team/team-1/${route}`;
      const html = renderToStaticMarkup(<TeamContentNavbar />);
      expect(html).toContain('href="/team/team-1/usage"');
      expect(html).toContain('href="/team/team-1/settings/members"');
      expect(html).not.toContain('href="/team/team-1/settings/offers"');
    },
  );

  it("keeps management and usage navigation together for an authorized Owner", () => {
    h.memberships[0].roles = ["member", "owner"];
    h.canManage = true;
    h.canRead = true;
    h.pathname = "/team/team-1/settings/members";
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).toContain('href="/team/team-1/usage"');
    expect(html).toContain('href="/team/team-1/settings/members"');
    expect(html).toContain('href="/team/team-1/settings/offers"');
  });

  it("preserves the personal shortcut without a collective link and excludes organizations", () => {
    h.memberships[0].kind = "personal";
    h.memberships[0].roles = ["owner"];
    const personal = renderToStaticMarkup(<TeamContentNavbar />);
    expect(personal).toContain('aria-label="rework.teamUsage.title"');
    expect(personal).not.toContain('href="/team/team-1/usage"');
    h.memberships[0].kind = "organization";
    expect(renderToStaticMarkup(<TeamContentNavbar />)).not.toContain('href="/team/team-1/usage"');
  });

  it("lists usage then context in the personal space's own menu, never collective settings", () => {
    h.memberships[0].kind = "personal";
    h.memberships[0].roles = ["editor"];
    h.canManage = false;
    for (const pathname of ["/team/team-1/usage", "/team/team-1/settings/context"]) {
      h.pathname = pathname;
      const html = renderToStaticMarkup(<TeamContentNavbar />);
      const usage = html.indexOf('href="/team/team-1/usage"');
      expect(usage).toBeGreaterThan(-1);
      expect(html.indexOf('href="/team/team-1/settings/context"')).toBeGreaterThan(usage);
      expect(html).not.toContain('href="/team/team-1/settings/members"');
      // The header gear opens usage; it is not offered again from inside the menu.
      expect(html).not.toContain('aria-label="rework.teamUsage.title"');
    }
  });

  it("gives personal usage its own active menu entry", () => {
    h.memberships[0].kind = "personal";
    h.memberships[0].roles = ["owner"];
    h.pathname = "/team/team-1/usage";
    const html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).toContain('href="/team/team-1/usage"');
    expect(html).toContain("rework.teamUsage.title");
    expect(html).not.toContain('href="/team/team-1/agents"');
  });
});

it("offers team activity and the member list to the team's members only", () => {
  h.pathname = "/team/team-1/settings/activity";
  h.memberships = [{ id: "team-1", kind: "team", name: "Pilote", roles: ["member"] }];
  h.canManage = false;
  h.canRead = true;
  try {
    let html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).toContain('href="/team/team-1/settings/activity"');
    expect(html).toContain('href="/team/team-1/settings/members"');
    expect(html).not.toContain('href="/team/team-1/settings/parameters"');
    h.canRead = false;
    html = renderToStaticMarkup(<TeamContentNavbar />);
    expect(html).not.toContain('href="/team/team-1/settings/activity"');
    expect(html).not.toContain('href="/team/team-1/settings/members"');
  } finally {
    h.memberships = [];
    h.canManage = false;
    h.canRead = true;
  }
});

it("offers an authorized evaluation application to an analyst without content read", () => {
  h.canRead = false;
  h.memberships = [{ id: "team-1", kind: "team", name: "Team One", roles: ["analyst"] }];
  h.result = { data: [application], isError: false };
  const html = renderToStaticMarkup(<TeamContentNavbar />);
  expect(h.applications).toHaveBeenLastCalledWith("team-1", false);
  expect(html).toContain('href="/team/team-1/apps"');
});

it.each(["resources", "wiki", "knowledge-bases", "processes", "overview"])(
  "takes the selected space's name from current memberships on %s and clears it after a space change",
  (page) => {
    h.pathname = `/team/team-1/${page}`;
    h.memberships = [{ id: "team-1", kind: "team", name: "First workspace", roles: ["member"] }];
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      flushSync(() => root.render(<TeamContentNavbar />));
      expect(host.textContent).toContain("First workspace");
      h.pathname = `/team/team-2/${page}`;
      flushSync(() => root.render(<TeamContentNavbar />));
      expect(host.textContent).not.toContain("First workspace");
      h.memberships = [{ id: "team-2", kind: "team", name: "Second workspace", roles: ["member"] }];
      flushSync(() => root.render(<TeamContentNavbar />));
      expect(host.textContent).toContain("Second workspace");
      h.membershipError = true;
      flushSync(() => root.render(<TeamContentNavbar />));
      expect(host.textContent).not.toContain("Second workspace");
    } finally {
      flushSync(() => root.unmount());
    }
  },
);
