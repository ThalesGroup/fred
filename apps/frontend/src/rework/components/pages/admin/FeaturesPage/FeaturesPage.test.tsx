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

// The Capabilities dashboard is data-driven from the aggregated enablement list.
// `t` is mocked to echo its key (plus any interpolated count), so we assert on
// which key each state uses and on the enabled-team count and health it renders.

import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CapabilityEnablementItem,
  DiscoverySourceStatus,
  Team,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const h = vi.hoisted(() => ({
  applicationsEnabled: false,
  canAdmin: false,
  list: { data: undefined, isLoading: false, isError: false } as {
    data?: { items?: CapabilityEnablementItem[] };
    isLoading: boolean;
    isError: boolean;
  },
  allTeams: { data: [] as Team[], isLoading: false, isError: false },
  allTeamsArg: undefined as unknown,
  // Every key `t` was asked for during the last render. Needed for hints that
  // live in a `Tooltip`: its panel is portaled and only mounts once hovered, so
  // `renderToStaticMarkup` (no effects, no DOM) never contains the hint text —
  // the key request is the only observable signal that the hint was wired up.
  tKeys: [] as string[],
  discoverySources: [] as DiscoverySourceStatus[],
  discoveryVerifiedSourceIds: undefined as string[] | undefined,
  podDefaults: [
    { runtime_id: "pod-a", base_url: "http://pod-a", reachable: true, effective_profile_id: "chat.manual" },
  ] as {
    runtime_id: string;
    base_url: string;
    reachable: boolean;
    effective_profile_id: string | null;
  }[],
  refetch: (async () => {}) as () => Promise<{ error?: unknown } | void>,
  refreshDiscovery: () => ({ unwrap: async () => ({ sources: [], pod_chat_default_available: true }) }),
  setAgentDefault: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
}));
const translate = vi.hoisted(
  () => (key: string, opts?: { defaultValue?: string; count?: number; content?: string }) => {
    h.tKeys.push(key);
    const interpolated = opts?.count ?? opts?.content;
    return opts?.defaultValue ?? (interpolated === undefined ? key : `${key}:${interpolated}`);
  },
);

// `t` echoes its key, but appends an interpolated `count` (or the composed
// `content` of the "All (…)" wrapper) when one is passed — those are the values
// under test for the enabled-teams column, and a bare key echo would hide
// whether the right number ever reached the label.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: translate,
    i18n: { language: "en" },
  }),
}));

vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../slices/controlPlane/controlPlaneOpenApi")>()),
  useGetPlatformSkillsQuery: () => ({
    data: { skills: [], unavailable_runtime_ids: [], unsupported_runtime_ids: [], disabled_skill_names: [] },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useSetPlatformSkillEnabledMutation: () => [vi.fn(), { isLoading: false }],
}));

vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useAdminCapabilitiesQuery: () => ({ ...h.list, refetch: h.refetch }),
  useModelDiscoveryQuery: () => ({
    data: { sources: h.discoverySources, verified_source_ids: h.discoveryVerifiedSourceIds },
    refetch: h.refetch,
  }),
  usePodChatDefaultsQuery: () => ({ data: { pods: h.podDefaults }, isFetching: false, isError: false }),
  useRefreshModelDiscoveryMutation: () => [h.refreshDiscovery, { isLoading: false, isError: false }],
  useListAllTeamsQuery: (arg: unknown) => {
    h.allTeamsArg = arg;
    return h.allTeams;
  },
  useSetCapabilityDefaultOnMutation: () => [vi.fn(), { isLoading: false }],
  useSetCapabilityAgentDefaultMutation: () => [h.setAgentDefault, { isLoading: false }],
  useSetModelReasoningMutation: () => [vi.fn(), { isLoading: false }],
  useLazyCapabilityRevokeImpactQuery: () => [vi.fn(), { data: undefined, isFetching: false }],
  // The always-mounted PlatformModelBindingsPanel child calls this
  // unconditionally regardless of its own `open` prop; the panel's own
  // behavior is exercised by PlatformModelBindingsPanel.test.tsx, so an
  // unset binding is enough here.
  usePlatformModelBindingQuery: () => ({
    data: { model_capability: "chat", binding: null },
    isLoading: false,
    isError: false,
  }),
  useSetPlatformModelBindingMutation: () => [vi.fn(), { isLoading: false }],
  useDeletePlatformModelBindingMutation: () => [vi.fn(), { isLoading: false }],
  usePlatformModelFallbackQuery: () => ({ data: { binding: null }, isLoading: false, isError: false }),
  useSetPlatformModelFallbackMutation: () => [vi.fn(), { isLoading: false }],
  useDeletePlatformModelFallbackMutation: () => [vi.fn(), { isLoading: false }],
  useSetPodChatDefaultMutation: () => [vi.fn(), { isLoading: false }],
  useClearPodChatDefaultMutation: () => [vi.fn(), { isLoading: false }],
  useSetPodChatFallbackMutation: () => [vi.fn(), { isLoading: false }],
  useClearPodChatFallbackMutation: () => [vi.fn(), { isLoading: false }],
  useSetModelDiscoveryUrlMutation: () => [vi.fn(), { isLoading: false }],
  useDismissRemovedModelMutation: () => [vi.fn(), { isLoading: false }],
  useSetModelDisplayNameMutation: () => [vi.fn(), { isLoading: false }],
  useLazyModelDiscoveryDetailQuery: () => [vi.fn(), { data: undefined, isFetching: false, isError: false }],
}));

vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: h.showSuccess, showError: h.showError, showWarn: vi.fn(), showInfo: vi.fn() }),
}));
vi.mock("@hooks/useFrontendFeatureFlag.ts", () => ({
  useFrontendFeatureFlag: () => ({ enabled: h.applicationsEnabled, isLoading: false }),
}));
vi.mock("@rework/core/hooks/useUserCapabilities", () => ({
  useUserCapabilities: () => ({ canAdmin: h.canAdmin }),
}));

// Isolate the page from the drawer's own internals (TuningFieldRenderer, tri-state
// mutations, search) — but still render the props FeaturesPage passes it, so a
// regression that stops forwarding the global team registry is caught here too.
const drawerProps = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("./CapabilityTeamMatrixDrawer", () => ({
  CapabilityTeamMatrixDrawer: (props: unknown) => {
    drawerProps.current = props;
    return null;
  },
}));

// Only ppt_builder declares a platform panel here; the drawer is exercised by its panel's own tests.
vi.mock("../../../../features/capabilities/platformPanelRegistry", () => ({
  platformPanelFor: (id: string) => (id === "ppt_builder" ? () => null : undefined),
}));
vi.mock("./CapabilityPlatformDrawer", () => ({ CapabilityPlatformDrawer: () => null }));

import FeaturesPage from "./FeaturesPage";

function cap(over: Partial<CapabilityEnablementItem> & Pick<CapabilityEnablementItem, "id">): CapabilityEnablementItem {
  return {
    name: `cap.${over.id}`,
    version: "1.0.0",
    icon: "extension",
    team_scope: "admin_gated",
    default_on: false,
    enabled_team_ids: [],
    team_settings_fields: [],
    ...over,
  };
}

function render(): string {
  h.tKeys = [];
  return renderToStaticMarkup(<FeaturesPage />);
}

beforeEach(() => {
  h.setAgentDefault.mockReset();
  h.showSuccess.mockClear();
  h.showError.mockClear();
  h.applicationsEnabled = false;
  h.canAdmin = false;
  h.discoverySources = [];
  h.discoveryVerifiedSourceIds = undefined;
  h.refetch = async () => {};
  h.podDefaults = [
    { runtime_id: "pod-a", base_url: "http://pod-a", reachable: true, effective_profile_id: "chat.manual" },
  ];
  h.refreshDiscovery = () => ({ unwrap: async () => ({ sources: [], pod_chat_default_available: true }) });
});

describe("FeaturesPage states", () => {
  beforeEach(() => {
    h.list = { data: undefined, isLoading: false, isError: false };
  });

  it("shows the loading state while the catalog is fetching", () => {
    h.list = { data: undefined, isLoading: true, isError: false };
    expect(render()).toContain("rework.admin.capabilities.loading");
  });

  it("shows the error state when the catalog fails to load", () => {
    h.list = { data: undefined, isLoading: false, isError: true };
    expect(render()).toContain("rework.admin.capabilities.loadError");
  });

  it("shows the empty state when no capability is advertised", () => {
    h.list = { data: { items: [] }, isLoading: false, isError: false };
    expect(render()).toContain("rework.admin.capabilities.empty");
  });
});

