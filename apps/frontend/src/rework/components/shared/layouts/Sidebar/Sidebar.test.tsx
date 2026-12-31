// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import Sidebar from "./Sidebar";
const openTutorialDialog = vi.fn();
vi.mock("@rework/features/onboarding/tutorialStore", () => ({
  openTutorialDialog: (tab: string) => openTutorialDialog(tab),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@core/hooks/useWorkingOrganization", () => ({ useWorkingOrganization: () => ({ organizationId: "org" }) }));
vi.mock("@core/guards/WorkingOrganizationRoute", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@core/hooks/useChatNavPanel", () => ({ useChatNavPanel: () => ({}), isChatRoute: () => false }));
vi.mock("@shared/molecules/UserProfile/UserProfile.tsx", () => ({ default: () => <div data-profile /> }));
vi.mock("./OrganizationNavPanel/OrganizationNavPanel.tsx", () => ({ default: () => <nav data-local="home" /> }));
vi.mock("./TeamContentNavbar/TeamContentNavbar.tsx", () => ({ default: () => <nav data-local="space" /> }));
vi.mock("./MarketplaceNavbar/MarketplaceNavbar.tsx", () => ({ default: () => <nav data-local="marketplace" /> }));
vi.mock("./AdminNavbar/AdminNavbar.tsx", () => ({ default: () => <nav data-local="admin" /> }));
it.each(["/home", "/home/activity", "/team/alpha/agents", "/marketplace/teams", "/admin/organizations"])(
  "keeps Home then Marketplace below local navigation and above the profile on %s",
  async (path) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    const router = createMemoryRouter([{ path: "*", element: <Sidebar /> }], { initialEntries: [path] });
    try {
      await act(async () => root.render(<RouterProvider router={router} />));
      const links = Array.from(host.querySelectorAll("a"));
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/home", "/marketplace"]);
      expect(
        host.querySelector("[data-local]")!.compareDocumentPosition(links[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        links[1].compareDocumentPosition(host.querySelector("[data-profile]")!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const tutorials = host.querySelector("button")!;
      expect(tutorials.textContent).toContain("rework.mainNav.tutorials");
      openTutorialDialog.mockClear();
      act(() => tutorials.click());
      expect(openTutorialDialog).toHaveBeenCalledExactlyOnceWith("discover");
      expect(router.state.location.pathname).toBe(path);
      await act(async () => links[0].click());
      expect(router.state.location.pathname).toBe("/home");
    } finally {
      await act(async () => root.unmount());
      router.dispose();
    }
  },
);
