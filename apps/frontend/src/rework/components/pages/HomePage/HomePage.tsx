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

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import Button from "@shared/atoms/Button/Button.tsx";
import {
  canUseWelcomeName,
  localWelcomeTime,
  rememberWelcomeName,
  setHomeGreetingUsedTime,
} from "@rework/utils/welcomeContext";
import { KeyCloakService } from "../../../../security/KeycloakService";
import HomeSearch from "./HomeSearch/HomeSearch.tsx";
import ActivityKpis from "./ActivityKpis/ActivityKpis.tsx";
import RecentAgents from "./RecentAgents/RecentAgents.tsx";
import ResponsibleAiSection from "./ResponsibleAiSection/ResponsibleAiSection.tsx";
import TopAgents from "./TopAgents/TopAgents.tsx";
import TopTeams from "./TopTeams/TopTeams.tsx";
import MarketplaceTopPrompts from "./MarketplaceTopPrompts/MarketplaceTopPrompts.tsx";
import AdvancedQuickAccess from "./AdvancedQuickAccess/AdvancedQuickAccess.tsx";
import HomeActivity from "./HomeActivity/HomeActivity.tsx";
import { useMyHomeQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useFrontendBootstrap } from "../../../../hooks/useFrontendBootstrap";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import styles from "./HomePage.module.scss";

/** Days a home-page statistic is scoped to, chosen by the header selector. */
export type HomePeriod = 7 | 30 | 90;
const PERIODS: HomePeriod[] = [7, 30, 90];
type HomeTab = "quickAccess" | "activity" | "trending";

function homeSalutation({ weekday, moment }: ReturnType<typeof localWelcomeTime>) {
  const draw = Math.random();
  if (draw < 2 / 3) return "weekday";
  if (draw >= 5 / 6 && moment !== "lunch" && moment !== "night") return moment;
  if (weekday === 1 && moment === "morning") return "weekStart";
  if (weekday === 5 && moment === "afternoon") return "weekEnd";
  if (weekday === 0 || weekday === 6) return "weekend";
  return "welcome";
}

/**
 * Landing page behind the mainNavBar Home entry (`/home`, #2298). First pass of
 * the user dashboard: a "responsible AI" nudge panel and the top community
 * prompts. A period selector in the header scopes every statistic on screen.
 */
