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

import type { LocalDaylight } from "./themeClock";
import type { ThemeMode } from "./ApplicationContextStruct";
import { localStorageKey } from "../hooks/useLocalStorageState.ts";
import type { FrontendUiThemes } from "../slices/legacyControlPlane/legacyControlPlaneOpenApi";

/**
 * UI theme catalog (palette, font, radii; each has a light and a dark mode).
 * public/theme-boot.js applies the same rules before the first paint and keeps
 * its own copy of this list; uiThemes.test.ts checks they match.
 */
export const UI_THEMES = ["pebble", "cobalt", "cloud"] as const;
export type UiTheme = string;
export type CustomUiTheme = {
  id: string;
  label: string;
  base: (typeof UI_THEMES)[number];
  localDaylight?: LocalDaylight;
  tabTitle?: string;
  faviconName?: string;
  faviconNameDark?: string;
};
// Vite can reload this module without rerunning startup's loadConfig(). Keep
// the already validated catalog so the current theme and picker remain stable.
let customThemes: CustomUiTheme[] = import.meta.hot?.data?.customThemes ?? [];
import.meta.hot?.dispose?.((data) => {
  data.customThemes = customThemes;
});

/** i18n key of each theme's display name (profile picker, admin page). */
export const UI_THEME_LABEL_KEYS: Record<string, string> = {
  pebble: "rework.userSettings.app.themePebble",
  cobalt: "rework.userSettings.app.themeCobalt",
  cloud: "rework.userSettings.app.themeCloud",
};

/** Platform settings from the public /frontend/config (ids may be unknown here). */
export type PlatformUiThemes = FrontendUiThemes;

/** Last platform settings seen, read by theme-boot.js before the next load's config arrives. */
export const PLATFORM_UI_THEMES_CACHE_KEY = localStorageKey("ApplicationContextProvider.platformUiThemes");
export const CUSTOM_UI_THEMES_CACHE_KEY = localStorageKey("ApplicationContextProvider.customUiThemes");

export function setCustomUiThemes(themes: CustomUiTheme[]): void {
  customThemes = themes;
  try {
    window.localStorage.setItem(CUSTOM_UI_THEMES_CACHE_KEY, JSON.stringify(themes));
  } catch {
    // Storage is optional; the fresh catalog still applies to this page load.
  }
}

export const availableUiThemes = (): UiTheme[] => [...UI_THEMES, ...customThemes.map((theme) => theme.id)];
const customUiTheme = (id: UiTheme) => customThemes.find((theme) => theme.id === id);
export const getThemeDaylight = (id: UiTheme): LocalDaylight | undefined => customUiTheme(id)?.localDaylight;
export const uiThemeBase = (id: UiTheme): string => customUiTheme(id)?.base ?? id;
export const uiThemeLabel = (id: UiTheme, t: (key: string) => string): string =>
  customUiTheme(id)?.label ?? t(UI_THEME_LABEL_KEYS[id] ?? id);
/** The platform's name: a ZIP theme's own title, else the deployment's site name. */
export const uiThemeSiteName = (id: UiTheme, siteName: string): string => customUiTheme(id)?.tabTitle ?? siteName;
/** Browser tab title and favicon: a ZIP theme may override the app's own. */
export function uiThemeTab(id: UiTheme, darkMode: boolean, title: string, icon: string, iconDark: string) {
  const theme = customUiTheme(id);
  const light = theme?.faviconName ?? icon;
  return {
    title: uiThemeSiteName(id, title),
    icon: darkMode ? (theme?.faviconNameDark ?? theme?.faviconName ?? iconDark) : light,
  };
}

const isUiTheme = (value: unknown): value is UiTheme =>
  typeof value === "string" && availableUiThemes().includes(value);

/** Shipped and not hidden; the hidden list is ignored if it would leave nothing. */
export function offeredUiThemes(platform?: PlatformUiThemes | null): UiTheme[] {
  const hidden = Array.isArray(platform?.hidden_themes) ? platform.hidden_themes : [];
  const offered = availableUiThemes().filter((theme) => !hidden.includes(theme));
  return offered.length > 0 ? offered : availableUiThemes();
}

/** User's choice if offered, else the platform default if offered, else the first offered theme. */
export function resolveUiTheme(stored: unknown, platform?: PlatformUiThemes | null): UiTheme {
  const offered = offeredUiThemes(platform);
  if (isUiTheme(stored) && offered.includes(stored)) return stored;
  const platformDefault = platform?.default_theme;
  if (isUiTheme(platformDefault) && offered.includes(platformDefault)) return platformDefault;
  return offered[0];
}

export const resolveThemeMode = (value: unknown): ThemeMode =>
  value === "light" || value === "dark" ? value : "system";

/** An explicit light/dark choice wins. System defaults to the OS unless the theme has a schedule. */
export const computeDarkMode = (themeMode: unknown, systemDarkMode: boolean): boolean => {
  const mode = resolveThemeMode(themeMode);
  return mode === "system" ? systemDarkMode : mode === "dark";
};

export function applyThemeAttributes(theme: UiTheme, mode: ThemeMode, dark: boolean): void {
  const root = document.documentElement;
  root.setAttribute("data-ui-theme", theme);
  root.setAttribute("data-ui-base-theme", uiThemeBase(theme));
  root.setAttribute("data-theme-mode", mode);
  root.setAttribute("data-theme", dark ? "dark" : "light");
  window.fredThemeClock?.setActiveSchedule(mode === "system" ? getThemeDaylight(theme) : undefined);
}

/** Remembers the platform settings for theme-boot.js on the next load. */
export function cachePlatformUiThemes(platform: PlatformUiThemes | null): void {
  try {
    if (platform) window.localStorage.setItem(PLATFORM_UI_THEMES_CACHE_KEY, JSON.stringify(platform));
    else window.localStorage.removeItem(PLATFORM_UI_THEMES_CACHE_KEY);
  } catch {
    // Storage unavailable: theme-boot.js then falls back to the catalog default.
  }
}

/** Applies the resolved theme and mode to <html> from explicit inputs. */
export function applyResolvedTheme(
  platform: PlatformUiThemes | null,
  selectedTheme: UiTheme | null = null,
  themeMode: ThemeMode = "system",
): void {
  const theme = resolveUiTheme(selectedTheme, platform);
  const systemDark = !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const mode = resolveThemeMode(themeMode);
  const schedule = mode === "system" ? getThemeDaylight(theme) : undefined;
  const scheduledDark = schedule && window.fredThemeClock?.isScheduledDark(schedule);
  applyThemeAttributes(theme, mode, computeDarkMode(mode, scheduledDark ?? systemDark));
}
