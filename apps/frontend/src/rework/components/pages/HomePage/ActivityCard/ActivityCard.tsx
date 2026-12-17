// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { sessionQueryArgs } from "../../../../../slices/controlPlane/controlPlaneApi";
import {
  useQueryAnalyticsQuery,
  type QueryAnalyticsApiArg,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { chartInteger, unavailableReason } from "../../TeamUsagePage/personalUsage";
import Sparkline from "../Sparkline/Sparkline";
import { homePeriodRange } from "../homePeriod";
import section from "../HomeSection.module.scss";
import styles from "./ActivityCard.module.scss";

const CONVERSATIONS = "activity.observed_conversations";
const TURNS = "activity.completed_turns";

/** The person's last 30 days at a glance; the full activity tab is one click away. */
export default function ActivityCard({ onShowActivity }: { onShowActivity: () => void }) {
  const { t, i18n } = useTranslation();
  const context = useWorkingOrganization();
  const organizationId = context.loading || context.error ? undefined : context.organizationId;
  const range = useMemo(() => homePeriodRange(30), []);
  const query = useQueryAnalyticsQuery(
    organizationId
      ? sessionQueryArgs<QueryAnalyticsApiArg>({
          analyticsRequest: {
            queries: [
              {
                name: "totals",
                scope: { kind: "self", organization_id: organizationId },
                time: { ...range, timezone: "UTC" },
                measures: [CONVERSATIONS, TURNS],
              },
              {
                name: "daily",
                scope: { kind: "self", organization_id: organizationId },
                time: { ...range, timezone: "UTC", bucket: "day" },
                measures: [TURNS],
                group_by: ["time"],
              },
            ],
          },
        })
      : skipToken,
    { refetchOnMountOrArgChange: 300 },
  );
  const totals = query.isError ? undefined : query.currentData?.results.totals;
  const daily = query.isError ? undefined : query.currentData?.results.daily;
  const usable = totals && !unavailableReason(totals);
  const count = (measure: string) => {
    const raw = usable ? totals.rows[0]?.values[measure] : undefined;
    return raw === undefined ? "—" : BigInt(raw).toLocaleString(i18n.language);
  };
  const series =
    daily && !unavailableReason(daily) ? daily.rows.map((row) => chartInteger(row.values[TURNS] ?? "") ?? 0) : [];
  const title = t("rework.home.activity.title");
  return (
    <section className={section.card} aria-label={title}>
      <div className={section.head}>
        <h2 className={section.title}>{title}</h2>
        <span className={styles.period}>{t("rework.home.period.d30")}</span>
      </div>
      {query.isError ? (
        <span role="alert" className={section.status}>
          {t("rework.home.activity.error")}
        </span>
      ) : !query.currentData ? (
        <span role="status" className={section.status}>
          {t("rework.home.activity.loading")}
        </span>
      ) : (
        <div className={styles.figures}>
          <span className={styles.figure}>
            <span className={styles.value}>{count(CONVERSATIONS)}</span>
            <span className={styles.label}>{t("rework.home.activityCard.conversations")}</span>
          </span>
          <span className={styles.figure}>
            <span className={styles.value}>{count(TURNS)}</span>
            <span className={styles.label}>{t("rework.home.activityCard.exchanges")}</span>
          </span>
        </div>
      )}
      {series.length > 1 && (
        <span className={styles.sparkline}>
          <Sparkline values={series} color="var(--primary)" width={240} height={72} fill />
        </span>
      )}
      <button type="button" className={section.link} onClick={onShowActivity}>
        {t("rework.home.activityCard.details")}
      </button>
    </section>
  );
}
