import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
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

import styles from "./MarketplaceNavbar.module.scss";
import { useTranslation } from "react-i18next";
import NavigationMenu from "@shared/molecules/NavigationMenu/NavigationMenu.tsx";
import type { NavigationMenuItemProps } from "@shared/molecules/NavigationMenu/NavigationMenuItem/NavigationMenuItem.tsx";
import SpaceHeader from "@shared/molecules/SpaceHeader/SpaceHeader.tsx";
import SpaceSwitcher from "@shared/molecules/SpaceSwitcher/SpaceSwitcher";
import { skipToken } from "@reduxjs/toolkit/query";
import { sessionQueryArgs } from "../../../../../../slices/controlPlane/controlPlaneApi";
import { useOrganizationHomeQuery } from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { IconType } from "@shared/utils/Type.ts";
import { useFrontendProperties } from "../../../../../../hooks/useFrontendProperties.ts";

export default function MarketplaceNavbar() {
  const { t } = useTranslation();
  const context = useWorkingOrganization();
  const home = useOrganizationHomeQuery(
    context.loading || context.error || !context.organizationId
      ? skipToken
      : sessionQueryArgs({ organizationId: context.organizationId }),
    { refetchOnMountOrArgChange: true, refetchOnFocus: true },
  );
  const showcase = home.isError ? undefined : home.currentData;
  const { agentIconName, agentsNicknamePlural } = useFrontendProperties();

  const navigationItems: NavigationMenuItemProps[] = [
    {
      type: "link",
      label: t("rework.sidebar.marketplace.menu.teams"),
      icon: { category: "outlined", type: "groups", filled: true },
      linkProps: { to: "/marketplace/teams" },
    },
    {
      type: "link",
      // Same deployment-specific name and icon as the team's Agents entry.
      label: (agentsNicknamePlural ?? "").toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase()),
      icon: { category: "outlined", type: agentIconName as IconType, filled: true },
      linkProps: { to: "/marketplace/agents" },
    },
    {
      type: "link",
      label: t("rework.sidebar.marketplace.menu.prompts"),
      icon: { category: "outlined", type: "chat", filled: true },
      linkProps: { to: "/marketplace/prompts" },
    },
    {
      type: "link",
      label: t("rework.localMarketplace.kinds.skill"),
      icon: { category: "outlined", type: "description", filled: true },
      linkProps: { to: "/marketplace/skills" },
    },
  ];
  if (showcase?.layout === "advanced")
    navigationItems.push({
      type: "link",
      label: t("rework.home.spaces.discover"),
      icon: { category: "outlined", type: "explore" },
      linkProps: { to: "/marketplace/discovery" },
    });
  if (showcase?.show_trends ?? true)
    navigationItems.push({
      type: "link",
      label: t("rework.home.tabs.trending"),
      icon: { category: "outlined", type: "bar_chart" },
      linkProps: { to: "/marketplace/trending" },
    });

  return (
    <div className={styles["marketplace-navbar-container"]}>
      <SpaceSwitcher />
      <SpaceHeader title={t("rework.sidebar.marketplace.title")} />
      <NavigationMenu items={navigationItems} />
    </div>
  );
}
