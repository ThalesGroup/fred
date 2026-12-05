import { afterEach, expect, it, vi } from "vitest";
import { availableUiThemes, getThemeDaylight, setCustomUiThemes } from "../app/uiThemes";
import { getConfig, getProperty, isAutomaticOnboardingEnabled, loadConfig } from "./config.tsx";

vi.mock("../security/KeycloakService", () => ({ createKeycloakInstance: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("loads branding from the deployment theme without accepting auth or feature overrides", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (url === "/config.json")
          return { properties: { siteTitle: "Stock", faviconName: "fred" }, feature_flags: { chat: true } };
        if (url === "/theme-properties.json")
          return { siteTitle: "Acme", logoName: "acme", user_auth: { enabled: true }, feature_flags: { chat: false } };
        if (url === "/theme-catalog.json") return { themes: [{ id: "acme", label: "Acme", base: "pebble" }] };
        return { user_auth: { enabled: false }, root_bootstrap_required: false };
      },
    })),
  );

  await loadConfig();

  expect(getProperty("siteTitle")).toBe("Acme");
  expect(getProperty("faviconName")).toBe("fred");
  expect(getProperty("logoName")).toBe("acme");
  expect(getConfig().user_auth.enabled).toBe(false);
  expect(getConfig().feature_flags.chat).toBe(true);
});

it("starts with stock branding when optional theme files are unavailable or malformed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/theme-properties.json") return { ok: false, status: 503, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => {
          if (url === "/config.json") return { properties: { siteTitle: "Stock" } };
          if (url === "/theme-catalog.json") return { themes: "not-a-list" };
          return { user_auth: { enabled: false }, root_bootstrap_required: false };
        },
      };
    }),
  );

  await loadConfig();

  expect(getProperty("siteTitle")).toBe("Stock");
});

it("keeps a scheduled theme available when the cached boot script predates the clock", async () => {
  vi.stubGlobal("window", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (url === "/config.json") return { properties: {} };
        if (url === "/theme-catalog.json") {
          return {
            themes: [
              { id: "winter", label: "Winter", base: "pebble", localDaylight: { sunrise: "07:30", sunset: "17:00" } },
            ],
          };
        }
        return { user_auth: { enabled: false } };
      },
    })),
  );
  try {
    await loadConfig();
    expect(availableUiThemes()).toContain("winter");
    expect(getThemeDaylight("winter")).toBeUndefined();
  } finally {
    setCustomUiThemes([]);
  }
});

it("reads automatic onboarding at page load", async () => {
  let enabled = false;
  const fetchConfig = vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url === "/theme-catalog.json") return { themes: [] };
      return { user_auth: { enabled: false }, onboarding_tour_enabled: enabled };
    },
  }));
  vi.stubGlobal("fetch", fetchConfig);

  await loadConfig();
  expect(isAutomaticOnboardingEnabled()).toBe(false);
  enabled = true;
  expect(isAutomaticOnboardingEnabled()).toBe(false);
  await loadConfig();
  expect(isAutomaticOnboardingEnabled()).toBe(true);
  expect(fetchConfig).toHaveBeenCalledWith("/control-plane/v1/frontend/config", { cache: "no-store" });
});
