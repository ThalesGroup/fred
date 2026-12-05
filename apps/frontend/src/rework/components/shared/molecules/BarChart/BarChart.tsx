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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart as RechartsBarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import styles from "./BarChart.module.scss";

function useCssVars(ref: React.RefObject<HTMLElement | null>, ...names: string[]) {
  const [vars, setVars] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!ref.current) return;
    const style = getComputedStyle(ref.current);
    setVars(Object.fromEntries(names.map((n) => [n, style.getPropertyValue(n).trim()])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref.current]);
  return vars;
}

interface BarChartProps {
  title: string;
  rows: { id?: string; label: string; value: number }[];
  valueLabel?: string;
  formatValue?: (value: number) => string;
  emptyMessage?: string;
  isLoading: boolean;
  isError: boolean;
  /** Controls row ordering. "desc" (default) sorts by value descending; "none" preserves the input order. */
  sortOrder?: "desc" | "none";
  /** Height of each bar in pixels (horizontal layout). Default 32. */
  barHeight?: number;
  /**
   * "horizontal" (default) — bars grow left-to-right, labels on the Y axis.
   * "vertical" — bars grow upward, labels on the X axis at the bottom.
   */
  orientation?: "horizontal" | "vertical";
  /** Shrinks padding/title/chart to fit a ~120px-tall card (e.g. a dashboard tile
   *  row) instead of the roomier default section. Axis tick labels are dropped —
   *  there isn't room for them at this size — so `valueLabel`/tooltip carries the
   *  meaning instead. */
  compact?: boolean;
  /** Gap between bars, as a percentage of the band or a pixel count, forwarded
   *  verbatim to Recharts. A LARGER value means a wider gap and therefore
   *  narrower bars (`ChartUtils.getBarPosition`). Left unset here so Recharts
   *  applies its own `'10%'` default — only `HistogramChart` passes it, to make
   *  adjacent buckets read as one contiguous distribution. */
  barCategoryGap?: string | number;
}

