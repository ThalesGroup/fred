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

import { useContext } from "react";
import { useTranslation } from "react-i18next";

import { ApplicationContext } from "../../../../../app/ApplicationContextProvider.tsx";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import type { FeaturedHomeAgent, HomeAgent } from "../../../../../slices/controlPlane/controlPlaneOpenApi.ts";
import FeaturedCarousel from "../FeaturedCarousel/FeaturedCarousel.tsx";
import HomeAskBox from "../HomeAskBox/HomeAskBox.tsx";
import RecentAgents from "../RecentAgents/RecentAgents.tsx";
import Button from "@shared/atoms/Button/Button";
import ResponsibleAiSection from "../ResponsibleAiSection/ResponsibleAiSection";
import type { HomePeriod } from "../HomePage";
import styles from "./AdvancedQuickAccess.module.scss";

interface AdvancedQuickAccessProps {
  featured: FeaturedHomeAgent[];
  agents?: HomeAgent[];
  /** Agent chosen by the admin for the question field; none hides it. */
  askAgent?: HomeAgent | null;
  askMaxChars?: number | null;
  greeting: string;
  period: HomePeriod;
  showResponsibleAi: boolean;
  onShowActivity: () => void;
  onShowTrends?: () => void;
}

/** "Accès rapide" tab of the advanced home: greeting, featured banner, the user's agents. */
export default function AdvancedQuickAccess({
  featured,
  askAgent,
  askMaxChars,
  greeting,
  period,
  showResponsibleAi,
  onShowActivity,
  onShowTrends,
  agents,
}: AdvancedQuickAccessProps) {
  const { t } = useTranslation();
  const { darkMode } = useContext(ApplicationContext);
  const { logoName, logoNameDark, siteDisplayName } = useFrontendProperties();
  const context = useWorkingOrganization();
  const baseUrl = import.meta.env.BASE_URL?.endsWith("/")
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL ?? ""}/`;
  const teamName = (teamId: string) => context.memberships.currentData?.find((space) => space.id === teamId)?.name;

  return (
    <div className={styles.content}>
      <div className={styles.navigation}>
        {onShowTrends && (
          <Button
            color="on-surface-retreat"
            variant="text"
            size="small"
            icon={{ category: "outlined", type: "show_chart" }}
            onClick={onShowTrends}
          >
            {t("rework.home.tabs.trending")}
          </Button>
        )}
        <Button
          className={styles.activityButton}
          color="on-surface-retreat"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: "bar_chart" }}
          onClick={onShowActivity}
        >
          {t("rework.home.tabs.activity")}
        </Button>
      </div>
      <div className={styles.greeting}>
        <img
          className={styles.logo}
          src={`${baseUrl}images/${darkMode ? logoNameDark : logoName}.svg`}
          alt={siteDisplayName}
        />
        <div className={styles.greetingText}>
          <h1 className={styles.title}>{greeting}</h1>
        </div>
      </div>
      {askAgent && <HomeAskBox agent={askAgent} maxChars={askMaxChars ?? undefined} />}
      {featured.length > 0 && <FeaturedCarousel featured={featured} teamName={teamName} />}
      <RecentAgents agents={agents} variant="detailed" />
      {showResponsibleAi && <ResponsibleAiSection period={period} />}
    </div>
  );
}
