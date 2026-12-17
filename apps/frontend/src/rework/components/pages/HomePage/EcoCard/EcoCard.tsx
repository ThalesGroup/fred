// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import { sessionQueryArgs } from "../../../../../slices/controlPlane/controlPlaneApi";
import {
  useQueryAnalyticsQuery,
  type AnalyticsResult,
  type QueryAnalyticsApiArg,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { useConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import CleanupDialog from "../CleanupDialog/CleanupDialog";
import { homePeriodRange } from "../homePeriod";
import { useInactiveConversations } from "../useInactiveConversations";
import section from "../HomeSection.module.scss";
import styles from "./EcoCard.module.scss";

const CO2 = "usage.co2e_grams";
const ENERGY = "usage.energy_kwh";
const DAY_MS = 24 * 60 * 60 * 1000;

const estimate = (result: AnalyticsResult | undefined, measure: string) => {
  const value = result?.rows[0]?.estimates?.[measure];
  if (!value || value.coverage === "unavailable" || value.value == null) return undefined;
  const number = Number(value.value);
  return Number.isFinite(number) ? number : undefined;
};

/** The person's 30-day footprint and a quick way to delete inactive conversations. */
export default function EcoCard() {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const { showConfirmationDialog } = useConfirmationDialog();
  const { organizationId, inactive, items, groups, busy, outcome, remove, state } = useInactiveConversations();
  const range = useMemo(() => homePeriodRange(30), []);
  const impact = useQueryAnalyticsQuery(
    organizationId
      ? sessionQueryArgs<QueryAnalyticsApiArg>({
          analyticsRequest: {
            queries: [
              {
                name: "current",
                scope: { kind: "self", organization_id: organizationId },
                time: { ...range, timezone: "UTC" },
                measures: [CO2, ENERGY],
              },
              {
                name: "previous",
                scope: { kind: "self", organization_id: organizationId },
                time: {
                  since: new Date(Date.parse(range.since) - 30 * DAY_MS).toISOString(),
                  until: range.since,
                  timezone: "UTC",
                },
                measures: [CO2, ENERGY],
              },
            ],
          },
        })
      : skipToken,
    { refetchOnMountOrArgChange: 300 },
  );
  const results = impact.isError ? undefined : impact.currentData?.results;
  const grams = estimate(results?.current, CO2);
  const kwh = estimate(results?.current, ENERGY);
  const previousGrams = estimate(results?.previous, CO2);
  const format = (value: number, digits: number) =>
    value.toLocaleString(i18n.language, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const footprint = [
    grams !== undefined && `${format(grams, grams < 10 ? 1 : 0)} g CO₂e`,
    kwh !== undefined && `${format(kwh, 2)} kWh`,
  ].filter(Boolean);
  // Trend of the CO₂ estimate against the 30 days before; none without a previous figure.
  const trend =
    grams !== undefined && previousGrams !== undefined && previousGrams > 0
      ? Math.round(((grams - previousGrams) / previousGrams) * 100)
      : undefined;

  // Deletes what the card counts: every inactive conversation loaded, after a confirmation.
  const removeAll = () =>
    showConfirmationDialog({
      criticalAction: true,
      title: t("rework.home.eco.deleteAllTitle", { count: items.length }),
      message: t("rework.home.eco.deleteAllMessage"),
      confirmButtonLabel: t("rework.home.eco.deleteAllConfirm"),
      cancelButtonLabel: t("rework.home.eco.deleteAllCancel"),
      onConfirm: () => void remove(items.map((item) => item.session_id)),
    });
  const total = inactive.currentData?.total ?? items.length;

  return (
    <section className={section.card} aria-label={t("rework.home.eco.title")}>
      <div className={section.head}>
        <span className={styles.heading}>
          <span className={styles.leaf}>
            <Icon category="outlined" type="eco" filled />
          </span>
          <h2 className={section.title}>{t("rework.home.eco.title")}</h2>
        </span>
        <IconButton
          size="small"
          variant="icon"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "info" }}
          aria-label={t("rework.home.responsible.footprintInfo.aria")}
          aria-haspopup="dialog"
          onClick={() => setInfo(true)}
        />
      </div>
      {footprint.length > 0 && (
        <span className={styles.footprint}>
          <span className={styles.figures}>{footprint.join(" · ")}</span>
          <span className={styles.period}>
            {t("rework.home.eco.period")}
            {trend !== undefined && (
              <>
                {" · "}
                <span className={styles.trend} data-direction={trend < 0 ? "down" : trend > 0 ? "up" : "flat"}>
                  {trend === 0
                    ? t("rework.home.activity.deltaFlat")
                    : `${trend < 0 ? "▼" : "▲"} ${Math.abs(trend).toLocaleString(i18n.language)} %`}
                </span>
              </>
            )}
          </span>
        </span>
      )}
      {state && state !== "loading" ? (
        <span role="status" className={styles.note}>
          {t(`rework.home.activity.${state}`)}
        </span>
      ) : (
        items.length > 0 && (
          <div className={styles.cleanup}>
            <span className={styles.count}>{t("rework.home.eco.inactive", { count: total })}</span>
            <div className={styles.actions}>
              <Button
                color="on-surface"
                variant="text"
                size="small"
                aria-haspopup="dialog"
                disabled={busy}
                onClick={() => setReviewing(true)}
              >
                {t("rework.home.eco.seeAll")}
              </Button>
              <Button color="primary" variant="filled" size="small" disabled={busy} onClick={removeAll}>
                {t("rework.home.eco.deleteAll", { count: items.length })}
              </Button>
            </div>
          </div>
        )
      )}
      {outcome && (
        <span role="status" className={styles.note}>
          {t("rework.home.responsible.cleanupResult", outcome)}
        </span>
      )}
      <Dialog
        open={info}
        title={t("rework.home.responsible.footprintInfo.title")}
        maxWidth={560}
        hideCancel
        confirmLabel={t("rework.home.responsible.footprintInfo.confirm")}
        onConfirm={() => setInfo(false)}
        onCancel={() => setInfo(false)}
      >
        <div className={styles.info}>
          <span>{t("rework.home.responsible.footprintInfo.how")}</span>
          <span>{t("rework.home.responsible.footprintInfo.convert")}</span>
          <span className={styles.infoTitle}>{t("rework.home.responsible.footprintInfo.limitsTitle")}</span>
          <ul className={styles.infoList}>
            {[1, 2, 3].map((index) => (
              <li key={index}>{t(`rework.home.responsible.footprintInfo.limit${index}`)}</li>
            ))}
          </ul>
        </div>
      </Dialog>
      <CleanupDialog
        open={reviewing}
        title={t("rework.home.responsible.cleanupConversations.title")}
        subtitle={t("rework.home.responsible.cleanupConversations.subtitle")}
        groups={groups}
        emptyLabel={t("rework.home.responsible.cleanupConversations.empty")}
        busy={busy}
        onConfirm={async (ids) => {
          if (await remove(ids)) setReviewing(false);
        }}
        onClose={() => !busy && setReviewing(false)}
      />
    </section>
  );
}
