// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ download: vi.fn(), refresh: vi.fn(async () => true) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: "fr-FR" } }),
}));
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Lumi", agentsNicknamePlural: "Lumis" }),
}));
vi.mock("../../../../../security/KeycloakService", () => ({
  KeyCloakService: { ensureFreshToken: mocks.refresh, GetToken: () => "admin-token" },
}));
vi.mock("../../../../../common/platformAccess", () => ({ handlePlatformAccessResponse: vi.fn() }));
vi.mock("../../../../../utils/downloadUtils", async (original) => ({
  ...(await original<typeof import("../../../../../utils/downloadUtils")>()),
  downloadFile: mocks.download,
}));

import CompliancePage from "./CompliancePage";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("reports a busy export and downloads the ZIP when the admin retries", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(
      new Response(new Blob(["zip"]), {
        headers: { "Content-Disposition": 'attachment; filename="compliance_report.zip"' },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<CompliancePage />));
    const button = element.querySelector<HTMLButtonElement>('[data-tour="compliance-download"]')!;
    await act(async () => button.click());
    expect(element.querySelector('[role="alert"]')?.textContent).toBe("busy");
    expect(mocks.download).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.refresh).toHaveBeenCalledWith(30);
    expect(mocks.download).toHaveBeenCalledWith(expect.anything(), "compliance_report.zip");
    const [url, options] = fetchMock.mock.calls[1];
    const request = new URL(url, "http://test");
    expect(request.pathname).toBe("/control-plane/v1/admin/compliance/export");
    expect(Object.fromEntries(request.searchParams)).toEqual({
      months: "12",
      lang: "fr",
      agents_nickname_singular: "Lumi",
      agents_nickname_plural: "Lumis",
    });
    expect(options.headers.Authorization).toBe("Bearer admin-token");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("exports a custom period with an inclusive date or a rolling end at now", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetchMock = vi.fn(async (_url: string) => new Response(new Blob(["zip"])));
  vi.stubGlobal("fetch", fetchMock);
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<CompliancePage />));
    act(() => element.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
    const custom = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "custom",
    );
    act(() => custom!.click());

    const button = element.querySelector<HTMLButtonElement>('[data-tour="compliance-download"]')!;
    expect(button.disabled).toBe(true);
    const [since, until] = element.querySelectorAll<HTMLInputElement>('input[type="date"]');
    const setDate = (input: HTMLInputElement, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    setDate(since, "2025-03-07");
    setDate(until, "2025-03-06");
    expect(button.disabled).toBe(true);
    expect(element.querySelector('[role="alert"]')?.textContent).toBe("invalidRange");

    setDate(until, "2025-03-08");
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    const dated = new URL(fetchMock.mock.calls[0][0], "http://test").searchParams;
    expect(dated.get("since")).toBe("2025-03-07");
    expect(dated.get("until")).toBe("2025-03-08");
    expect(dated.has("months")).toBe(false);

    act(() => element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(element.querySelectorAll('input[type="date"]')).toHaveLength(1);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 413 }));
    await act(async () => button.click());
    const rolling = new URL(fetchMock.mock.calls[1][0], "http://test").searchParams;
    expect(rolling.get("since")).toBe("2025-03-07");
    expect(rolling.get("until")).toBe("now");
    expect(element.querySelector('[role="alert"]')?.textContent).toBe("tooLarge");
    act(() => element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(button.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
