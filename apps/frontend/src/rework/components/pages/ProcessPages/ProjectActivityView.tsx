// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The overview's Activité tab: what the project holds and who works in it. Each
// block reads an existing route and disappears when its data cannot be read.
// Every member sees the agents' turns; tokens stay with the roles that read the
// project's analytics.

import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import Button from "@shared/atoms/Button/Button";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar";
import KpiStatCard from "@shared/molecules/KpiStatCard/LocalizedKpiStatCard";
import TimeSeriesLineChart from "@shared/molecules/TimeSeriesLineChart/TimeSeriesLineChart";
import { teamRoleLabel } from "@shared/utils/teamRoleLabel";
import { canReadSpaceUsage } from "@core/utils/spaceUsage";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { relativeTime } from "@rework/features/tasks/taskLabels";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import { useProjectAgentTurnsQuery, useQueryAnalyticsQuery } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useListAgentInstancesQuery,
  useListInheritedAgentInstancesQuery,
  useRecentSpaceMembersQuery,
  useSpaceMembersQuery,
  useSummaryQuery,
  useWikiAvailabilityQuery,
  useWikiPagesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { chartRows } from "../TeamUsagePage/personalUsage";
import { toMember } from "./processApi";
import { mostActiveAgents, periodRange, projectActivityQueries, wikiActivity } from "./projectActivity";
import styles from "./ProjectActivityView.module.css";

const LISTED = 5;

