// Copyright Thales 2025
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

import { StrictMode } from "react";
import { Provider } from "react-redux";
import "./styles.css";
import "./styles/utils.css";
import "./styles/index.css";
import "./index.scss";
import "katex/dist/katex.min.css";
import { createRoot } from "react-dom/client";
import StartupFailure from "./app/StartupFailure.tsx";
import FredUi from "./app/App.tsx";
import { store } from "./common/store.tsx";
import { KeyCloakService } from "./security/KeycloakService.ts";
import { getConfig, getPlatformUiThemes, loadConfig } from "./common/config.tsx";
import { applyResolvedTheme } from "./app/uiThemes.ts";
import { enhancedControlPlaneApi } from "./slices/controlPlane/controlPlaneApiEnhancements";
import { preferSsoOrganization } from "@core/hooks/useWorkingOrganization";
import { initializeUserPreferences } from "./app/userPreferences.ts";
import i18n, { loadThemeTranslations } from "./i18n";
import { MCP_OAUTH_COMPLETION_CHANNEL, MCP_OAUTH_COMPLETION_HASH } from "./common/mcpOAuthCompletion";
import { installStaleChunkReload } from "./common/staleChunkReload.ts";
import "@fontsource/inter/100.css";
import "@fontsource/inter/200.css";
import "@fontsource/inter/300.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/nunito/400.css";
import "@fontsource/nunito/500.css";
import "@fontsource/nunito/600.css";
import "@fontsource/nunito/700.css";
import { reportCaughtReactError } from "./rework/features/applications/ApplicationErrorBoundary.tsx";

// <html> is deliberately `overflow: hidden` (styles/index.css) — every real
// scroll in this app happens inside a purpose-built internal container, so
// the document itself scrolling is always a browser quirk, never a user
// action. The recurring case: Chromium force-blurs a still-focused control
// when it's disabled or removed from the DOM (a mutation's `isLoading`
// disabling a switch mid-toggle, a dialog/drawer closing under a focused
// button) and silently scrollIntoView()s the nearest scrollable ancestor —
// which, absent a normal scrolling body, is <html>. The page then looks
// frozen: no visible scrollbar, no wheel response, top content scrolled out
// of reach, recoverable only by a reload (admin Capabilities page, reported
// repeatedly — #2275). Patching every trigger site is whack-a-mole; this
// snaps the illegitimate scroll back the instant it happens, regardless of
// which future interaction causes it.
window.addEventListener(
  "scroll",
  () => {
    const html = document.documentElement;
    if (html.scrollTop !== 0 || html.scrollLeft !== 0) {
      html.scrollTo(0, 0);
    }
  },
  { passive: true },
);

installStaleChunkReload();

const startApp = async () => {
  console.info("Starting Fred UI...");
  try {
    await Promise.all([loadConfig(), loadThemeTranslations()]);
    // Use fresh public settings until the signed-in user's database choices load.
    applyResolvedTheme(getPlatformUiThemes());
    console.info("Configuration loaded successfully");
    const config = getConfig();
    KeyCloakService.CallLogin(async () => {
      const userId = config.user_auth.enabled ? KeyCloakService.GetUserId() : "admin";
      if ((config.organization_assignment_enabled || config.sso_discovery_enabled) && !config.root_bootstrap_required) {
        const { data, error } = await store.dispatch(
          enhancedControlPlaneApi.endpoints.applySsoAssignment.initiate(undefined, { track: false }),
        );
        if (error) console.warn("SSO organization assignment unavailable");
        if (data?.organization_id) preferSsoOrganization(data.organization_id);
      }
      const preferences = await initializeUserPreferences(userId);
      applyResolvedTheme(getPlatformUiThemes(), preferences.ui_theme_id ?? null, preferences.theme_mode ?? "system");
      const root = createRoot(document.getElementById("root"), { onCaughtError: reportCaughtReactError });
      root.render(
        <StrictMode>
          <Provider store={store}>
            <FredUi />
          </Provider>
        </StrictMode>,
      );
    }, config.organization_assignment_enabled);
  } catch (error) {
    console.error("Failed to load config:", error);
    createRoot(document.getElementById("root")).render(<StartupFailure />);
  }
};

if (window.location.hash === MCP_OAUTH_COMPLETION_HASH) {
  const channel = new BroadcastChannel(MCP_OAUTH_COMPLETION_CHANNEL);
  channel.postMessage(null);
  channel.close();
  document.title = i18n.t("chatbot.mcpOAuth.title");
  document.getElementById("root").textContent = i18n.t("chatbot.mcpOAuth.completed");
  window.close();
} else {
  void startApp();
}