export default function BarChart({
  title,
  rows,
  valueLabel,
  formatValue,
  emptyMessage,
  isLoading,
  isError,
  sortOrder = "desc",
  barHeight = 32,
  orientation = "horizontal",
  compact = false,
  barCategoryGap,
}: BarChartProps) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const css = useCssVars(
    sectionRef,
    "--on-surface-retreat",
    "--outline-muted",
    "--surface-container-highest",
    "--surface-floating",
    "--on-surface",
    "--primary",
    "--font-family-base",
    "--radius-s",
  );

  const displayRows = sortOrder === "desc" ? [...rows].sort((a, b) => b.value - a.value) : rows;

  const categoryKey = rows.some((row) => row.id != null) ? "id" : "label";
  const categoryLabel = (key: string) => rows.find((row) => row.id === key)?.label ?? key;
  const tooltipLabel = (key: string) => (categoryKey === "id" ? `${categoryLabel(key)} (${key})` : key);
  const isVertical = orientation === "vertical";
  const chartHeight = compact ? 76 : isVertical ? 220 : Math.max(180, displayRows.length * barHeight + 40);

  return (
    <section ref={sectionRef} className={styles.section} data-compact={compact || undefined}>
      <div className={styles.header}>
        <h2 className={styles.title}>{title}</h2>
      </div>

      {isLoading && !rows.length && <div className={styles.state}>{t("common.loading")}</div>}
      {isError && <div className={styles.stateError}>{t("common.loadingError")}</div>}
      {!isLoading && !isError && !rows.length && (
        <div className={styles.state}>{emptyMessage ?? t("common.noData")}</div>
      )}

      {!!rows.length && (
        <div className={styles.chartWrapper}>
          <ResponsiveContainer width="100%" height={chartHeight}>
            {isVertical ? (
              <RechartsBarChart
                data={displayRows}
                layout="horizontal"
                margin={compact ? { top: 2, right: 2, left: 2, bottom: 2 } : { top: 8, right: 8, left: 8, bottom: 40 }}
                barCategoryGap={barCategoryGap}
              >
                {!compact && <CartesianGrid strokeDasharray="3 3" stroke={css["--outline-muted"]} vertical={false} />}
                <XAxis
                  type="category"
                  dataKey={categoryKey}
                  tickFormatter={categoryLabel}
                  tick={{
                    fill: css["--on-surface-retreat"],
                    fontSize: compact ? 9 : 11,
                    fontFamily: css["--font-family-base"],
                  }}
                  tickLine={false}
                  axisLine={compact ? false : { stroke: css["--outline-muted"] }}
                  angle={compact ? 0 : -35}
                  textAnchor={compact ? "middle" : "end"}
                  interval={0}
                  // Only pass `height` in compact mode. Spreading it instead of
                  // `height={compact ? 14 : undefined}` matters: Recharts reads
                  // `child.props.height` directly when it computes the chart
                  // offset, and React's defaultProps substitution does not apply
                  // to a prop that is present-but-undefined. An explicit
                  // `undefined` therefore left offset.bottom/height null, which
                  // collapsed the plot area — axes and grid never rendered and
                  // the bars came out as empty <g> elements.
                  {...(compact ? { height: 14 } : {})}
                />
                <YAxis
                  type="number"
                  allowDecimals={false}
                  tickFormatter={formatValue}
                  tick={{ fill: css["--on-surface-retreat"], fontSize: 11, fontFamily: css["--font-family-base"] }}
                  tickLine={false}
                  axisLine={false}
                  hide={compact}
                />
                <Tooltip
                  labelFormatter={tooltipLabel}
                  cursor={{ fill: css["--surface-container-highest"] }}
                  contentStyle={{
                    background: css["--surface-floating"],
                    border: `1px solid ${css["--outline-muted"]}`,
                    borderRadius: css["--radius-s"],
                    color: css["--on-surface"],
                    fontSize: 12,
                    fontFamily: css["--font-family-base"],
                  }}
                  labelStyle={{ color: css["--on-surface-retreat"] }}
                  itemStyle={{ color: css["--on-surface"] }}
                  formatter={(v: number) =>
                    valueLabel ? [formatValue?.(v) ?? v, valueLabel] : [formatValue?.(v) ?? v]
                  }
                />
                <Bar dataKey="value" fill={css["--primary"]} radius={[4, 4, 0, 0]} />
              </RechartsBarChart>
            ) : (
              <RechartsBarChart
                data={displayRows}
                layout="vertical"
                margin={{ top: 4, right: 16, left: 8, bottom: 4 }}
                barCategoryGap={barCategoryGap}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={css["--outline-muted"]} horizontal={false} />
                <XAxis
                  type="number"
                  allowDecimals={false}
                  tickFormatter={formatValue}
                  tick={{ fill: css["--on-surface-retreat"], fontSize: 11, fontFamily: css["--font-family-base"] }}
                  tickLine={false}
                  axisLine={{ stroke: css["--outline-muted"] }}
                />
                <YAxis
                  type="category"
                  dataKey={categoryKey}
                  tickFormatter={categoryLabel}
                  width={120}
                  tick={{ fill: css["--on-surface-retreat"], fontSize: 11, fontFamily: css["--font-family-base"] }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  labelFormatter={tooltipLabel}
                  cursor={{ fill: css["--surface-container-highest"] }}
                  contentStyle={{
                    background: css["--surface-floating"],
                    border: `1px solid ${css["--outline-muted"]}`,
                    borderRadius: css["--radius-s"],
                    color: css["--on-surface"],
                    fontSize: 12,
                    fontFamily: css["--font-family-base"],
                  }}
                  labelStyle={{ color: css["--on-surface-retreat"] }}
                  itemStyle={{ color: css["--on-surface"] }}
                  formatter={(v: number) =>
                    valueLabel ? [formatValue?.(v) ?? v, valueLabel] : [formatValue?.(v) ?? v]
                  }
                />
                <Bar dataKey="value" fill={css["--primary"]} radius={[0, 4, 4, 0]} />
              </RechartsBarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