export function ProjectActivityView({ spaceId, days }: { spaceId: string; days: number }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { agentsNicknamePlural } = useFrontendProperties();
  const working = useWorkingOrganization();
  const organizationId = working.loading || working.error ? undefined : working.organizationId;
  const space = working.memberships.currentData?.find((item) => item.id === spaceId);
  const canReadUsage = canReadSpaceUsage(space, organizationId);

  const ownAgents = useListAgentInstancesQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const teamAgents = useListInheritedAgentInstancesQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const storage = useSummaryQuery({ id: spaceId }, { refetchOnMountOrArgChange: true });
  // The latest members come from the server, ordered by join time; the first
  // page of the full list only gives the count on "Voir tous".
  const recent = useRecentSpaceMembersQuery({ id: spaceId, limit: LISTED }, { refetchOnMountOrArgChange: true });
  const members = useSpaceMembersQuery({ id: spaceId }, { refetchOnMountOrArgChange: true });
  const wikiAvailability = useWikiAvailabilityQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const wikiEnabled = !wikiAvailability.isError && wikiAvailability.currentData?.enabled === true;
  const wikiPages = useWikiPagesQuery({ spaceId }, { skip: !wikiEnabled, refetchOnMountOrArgChange: true });

  // The window is fixed when the period is picked, so a re-render never moves it.
  const range = useMemo(() => periodRange(days), [days]);
  const analyticsArgs = useMemo(
    () =>
      canReadUsage
        ? sessionQueryArgs({ analyticsRequest: { queries: projectActivityQueries(range, spaceId) } })
        : skipToken,
    [canReadUsage, range, spaceId],
  );
  const analytics = useQueryAnalyticsQuery(analyticsArgs, { refetchOnMountOrArgChange: true });
  const agentTurns = useProjectAgentTurnsQuery(
    { id: spaceId, since: range.since, until: range.until },
    { refetchOnMountOrArgChange: true },
  );
  const turns = agentTurns.isError ? undefined : agentTurns.currentData;
  const results = analytics.isError ? undefined : analytics.currentData?.results;

  const agentLists = [ownAgents, teamAgents];
  const agentsLoading = agentLists.some((list) => list.isLoading);
  const agentsFailed = agentLists.some((list) => list.isError);
  const agentNames = useMemo(
    () =>
      new Map(
        [...(ownAgents.currentData?.items ?? []), ...(teamAgents.currentData?.items ?? [])].map((agent) => [
          agent.agent_instance_id,
          agent.display_name,
        ]),
      ),
    [ownAgents.currentData, teamAgents.currentData],
  );
  const agentCount = (ownAgents.currentData?.items.length ?? 0) + (teamAgents.currentData?.items.length ?? 0);
  const wiki = useMemo(() => wikiActivity(wikiPages.currentData?.pages ?? [], LISTED), [wikiPages.currentData]);
  const activeAgents = useMemo(
    () => mostActiveAgents(turns, results, agentNames, LISTED),
    [turns, results, agentNames],
  );
  const latestMembers = recent.currentData?.items ?? [];
  const memberCount = members.currentData?.items.length ?? 0;
  const tokenTotal = results?.total?.rows[0]?.values["usage.total_tokens"];
  const series = chartRows(results?.series);
  const compact = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
  const ago = (iso: string) => relativeTime(Date.parse(iso), t);

  return (
    <div className={styles.activity}>
      <div className={styles.kpis}>
        {!agentsFailed && (
          <KpiStatCard
            label={agentsNicknamePlural}
            value={agentsLoading ? undefined : agentCount}
            caption={t("rework.processes.project.activity.agentsCaption")}
            isLoading={agentsLoading}
            isError={false}
          />
        )}
        {!storage.isError && (
          <KpiStatCard
            label={t("rework.processes.project.activity.documents")}
            value={storage.currentData?.documents}
            caption={t("rework.processes.project.activity.documentsCaption")}
            isLoading={storage.isLoading}
            isError={false}
          />
        )}
        {wikiEnabled && !wikiPages.isError && (
          <KpiStatCard
            label={t("rework.processes.project.activity.wikiPages")}
            value={wikiPages.currentData ? wiki.count : undefined}
            caption={
              wiki.lastActivity
                ? t("rework.processes.project.activity.lastActivity", { time: ago(wiki.lastActivity) })
                : undefined
            }
            isLoading={wikiPages.isLoading}
            isError={false}
          />
        )}
        {canReadUsage && !analytics.isError && (
          <KpiStatCard
            label={t("rework.processes.project.activity.tokens")}
            value={tokenTotal === undefined ? undefined : BigInt(tokenTotal)}
            caption={t("rework.processes.project.activity.periodCaption", { count: days })}
            unavailable={!!results && tokenTotal === undefined}
            isLoading={analytics.isLoading || analytics.isFetching}
            isError={false}
          />
        )}
      </div>

      <div className={styles.panels}>
        {!recent.isError && latestMembers.length > 0 && (
          <section className={styles.panel} aria-labelledby="project-activity-members">
            <div className={styles.panelHead}>
              <h2 id="project-activity-members" className={styles.panelTitle}>
                {t("rework.processes.project.activity.recentMembers")}
              </h2>
              <Button
                color="primary"
                variant="text"
                size="small"
                onClick={() => navigate(`/team/${spaceId}/settings/members`)}
              >
                {members.currentData && !members.currentData.next_cursor
                  ? t("rework.processes.project.activity.seeAll", { count: memberCount })
                  : t("rework.processes.project.activity.seeAllMore")}
              </Button>
            </div>
            <ul className={styles.rows}>
              {latestMembers.map((member) => {
                const { name } = toMember(member);
                return (
                  <li key={member.user.id} className={styles.row}>
                    <UserAvatar name={name} size="small" subject={{ spaceId, userId: member.user.id }} />
                    <span className={styles.rowText}>
                      <span className={styles.rowName}>{name}</span>
                      <span className={styles.rowMeta}>
                        {teamRoleLabel(
                          member.roles.filter((role) => role !== "organization_admin"),
                          t,
                        )}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {wikiEnabled && !wikiPages.isError && wikiPages.currentData && (
          <section className={styles.panel} aria-labelledby="project-activity-wiki">
            <div className={styles.panelHead}>
              <h2 id="project-activity-wiki" className={styles.panelTitle}>
                {t("rework.processes.project.activity.recentWiki")}
              </h2>
            </div>
            {wiki.recent.length === 0 ? (
              <span className={styles.empty}>{t("rework.processes.project.activity.noWikiPage")}</span>
            ) : (
              <ul className={styles.rows}>
                {wiki.recent.map((page) => (
                  <li key={page.page_id}>
                    <Link to={`/team/${spaceId}/wiki/${page.slug}`} className={`${styles.row} ${styles.link}`}>
                      <span className={styles.rowText}>
                        <span className={styles.rowName}>{page.title}</span>
                        <span className={styles.rowMeta}>
                          {page.updated_by_name
                            ? t("rework.processes.project.activity.modifiedBy", {
                                name: page.updated_by_name,
                                time: ago(page.updated_at!),
                              })
                            : t("rework.processes.project.activity.modified", { time: ago(page.updated_at!) })}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {turns && (
          <section className={styles.panel} aria-labelledby="project-activity-agents">
            <div className={styles.panelHead}>
              <h2 id="project-activity-agents" className={styles.panelTitle}>
                {t("rework.processes.project.activity.activeAgents")}
              </h2>
            </div>
            {activeAgents.length === 0 ? (
              <span className={styles.empty}>{t("rework.processes.project.activity.noActiveAgent")}</span>
            ) : (
              <ul className={styles.rows}>
                {activeAgents.map((agent) => (
                  <li key={agent.id} className={styles.row}>
                    <span className={styles.rowText}>
                      <span className={styles.rowName}>{agent.name}</span>
                    </span>
                    <span className={styles.figures}>
                      {agent.turns !== undefined && (
                        <span>
                          {t("rework.processes.project.activity.turns", {
                            count: Number(agent.turns),
                            value: agent.turns.toLocaleString(i18n.language),
                          })}
                        </span>
                      )}
                      {agent.tokens !== undefined && (
                        <span className={styles.rowMeta}>
                          {t("rework.processes.project.activity.tokensValue", {
                            value: compact.format(agent.tokens),
                          })}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {canReadUsage && !analytics.isError && !series.overflow && (
        <TimeSeriesLineChart
          title={t("rework.processes.project.activity.tokensChart")}
          rows={series.rows.map((row) => ({ date: row.label, value: row.value! }))}
          interval={results?.series?.bucket ?? undefined}
          valueLabel={t("rework.teamUsage.tokensOverTime.valueLabel")}
          isLoading={analytics.isLoading}
          isFetching={analytics.isFetching}
          isError={false}
        />
      )}
    </div>
  );
}
