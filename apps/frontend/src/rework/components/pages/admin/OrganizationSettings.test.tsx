// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import PersonalRetentionPage from "./PersonalRetentionPage";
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
const { save, collect, retain } = vi.hoisted(() => {
  const mutation = () => vi.fn(() => ({ unwrap: async () => undefined }));
  return { save: mutation(), collect: mutation(), retain: mutation() };
});
const settings = vi.hoisted(() => ({
  claims: ["department", "division", "sub"],
  rule: null,
  discovery: [] as { claim: string; known_values: string[] }[],
}));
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
    usePersonalRetentionQuery: () => ({ currentData: { days: 90 } }),
    useSetPersonalRetentionMutation: () => [retain, { isLoading: false }],
    useSsoSettingsQuery: () => ({ currentData: settings }),
    useSetSsoDiscoveryMutation: () => [collect, { isLoading: false }],
    useSetSsoRuleMutation: () => [save, { isLoading: false }],
  },
}));

function mount(Page = SsoSettingsPage) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    manual.guided = manual.owner = access.loading = false;
    access.allowed = true;
    settings.discovery = [];
    vi.clearAllMocks();
  });
  const render = (allowed = true) => {
    Object.assign(access, { allowed, loading: !allowed });
    act(() => root.render(<Page />));
  };
  render();
  const button = (key: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent.includes(key))!;
  return { host, render, button };
}

function enter(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  act(() => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("starts in manual mode and previews just the chosen attribute before explicit saving", async () => {
  const { host, render, button } = mount();
  const action = (name: string) => button("rework.sso." + name);
  const select = (index: number) => host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="listbox"]')[index];
  const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const choose = (index: number, option: number) => {
    act(() => select(index).click());
    act(() => options()[option].click());
  };
  const toggle = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  expect(toggle.checked).toBe(false);
  expect(select(0)).toBeUndefined();
  act(() => toggle.click());
  choose(0, 0);
  expect(host.textContent).toContain("Sales");
  expect(host.textContent).not.toContain("hidden");
  const input = host.querySelector<HTMLInputElement>("input[type=text]")!;
  const submit = button("rework.uiSettings.home.save");
  expect(submit.disabled).toBe(true);
  expect(select(1).disabled).toBe(true);
  act(() => action("useMine").click());
  expect(input.value).toBe("Sales");

  // A membership refresh pauses writes and preserves the current draft.
  const refresh = (field: HTMLInputElement) => {
    render(false);
    expect(host.contains(field)).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(action("start").disabled).toBe(true);
    render();
    expect(toggle.checked).toBe(true);
    expect(submit.disabled).toBe(false);
  };
  refresh(input);
  expect(input.value).toBe("Sales");
  const discovery = async (enabled: boolean) => {
    await act(async () => action(enabled ? "start" : "stop").click());
    expect(collect).toHaveBeenLastCalledWith({
      organizationId: "org",
      setSsoDiscovery: { claim: "department", enabled },
    });
  };
  await discovery(true);
  settings.discovery = [{ claim: "department", known_values: ["Marketing"] }];
  render();
  expect(input.value).toBe("Sales");
  choose(1, 0);
  expect(input.value).toBe("Marketing");
  await discovery(false);
  choose(0, 1);
  expect(action("useMine").disabled).toBe(true);
  expect(select(1).disabled).toBe(true);
  expect(input.dataset.tour).toBe("sso-value");
  expect(input.value).toBe("");
  choose(0, 2);
  expect(select(1)).toBeUndefined();
  choose(0, 0);

  const department = { claim: "department", expected_value: "Engineering" };
  const division = { claim: "division", expected_value: "B" };
  const submitRule = async (match_any: boolean, ...conditions: (typeof department)[]) => {
    const rule = { match_any, conditions };
    const previous = save.mock.calls.length;
    await act(async () => submit.click());
    expect(save).toHaveBeenCalledTimes(previous + 1);
    expect(save).toHaveBeenLastCalledWith({ organizationId: "org", setSsoRule: { rule } });
  };
  enter(input, department.expected_value);
  expect(save).not.toHaveBeenCalled();
  await submitRule(false, department);
  act(() => action("add").click());
  expect(submit.disabled).toBe(true);
  expect(select(0).textContent).toContain("rework.sso.all");
  act(() => select(3).click());
  expect(options().map((o) => o.textContent)).not.toContain("department");
  const next = options().find((o) => o.textContent.includes("division"))!;
  act(() => next.click());
  const second = host.querySelectorAll<HTMLInputElement>("input[type=text]")[1];
  enter(second, division.expected_value);
  await submitRule(false, department, division);
  choose(0, 1);
  refresh(second);
  await submitRule(true, department, division);
  act(() => action("remove").click());
  const remaining = host.querySelectorAll<HTMLInputElement>("input[type=text]");
  expect(remaining).toHaveLength(1);
  expect(remaining[0].value).toBe("B");
  await submitRule(false, division);
});

it("shows manual membership only to organization managers and blocks grants during the guide", () => {
  manual.guided = true;
  const { host, render } = mount();
  const add = () => host.querySelector<HTMLButtonElement>('[data-tour="sso-add-member"]');
  const picker = () => host.querySelector<HTMLButtonElement>('[data-picker="organization"]');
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
});

it("checks retention independently and prevents writes while checking admin access", async () => {
  const { host, render, button } = mount(PersonalRetentionPage);
  const option = (value: string) => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  expect(option("90").checked).toBe(true);
  const submit = button("rework.retention.save");
  const saveDays = async (days: number) => {
    await act(async () => submit.click());
    expect(retain).toHaveBeenLastCalledWith({ organizationId: "org", personalRetention: { days } });
  };
  expect(submit.disabled).toBe(true);
  for (const days of [30, 180, 0]) {
    act(() => option(String(days)).click());
    await saveDays(days);
  }
  act(() => option("custom").click());
  const input = host.querySelector<HTMLInputElement>("input[type=number]")!;
  for (const invalid of ["", "0", "2", "7.5", "366"]) {
    enter(input, invalid);
    expect(submit.disabled).toBe(true);
  }
  enter(input, "365");
  expect(submit.disabled).toBe(false);
  render(false);
  expect(submit.disabled).toBe(true);
  render();
  await saveDays(365);
});
