import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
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

import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { canReadSpaceUsage } from "@core/utils/spaceUsage";
import { sessionQueryArgs } from "../../../../../../slices/controlPlane/controlPlaneApi";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { isWeaverContentRoute } from "@core/utils/weaverContentRoute";
import { isOrganizationRoute } from "@core/utils/organizationRoute";
import { useEffect, useRef } from "react";
import {
  useMySpacesQuery,
  useMarketplaceProposalSpacesQuery,
} from "../../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./TeamContentNavbar.module.scss";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { recordTeamVisit } from "@shared/utils/teamRecency.ts";
import NavigationMenu from "@shared/molecules/NavigationMenu/NavigationMenu.tsx";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice.tsx";
import type { NavigationMenuItemProps } from "@shared/molecules/NavigationMenu/NavigationMenuItem/NavigationMenuItem.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { useSpaceContentItems } from "../useSpaceContentItems.tsx";
import Button from "@shared/atoms/Button/Button.tsx";
import SpaceSwitcher from "@shared/molecules/SpaceSwitcher/SpaceSwitcher";
import Separator from "@shared/atoms/Separator/Separator.tsx";
import ChatList from "@shared/organisms/ChatList/ChatList.tsx";
import { useSelectedTeam } from "../../../../../../hooks/useSelectedTeam.ts";

