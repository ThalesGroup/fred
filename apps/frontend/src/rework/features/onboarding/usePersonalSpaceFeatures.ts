// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useMemo } from "react";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import {
  useSpaceAgentTemplatesQuery,
  useWikiAvailabilityQuery,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { CAP_TEAM_WIKI } from "@components/pages/TeamAgentsPage/AgentFormModal/toolPacks";

export interface PersonalSpaceFeatures {
  features: ReadonlySet<string>;
  loaded: boolean;
}

/** Offer tours only for the working organization's authorized personal space. */
export function usePersonalSpaceFeatures(skip = false): PersonalSpaceFeatures {
  const { memberships, organizationId } = useWorkingOrganization();
  const spaceId =
    memberships.currentData?.find((space) => space.kind === "personal" && space.organization_id === organizationId)
      ?.id ?? "";
  const templates = useSpaceAgentTemplatesQuery({ spaceId }, { skip: skip || !spaceId });
  const wiki = useWikiAvailabilityQuery({ spaceId }, { skip: skip || !spaceId });
  return useMemo(() => {
    const features = new Set(
      (templates.currentData ?? []).flatMap((template) => (template.available_capabilities ?? []).map((cap) => cap.id)),
    );
    if (wiki.currentData?.enabled === true) features.add(CAP_TEAM_WIKI);
    else features.delete(CAP_TEAM_WIKI);
    // Conversation capture and inspection are intentionally disabled in Weaver.
    return { features, loaded: !memberships.isLoading && (!spaceId || (!templates.isLoading && !wiki.isLoading)) };
  }, [memberships.isLoading, spaceId, templates.currentData, templates.isLoading, wiki.currentData, wiki.isLoading]);
}
