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

import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState.tsx";
import { useTranslation } from "react-i18next";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import { IconType } from "@shared/utils/Type.ts";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

interface TeamAgentEmptyStateProps {
  canManageAgents: boolean;
  templatesUnavailable: boolean;
  disabledReason?: string;
  onCreateAgent: () => void;
  /** In a project: the other way to fill the page, adding agents of its team. */
  onAddTeamAgent?: () => void;
}

export default function TeamAgentEmptyState({
  canManageAgents,
  templatesUnavailable,
  disabledReason,
  onCreateAgent,
  onAddTeamAgent,
}: TeamAgentEmptyStateProps) {
  const { agentIconName, agentsNicknameSingular } = useFrontendProperties();
  const { t } = useTranslation();

  return (
    <PageEmptyState
      icon={agentIconName as IconType}
      message={
        onAddTeamAgent
          ? t("rework.teams.agents.noAgentProject")
          : t("rework.teams.agents.noAgent", { agentsNicknameSingular })
      }
      action={
        canManageAgents
          ? {
              label: t("rework.teams.agents.firstCreate", { agentsNicknameSingular }),
              onClick: onCreateAgent,
              disabled: templatesUnavailable,
              disabledReason,
              tourAnchor: TOUR_ANCHORS.agentCreate,
            }
          : undefined
      }
      secondaryAction={
        canManageAgents && onAddTeamAgent
          ? { label: t("rework.teams.agents.addTeamAgent"), onClick: onAddTeamAgent }
          : undefined
      }
    />
  );
}