/** The space selector stays in place while resources and settings change below it. */
export default function TeamContentNavbar() {
  const { t } = useTranslation();
  const location = useLocation();
  const { pathname } = location;
  const workingOrganization = useWorkingOrganization();
  const organizationId =
    workingOrganization.loading || workingOrganization.error ? undefined : workingOrganization.organizationId;
  const agentManagement = isWeaverContentRoute(pathname);
  const navigate = useNavigate();

  const {
    teamId,
    isPersonalTeam: legacyPersonalTeam,
    selectedTeam,
  } = useSelectedTeam(agentManagement || isOrganizationRoute(pathname, organizationId));
  const memberships = useMySpacesQuery(undefined, { refetchOnMountOrArgChange: 60 });
  const space = !memberships.isError
    ? memberships.currentData?.find((item) =>
        agentManagement && teamId === "personal"
          ? item.kind === "personal" && item.organization_id === organizationId
          : item.id === teamId,
      )
    : undefined;
  const publicationTeams = useMarketplaceProposalSpacesQuery(sessionQueryArgs({}), {
    skip: !/^\/team\/[^/]+\/prompts\/?$/.test(pathname),
    refetchOnMountOrArgChange: true,
  });
  const publicationTeam = !publicationTeams.isError
    ? publicationTeams.currentData?.items.find((team) => team.id === teamId)
    : undefined;
  const isPersonalTeam = space ? space.kind === "personal" : legacyPersonalTeam;
  const manage = useSpaceAccess(space?.id, "manage");
  const content = useSpaceAccess(space?.id, "read");
  // Who can give a project its process: its overview's and settings' own check.
  const write = useSpaceAccess(space?.kind === "project" ? space.id : undefined, "write");
  // Navigation uses the last successful answer while access is rechecked.
  // This does not authorize page actions; access errors offer a retry below.
  // Every role holder is a member: a team's or project's members read its content and open its settings.
  const teamOrProject = space?.kind === "team" || space?.kind === "project";
  const canOpenTeamSettings = teamOrProject ? content.offered : manage.offered;
  const canReadConsumption = canReadSpaceUsage(space, organizationId);
  const canReadContent = content.offered;
  // Organizations have no agent workspace, hence no conversations.
  const hasAgentWorkspace = space?.kind !== "organization";

  // Record only admitted space visits for Home, never a denied or unresolved route.
  useEffect(() => {
    if (space?.id && content.allowed) recordTeamVisit(space.id);
  }, [space?.id, content.allowed]);

  // Closing settings returns to the same space.
  const handleBack = () => {
    navigate(canReadContent ? `/team/${teamId}` : "/home");
  };

  const settingsBase = `/team/${teamId}/settings`;
  const inSettings = !!teamId && pathname.startsWith(settingsBase);

  // Consumption stays in settings navigation; personal usage keeps its header shortcut.
  const usageBase = `/team/${teamId}/usage`;
  const inUsage = !!teamId && pathname.startsWith(usageBase);
  // Opened from a gear: focus moves into the settings panel, starting on its back button.
  const backContainer = useRef<HTMLSpanElement>(null);
  const focusPanel = (location.state as { focusPanel?: boolean } | null)?.focusPanel === true;
  useEffect(() => {
    if (focusPanel && (inSettings || inUsage)) backContainer.current?.querySelector<HTMLElement>("button")?.focus();
  }, [focusPanel, inSettings, inUsage]);

  const teamDisplayName = isPersonalTeam
    ? t("rework.sidebar.team.userTeam")
    : (space?.name ?? publicationTeam?.name ?? selectedTeam?.name ?? "");
  const navigation = useSpaceContentItems({
    teamId,
    space,
    canReadContent,
    isPersonalTeam,
    canManageContent: manage.offered,
    skipExtensions: inSettings || inUsage,
    showProjects: space?.kind === "team" && canReadContent,
  });

  const activityItems: NavigationMenuItemProps[] =
    canReadContent && space?.kind === "team"
      ? [
          {
            type: "link",
            label: t("rework.teamSettings.navigation.activity"),
            icon: { category: "outlined", type: "history" },
            linkProps: { to: `${settingsBase}/activity` },
          },
        ]
      : [];

  const usageItems: NavigationMenuItemProps[] = canReadConsumption
    ? [
        {
          type: "link",
          label: t("rework.teamSettings.navigation.usage"),
          icon: { category: "outlined", type: "analytics", filled: false },
          linkProps: { to: usageBase },
        },
      ]
    : [];

  // The settings entry remains reachable before the first base is created.
  const knowledgeBaseSettingsItems: NavigationMenuItemProps[] = manage.offered
    ? [
        {
          type: "link",
          label: t("rework.sidebar.team.menu.knowledgeBases"),
          icon: { category: "outlined", type: "database" },
          linkProps: { to: `${settingsBase}/knowledge-bases` },
        },
      ]
    : [];

  // The person's own space: its usage, then the context they give its agents.
  const personalUsageItems: NavigationMenuItemProps[] = [
    {
      type: "link",
      label: t("rework.teamUsage.title"),
      icon: { category: "outlined", type: "analytics", filled: false },
      linkProps: { to: usageBase },
    },
    {
      type: "link",
      label: t("rework.spaceContext.title"),
      icon: { category: "outlined", type: "description" },
      linkProps: { to: `${settingsBase}/context` },
    },
    ...knowledgeBaseSettingsItems,
  ];

  // Every member sees the member list; parameters need Manage.
  // A project's parameters live here too, never in its content navigation.
  const settingsItems: NavigationMenuItemProps[] = [
    ...(teamOrProject && manage.offered
      ? ([
          {
            type: "link",
            label: t("rework.teamSettings.navigation.parameters"),
            icon: { category: "outlined", type: "settings" },
            linkProps: { to: `${settingsBase}/parameters` },
          },
        ] satisfies NavigationMenuItemProps[])
      : []),
    // A project's process, chosen at creation or here later.
    ...(space?.kind === "project" && write.offered
      ? ([
          {
            type: "link",
            label: t("rework.processes.settings.title"),
            icon: { category: "outlined", type: "account_tree" },
            linkProps: { to: `${settingsBase}/process` },
          },
        ] satisfies NavigationMenuItemProps[])
      : []),
    // Personal spaces use their own menu below.
    ...(!isPersonalTeam && manage.offered
      ? ([
          {
            type: "link",
            label: t("rework.spaceContext.title"),
            icon: { category: "outlined", type: "description" },
            linkProps: { to: `${settingsBase}/context` },
          },
        ] satisfies NavigationMenuItemProps[])
      : []),
    {
      type: "link",
      label: t("rework.teamSettings.navigation.members"),
      icon: { category: "outlined", type: "people", filled: true },
      linkProps: { to: `${settingsBase}/members` },
    },
    {
      type: "link",
      label: t("rework.spaceModels.title"),
      icon: { category: "outlined", type: "tune" },
      linkProps: { to: `${settingsBase}/models` },
    },
    ...(manage.offered
      ? ([
          {
            type: "link",
            label: t("rework.toolGovernance.title"),
            icon: { category: "outlined", type: "tune" },
            linkProps: { to: `${settingsBase}/offers` },
          },
        ] satisfies NavigationMenuItemProps[])
      : []),
    ...knowledgeBaseSettingsItems,
  ];
  const settingsMenu = [...(canOpenTeamSettings ? settingsItems : []), ...activityItems, ...usageItems];
  // The gear opens the menu's first entry, so landing and menu order cannot diverge.
  const settingsLanding = settingsMenu.find((item) => item.type === "link")?.linkProps.to;

  const leaveSettings = inSettings || inUsage;

  return (
    <div className={styles.mainNavPanel}>
      <SpaceSwitcher
        spaceId={space?.id}
        identity={{
          tourAnchor:
            space?.kind === "organization"
              ? undefined
              : isPersonalTeam
                ? TOUR_ANCHORS.personalHeader
                : TOUR_ANCHORS.teamHeader,
          title: teamDisplayName,
          action:
            !isPersonalTeam &&
            (canOpenTeamSettings || canReadConsumption || activityItems.length > 0) &&
            !inSettings &&
            !inUsage ? (
              <IconButton
                size="small"
                variant="icon"
                icon={{ category: "outlined", type: "settings", filled: true }}
                onClick={() => settingsLanding && navigate(settingsLanding, { state: { focusPanel: true } })}
                data-tour={TOUR_ANCHORS.teamSettings}
                title={t("rework.teamSettings.navigation.settings")}
              />
            ) : isPersonalTeam && !inUsage && !inSettings ? (
              <IconButton
                size="small"
                variant="icon"
                icon={{ category: "outlined", type: "settings", filled: true }}
                onClick={() => navigate(usageBase)}
                data-tour={TOUR_ANCHORS.personalUsage}
                title={t("rework.teamUsage.title")}
              />
            ) : undefined,
        }}
      />
      {leaveSettings && (
        <span ref={backContainer} className={`${styles["settings-back-container"]} ${styles.closeSettings}`}>
          <Button
            color={"primary"}
            variant={"text"}
            size={"small"}
            onClick={handleBack}
            icon={{ category: "outlined", type: "close", filled: true }}
          >
            {t("rework.teamSettings.navigation.closeSettings")}
          </Button>
        </span>
      )}
      <div className={styles.navigationContainer}>
        {(content.error || manage.error) && (
          <ServiceNotice
            color="error"
            title={t("rework.sidebar.team.accessError")}
            action={
              <IconButton
                size="small"
                variant="icon"
                icon={{ category: "outlined", type: "refresh" }}
                aria-label={t("common.retry")}
                title={t("common.retry")}
                onClick={() => {
                  if (content.error) void content.refetch();
                  if (manage.error) void manage.refetch();
                }}
              />
            }
          />
        )}
        {(inSettings || inUsage) && !isPersonalTeam ? (
          <NavigationMenu items={settingsMenu} />
        ) : inSettings || inUsage ? (
          // A personal space has no membership-management tabs, only its own entries.
          <NavigationMenu items={personalUsageItems} />
        ) : (
          <>
            <NavigationMenu items={navigation.primary} />
            {navigation.secondary.length > 0 && <NavigationMenu items={navigation.secondary} />}
            {navigation.context.length > 0 && <NavigationMenu items={navigation.context} />}
            <Separator margin={"var(--spacing-m)"} />
            {canReadContent && hasAgentWorkspace && <ChatList teamId={teamId} spaceId={space?.id} />}
          </>
        )}
      </div>
    </div>
  );
}
