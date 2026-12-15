// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import TokenUsageImpact from "@shared/molecules/TokenUsageImpact/TokenUsageImpact.tsx";
import { useUserTokenUsageOverTimeQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import ActivityKpis from "../ActivityKpis/ActivityKpis.tsx";
import TopAgents from "../TopAgents/TopAgents.tsx";
import SectionMarker from "../SectionMarker/SectionMarker.tsx";
import type { HomePeriod } from "../HomePage.tsx";
import { homePeriodRange } from "../homePeriod.ts";
import styles from "./HomeActivity.module.scss";

interface HomeActivityProps {
  period: HomePeriod;
  periodControl: ReactNode;
}

export default function HomeActivity({ period, periodControl }: HomeActivityProps) {
  const { t, i18n } = useTranslation();
  const range = useMemo(() => homePeriodRange(period), [period]);
  const usage = useUserTokenUsageOverTimeQuery(range, { refetchOnMountOrArgChange: 300 });
  const rows = usage.currentData?.rows ?? [];
  const loading = usage.isLoading || (usage.isFetching && !usage.currentData);
  const format = new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 });
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const tokenTotal = loading ? "..." : usage.isError ? "-" : format.format(total);
  const max = Math.max(1, ...rows.map((row) => row.value));
  const slot = 760 / Math.max(1, rows.length);
  const barWidth = Math.min(28, slot * 0.6);
  // Daily buckets ("YYYY-MM-DD"): weekday initials over a week, day/month otherwise.
  const dayLabel = new Intl.DateTimeFormat(
    i18n.language,
    rows.length <= 7 ? { weekday: "narrow" } : { day: "numeric", month: "numeric" },
  );
  const label = (date: string) => {
    const [year, month, day] = date.split("-").map(Number);
    return year && month && day ? dayLabel.format(new Date(year, month - 1, day)) : date;
  };

  return (
    <div className={styles.activity}>
      <header className={styles.header}>
        <h1 className={styles.pageTitle}>{t("rework.home.activity.title")}</h1>
        {periodControl}
      </header>
      <ActivityKpis period={period} variant="advanced" tokenTotal={tokenTotal} />
      <section className={styles.section} aria-labelledby="home-usage-title">
        <div className={styles.sectionHeader}>
          <h2 id="home-usage-title" className={styles.sectionTitle}>
            <SectionMarker />
            {t("rework.home.activity.usageTitle")}
          </h2>
          <span className={styles.legend}>{t("rework.home.activity.usageLegend")}</span>
        </div>
        <div className={styles.card}>
          {loading ? (
            <p role="status">{t("common.loading")}</p>
          ) : usage.isError ? (
            <p role="alert">{t("common.loadingError")}</p>
          ) : !rows.length ? (
            <p>{t("common.noData")}</p>
          ) : (
            <svg
              className={styles.chart}
              viewBox="0 0 800 180"
              role="img"
              aria-label={t("rework.home.activity.usageTitle")}
            >
              {rows.map((row, index) => {
                const height = Math.max(1, (row.value / max) * 140);
                const x = 20 + index * slot + (slot - barWidth) / 2;
                return (
                  <g key={row.date}>
                    <rect
                      className={index === rows.length - 1 ? styles.currentBar : styles.bar}
                      x={x}
                      y={150 - height}
                      width={barWidth}
                      height={height}
                      rx={2}
                    >
                      <title>{`${row.date}: ${format.format(row.value)} ${t("rework.home.activity.tokens")}`}</title>
                    </rect>
                    {(rows.length <= 12 || index === 0 || index === rows.length - 1) && (
                      <text x={x + barWidth / 2} y={174} textAnchor="middle">
                        {label(row.date)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </section>
      <div className={styles.columns}>
        <TopAgents period={period} variant="advanced" />
        <section className={styles.section} aria-labelledby="home-consumption-title">
          <h2 id="home-consumption-title" className={styles.sectionTitle}>
            <SectionMarker />
            {t("rework.home.activity.consumptionTitle")}
          </h2>
          <div className={styles.card}>
            <div className={styles.total}>{tokenTotal}</div>
            <p className={styles.legend}>{t("rework.home.activity.tokens")}</p>
            <TokenUsageImpact rows={usage.isError ? undefined : usage.currentData?.rows} isLoading={loading} />
          </div>
        </section>
      </div>
    </div>
  );
}
