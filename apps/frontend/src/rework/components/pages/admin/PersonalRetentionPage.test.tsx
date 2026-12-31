// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import PersonalRetentionPage from "./PersonalRetentionPage";

const access = vi.hoisted(() => ({ allowed: true, visible: true, loading: false, organizationId: "org" }));
const retain = vi.hoisted(() => vi.fn(() => ({ unwrap: async () => undefined })));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, args?: { value: string }) => args?.value ?? key }),
}));
vi.mock("@core/hooks/useOrganizationSupervisionAccess", () => ({
  useOrganizationSupervisionAccess: () => access,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    usePersonalRetentionQuery: () => ({ currentData: { days: 90 } }),
    useSetPersonalRetentionMutation: () => [retain, { isLoading: false }],
  },
}));

it("checks retention independently and prevents writes while checking admin access", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(<PersonalRetentionPage />));
    const option = (value: string) => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
    expect(option("90").checked).toBe(true);
    const submit = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent.includes("rework.retention.save"),
    )!;
    expect(submit.disabled).toBe(true);
    for (const days of [30, 180, 0]) {
      act(() => option(String(days)).click());
      await act(async () => submit.click());
      expect(retain).toHaveBeenLastCalledWith({ organizationId: "org", personalRetention: { days } });
    }
    act(() => option("custom").click());
    const input = host.querySelector<HTMLInputElement>("input[type=number]")!;

    const enter = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    for (const invalid of ["", "0", "2", "7.5", "366"]) {
      enter(invalid);
      expect(submit.disabled).toBe(true);
    }
    enter("365");
    expect(submit.disabled).toBe(false);
    access.allowed = false;
    act(() => root.render(<PersonalRetentionPage />));
    expect(submit.disabled).toBe(true);
    access.allowed = true;
    act(() => root.render(<PersonalRetentionPage />));
    await act(async () => submit.click());
    expect(retain).toHaveBeenCalledWith({ organizationId: "org", personalRetention: { days: 365 } });
  } finally {
    access.allowed = true;
    act(() => root.unmount());
  }
});
