// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ResourceActivation } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { ResourceAvailability } from "./ResourceAvailability";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  allowed: true,
  persisted: true,
  failed: false,
  conflict: false,
  listFailed: false,
  state: undefined as ResourceActivation | undefined,
  saved: vi.fn(),
  showError: vi.fn(),
  fetchImpact: vi.fn(),
  refetch: vi.fn(),
  teams: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args?: { count?: number; name?: string }) =>
      key + (args?.count !== undefined ? `:${args.count}` : args?.name ? `:${args.name}` : ""),
  }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({ useToast: () => ({ showError: h.showError }) }));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => ({ allowed: h.allowed, visible: h.allowed }) }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useListResourceActivationsQuery: () => ({
    currentData: h.state ? { items: h.persisted ? [h.state] : [], next_cursor: null } : undefined,
    isError: h.listFailed,
    refetch: h.refetch,
  }),
  useReadResourceActivationQuery: () => ({
    currentData: h.state,
    isError: h.failed,
    refetch: async () => {
      h.refetch();
      return { data: h.state };
    },
  }),
  useReplaceResourceActivationMutation: () => [
    (args: unknown) => ({
      unwrap: async () => {
        await h.saved(args);
        if (h.conflict) throw { status: 409 };
      },
    }),
    { isLoading: false },
  ],
  useLazyOrganizationCapabilityRevokeImpactQuery: () => [h.fetchImpact, { isUninitialized: true }],
  useListActivationTeamsQuery: (args: { after?: string; name?: string }) => {
    h.teams(args);
    return {
      currentData: {
        teams: args.after ? [{ id: "b", name: "Beta" }] : [{ id: "a", name: "Alpha" }],
        next_cursor: args.after ? null : "a",
      },
    };
  },
}));
let host: HTMLDivElement;
let root: Root;
const prefix = "rework.admin.capabilities.availability";
const button = (suffix: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(suffix))!;
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const render = () =>
  act(() => root.render(<ResourceAvailability organizationId="org" target={h.state!.target} name="Resource" />));