describe("FeaturesPage team registry wiring", () => {
  // Regression coverage for the bug where the "Manage teams" drawer used
  // `useListTeamsQuery` (caller-scoped: only teams the admin belongs to)
  // instead of `useListAllTeamsQuery` (the full registry, `can_list_all_teams`).
  // An admin managing a capability must see every collaborative team, not just
  // their own — `fredlab` is the concrete team named in the original bug report.
  beforeEach(() => {
    h.list = { data: { items: [cap({ id: "web_search" })] }, isLoading: false, isError: false };
    h.allTeams = { data: [], isLoading: false, isError: false };
    drawerProps.current = undefined;
  });

  it("passes the useListAllTeamsQuery result to the drawer, unfiltered", () => {
    // `fredlab` stands in for a team the current admin is not a member of —
    // the global registry hook must still surface it, and the page must not
    // apply any additional client-side membership filter before forwarding it.
    const registryTeams: Team[] = [
      { id: "nightly", name: "Nightly Build" },
      { id: "fredlab", name: "fredlab" },
    ];
    h.allTeams = { data: registryTeams, isLoading: false, isError: false };
    render();
    expect(drawerProps.current).toMatchObject({ teams: registryTeams });
  });

  it("asks the registry for ids and names only, without membership reads", () => {
    render();
    expect(h.allTeamsArg).toEqual({ includeMembership: false });
  });

  it("passes the FULL catalog to the drawer, not the kind-filtered view", () => {
    // #2408: an agent's `default_capability_ids` name TOOL rows, which the
    // Agents tab has filtered out — the drawer cannot evaluate the dependency
    // gate unless it receives the unfiltered list.
    const items = [cap({ id: "sentinel", kind: "agent" }), cap({ id: "web_search", kind: "tool" })];
    h.list = { data: { items }, isLoading: false, isError: false };
    render();
    expect(drawerProps.current).toMatchObject({ allCapabilities: items });
  });

  it("forwards the registry's loading and error flags to the drawer", () => {
    h.allTeams = { data: [], isLoading: true, isError: false };
    render();
    expect(drawerProps.current).toMatchObject({ teamsLoading: true, teamsError: false });

    h.allTeams = { data: [], isLoading: false, isError: true };
    render();
    expect(drawerProps.current).toMatchObject({ teamsLoading: false, teamsError: true });
  });
});

