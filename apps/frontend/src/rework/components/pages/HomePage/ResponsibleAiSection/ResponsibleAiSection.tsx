// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { useDeleteConversations } from "@core/hooks/useDeleteConversation";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import { sessionQueryArgs } from "../../../../../slices/controlPlane/controlPlaneApi";
import { useInactiveSessionsQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useQueryAnalyticsQuery,
  type QueryAnalyticsApiArg,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import TokenUsageImpact from "@shared/molecules/TokenUsageImpact/TokenUsageImpact";
import CleanupDialog, { type CleanupGroup } from "../CleanupDialog/CleanupDialog";
import type { HomePeriod } from "../HomePage";
import { homePeriodRange } from "../homePeriod";
import styles from "./ResponsibleAiSection.module.scss";

/** Organization-scoped stale conversations use ordinary deletion, one bounded page at a time. */
export default function ResponsibleAiSection({ period }: { period: HomePeriod }) {
  const { t } = useTranslation();
  const context = useWorkingOrganization();
  const organizationId = context.loading || context.error ? undefined : context.organizationId;
  const identity = KeyCloakService.GetSessionIdentity();
  const scope = JSON.stringify([organizationId, identity]);
  const visit = useRef(scope);
  visit.current = scope;
  const [cursor, setCursor] = useState<{ updated_at: string; session_id: string }>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ deleted: number; failed: number }>();
  const inactive = useInactiveSessionsQuery(
    organizationId
      ? sessionQueryArgs({
          organizationId,
          limit: 100,
          beforeUpdatedAt: cursor?.updated_at,
          beforeSessionId: cursor?.session_id,
        })
      : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  const deleteConfirmed = useDeleteConversations();
  const range = useMemo(() => homePeriodRange(period), [period]);
  const usage = useQueryAnalyticsQuery(
    organizationId
      ? sessionQueryArgs<QueryAnalyticsApiArg>({
          analyticsRequest: {
            queries: [
              {
                name: "impact",
                scope: { kind: "self", organization_id: organizationId },
                time: { ...range, timezone: "UTC" },
                measures: ["usage.co2e_grams", "usage.energy_kwh"],
              },
            ],
          },
        })
      : skipToken,
    { refetchOnMountOrArgChange: 300 },
  );
  const items = !organizationId || inactive.isError ? [] : (inactive.currentData?.items ?? []);
  const groups = useMemo(() => {
    const bySpace = new Map<string, CleanupGroup>();
    for (const item of items) {
      const space = context.memberships.currentData?.find((s) => s.id === item.space_id);
      const group = bySpace.get(item.space_id) ?? {
        key: item.space_id,
        label: space?.kind === "personal" ? t("rework.home.topTeams.personalSpace") : (space?.name ?? item.space_id),
        items: [],
      };
      group.items.push({
        id: item.session_id,
        title: item.title || t("rework.home.responsible.untitled"),
        meta: item.agent_display_name ?? undefined,
      });
      bySpace.set(item.space_id, group);
    }
    return [...bySpace.values()];
  }, [items, context.memberships.currentData, t]);
  const confirm = async (ids: string[]) => {
    if (busy) return;
    setBusy(true);
    const result = await deleteConfirmed(
      items
        .filter((item) => ids.includes(item.session_id))
        .map((item) => ({
          spaceId: item.space_id,
          sessionId: item.session_id,
          agentInstanceId: item.agent_instance_id,
        })),
      () => visit.current === scope,
    );
    if (visit.current !== scope) return;
    setOutcome({ deleted: result.deleted.length, failed: result.failed.length });
    setBusy(false);
    setOpen(false);
    void inactive.refetch();
  };
  const state =
    context.error || inactive.isError
      ? "error"
      : !organizationId && !context.loading
        ? "organizationRequired"
        : inactive.isFetching || context.loading
          ? "loading"
          : undefined;
  return (
    <section className={styles.section} aria-label={t("rework.home.responsible.title")}>
      <div className={styles.head}>
        <Icon category="outlined" type="auto_awesome" />
        <h2 className={styles.title}>{t("rework.home.responsible.title")}</h2>
      </div>
      <div className={styles.card}>
        <p>{t("rework.home.responsible.cleanupConversations.subtitle")}</p>
        {state ? (
          <p role="status">{t(`rework.home.activity.${state}`)}</p>
        ) : (
          <p>{t("rework.home.responsible.inactiveCount", { count: items.length })}</p>
        )}
        <Button
          color="primary"
          variant="tonal"
          size="small"
          disabled={!!state || !items.length || busy}
          onClick={() => setOpen(true)}
        >
          {t("rework.home.responsible.cleanupTool.aria")}
        </Button>
        {inactive.currentData?.next_cursor && (
          <Button
            color="secondary"
            variant="text"
            size="small"
            disabled={busy || inactive.isFetching}
            onClick={() => setCursor(inactive.currentData?.next_cursor ?? undefined)}
          >
            {t("rework.home.responsible.nextPage")}
          </Button>
        )}
        {cursor && (
          <Button
            color="secondary"
            variant="text"
            size="small"
            disabled={busy || inactive.isFetching}
            onClick={() => setCursor(undefined)}
          >
            {t("rework.home.responsible.firstPage")}
          </Button>
        )}
        {outcome && <p role="status">{t("rework.home.responsible.cleanupResult", outcome)}</p>}
      </div>
      <TokenUsageImpact
        estimates={
          !organizationId || usage.isError ? {} : (usage.currentData?.results.impact?.rows[0]?.estimates ?? {})
        }
        isLoading={usage.isFetching}
        isError={usage.isError}
      />
      <CleanupDialog
        open={open}
        title={t("rework.home.responsible.cleanupConversations.title")}
        subtitle={t("rework.home.responsible.cleanupConversations.subtitle")}
        groups={groups}
        emptyLabel={t("rework.home.responsible.cleanupConversations.empty")}
        busy={busy}
        onConfirm={confirm}
        onClose={() => !busy && setOpen(false)}
      />
    </section>
  );
}