const open = async () => {
  render();
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
};
beforeEach(() => {
  vi.clearAllMocks();
  h.allowed = true;
  h.persisted = true;
  h.failed = false;
  h.conflict = false;
  h.listFailed = false;
  h.state = {
    target: { kind: "capability", source_id: "pod", resource_id: "offer" },
    revision: 3,
    enabled: true,
    team_scope: "selected",
    team_ids: ["a"],
    personal_enabled: false,
    personal_supported: true,
  };
  host = document.createElement("div");
  host.className = "fred-ui";
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("uses canonical audience summary and leaves personal access independent of all teams", async () => {
  await open();
  expect(host.textContent).toContain(`${prefix}.teamCount:1`);
  expect(input(`${prefix}.personal`).checked).toBe(false);
  await act(async () => button(`${prefix}.allTeams`).click());
  expect(input(`${prefix}.personal`).checked).toBe(false);
  await act(async () => button("common.save").click());
  expect(h.saved).toHaveBeenCalledWith({
    organizationId: "org",
    replaceResourceActivation: {
      target: h.state!.target,
      expected_revision: 3,
      enabled: true,
      team_scope: "all",
      team_ids: [],
      personal_enabled: false,
    },
  });
});

it("preserves teams and personal choice when disabling and never writes before Save", async () => {
  h.state!.personal_enabled = true;
  await open();
  await act(async () => input(`${prefix}.enabled`).click());
  expect(h.saved).not.toHaveBeenCalled();
  expect(h.fetchImpact).toHaveBeenCalledWith({ organizationId: "org", sourceId: "pod", capabilityId: "offer" });
  await act(async () => button("common.save").click());
  expect(h.saved.mock.calls[0][0].replaceResourceActivation).toMatchObject({
    enabled: false,
    team_ids: ["a"],
    personal_enabled: true,
  });
});

it("preserves selection across pages and excludes future teams in selected mode", async () => {
  await open();
  await act(async () => button("pagination.next").click());
  expect(h.teams).toHaveBeenLastCalledWith(expect.objectContaining({ after: "a" }));
  await act(async () => input("Beta").click());
  await act(async () => button("pagination.prev").click());
  expect(input("Alpha").checked).toBe(true);
  await act(async () => button("common.save").click());
  expect(h.saved.mock.calls[0][0].replaceResourceActivation).toMatchObject({
    team_scope: "selected",
    team_ids: ["a", "b"],
    personal_enabled: false,
  });
});

it("keeps edited audience and revision on conflict until explicit reload", async () => {
  h.conflict = true;
  await open();
  await act(async () => input(`${prefix}.personal`).click());
  await act(async () => button("common.save").click());
  expect(document.querySelector('[role="alert"]')!.textContent).toContain(`${prefix}.conflict`);
  expect(input(`${prefix}.personal`).checked).toBe(true);
  expect(h.refetch).not.toHaveBeenCalled();
  h.state = { ...h.state!, revision: 4, team_ids: ["b"] };
  render();
  expect(input(`${prefix}.personal`).checked).toBe(true);
  await act(async () => button(`${prefix}.reload`).click());
  expect(input(`${prefix}.personal`).checked).toBe(false);
  expect(h.refetch).toHaveBeenCalledOnce();
});

it("hides personal permission for unsupported applications", async () => {
  h.state!.personal_supported = false;
  await open();
  expect(input(`${prefix}.personal`)).toBeNull();
});

it("uses the same audience editor for agent templates", async () => {
  h.state!.target.kind = "agent";
  await open();
  expect(button(`${prefix}.selectedTeams`)).toBeDefined();
  expect(input(`${prefix}.personal`)).not.toBeNull();
});

it("does not offer writes to a technical administrator without organization Manage", () => {
  h.allowed = false;
  render();
  expect(host.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
});

it("reports loading failure without presenting a disabled policy as a server fact", () => {
  h.listFailed = true;
  render();
  expect(host.textContent).toContain(`${prefix}.loadError`);
  expect(host.textContent).not.toContain(`${prefix}.disabled`);
});

it("does not submit a second write while the first response is pending", async () => {
  let finish!: () => void;
  h.saved.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await open();
  act(() => {
    button("common.save").click();
    button("common.save").click();
  });
  expect(h.saved).toHaveBeenCalledTimes(1);
  await act(async () => finish());
});

it("does not carry an unsaved audience into another organization", async () => {
  await open();
  await act(async () => input(`${prefix}.personal`).click());
  h.state = { ...h.state!, revision: 1, personal_enabled: false, team_ids: [] };
  act(() => root.render(<ResourceAvailability organizationId="other" target={h.state!.target} name="Resource" />));
  expect(input(`${prefix}.personal`).checked).toBe(false);
  await act(async () => button("common.save").click());
  expect(h.saved.mock.calls[0][0]).toMatchObject({
    organizationId: "other",
    replaceResourceActivation: { expected_revision: 1, personal_enabled: false, team_ids: [] },
  });
});

it("enables a first decision without granting teams or personal spaces implicitly", async () => {
  h.persisted = false;
  h.state = { ...h.state!, revision: 0, enabled: false, team_ids: [] };
  await open();
  expect(host.textContent).toContain(`${prefix}.disabled`);
  expect(input(`${prefix}.personal`).checked).toBe(false);
  await act(async () => input(`${prefix}.enabled`).click());
  await act(async () => button("common.save").click());
  expect(h.saved.mock.calls[0][0].replaceResourceActivation).toMatchObject({
    expected_revision: 0,
    enabled: true,
    team_scope: "selected",
    team_ids: [],
    personal_enabled: false,
  });
});

const renderSwitch = () =>
  act(() =>
    root.render(<ResourceAvailability modelSwitch organizationId="org" target={h.state!.target} name="Resource" />),
  );

it("toggles a model in the row without changing the saved team or personal audience", async () => {
  h.state!.target.kind = "model";
  h.state!.personal_enabled = true;
  renderSwitch();
  const toggle = host.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(toggle.checked).toBe(true);
  expect(toggle.getAttribute("aria-label")).toContain("Resource");
  await act(async () => toggle.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(h.saved).toHaveBeenCalledExactlyOnceWith({
    organizationId: "org",
    replaceResourceActivation: {
      target: h.state!.target,
      expected_revision: 3,
      enabled: false,
      team_scope: "selected",
      team_ids: ["a"],
      personal_enabled: true,
    },
  });
  h.state = { ...h.state!, revision: 4, enabled: false };
  renderSwitch();
  expect(toggle.checked).toBe(false);
  await act(async () => toggle.click());
  expect(h.saved.mock.calls[1][0].replaceResourceActivation).toMatchObject({
    expected_revision: 4,
    enabled: true,
    team_scope: "selected",
    team_ids: ["a"],
    personal_enabled: true,
  });
});

it("starts from a closed audience and refreshes the list on a concurrent activation", async () => {
  h.state!.target.kind = "model";
  h.persisted = false;
  h.conflict = true;
  renderSwitch();
  const toggle = host.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(toggle.checked).toBe(false);
  await act(async () => toggle.click());
  expect(h.saved.mock.calls[0][0].replaceResourceActivation).toMatchObject({
    expected_revision: 0,
    enabled: true,
    team_scope: "selected",
    team_ids: [],
    personal_enabled: false,
  });
  expect(h.refetch).toHaveBeenCalledOnce();
  expect(h.showError).toHaveBeenCalledOnce();
  expect(toggle.checked).toBe(false);
});

it("respects model locks and hides the row switch for other resources or missing access", () => {
  renderSwitch();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  h.state!.target.kind = "model";
  const locked = () =>
    act(() =>
      root.render(
        <ResourceAvailability
          modelSwitch
          organizationId="org"
          target={h.state!.target}
          name="Model"
          canEnable={false}
          canDisable={false}
        />,
      ),
    );
  locked();
  expect(host.querySelector<HTMLInputElement>('[role="switch"]')?.disabled).toBe(true);
  h.state!.enabled = false;
  locked();
  expect(host.querySelector<HTMLInputElement>('[role="switch"]')?.disabled).toBe(true);
  h.allowed = false;
  renderSwitch();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(h.saved).not.toHaveBeenCalled();
});