describe("FeaturesPage catalog rows", () => {
  it("renders each capability with enabled-team count and a healthy resting state", () => {
    h.list = {
      data: {
        items: [cap({ id: "web_search", team_scope: "admin_gated", default_on: false, enabled_team_ids: ["nb"] })],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // A non-default-on capability counts explicit grants only, labeled as teams.
    expect(html).toContain("rework.admin.capabilities.enabledTeams.teams:1");
    expect(html).toMatch(/>groups<\/span>1<\/span>/);

    // Resting health with no suspended/unknown instances reads as healthy (#1975).
    expect(html).toContain("rework.admin.capabilities.health.healthy");
    expect(html).not.toContain("rework.admin.capabilities.health.suspended");
    expect(html).not.toContain("rework.admin.capabilities.health.unknown");

    // Manage-teams action is offered per row.
    expect(html).toContain("rework.admin.capabilities.manageTeams");
  });

  it("shows the resting suspended count from the row when the capability breaks agents", () => {
    h.list = {
      data: { items: [cap({ id: "web_search", enabled_team_ids: ["nb"], suspended_instances: 3 })] },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // The count comes from the row (`suspended_instances`), not session state.
    expect(html).toContain("rework.admin.capabilities.health.suspended:3");
    expect(html).not.toContain("rework.admin.capabilities.health.healthy");
  });

  it("shows a neutral unknown indicator when a pod was unreachable but nothing is broken", () => {
    h.list = {
      data: {
        items: [
          cap({ id: "web_search", enabled_team_ids: ["nb"], suspended_instances: 0, health_unknown_instances: 2 }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // Unknown (unreachable pod) is distinct from suspended (broken).
    expect(html).toContain("rework.admin.capabilities.health.unknown:2");
    expect(html).not.toContain("rework.admin.capabilities.health.suspended");
    expect(html).not.toContain("rework.admin.capabilities.health.healthy");
  });

  it("counts a default-on capability from the roster minus opt-outs, not its grants", () => {
    h.list = {
      data: {
        items: [
          cap({
            id: "document_access",
            team_scope: "default_on",
            default_on: true,
            enabled_team_ids: ["nb", "ops"],
            disabled_team_ids: ["legal"],
            total_team_count: 12,
          }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // 12 teams on the platform, 1 opted out → 11 can use it. The two explicit
    // grants are irrelevant: everyone already inherits access. Personal spaces
    // inherit default-on too, but their roster is unknown here (no user
    // directory), so the unnumbered variant follows on its own line.
    expect(html).toContain("rework.admin.capabilities.enabledTeams.teams:11");
    expect(html).toContain("rework.admin.capabilities.enabledTeams.personalUnknown");
    expect(html).not.toContain("teams:2");
  });

  it("shows only the personal-space part when no team has access (zero parts are hidden)", () => {
    h.list = {
      data: {
        items: [
          cap({
            id: "personal_only",
            default_on: false,
            enabled_team_ids: [],
            personal_scope: "enabled",
            total_personal_space_count: 8,
          }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // "8 personal spaces", not "0 teams + 8 personal spaces".
    expect(html).toContain("rework.admin.capabilities.enabledTeams.personal:8");
    expect(html).toMatch(/>person<\/span>8<\/span>/);
    expect(html).not.toContain("rework.admin.capabilities.enabledTeams.teams");
  });

  it("leaves the cell empty when the capability reaches no team and no personal space", () => {
    h.list = {
      data: {
        items: [cap({ id: "reaches_nobody", default_on: false, enabled_team_ids: [], personal_scope: "disabled" })],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    expect(html).not.toContain("rework.admin.capabilities.enabledTeams.teams");
    expect(html).not.toContain("rework.admin.capabilities.enabledTeams.personal");
    expect(html).not.toContain(">0<");
  });

  it("shows unknown rather than zero when a default-on cap has no team roster", () => {
    h.list = {
      data: {
        items: [cap({ id: "document_access", team_scope: "default_on", default_on: true, total_team_count: 0 })],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    // Rendering 0 here would read as "nobody has this" — the opposite of true.
    expect(html).toContain("rework.admin.capabilities.enabledTeams.unknown");
    expect(html).not.toContain(">0<");
  });

  it("leads with the default-on toggle column, then the capability", () => {
    h.list = {
      data: { items: [cap({ id: "web_search" })] },
      isLoading: false,
      isError: false,
    };
    const html = render();

    expect(html.indexOf("rework.admin.capabilities.col.defaultOn")).toBeLessThan(
      html.indexOf("rework.admin.capabilities.col.capability"),
    );
  });

  it("dims a capability no team can use, and leaves the in-use ones bright", () => {
    h.list = {
      data: {
        items: [
          cap({ id: "unused_cap", default_on: false, enabled_team_ids: [] }),
          cap({ id: "used_cap", default_on: false, enabled_team_ids: ["nb"] }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    const unusedRow = html.slice(html.indexOf("cap.unused_cap"), html.indexOf("cap.used_cap"));
    const usedRow = html.slice(html.indexOf("cap.used_cap"));
    expect(unusedRow).toContain("dimmed");
    expect(usedRow).not.toContain("dimmed");
  });

  it("reflects the default-on flag on the toggle (checked only for default-on caps)", () => {
    h.list = {
      data: { items: [cap({ id: "only_on", default_on: true })] },
      isLoading: false,
      isError: false,
    };
    expect(render()).toContain("checked");
  });
});

// Regression coverage for #2408: the default-on switch was offered for a
// capability with a required team setting, which the backend always refuses
// (`DefaultOnNotAllowed`, HTTP 409) — nobody has filled the settings for the
// teams that would inherit it (RFC §8.2).
describe("FeaturesPage default-on gate for required team settings", () => {
  const REQUIRED_FIELD = { key: "endpoint", type: "url" as const, title: "Endpoint", required: true };

  /** The default-on column is the first cell, so its Switch is the first input. */
  function defaultOnInput(html: string): string {
    return html.match(/<input[^>]*aria-label="rework\.admin\.capabilities\.col\.defaultOn"[^>]*>/)?.[0] ?? "";
  }

  it("disables the switch and offers the hint when a required setting blocks default-on", () => {
    h.list = {
      data: { items: [cap({ id: "corp_drive", default_on: false, team_settings_fields: [REQUIRED_FIELD] })] },
      isLoading: false,
      isError: false,
    };
    const html = render();

    expect(defaultOnInput(html)).toContain("disabled");
    // The hint lives in a portaled Tooltip panel that only mounts on hover, so
    // the requested key — not rendered text — is what proves it was wired up.
    expect(h.tKeys).toContain("rework.admin.capabilities.defaultOnRequiresSettingsHint");
  });

  it("leaves the switch usable for an already-default-on capability, so it can be turned back OFF", () => {
    // Settings can be made required after the fact; trapping such a row in
    // default-on would be a worse bug than the 409 this gate prevents.
    h.list = {
      data: { items: [cap({ id: "corp_drive", default_on: true, team_settings_fields: [REQUIRED_FIELD] })] },
      isLoading: false,
      isError: false,
    };
    const html = render();

    expect(defaultOnInput(html)).not.toContain("disabled");
    expect(h.tKeys).not.toContain("rework.admin.capabilities.defaultOnRequiresSettingsHint");
  });

  it("leaves the switch usable when every team setting is optional", () => {
    h.list = {
      data: {
        items: [
          cap({
            id: "corp_drive",
            default_on: false,
            team_settings_fields: [{ key: "note", type: "string", title: "Note" }],
          }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();

    expect(defaultOnInput(html)).not.toContain("disabled");
    expect(h.tKeys).not.toContain("rework.admin.capabilities.defaultOnRequiresSettingsHint");
  });
});

describe("FeaturesPage kind filter (CAPAB-01, RFC §8.6; model kind OBSERV-02 v3 RFC §8.7)", () => {
  it("dims and disables discovered models missing from the last inventory even when a team still has access", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: {
        items: [
          cap({ id: "removed-unused", kind: "model", model_discovery_source_id: "gateway" }),
          cap({
            id: "removed-team",
            kind: "model",
            model_discovery_source_id: "gateway",
            enabled_team_ids: ["team-a"],
          }),
          cap({ id: "available", kind: "model", model_discovery_source_id: "gateway" }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "gateway",
        yaml_url: "https://example.test/v1/models",
        effective_url: "https://example.test/v1/models",
        last_success_at: "2026-10-23T09:00:00Z",
        available_models: [{ id: "available", name: "available", provider: "openai" }],
        removed_models: ["removed-unused", "removed-team"].map((id) => ({ id, name: id, provider: "openai" })),
      },
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      await act(async () =>
        container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"]')[1].querySelectorAll("button")[1].click(),
      );

      const rows = Array.from(container.querySelectorAll<HTMLElement>('div[class*="datatable-row"]'));
      expect(rows).toHaveLength(3);
      for (const row of rows.filter((item) => item.textContent?.includes("removed-"))) {
        expect(row.className).toContain("unavailableRow");
        const manageButton = Array.from(row.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("rework.admin.capabilities.manageTeams"),
        );
        expect(manageButton?.hasAttribute("disabled")).toBe(true);
        expect(row.querySelector('button[aria-label^="rework.admin.capabilities.modelName.editAria"]')).toBeNull();
      }
      expect(
        rows.some((row) =>
          Boolean(
            row.textContent?.includes("available") &&
              row.textContent?.includes("rework.admin.capabilities.health.healthy"),
          ),
        ),
      ).toBe(true);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("reopens the missing-default dialog on every visit to Models", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.canAdmin = true;
    h.podDefaults = [{ runtime_id: "pod-a", base_url: "http://pod-a", reachable: true, effective_profile_id: null }];
    h.refreshDiscovery = () => ({ unwrap: async () => ({ sources: [], pod_chat_default_available: false }) });
    h.list = {
      data: { items: [cap({ id: "discovered.chat", kind: "model", model_discovery_source_id: "gateway" })] },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "gateway",
        yaml_url: "https://example.test/v1/models",
        effective_url: "https://example.test/v1/models",
      },
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      const kindButtons = () =>
        container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"]')[0].querySelectorAll("button");
      await act(async () => kindButtons()[2].click());
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
        "rework.admin.platformModelBindings.noPlatformDefaultTitle",
      );
      expect(document.querySelectorAll('[role="alertdialog"] button')).toHaveLength(1);
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[role="alertdialog"] button')?.click();
      });
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      await act(async () =>
        container.querySelector<HTMLButtonElement>('aside[data-open="true"] button[aria-label="Close panel"]')?.click(),
      );
      await act(async () => kindButtons()[1].click());
      await act(async () => kindButtons()[2].click());
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
        "rework.admin.platformModelBindings.noPlatformDefaultTitle",
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it.each([
    [true, false],
    [false, true],
  ])("checks the declared pod default for a manual catalog (%s)", async (hasDefault, expectModal) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.canAdmin = true;
    h.podDefaults = [
      {
        runtime_id: "pod-a",
        base_url: "http://pod-a",
        reachable: true,
        effective_profile_id: hasDefault ? "chat.manual" : null,
      },
    ];
    h.list = { data: { items: [cap({ id: "manual.chat", kind: "model" })] }, isLoading: false, isError: false };
    h.refreshDiscovery = () => ({
      unwrap: async () => ({ sources: [], pod_chat_default_available: hasDefault }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(Boolean(document.querySelector('[role="alertdialog"]'))).toBe(expectModal);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("does not demand a default when an agent pod is unreachable", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.canAdmin = true;
    h.podDefaults = [
      { runtime_id: "pod-b", base_url: "http://localhost:8013", reachable: false, effective_profile_id: null },
    ];
    h.list = { data: { items: [] }, isLoading: false, isError: false };
    h.refreshDiscovery = () => ({
      unwrap: async () => ({
        sources: [],
        pod_chat_default_available: false,
        unverified_runtimes: [{ runtime_id: "pod-b", base_url: "http://localhost:8013" }],
      }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(container.textContent).toContain("rework.admin.capabilities.discovery.unverifiedRuntimes");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      h.refreshDiscovery = () => ({ unwrap: async () => ({ sources: [], pod_chat_default_available: true }) });
    }
  });

  it("requires a default on a reachable pod even when another pod is unreachable", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.canAdmin = true;
    h.podDefaults = [
      { runtime_id: "pod-a", base_url: "http://pod-a", reachable: true, effective_profile_id: null },
      { runtime_id: "pod-b", base_url: "http://localhost:8013", reachable: false, effective_profile_id: null },
    ];
    h.refreshDiscovery = () => ({
      unwrap: async () => ({
        sources: [],
        pod_chat_default_available: false,
        unverified_runtimes: [{ runtime_id: "pod-b", base_url: "http://localhost:8013" }],
      }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("keeps the original model table when no discovery source is configured", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: { items: [cap({ id: "manual.chat", kind: "model" })] },
      isLoading: false,
      isError: false,
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => {
        const modelButton = container.querySelectorAll('[role="radiogroup"] button')[2] as HTMLButtonElement;
        modelButton.click();
      });
      expect(container.textContent).toContain("cap.manual.chat");
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
      expect(container.querySelector('input[aria-label="rework.admin.capabilities.discovery.filter"]')).toBeNull();

      h.discoverySources = [
        {
          source_id: "gateway",
          yaml_url: "https://example.test/v1/models",
          effective_url: "https://example.test/v1/models",
        },
      ];
      await act(async () => root.render(<FeaturesPage />));
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(2);

      await act(async () => {
        const discoveryButton = container.querySelectorAll('[role="radiogroup"]')[1].querySelectorAll("button")[1];
        discoveryButton.click();
      });
      h.list = { data: { items: [] }, isLoading: false, isError: false };
      await act(async () => root.render(<FeaturesPage />));
      expect(container.textContent).toContain("rework.admin.capabilities.discovery.refresh");
      expect(container.textContent).toContain("rework.admin.capabilities.discovery.emptyDiscovered");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("hides stale discovery state when reachable pods advertise only manual models", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: {
        items: [
          cap({ id: "manual.chat", kind: "model" }),
          cap({ id: "discovered.chat.gateway.old", kind: "model", model_discovery_source_id: "gateway" }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "gateway",
        yaml_url: "https://example.test/v1/models",
        effective_url: "https://example.test/v1/models",
        last_error: "Discovery source is not advertised by an enabled runtime pod",
      },
    ];
    h.discoveryVerifiedSourceIds = [];
    h.refreshDiscovery = () => ({
      unwrap: async () => ({ sources: h.discoverySources, verified_source_ids: [], pod_chat_default_available: true }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
      expect(container.textContent).toContain("cap.manual.chat");
      expect(container.textContent).not.toContain("cap.discovered.chat.gateway.old");
      expect(container.textContent).not.toContain("rework.admin.capabilities.discovery.refresh");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("excludes a retired source when another discovery source remains active", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: {
        items: [
          cap({ id: "discovered.new", kind: "model", model_discovery_source_id: "new" }),
          cap({ id: "discovered.old", kind: "model", model_discovery_source_id: "old" }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "new",
        yaml_url: "https://new.example/v1/models",
        effective_url: "https://new.example/v1/models",
        last_success_at: "2026-10-23T09:00:00Z",
        available_models: [{ id: "discovered.new", name: "new", provider: "openai" }],
      },
      {
        source_id: "old",
        yaml_url: "https://old.example/v1/models",
        effective_url: "https://old.example/v1/models",
        last_error: "Discovery source is not advertised by an enabled runtime pod",
      },
    ];
    h.discoveryVerifiedSourceIds = ["new"];
    h.refreshDiscovery = () => ({
      unwrap: async () => ({
        sources: h.discoverySources,
        verified_source_ids: ["new"],
        pod_chat_default_available: true,
      }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      await act(async () =>
        container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"]')[1].querySelectorAll("button")[1].click(),
      );
      expect(container.textContent).toContain("cap.discovered.new");
      expect(container.textContent).not.toContain("cap.discovered.old");
      expect(container.textContent).not.toContain("https://old.example/v1/models");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("shows discovery tabs before the model inventory refresh completes", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: { items: [cap({ id: "manual.chat", kind: "model" })] },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "gateway",
        yaml_url: "https://example.test/v1/models",
        effective_url: "https://example.test/v1/models",
      },
    ];
    h.discoveryVerifiedSourceIds = ["gateway"];
    h.refreshDiscovery = () => ({
      unwrap: () => new Promise<{ sources: []; pod_chat_default_available: boolean }>(() => {}),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("uses a fresh source check when returning to Models", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: { items: [cap({ id: "manual.chat", kind: "model" })] },
      isLoading: false,
      isError: false,
    };
    h.discoveryVerifiedSourceIds = [];
    h.refreshDiscovery = () => ({
      unwrap: async () => ({ sources: [], verified_source_ids: [], pod_chat_default_available: true }),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      const kindButtons = () =>
        container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"]')[0].querySelectorAll("button");
      await act(async () => kindButtons()[2].click());
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
      await act(async () => kindButtons()[0].click());

      h.discoverySources = [
        {
          source_id: "gateway",
          yaml_url: "https://example.test/v1/models",
          effective_url: "https://example.test/v1/models",
        },
      ];
      h.refetch = async () => {
        h.discoveryVerifiedSourceIds = ["gateway"];
      };
      h.refreshDiscovery = () => ({
        unwrap: () => new Promise<{ sources: []; pod_chat_default_available: boolean }>(() => {}),
      });
      await act(async () => kindButtons()[2].click());
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("does not treat cached sources as verified when the fast check fails", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.list = {
      data: { items: [cap({ id: "manual.chat", kind: "model" })] },
      isLoading: false,
      isError: false,
    };
    h.discoverySources = [
      {
        source_id: "old",
        yaml_url: "https://old.example/v1/models",
        effective_url: "https://old.example/v1/models",
      },
    ];
    h.discoveryVerifiedSourceIds = ["old"];
    h.refetch = async () => ({ error: { status: 503 } });
    h.refreshDiscovery = () => ({
      unwrap: () => new Promise<{ sources: []; pod_chat_default_available: boolean }>(() => {}),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<FeaturesPage />));
      await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')[2].click());
      expect(container.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
      expect(container.textContent).toContain("rework.admin.capabilities.discovery.refreshing");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("shows only tool-kind capabilities by default, hiding agent-kind and model-kind rows", () => {
    h.list = {
      data: {
        items: [
          cap({ id: "web_search", kind: "tool" }),
          cap({ id: "sentinel", kind: "agent" }),
          cap({ id: "gpt5_1", kind: "model" }),
          cap({ id: "example", kind: "app" }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const html = render();
    expect(html).toContain("cap.web_search");
    expect(html).not.toContain("cap.sentinel");
    expect(html).not.toContain("cap.gpt5_1");
    expect(html).not.toContain("cap.example");
  });

  it("treats a capability with no kind as a tool (backward-compatible default)", () => {
    h.list = { data: { items: [cap({ id: "legacy_cap" })] }, isLoading: false, isError: false };
    expect(render()).toContain("cap.legacy_cap");
  });

  it("hides the Apps filter by default, even if a stale app capability is cached", () => {
    h.list = {
      data: { items: [cap({ id: "example", kind: "app" })] },
      isLoading: false,
      isError: false,
    };
    const html = render();
    expect(html).not.toContain("rework.admin.capabilities.kindFilter.app");
    expect(html).not.toContain("cap.example");
  });

  it("renders the Apps filter only when the deployment switch is enabled", () => {
    h.applicationsEnabled = true;
    h.list = { data: { items: [] }, isLoading: false, isError: false };
    const html = render();
    expect(html).toContain("rework.admin.capabilities.kindFilter.tool");
    expect(html).toContain("rework.admin.capabilities.kindFilter.agent");
    expect(html).toContain("rework.admin.capabilities.kindFilter.model");
    expect(html).toContain("rework.admin.capabilities.kindFilter.app");
  });
});

describe("FeaturesPage reasoning column (REASON-01, MODEL-REASONING-ENABLEMENT-RFC.md §5)", () => {
  it("does not render a reasoning column on the tools view", () => {
    // The two axes share this screen and must not be confused: "Enabled for
    // all" is access (per team, ReBAC), reasoning is how a model runs (global).
    // A tool has no reasoning axis at all, so the column is absent entirely
    // rather than rendered blank (§5.4).
    h.list = {
      data: { items: [cap({ id: "web_search", kind: "tool", thinking_profile_ids: ["irrelevant"] })] },
      isLoading: false,
      isError: false,
    };
    expect(render()).not.toContain("rework.admin.capabilities.col.reasoning");
  });
});

describe("FeaturesPage platform settings action", () => {
  it("reserves the rightmost settings column and shows a gear only for registered panels", () => {
    h.list = {
      data: { items: [cap({ id: "ppt_builder" }), cap({ id: "web_search" })] },
      isLoading: false,
      isError: false,
    };
    const table = document.createElement("div");
    table.innerHTML = render();
    const headers = table.querySelector('[class*="datatable-header"]');
    const headerLabels = Array.from(headers?.children ?? [], (cell) => cell.textContent);
    expect(headerLabels.slice(-2)).toEqual([
      "rework.admin.capabilities.col.actions",
      "rework.admin.capabilities.col.settings",
    ]);

    const rows = Array.from(table.querySelectorAll('[class*="datatable-row"]'));
    expect(rows).toHaveLength(2);
    expect(rows[0].children[rows[0].children.length - 2].textContent).toContain(
      "rework.admin.capabilities.manageTeams",
    );
    expect(
      rows[0].lastElementChild?.querySelectorAll('button[aria-label="rework.admin.capabilities.platformSettings"]'),
    ).toHaveLength(1);
    expect(rows[1].lastElementChild?.querySelector("button")).toBeNull();
  });

  it("shows a gear for a capability that declares platform settings", () => {
    h.list = {
      data: {
        items: [
          cap({
            id: "data_manipulation",
            runtime_id: "fred-agents",
            platform_settings_fields: [{ key: "execution_budget_ms", title: "Budget", type: "integer" }],
          }),
        ],
      },
      isLoading: false,
      isError: false,
    };
    const table = document.createElement("div");
    table.innerHTML = render();
    expect(table.querySelectorAll('button[aria-label="rework.admin.capabilities.platformSettings"]')).toHaveLength(1);
  });
});

it.each([
  [false, "agentDefaultEnabled"],
  [true, "agentDefaultDisabled"],
  [false, "agentDefaultError"],
] as const)("reports the auto-add update from %s with %s", async (current, message) => {
  const failed = message === "agentDefaultError";
  const unwrap = failed
    ? vi.fn().mockRejectedValue(new Error("Save failed"))
    : vi.fn().mockResolvedValue({ enabled: !current });
  h.setAgentDefault.mockReturnValue({ unwrap });
  h.list = {
    data: { items: [cap({ id: "technical_diagram", kind: "tool", agent_default: current })] },
    isLoading: false,
    isError: false,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<FeaturesPage />));
    const control = container.querySelector<HTMLInputElement>(
      'input[aria-label="rework.admin.capabilities.agentDefaultLabel"]',
    )!;
    await act(async () => control.click());
    expect(h.setAgentDefault).toHaveBeenCalledWith({
      capabilityId: "technical_diagram",
      setCapabilityAgentDefaultRequest: { enabled: !current },
    });
    const toast = failed ? h.showError : h.showSuccess;
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ summary: `rework.admin.capabilities.${message}` }));
    expect(failed ? h.showSuccess : h.showError).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("opens the global Skills inventory without choosing a team or agent", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<FeaturesPage />));
    const tab = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "rework.admin.capabilities.kindFilter.skill",
    )!;
    expect(tab).toBeDefined();
    await act(async () => tab.click());
    expect(container.querySelector('section[aria-label="rework.admin.skills.title"]')).not.toBeNull();
    expect(container.textContent).toContain("rework.admin.skills.scope");
    expect(container.textContent).not.toContain("rework.admin.capabilities.empty");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
