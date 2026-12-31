// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SsoSettingsPage from "./SsoSettingsPage";

const access = vi.hoisted(() => ({ allowed: true, visible: true, loading: false, organizationId: "org" }));
const manual = vi.hoisted(() => ({ owner: false, guided: false }));
vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: (id: string, permission: string) => ({
    visible: manual.owner && id === "org" && permission === "manage",
    allowed: manual.owner,
  }),
}));
vi.mock("@rework/features/onboarding/runTour", () => ({ useTourIsRunning: () => manual.guided }));
vi.mock("../TeamSettingsPage/AddSpaceMembersDialog", () => ({
  default: ({ spaceId, kind, disabled }: { spaceId: string; kind: string; disabled: boolean }) => (
    <button data-picker={kind} disabled={disabled}>
      {spaceId}
    </button>
  ),
}));
const collect = vi.hoisted(() => vi.fn(() => ({ unwrap: async () => undefined })));
const settings = vi.hoisted(() => ({
  claims: ["department", "division", "sub"],
  rule: null,
  discovery: [] as { claim: string; known_values: string[] }[],
}));
const save = vi.hoisted(() => vi.fn(() => ({ unwrap: async () => undefined })));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, args?: { value: string }) => args?.value ?? key }),
}));
vi.mock("@core/hooks/useOrganizationSupervisionAccess", () => ({
  useOrganizationSupervisionAccess: () => access,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }),
}));
vi.mock("../../../../security/KeycloakService", () => ({
  KeyCloakService: {
    GetTokenParsed: () => ({ department: "Sales", division: ["A", "B"], sub: "user-id", private: "hidden" }),
  },
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    useSsoSettingsQuery: () => ({ currentData: settings }),
    useSetSsoDiscoveryMutation: () => [collect, { isLoading: false }],
    useSetSsoRuleMutation: () => [save, { isLoading: false }],
  },
}));

it("starts in manual mode and previews just the chosen attribute before explicit saving", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<SsoSettingsPage />));
    const toggle = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    const select = () => host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]');
    expect(toggle.checked).toBe(false);
    expect(select()).toBeNull();
    act(() => toggle.click());
    act(() => select()!.click());
    act(() => document.querySelector<HTMLElement>('[role="option"]')!.click());
    expect(host.textContent).toContain("Sales");
    expect(host.textContent).not.toContain("hidden");
    const input = host.querySelector<HTMLInputElement>("input[type=text]")!;
    const submit = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent.includes("rework.uiSettings.home.save"),
    )!;
    expect(submit.disabled).toBe(true);
    const button = (key: string) =>
      Array.from(host.querySelectorAll("button")).find((b) => b.textContent.includes("rework.sso." + key))!;
    const known = () => host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="listbox"]')[1];
    expect(known().disabled).toBe(true);
    act(() => button("useMine").click());
    expect(input.value).toBe("Sales");
    // A membership refresh temporarily suspends writes, not the current draft.
    Object.assign(access, { allowed: false, loading: true });
    act(() => root.render(<SsoSettingsPage />));
    expect(host.contains(input)).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(button("start").disabled).toBe(true);
    Object.assign(access, { allowed: true, loading: false });
    act(() => root.render(<SsoSettingsPage />));
    expect(toggle.checked).toBe(true);
    expect(input.value).toBe("Sales");
    expect(submit.disabled).toBe(false);
    await act(async () => button("start").click());
    expect(collect).toHaveBeenCalledWith({
      organizationId: "org",
      setSsoDiscovery: { claim: "department", enabled: true },
    });
    settings.discovery = [{ claim: "department", known_values: ["Marketing"] }];
    act(() => root.render(<SsoSettingsPage />));
    expect(input.value).toBe("Sales");
    act(() => known().click());
    act(() => document.querySelector<HTMLElement>('[role="option"]')!.click());
    expect(input.value).toBe("Marketing");
    await act(async () => button("stop").click());
    expect(collect).toHaveBeenLastCalledWith({
      organizationId: "org",
      setSsoDiscovery: { claim: "department", enabled: false },
    });
    const choose = (index: number) => {
      act(() => select()!.click());
      act(() => document.querySelectorAll<HTMLElement>('[role="option"]')[index].click());
    };
    choose(1);
    expect(button("useMine").disabled).toBe(true);
    expect(known().disabled).toBe(true);
    expect(input.dataset.tour).toBe("sso-value");
    expect(input.value).toBe("");
    choose(2);
    expect(known()).toBeUndefined();
    choose(0);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Engineering");
    act(() => {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(save).not.toHaveBeenCalled();
    await act(async () => submit.click());
    expect(save).toHaveBeenCalledWith({
      organizationId: "org",
      setSsoRule: { rule: { match_any: false, conditions: [{ claim: "department", expected_value: "Engineering" }] } },
    });
    act(() => button("add").click());
    expect(submit.disabled).toBe(true);
    const selects = () => host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="listbox"]');
    expect(selects()[0].textContent).toContain("rework.sso.all");
    act(() => selects()[3].click());
    const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options().map((o) => o.textContent)).not.toContain("department");
    act(() =>
      options()
        .find((o) => o.textContent.includes("division"))!
        .click(),
    );
    const division = host.querySelectorAll<HTMLInputElement>("input[type=text]")[1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(division, "B");
    act(() => {
      division.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const conditions = [
      { claim: "department", expected_value: "Engineering" },
      { claim: "division", expected_value: "B" },
    ];
    await act(async () => submit.click());
    expect(save).toHaveBeenLastCalledWith({
      organizationId: "org",
      setSsoRule: { rule: { match_any: false, conditions } },
    });
    act(() => selects()[0].click());
    act(() => options()[1].click());
    Object.assign(access, { allowed: false, loading: true });
    act(() => root.render(<SsoSettingsPage />));
    expect(submit.disabled).toBe(true);
    expect(host.contains(division)).toBe(true);
    Object.assign(access, { allowed: true, loading: false });
    act(() => root.render(<SsoSettingsPage />));
    await act(async () => submit.click());
    expect(save).toHaveBeenLastCalledWith({
      organizationId: "org",
      setSsoRule: { rule: { match_any: true, conditions } },
    });
    act(() => button("remove").click());
    expect(host.querySelectorAll("input[type=text]")).toHaveLength(1);
    expect(host.querySelector<HTMLInputElement>("input[type=text]")!.value).toBe("B");
    await act(async () => submit.click());
    expect(save).toHaveBeenLastCalledWith({
      organizationId: "org",
      setSsoRule: { rule: { match_any: false, conditions: [conditions[1]] } },
    });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("shows manual membership only to organization managers and blocks grants during the guide", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(() => root.render(<SsoSettingsPage />));
  const add = () => host.querySelector<HTMLButtonElement>('[data-tour="sso-add-member"]');
  const picker = () => host.querySelector<HTMLButtonElement>('[data-picker="organization"]');
  try {
    manual.guided = true;
    render();
    expect(host.textContent).toContain("rework.sso.manualOwner");
    expect(add()).toBeNull();
    manual.owner = true;
    render();
    act(() => add()!.click());
    expect(picker()?.textContent).toBe("org");
    expect(picker()?.disabled).toBe(true);
    manual.guided = false;
    render();
    expect(picker()?.disabled).toBe(false);
    manual.owner = false;
    render();
    expect(picker()).toBeNull();
  } finally {
    manual.guided = manual.owner = false;
    act(() => root.unmount());
  }
});
