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

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import {
  useUserAgentsUsedTotalQuery,
  useUserMessagesTotalQuery,
  useUserSessionsTotalQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { HomePeriod } from "../HomePage.tsx";
import { homePeriodRange } from "../homePeriod.ts";
import styles from "./ActivityKpis.module.scss";

const numberFmt = new Intl.NumberFormat("fr-FR");

type KpiKey = "conversations" | "messages" | "agents";
type Direction = "up" | "down" | "flat" | "new";

// Above this, a percentage stops being informative (a tiny prior baseline makes
// the ratio explode) — we clamp and mark it so the chip reads ">500%".
const PCT_CAP = 500;

interface KpiView {
  key: KpiKey;
  value: string;
  dir: Direction;
  /** Absolute percentage magnitude, capped at PCT_CAP, for the up/down chips. */
  magnitude: number;
  /** Whether `magnitude` hit the cap — drives the ">" prefix on the chip. */
  capped: boolean;
  /** Signed absolute change vs the previous window, shown alongside the % (and
   * used as the "+N" jump when there's no baseline). */
  delta: number;
}

// Each preset returns { value, delta } where value = count over [D-N, D] and
// delta = value − count over the previous equal window [D-2N, D-N] (validated
// design, backend query_user_*_total). We turn that absolute delta into the
// ▲/▼ % chip here — one place, so the backend stays on the same "value + net
// change" contract as every other scalar preset:
//   prev = value − delta
//   prev > 0  → pct = round(delta / prev × 100), sign drives ▲/▼, capped ±999
//   prev == 0 && value > 0 → "new": no meaningful % (would divide by zero), so
//                            show the absolute jump instead (e.g. "+244")
//   prev == 0 && value == 0 → flat
type KpiQuery = {
  data?: { value?: number | null; delta?: number | null } | undefined;
  isLoading: boolean;
  isError: boolean;
};

function buildKpi(key: KpiKey, q: KpiQuery): KpiView {
  if (q.isLoading) return { key, value: "…", dir: "flat", magnitude: 0, capped: false, delta: 0 };
  const value = q.data?.value;
  if (q.isError || value == null) return { key, value: "—", dir: "flat", magnitude: 0, capped: false, delta: 0 };

  const delta = q.data?.delta ?? 0;
  const prev = value - delta;
  let dir: Direction = "flat";
  let magnitude = 0;
  let capped = false;
  if (prev <= 0) {
    // No baseline to compare against — carry the absolute count so the chip can
    // read "+244" rather than an undefined percentage.
    if (value > 0) {
      dir = "new";
      magnitude = value;
    }
  } else {
    const pct = Math.round((delta / prev) * 100);
    if (pct > 0) {
      dir = "up";
      magnitude = Math.min(pct, PCT_CAP);
    } else if (pct < 0) {
      dir = "down";
      magnitude = Math.min(Math.abs(pct), PCT_CAP);
    }
    capped = Math.abs(pct) > PCT_CAP;
  }
  return { key, value: numberFmt.format(value), dir, magnitude, capped, delta };
}

/** Signed absolute change, e.g. "+244" / "-133". */
function formatSignedDelta(delta: number): string {
  return delta > 0 ? `+${numberFmt.format(delta)}` : numberFmt.format(delta);
}

interface ActivityKpisProps {
  period: HomePeriod;
  /** `advanced`: flat cards under the activity view's own title. */
  variant?: "default" | "advanced";
  tokenTotal?: string;
}

/** Home page — top row of activity indicators (new conversations, messages
 * sent, agents used) over the selected period, each with its change vs the
 * previous same-length period. Live: self-scoped KPI presets (#2298). */
export default function ActivityKpis({ period, variant = "default", tokenTotal }: ActivityKpisProps) {
  const { t } = useTranslation();

  // Memoise the range on `period`: a fresh `until` every render would change
  // the RTK Query cache key and refetch in a loop. TTL 300s (KPI-ANALYTICS-RFC
  // §2.6), same as the analytics pages.
  const range = useMemo(() => homePeriodRange(period), [period]);
  const opts = { refetchOnMountOrArgChange: 300 };
  const sessions = useUserSessionsTotalQuery(range, opts);
  const messages = useUserMessagesTotalQuery(range, opts);
  const agents = useUserAgentsUsedTotalQuery(range, opts);

  const kpis: KpiView[] = [
    buildKpi("conversations", sessions),
    buildKpi("messages", messages),
    buildKpi("agents", agents),
  ];

  return (
    <section className={styles.section} data-variant={variant} aria-label={t("rework.home.activity.title")}>
      {variant === "default" && (
        <div className={styles.head}>
          <Icon category="outlined" type="show_chart" />
          <h2 className={styles.title}>{t("rework.home.activity.title")}</h2>
        </div>
      )}

      <div className={styles.grid} data-count={tokenTotal === undefined ? 3 : 4}>
        {kpis.map((kpi) => {
          // Every chip shares the neutral secondary styling; "new" reuses one.
          const styleClass = kpi.dir === "new" ? styles.up : styles[kpi.dir];
          // ">" prefix when the % hit the cap — signals a lower bound, not an
          // exact figure (a near-empty prior window makes the true ratio huge).
          const countLabel = kpi.capped ? `>${kpi.magnitude}` : `${kpi.magnitude}`;
          const deltaText =
            kpi.dir === "flat"
              ? t("rework.home.activity.deltaFlat")
              : kpi.dir === "new"
                ? formatSignedDelta(kpi.delta)
                : t(`rework.home.activity.delta${kpi.dir === "up" ? "Up" : "Down"}`, {
                    pct: countLabel,
                    abs: formatSignedDelta(kpi.delta),
                  });
          return (
            <div key={kpi.key} className={styles.card}>
              <div className={styles.top}>
                <span className={styles.label}>{t(`rework.home.activity.${kpi.key}`)}</span>
                <span className={`${styles.delta} ${styleClass}`} title={t("rework.home.activity.vsPrevious")}>
                  {deltaText}
                </span>
              </div>
              <div className={styles.value}>{kpi.value}</div>
              <div className={styles.caption}>{t("rework.home.activity.periodCaption", { count: period })}</div>
            </div>
          );
        })}
        {tokenTotal !== undefined && (
          <div className={styles.card}>
            <div className={styles.top}>
              <span className={styles.label}>{t("rework.home.activity.tokens")}</span>
            </div>
            <div className={styles.value}>{tokenTotal}</div>
            <div className={styles.caption}>{t("rework.home.activity.periodCaption", { count: period })}</div>
          </div>
        )}
      </div>
    </section>
  );
}
