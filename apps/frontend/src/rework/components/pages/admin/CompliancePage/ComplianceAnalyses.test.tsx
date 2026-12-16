// @vitest-environment jsdom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ start: vi.fn(), refetch: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr", resolvedLanguage: "fr" } }),
}));
vi.mock("../../../../../hooks/useFrontendProperties", () => ({
  useFrontendProperties: () => ({ agentsNicknameSingular: "Lumi", agentsNicknamePlural: "Lumis" }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  controlPlaneApi: { endpoints: { getComplianceAnalysis: { useQueryState: () => ({}) } } },
  useStartComplianceAnalysisMutation: () => [mocks.start, {}],
  useGetComplianceAnalysisQuery: ({ kind }: { kind: string }) => ({
    refetch: mocks.refetch,
    data: {
      status: "idle",
      report:
        kind === "ai_act"
          ? {
              generated_at: "2026-12-16T12:00:00Z",
              prompt_version: "test-version",
              total_agents: 1,
              models: [],
              findings: [
                {
                  team_id: "team-hr",
                  team_name: "Recrutement",
                  agent_name: "Lumi recrutement",
                  status: "flagged",
                  reason: "Classe les CV.",
                  legal_basis: "Annex III.4(a)",
                },
              ],
            }
          : null,
      contacts: { "team-hr": [{ name: "Alex Martin", email: "alex@example.test" }] },
    },
  }),
}));

import ComplianceAnalyses from "./ComplianceAnalyses";

it("shows the risk reason and current contact and launches the chosen analysis", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.start.mockReturnValue({ unwrap: async () => ({ status: "running" }) });
  mocks.refetch.mockReturnValue({ unwrap: async () => ({ status: "running" }) });
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ComplianceAnalyses />));
    const report = element.querySelector("table")!;
    expect(report.textContent).toContain("Lumi recrutement");
    expect(report.textContent).toContain("Classe les CV.");
    expect(report.textContent).toContain("Annex III.4(a)");
    expect(report.textContent).toContain("Alex Martin");
    expect(report.querySelector("a")?.textContent).toBe("alex@example.test");
    const button = element.querySelector<HTMLButtonElement>('section[aria-labelledby="compliance-ai_act"] button')!;
    await act(async () => button.click());
    expect(mocks.start).toHaveBeenCalledWith({ kind: "ai_act", bodyStartComplianceAnalysis: { language: "fr" } });
    expect(mocks.refetch).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});