export default function HomePage() {
  const { t } = useTranslation();
  const { siteDisplayName } = useFrontendProperties();
  // The bootstrap username can be an opaque identifier.
  const firstName = canUseWelcomeName("home") ? KeyCloakService.GetUserGivenName()?.trim() : undefined;
  const [{ date, timeZone, moment, salutationKey }] = useState(() => {
    const time = localWelcomeTime();
    return { ...time, salutationKey: homeSalutation(time) };
  });
  const salutation = t(`rework.home.salutations.${salutationKey}`, { date, formatParams: { date: { timeZone } } });
  const greetingKey = firstName ? "rework.home.greetingNamed" : "rework.home.greeting";
  const greeting = t(greetingKey, { name: firstName, salutation });
  const advancedGreetingKey = firstName ? "rework.home.advanced.welcomeNamed" : "rework.home.advanced.welcome";
  const advancedGreeting = t(advancedGreetingKey, { name: firstName, siteDisplayName });
  const advancedGreetingUsesName =
    Boolean(firstName) && advancedGreeting !== t(advancedGreetingKey, { name: "", siteDisplayName });
  // Themes can omit either variable from the visible heading.
  const greetingUsesTime = salutationKey === moment && greeting !== t(greetingKey, { name: firstName, salutation: "" });
  const greetingUsesName = Boolean(firstName) && greeting !== t(greetingKey, { name: "", salutation });

  // Default to 30 days (index 1 in PERIODS) — a fuller picture than 7 on landing.
  const [periodIndex, setPeriodIndex] = useState(1);
  const period = PERIODS[periodIndex];

  // Tabs keep the landing view light. Quick access contains search and recent
  // agents; period-scoped stats use the remaining tabs.
  const [selectedTab, setSelectedTab] = useState<HomeTab>("quickAccess");
  // Activity metrics need KPI presets; cleanup stays available in Quick access.
  const { bootstrap, isLoading: bootstrapLoading } = useFrontendBootstrap();
  const kpiAvailable = bootstrap?.kpi_analytics_available === true;
  // Platform-wide mode set on the admin "Interface" page; any failure keeps the classic home.
  // Refetched on each visit: agents may have changed since (no reload in a single-page app).
  const { data: home, isLoading: homeLoading } = useMyHomeQuery(undefined, { refetchOnMountOrArgChange: true });
  const advanced = home?.layout === "advanced";
  const showTrends = home?.show_trends === true;
  const showResponsibleAi = home?.show_responsible_ai === true;
  const tabs: HomeTab[] = kpiAvailable
    ? ["quickAccess", "activity", ...(showTrends ? ["trending" as const] : [])]
    : ["quickAccess", ...(showTrends ? ["trending" as const] : [])];
  const tab = tabs.includes(selectedTab) ? selectedTab : "quickAccess";
  const showPeriod = tab === "activity";

  const periodControl = (
    <ButtonGroup
      size="small"
      color="secondary"
      variant="radio"
      aria-label={t("rework.home.period.label")}
      selectedIndex={periodIndex}
      onSelectedIndexChange={setPeriodIndex}
      items={PERIODS.map((days) => ({
        label: t("rework.home.period.days", { count: days }),
        title: t(`rework.home.period.d${days}`),
      }))}
    />
  );

  useEffect(() => {
    if (tab !== "quickAccess" || homeLoading) return;
    setHomeGreetingUsedTime(!advanced && greetingUsesTime);
    if (advanced ? advancedGreetingUsesName : greetingUsesName) rememberWelcomeName("home");
  }, [advanced, advancedGreetingUsesName, greetingUsesName, greetingUsesTime, homeLoading, tab]);

  return (
    // Fills the shell card (no shell inset), so the scrollbar sits at the card's right edge.
    <div className={styles.scroller} data-shell-inset="none">
      <div className={styles.page} data-layout={advanced ? "advanced" : "classic"}>
        {!advanced && (
          <header className={styles.header}>
            <ButtonGroup
              size="2xs"
              color="secondary"
              variant="radio"
              aria-label={t("rework.home.tabs.aria")}
              selectedIndex={tabs.indexOf(tab)}
              onSelectedIndexChange={(index) => setSelectedTab(tabs[index] ?? "quickAccess")}
              items={tabs.map((key) => ({ label: t(`rework.home.tabs.${key}`) }))}
            />
            {showPeriod && <div className={styles.periodSlot}>{periodControl}</div>}
          </header>
        )}

        {/* Advanced home: secondary views open in place, with a back button on its own line. */}
        {advanced && tab !== "quickAccess" && (
          <div className={styles.backRow}>
            <Button
              type="button"
              size="small"
              color="on-surface-retreat"
              variant="text"
              icon={{ category: "outlined", type: "arrow_back" }}
              className={styles.backButton}
              onClick={() => setSelectedTab("quickAccess")}
            >
              {t("rework.mainNav.home")}
            </Button>
          </div>
        )}

        {/* Only the active tab mounts, so a tab's queries fire when it's opened. */}
        {/* Empty while the mode loads, so the classic home never flashes before the advanced one. */}
        {tab === "quickAccess" && homeLoading && <div className={styles.quickAccessTab} aria-busy="true" />}

        {tab === "quickAccess" && advanced && (
          <AdvancedQuickAccess
            featured={home?.featured ?? []}
            askAgent={home?.ask_agent}
            askMaxChars={home?.ask_max_chat_input_chars}
            greeting={advancedGreeting}
            onShowActivity={kpiAvailable ? () => setSelectedTab("activity") : undefined}
            period={period}
            onShowTrends={showTrends ? () => setSelectedTab("trending") : undefined}
            showResponsibleAi={showResponsibleAi}
          />
        )}

        {tab === "quickAccess" && !homeLoading && !advanced && (
          <div className={styles.quickAccessTab}>
            <div className={styles.headerText}>
              <h1 className={styles.title}>{greeting}</h1>
              <p className={styles.subtitle}>{t("rework.home.subtitle")}</p>
            </div>
            <HomeSearch />
            <RecentAgents />
          </div>
        )}

        {tab === "quickAccess" &&
          !advanced &&
          showResponsibleAi &&
          !bootstrapLoading &&
          !kpiAvailable &&
          !homeLoading && <ResponsibleAiSection period={period} kpiAvailable={false} />}

        {tab === "activity" && advanced && <HomeActivity period={period} periodControl={periodControl} />}

        {tab === "activity" && !advanced && (
          <>
            <ActivityKpis period={period} />
            {showResponsibleAi && <ResponsibleAiSection period={period} />}
            <div className={styles.cols}>
              <TopTeams period={period} />
              <TopAgents period={period} />
            </div>
          </>
        )}

        {tab === "trending" && <MarketplaceTopPrompts />}
      </div>
    </div>
  );
}
