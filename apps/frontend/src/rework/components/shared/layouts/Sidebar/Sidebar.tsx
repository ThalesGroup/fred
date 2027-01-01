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

import { useTranslation } from "react-i18next";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import NavigationMenu, { type NavigationMenuItemProps } from "@shared/molecules/NavigationMenu/NavigationMenu";
import WorkingOrganizationRoute from "@core/guards/WorkingOrganizationRoute";
import OrganizationNavPanel from "./OrganizationNavPanel/OrganizationNavPanel.tsx";
import TeamContentNavbar from "./TeamContentNavbar/TeamContentNavbar.tsx";
import { isChatRoute, useChatNavPanel } from "@core/hooks/useChatNavPanel";
import styles from "./Sidebar.module.scss";
import UserProfile from "@shared/molecules/UserProfile/UserProfile.tsx";
import { useLocation, useMatches } from "react-router-dom";
import MarketplaceNavbar from "./MarketplaceNavbar/MarketplaceNavbar.tsx";
import AdminNavbar from "./AdminNavbar/AdminNavbar.tsx";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { openTutorialDialog } from "@rework/features/onboarding/tutorialStore";

export default function Sidebar({
  navigation = true,
  platformArea = false,
  platformOnly = false,
}: {
  navigation?: boolean;
  /** The page belongs to the platform admin space. */
  platformArea?: boolean;
  /** A platform admin with no organization membership. */
  platformOnly?: boolean;
}) {
  const { pathname } = useLocation();
  const { collapsed, pageFolded } = useChatNavPanel();
  const hideSectionNavigation = useMatches().some(
    ({ handle }) => (handle as { hideSectionNavigation?: boolean } | undefined)?.hideSectionNavigation === true,
  );

  return (
    <div className={styles["sidebar-container"]}>
      <div
        className={styles["nav-panel-card"]}
        data-nav-panel
        data-tour={TOUR_ANCHORS.navPanel}
        hidden={(collapsed && isChatRoute(pathname)) || pageFolded}
      >
        {navigation && !hideSectionNavigation && (
          <WorkingOrganizationRoute silent>
            <div className={styles["nav-panel-body"]}>
              <NavPanel platformArea={platformArea} />
            </div>
          </WorkingOrganizationRoute>
        )}
        <div className={styles["user-profile-container"]}>
          <UserProfile admitted={navigation} platformOnly={platformOnly} />
        </div>
      </div>
    </div>
  );
}

type SidebarMode = "ORGANIZATION" | "TEAM" | "MARKETPLACE" | "ADMIN";

// Reads the working organization here, not in Sidebar: onboarding renders the sidebar before its provider.
function NavPanel({ platformArea }: { platformArea: boolean }) {
  const { t } = useTranslation();
  const { organizationId } = useWorkingOrganization();
  const { pathname } = useLocation();
  const getSidebarMode = (): SidebarMode => {
    if (platformArea) return "ADMIN";
    // Every opened space, including the organization, shares the same navigation.
    if (pathname === "/" || /^\/home(\/|$)/.test(pathname)) return "ORGANIZATION";
    if (pathname.startsWith("/marketplace")) return "MARKETPLACE";
    if (pathname.startsWith("/admin")) return "ADMIN";
    return "TEAM";
  };
  const sidebarMode = getSidebarMode();
  const tutorials: NavigationMenuItemProps = {
    type: "button",
    label: t("rework.mainNav.tutorials"),
    icon: { category: "outlined", type: "school" },
    selected: false,
    onClick: () => openTutorialDialog("discover"),
  };
  return (
    <>
      <div className={styles["section-navigation"]}>
        {sidebarMode === "ORGANIZATION" && <OrganizationNavPanel />}
        {sidebarMode === "TEAM" && <TeamContentNavbar />}
        {sidebarMode === "MARKETPLACE" && <MarketplaceNavbar />}
        {sidebarMode === "ADMIN" && <AdminNavbar platformArea={platformArea} />}
      </div>
      <div className={styles["global-navigation"]}>
        <NavigationMenu
          items={
            organizationId
              ? [
                  {
                    type: "link",
                    label: t("rework.mainNav.home"),
                    icon: { category: "outlined", type: "home" },
                    linkProps: { to: "/home" },
                  },
                  {
                    type: "link",
                    label: t("rework.mainNav.marketplace"),
                    icon: { category: "outlined", type: "storefront" },
                    linkProps: { to: "/marketplace" },
                    tourAnchor: TOUR_ANCHORS.navMarketplace,
                  },
                  tutorials,
                ]
              : [tutorials]
          }
        />
      </div>
    </>
  );
}
