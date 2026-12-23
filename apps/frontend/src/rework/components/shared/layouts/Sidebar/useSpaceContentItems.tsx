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

import { useTranslation } from "react-i18next";
import {
  useSpaceKnowledgeBasesQuery,
  useWikiAvailabilityQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import type { NavigationMenuItemProps } from "@shared/molecules/NavigationMenu/NavigationMenu.tsx";
import { IconType } from "@shared/utils/Type.ts";
import { crossSessionRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useTeamApplications } from "@rework/features/applications/useTeamApplications.ts";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";

/** The same content navigation for organization, team, project and personal spaces. */
export function useSpaceContentItems({
  teamId,
  space,
  canReadContent,
  isPersonalTeam,
  canManageContent,
  skipExtensions = false,
  showProjects = false,
}: {
  /** The route id of the space (`/team/<teamId>/...`). */
  teamId: string | undefined;
  space: MySpace | undefined;
  canReadContent: boolean;
  isPersonalTeam: boolean;
  /** The existing knowledge-base list and creation require Manage. */
  canManageContent: boolean;
  skipExtensions?: boolean;
  /** A team's entry into its projects page. */
  showProjects?: boolean;
}): { primary: NavigationMenuItemProps[]; context: NavigationMenuItemProps[]; secondary: NavigationMenuItemProps[] } {
  const { t } = useTranslation();
  const { agentIconName, agentsNicknamePlural } = useFrontendProperties();

  const { data: teamApplications, isError: applicationsError } = useTeamApplications(
    teamId,
    isPersonalTeam || !space || skipExtensions,
  );
  // The Control Plane only returns applications already registered and authorized for this team.
  const showApplications =
    !!space && !skipExtensions && !isPersonalTeam && !applicationsError && (teamApplications?.length ?? 0) > 0;

  // Hidden while unknown rather than shown optimistically: an entry that vanishes reads worse than a late one.
  const { currentData: wikiAvailability, isError: wikiUnavailable } = useWikiAvailabilityQuery(
    { spaceId: space?.id ?? "" },
    {
      skip: !canReadContent || !space,
      refetchOnMountOrArgChange: true,
    },
  );
  const showWiki = !!space && !wikiUnavailable && canReadContent && wikiAvailability?.enabled === true;
  const skipKnowledgeBases = !space || !canReadContent || !canManageContent || skipExtensions;
  const knowledgeBases = useSpaceKnowledgeBasesQuery(
    { spaceId: space?.id ?? "" },
    crossSessionRefreshOptions(skipKnowledgeBases),
  );
  useRefetchOnWindowFocus(knowledgeBases.refetch, skipKnowledgeBases);
  const showKnowledgeBases =
    !skipKnowledgeBases && !knowledgeBases.isError && (knowledgeBases.currentData?.length ?? 0) > 0;

  // The same five resources lead every space. Context and extensions stay separate.
  const primary: NavigationMenuItemProps[] = [];
  const context: NavigationMenuItemProps[] = [];
  const secondary: NavigationMenuItemProps[] = [];
  if (canReadContent) {
    // A project's overview is its process: no process, no overview.
    if (space?.kind === "project" && space.has_process) {
      context.push({
        type: "link",
        label: t("rework.processes.nav.progress"),
        icon: { category: "outlined", type: "dashboard_2", filled: true },
        linkProps: { to: `/team/${teamId}/overview` },
      });
    }
    if (showProjects) {
      context.push({
        type: "link",
        label: t("rework.sidebar.team.menu.projects"),
        icon: { category: "outlined", type: "assignment", filled: true },
        linkProps: { to: `/team/${teamId}/projects` },
      });
    }
    primary.push({
      type: "link",
      label: (agentsNicknamePlural ?? "").toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase()),
      icon: { category: "outlined", type: agentIconName as IconType, filled: true },
      linkProps: { to: `/team/${teamId}/agents` },
      tourAnchor: TOUR_ANCHORS.navAgents,
    });
    primary.push(
      {
        type: "link",
        label: t("rework.spaceSkills.title"),
        icon: { category: "outlined", type: "school", filled: true },
        linkProps: { to: `/team/${teamId}/skills` },
      },
      {
        type: "link",
        label: "Prompts",
        icon: { category: "outlined", type: "chat", filled: true },
        linkProps: { to: `/team/${teamId}/prompts` },
        tourAnchor: TOUR_ANCHORS.navPrompts,
      },
    );
    // Business processes: a team owns its processes, a project shows its own in its overview.
    if (space?.kind === "team") {
      context.push({
        type: "link",
        label: t("rework.processes.nav.processes"),
        icon: { category: "outlined", type: "account_tree", filled: true },
        linkProps: { to: `/team/${teamId}/processes` },
      });
    }
    primary.push({
      type: "link",
      label: t("rework.sidebar.team.menu.resources"),
      icon: { category: "outlined", type: "folder", filled: true },
      linkProps: { to: `/team/${teamId}/resources` },
      tourAnchor: TOUR_ANCHORS.navResources,
    });
    if (showWiki) {
      primary.push({
        type: "link",
        label: t("rework.sidebar.team.menu.wiki"),
        icon: { category: "outlined", type: "book_2", filled: true },
        linkProps: { to: `/team/${teamId}/wiki` },
        tourAnchor: TOUR_ANCHORS.navWiki,
      });
    }
    if (showKnowledgeBases) {
      secondary.push({
        type: "link",
        label: t("rework.sidebar.team.menu.knowledgeBases"),
        icon: { category: "outlined", type: "database", filled: true },
        linkProps: { to: `/team/${teamId}/knowledge-bases` },
      });
    }
  }
  if (showApplications) {
    secondary.push({
      type: "link",
      label: t("rework.sidebar.team.menu.apps"),
      icon: { category: "outlined", type: "widgets", filled: true },
      linkProps: { to: `/team/${teamId}/apps` },
    });
  }
  return { primary, context, secondary };
}
