import { isSelectableWorkspace } from "@core/utils/resourceScope";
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

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup.tsx";
import { canUseWelcomeName, rememberWelcomeName, setHomeGreetingUsedTime } from "@rework/utils/welcomeContext";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { skipToken } from "@reduxjs/toolkit/query";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import {
  useQueryAnalyticsQuery,
  type AnalyticsQuery,
  type AnalyticsResult,
  type QueryAnalyticsApiArg,
} from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { chartRows, unavailableReason } from "../TeamUsagePage/personalUsage";
import { homePeriodRange } from "./homePeriod";
import {
  useOrganizationHomeQuery,
  useOrganizationHomeProjectsQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import SearchLauncher from "@rework/features/globalSearch/SearchLauncher";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import RecentAgents from "./RecentAgents/RecentAgents";
import ProjectProgress from "./ProjectProgress/ProjectProgress";
import ActivityCard from "./ActivityCard/ActivityCard";
import EcoCard from "./EcoCard/EcoCard";
import WhatsNewTile from "./WhatsNewTile/WhatsNewTile";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import Button from "@shared/atoms/Button/Button";
import AdvancedQuickAccess from "./AdvancedQuickAccess/AdvancedQuickAccess";
import ActivityKpis from "./ActivityKpis/ActivityKpis.tsx";
import ResponsibleAiSection from "./ResponsibleAiSection/ResponsibleAiSection.tsx";
import TopAgents from "./TopAgents/TopAgents.tsx";
import TopTeams from "./TopTeams/TopTeams.tsx";
import MarketplaceTopPrompts from "./MarketplaceTopPrompts/MarketplaceTopPrompts.tsx";
import TimeSeriesLineChart from "@shared/molecules/TimeSeriesLineChart/TimeSeriesLineChart";
import BarChart from "@shared/molecules/BarChart/BarChart";
import TokenUsageImpact from "@shared/molecules/TokenUsageImpact/TokenUsageImpact";
import styles from "./HomePage.module.scss";

/** Days a home-page statistic is scoped to, chosen by the header selector. */
export type HomePeriod = 7 | 30 | 90;
const PERIODS: HomePeriod[] = [7, 30, 90];

/** Home reuses its summary blocks; activity and marketplace discovery remain explicit destinations. */
export default function HomePage() {
  const { t } = useTranslation();
  const location = useLocation();
  const tab = location.pathname.split("/")[2] || "overview";
  const navigate = useNavigate();
  const context = useWorkingOrganization();
  const home = useOrganizationHomeQuery(
    context.loading || context.error || !context.organizationId
      ? skipToken
      : sessionQueryArgs({ organizationId: context.organizationId }),
    { refetchOnMountOrArgChange: true, refetchOnFocus: true },
  );
  const showcase = home.isError ? undefined : home.currentData;
  const availableWorkspace = (spaceId: string) =>
    !context.memberships.isError &&
    context.memberships.currentData?.some((space) => space.id === spaceId && isSelectableWorkspace(space));
  const recentAgents = showcase?.recent_agents?.filter((agent) => availableWorkspace(agent.space_id));
  const featured = showcase?.featured.filter((item) => availableWorkspace(item.agent.space_id)) ?? [];
  const askAgent =
    showcase?.ask_agent && availableWorkspace(showcase.ask_agent.space_id) ? showcase.ask_agent : undefined;
  const advanced = showcase?.layout === "advanced";
  const projects = useOrganizationHomeProjectsQuery(
    tab !== "overview" || !showcase || advanced || !context.organizationId
      ? skipToken
      : sessionQueryArgs({ organizationId: context.organizationId }),
    { refetchOnMountOrArgChange: true, refetchOnFocus: true },
  );
  const { siteDisplayName } = useFrontendProperties();
  const firstName = canUseWelcomeName("home") ? KeyCloakService.GetUserGivenName()?.trim() : undefined;
  const greeting = t(firstName ? "rework.home.advanced.welcomeNamed" : "rework.home.advanced.welcome", {
    name: firstName,
    siteDisplayName,
  });
  const [periodIndex, setPeriodIndex] = useState(1);
  const period = PERIODS[periodIndex];
  const showTrends = showcase?.show_trends ?? true;
  const showResponsibleAi = showcase?.show_responsible_ai ?? true;
  const showDiscovery = showcase?.layout === "advanced";
  useEffect(() => {
    setHomeGreetingUsedTime(false);
    if ((tab === "discovery" || (tab === "overview" && advanced)) && firstName) rememberWelcomeName("home");
  }, [tab, firstName, advanced]);
  if (showcase && ((tab === "discovery" && !showDiscovery) || (tab === "trending" && !showTrends))) {
    return <Navigate to="/marketplace" replace />;
  }
  return (
    <div key={tab} className={styles.scroller} data-shell-inset="none" data-shell-scroll="none">
      <div className={styles.page}>
        <PageHeader
          title={t(
            tab === "overview"
              ? "rework.home.title"
              : tab === "discovery"
                ? "rework.home.spaces.discover"
                : `rework.home.tabs.${tab}`,
          )}
          actions={
            tab === "activity" ? (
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
            ) : (
              <SearchLauncher />
            )
          }
        />
        {(tab === "overview" || tab === "discovery") &&
          (home.isError ? (
            <ServiceNotice
              title={t("rework.manager.unavailable")}
              action={
                <Button size="small" color="primary" variant="text" onClick={() => void home.refetch()}>
                  {t("common.retry")}
                </Button>
              }
            />
          ) : !showcase ? (
            <Spinner size={20} />
          ) : (
            tab === "overview" &&
            !advanced && (
              <div className={styles.overview}>
                <div className={styles.main}>
                  <RecentAgents agents={recentAgents} />
                  <ProjectProgress
                    projects={projects.currentData}
                    isLoading={projects.isLoading}
                    isError={projects.isError}
                  />
                </div>
                <aside className={styles.side} aria-label={t("rework.home.sideAria")}>
                  <WhatsNewTile />
                  <ActivityCard onShowActivity={() => navigate("/home/activity")} />
                  {showResponsibleAi && <EcoCard key={context.organizationId} />}
                </aside>
              </div>
            )
          ))}
        {showcase && (tab === "discovery" || (tab === "overview" && advanced)) && (
          <AdvancedQuickAccess
            key={context.organizationId}
            greeting={greeting}
            featured={featured}
            agents={recentAgents}
            askAgent={askAgent}
            period={period}
            showResponsibleAi={showResponsibleAi}
            onShowActivity={() => navigate("/home/activity")}
            onShowTrends={showTrends ? () => navigate("/marketplace/trending") : undefined}
          />
        )}
        {tab === "activity" && <ActivityTab period={period} showResponsibleAi={showResponsibleAi} />}
        {tab === "trending" && <MarketplaceTopPrompts />}
      </div>
    </div>
  );
}

/** One mounted activity tab shares current/previous reads and server-ranked lists. */
export function ActivityTab({ period, showResponsibleAi = true }: { period: HomePeriod; showResponsibleAi?: boolean }) {
  const { t } = useTranslation();
  const context = useWorkingOrganization();
  const organizationId = context.loading || context.error ? undefined : context.organizationId;
  const identity = KeyCloakService.GetSessionIdentity();
  const memberships = context.memberships.currentData?.filter((s) => s.organization_id === organizationId) ?? [];
  // Membership changes invalidate server-ranked spaces too; no stale team list survives a withdrawal.
  const membershipKey = JSON.stringify(memberships.map((s) => [s.id, s.roles]));
  const range = useMemo(() => homePeriodRange(period), [period]);
  const args = useMemo<{
    activity: QueryAnalyticsApiArg | typeof skipToken;
    usage: QueryAnalyticsApiArg | typeof skipToken;
  }>(() => {
    if (!organizationId) return { activity: skipToken, usage: skipToken };
    const previous = {
      since: new Date(2 * Date.parse(range.since) - Date.parse(range.until)).toISOString(),
      until: range.since,
    };
    const scope = { kind: "self" as const, organization_id: organizationId };
    const currentTime = { ...range, timezone: "UTC" as const };
    const previousTime = { ...previous, timezone: "UTC" as const };
    const request = (queries: AnalyticsQuery[]) =>
      sessionQueryArgs<QueryAnalyticsApiArg & { membershipKey: string }>({
        analyticsRequest: { queries },
        membershipKey,
      });
    return {
      usage: request([
        { name: "current", scope, time: currentTime, measures: ["usage.total_tokens"] },
        { name: "previous", scope, time: previousTime, measures: ["usage.total_tokens"] },
        {
          name: "series",
          scope,
          time: { ...currentTime, bucket: "day" },
          measures: ["usage.total_tokens"],
          group_by: ["time"],
        },
        { name: "agents", scope, time: currentTime, measures: ["usage.total_tokens"], group_by: ["agent"], limit: 5 },
        {
          name: "impact",
          scope,
          time: currentTime,
          measures: ["usage.co2e_grams", "usage.energy_kwh", "usage.cost_eur"],
        },
      ]),
      activity: request([
        { name: "conversations_current", scope, time: currentTime, measures: ["activity.retained_conversations"] },
        { name: "conversations_previous", scope, time: previousTime, measures: ["activity.retained_conversations"] },
        { name: "current", scope, time: currentTime, measures: ["activity.completed_turns", "activity.agents_used"] },
        { name: "previous", scope, time: previousTime, measures: ["activity.completed_turns", "activity.agents_used"] },
        {
          name: "teams",
          scope,
          time: currentTime,
          measures: ["activity.completed_turns"],
          group_by: ["space"],
          limit: 5,
        },
        {
          name: "agents",
          scope,
          time: currentTime,
          measures: ["activity.completed_turns"],
          group_by: ["agent"],
          limit: 5,
        },
      ]),
    };
  }, [organizationId, identity, membershipKey, range]);
  const usage = useQueryAnalyticsQuery(args.usage, { refetchOnMountOrArgChange: 300 });
  const activity = useQueryAnalyticsQuery(args.activity, { refetchOnMountOrArgChange: 300 });
  const status = (query: typeof activity) => {
    if (context.loading) return "loading";
    if (context.error) return "error";
    if (!organizationId) return "organizationRequired";
    if (query.isError)
      return query.error && "status" in query.error && query.error.status === 503 ? "unavailable" : "error";
    if (!query.currentData) return query.isFetching || query.isUninitialized ? "loading" : "unavailable";
    return undefined;
  };
  const usageStatus =
    status(usage) ??
    (!usage.currentData?.results.current || !usage.currentData.results.previous ? "unavailable" : undefined);
  const usageData = usageStatus ? undefined : usage.currentData?.results;
  const queryStatus = status(activity);
  const results = queryStatus ? undefined : activity.currentData?.results;
  const resultStatus = (result: AnalyticsResult | undefined) =>
    !result || unavailableReason(result) ? "unavailable" : undefined;
  const turnStatus = queryStatus ?? resultStatus(results?.current) ?? resultStatus(results?.previous);
  const turnData = turnStatus ? undefined : results;
  const sessionStatus =
    queryStatus ?? resultStatus(results?.conversations_current) ?? resultStatus(results?.conversations_previous);
  const sessionData =
    sessionStatus || !results
      ? undefined
      : {
          current: results.conversations_current,
          previous: results.conversations_previous,
        };
  const teamStatus = queryStatus ?? resultStatus(results?.teams);
  const agentStatus = queryStatus ?? resultStatus(results?.agents);
  return (
    <>
      <ActivityKpis
        period={period}
        usage={usageData}
        usageStatus={usageStatus}
        sessions={sessionData}
        turns={turnData}
        sessionStatus={sessionStatus}
        turnStatus={turnStatus}
      />
      {showResponsibleAi && <ResponsibleAiSection key={organizationId} period={period} />}
      <div className={styles.cols}>
        <TopTeams result={teamStatus ? undefined : results?.teams} memberships={memberships} status={teamStatus} />
        <TopAgents result={agentStatus ? undefined : results?.agents} memberships={memberships} status={agentStatus} />
      </div>
      <div className={styles.cols}>
        {(["series", "agents"] as const).map((key) => {
          const result = usageData?.[key];
          const data = chartRows(result);
          const title = t(`rework.teamUsage.${key === "series" ? "tokensOverTime" : "byAgent"}.title`);
          return (
            <section key={key} aria-label={title}>
              {usageStatus ? (
                <>
                  <h2>{title}</h2>
                  <p role="status">{t(`rework.home.activity.${usageStatus}`)}</p>
                </>
              ) : data.overflow ? (
                <>
                  <h2>{title}</h2>
                  <p role="status">{t("rework.personalAnalytics.chartOverflow")}</p>
                  <ul>
                    {data.rows.map((row) => (
                      <li key={row.id}>
                        {row.label}: {BigInt(row.exact).toLocaleString()}
                      </li>
                    ))}
                  </ul>
                </>
              ) : key === "series" ? (
                <TimeSeriesLineChart
                  isLoading={false}
                  isFetching={false}
                  isError={false}
                  title={title}
                  rows={data.rows.map((row) => ({ date: row.label, value: row.value! }))}
                  interval={result?.bucket}
                />
              ) : (
                <BarChart
                  isLoading={false}
                  isError={false}
                  title={title}
                  rows={data.rows.map((row) => ({ ...row, value: row.value! }))}
                />
              )}
            </section>
          );
        })}
      </div>
      <TokenUsageImpact
        estimates={usageData?.impact?.rows[0]?.estimates ?? {}}
        isLoading={usageStatus === "loading"}
        isError={usageStatus === "error"}
      />
      <p>{t("rework.home.activity.observed")}</p>
    </>
  );
}
