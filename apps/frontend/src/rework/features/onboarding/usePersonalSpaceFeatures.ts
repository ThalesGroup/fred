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

import { useMemo } from "react";
import { useFrontendBootstrap } from "../../../hooks/useFrontendBootstrap";
import { useGetTeamAgentTemplatesControlPlaneV1TeamsTeamIdAgentTemplatesGetQuery } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { useWikiAvailabilityQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { findToolPackTemplate } from "@components/pages/TeamAgentsPage/AgentFormModal/toolPackLogic";
import { CAP_TEAM_WIKI } from "@components/pages/TeamAgentsPage/AgentFormModal/toolPacks";
import { personalTeamId } from "@components/shared/utils/teamId";
import { useUserCapabilities } from "@core/hooks/useUserCapabilities";
import { CAPABILITY_PACKS_FEATURE, CONVERSATION_TRACES_FEATURE } from "./tours";
import { CAPABILITY_SETTINGS_FEATURE, capabilitySettingsEntries } from "./capabilitySettingsGuide";
import type { AgentTemplateSummary } from "../../../slices/controlPlane/controlPlaneOpenApi";

const NO_TEMPLATES: readonly AgentTemplateSummary[] = [];

export interface PersonalSpaceFeatures {
  /** Features that the current user can follow in a guided tour. */
  features: ReadonlySet<string>;
  templates: readonly AgentTemplateSummary[];
  /** False until both answers are in: tours that need a feature stay hidden meanwhile. */
  loaded: boolean;
}

/**
 * What the personal space offers, so the tutorial only lists tours the user can follow
 * there. Capabilities come from its agent templates (already filtered by what the platform
 * admin grants the space); the wiki has its own switch.
 */
export function usePersonalSpaceFeatures(skip = false): PersonalSpaceFeatures {
  const { bootstrap, isLoading } = useFrontendBootstrap();
  const { canManageConversationTraces } = useUserCapabilities();
  const teamId = bootstrap ? personalTeamId(bootstrap.current_user.id) : "";
  const templates = useGetTeamAgentTemplatesControlPlaneV1TeamsTeamIdAgentTemplatesGetQuery(
    { teamId },
    { skip: skip || !teamId },
  );
  const wiki = useWikiAvailabilityQuery({ teamId }, { skip: skip || !teamId });

  return useMemo(() => {
    const features = new Set(
      (templates.data ?? [])
        .filter((template) => template.status !== "unavailable")
        .flatMap((template) => (template.available_capabilities ?? []).map((cap) => cap.id)),
    );
    if (wiki.data?.enabled === true) features.add(CAP_TEAM_WIKI);
    else features.delete(CAP_TEAM_WIKI);
    const visibleTemplates = templates.data ?? NO_TEMPLATES;
    if (findToolPackTemplate(visibleTemplates)) features.add(CAPABILITY_PACKS_FEATURE);
    if (visibleTemplates.some((template) => capabilitySettingsEntries(template).length > 0)) {
      features.add(CAPABILITY_SETTINGS_FEATURE);
    }
    if (canManageConversationTraces) features.add(CONVERSATION_TRACES_FEATURE);
    // A failed answer counts as an answer: the tours needing it stay hidden, the rest show.
    const settled = (query: { isLoading: boolean; isUninitialized: boolean }) =>
      !query.isLoading && !query.isUninitialized;
    return {
      features,
      templates: visibleTemplates,
      loaded: !isLoading && (!teamId || (settled(templates) && settled(wiki))),
    };
  }, [canManageConversationTraces, isLoading, teamId, templates, wiki]);
}
