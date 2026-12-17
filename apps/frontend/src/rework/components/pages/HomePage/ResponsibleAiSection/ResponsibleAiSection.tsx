// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import { sessionQueryArgs } from "../../../../../slices/controlPlane/controlPlaneApi";
import {
  useQueryAnalyticsQuery,
  type InactiveSessionCursor,
  type QueryAnalyticsApiArg,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import TokenUsageImpact from "@shared/molecules/TokenUsageImpact/TokenUsageImpact";
import CleanupDialog from "../CleanupDialog/CleanupDialog";
import { useInactiveConversations } from "../useInactiveConversations";
import type { HomePeriod } from "../HomePage";
import { homePeriodRange } from "../homePeriod";
import styles from "./ResponsibleAiSection.module.scss";

/** The footprint estimate and the inactive-conversation cleanup, one bounded page at a time. */
export default function ResponsibleAiSection({ period }: { period: HomePeriod }) {
  const { t } = useTranslation();
  const [cursor, setCursor] = useState<InactiveSessionCursor>();
  const [open, setOpen] = useState(false);
  const { organizationId, inactive, items, groups, busy, outcome, remove, state } = useInactiveConversations(cursor);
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
  const confirm = async (ids: string[]) => {
    if (await remove(ids)) setOpen(false);
  };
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
