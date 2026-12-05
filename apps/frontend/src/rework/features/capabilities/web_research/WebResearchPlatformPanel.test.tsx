// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityPlatformPanelProps } from "../types";
import type { WebResearchSettingsView } from "./api/webResearchCapabilityOpenApi";

const h = vi.hoisted(() => ({
  query: {} as { data?: unknown; isLoading?: boolean; isError?: boolean; error?: unknown },
  put: vi.fn(),
  refetch: vi.fn(),
  showError: vi.fn(),
  showSuccess: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: h.showError, showSuccess: h.showSuccess }),
}));
vi.mock("../useCapabilityRouted", () => ({ useCapabilityRouted: () => true }));
vi.mock("./api/webResearchCapabilityOpenApi", () => ({
  useGetWebResearchPlatformSettingsQuery: () => ({ ...h.query, refetch: h.refetch }),
  usePutWebResearchPlatformSettingsMutation: () => [h.put, { isLoading: false }],
}));
import { fieldChoices, toDraft, toOverrides, WebResearchPlatformPanel } from "./WebResearchPlatformPanel";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const capability = {
  id: "web_research",
  route_base_url: "/fred/agents/v2/capabilities/web_research",
  name: "Web research",
} satisfies CapabilityPlatformPanelProps["capability"] & { route_base_url?: string };
const view: WebResearchSettingsView = {
  defaults: { provider: "duckduckgo", quota_period: "day", max_searches_per_user: 50, max_bytes: 5_242_880 },
  overrides: { quota_period: "month", max_searches_per_user: null },
  effective: { provider: "duckduckgo", quota_period: "month", max_searches_per_user: null },
};
let container: HTMLDivElement;
let root: Root;

async function render(canManage = true, item = capability) {
  await act(async () =>
    root.render(
      <WebResearchPlatformPanel
        capability={item}
        canManage={canManage}
        baseUrl={item.route_base_url ?? ""}
        organizationId="org"
        runtimeId="pod"
      />,
    ),
  );
}

const saveButton = () => [...container.querySelectorAll("button")].find((b) => b.textContent?.endsWith(".save"));

beforeEach(() => {
  h.query = { data: view };
  for (const fn of [h.put, h.refetch, h.showError, h.showSuccess]) fn.mockReset();
  h.put.mockReturnValue({ unwrap: () => Promise.resolve(view) });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("web research settings", () => {
  it("round-trips overrides, with 0 as the UI spelling of no quota", () => {
    const draft = toDraft(view.overrides);
    expect(draft).toEqual({ quota_period: "month", max_searches_per_user: "0" });
    expect(toOverrides({ ...draft, max_results: "7", fixture_file: " ", timeout_seconds: "" })).toEqual({
      quota_period: "month",
      max_searches_per_user: null,
      max_results: 7,
    });
  });

  it("displays page sizes in megabytes and preserves byte values when saving", async () => {
    await render();
    expect(container.querySelector<HTMLInputElement>('input[placeholder="5.24288"]')?.value).toBe("");
    expect(toDraft({ max_bytes: 5_242_881 })).toEqual({ max_bytes: "5.242881" });
    expect(toOverrides({ max_bytes: "5.242881" })).toEqual({ max_bytes: 5_242_881 });
    expect(toOverrides({ max_bytes: "2.5" })).toEqual({ max_bytes: 2_500_000 });
    expect(toOverrides({ max_bytes: "" })).toEqual({});
  });

  it("saves the draft through the capability route and reports success", async () => {
    await render();
    await act(async () => saveButton()?.click());
    expect(h.put).toHaveBeenCalledWith({
      webResearchSettings: { quota_period: "month", max_searches_per_user: null },
    });
    expect(h.showSuccess).toHaveBeenCalled();
  });

  it("shows the backend reason when the settings are rejected", async () => {
    h.put.mockReturnValue({ unwrap: () => Promise.reject({ status: 422, data: { detail: "too short" } }) });
    await render();
    await act(async () => saveButton()?.click());
    expect(h.showError).toHaveBeenCalledWith(expect.objectContaining({ detail: "too short" }));
  });

  it("is read-only without the feature-manager role", async () => {
    await render(false);
    expect(saveButton()).toBeUndefined();
    expect([...container.querySelectorAll("input")].every((input) => input.disabled)).toBe(true);
  });

  it("explains when web research is disabled at deployment", async () => {
    h.query = { isError: true, error: { status: 409 } };
    await render();
    expect(container.textContent).toContain("capability.web_research.platform.disabled");
  });

  it("reports an error when the pod publishes no route for the capability", async () => {
    await render(true, { ...capability, route_base_url: null });
    expect(container.textContent).toContain("capability.web_research.platform.loadError");
  });

  it("offers the offline fixture provider only where the deployment already uses it", () => {
    expect(fieldChoices("provider", "brave")).toEqual(["duckduckgo", "brave"]);
    expect(fieldChoices("provider", "fixture")).toContain("fixture");
  });
});
