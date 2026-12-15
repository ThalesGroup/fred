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
