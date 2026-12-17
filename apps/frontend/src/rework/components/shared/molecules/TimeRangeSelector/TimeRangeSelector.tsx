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
import { initialFocusTarget, useFocusHandoff } from "@shared/utils/useFocusHandoff";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import CustomRangePanel from "./CustomRangePanel";
import MonthStrip from "./MonthStrip";
import {
  calendarDate,
  calendarMonthOffset,
  CalendarUnit,
  canShiftForward,
  DEFAULT_PRESET_KEYS,
  getPreset,
  resolveDatePreset,
  resolvePreset,
  shiftDateRange,
  shiftTimeRange,
  TimePresetKey,
  TimeRange,
} from "./timeRange.types";
import styles from "./TimeRangeSelector.module.scss";

type FormatBoundary = (date: Date, withTime: boolean) => string;

interface TimeRangeSelectorProps {
  value: TimeRange;
  onChange: (range: TimeRange) => void;
  /** Presets offered in the dropdown, in this order. */
  presetKeys?: TimePresetKey[];
  formatBoundary?: FormatBoundary;
  compact?: boolean;
  ariaLabel?: string;
  /** Use inclusive calendar dates in this zone; a custom end can also be "now". */
  calendarTimeZone?: string;
  dropdownAlign?: "start" | "end";
  disabled?: boolean;
}

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
const isMidnight = (d: Date) => d.getHours() === 0 && d.getMinutes() === 0;

/** "Aug 17 – Sep 16", with the year only once the span leaves the current year. */
function formatSpan(
  start: Date,
  end: Date,
  withTime: boolean,
  locale: string,
  formatBoundary?: FormatBoundary,
  timeZone?: "UTC",
): string {
  if (formatBoundary) return `${formatBoundary(start, withTime)} - ${formatBoundary(end, withTime)}`;
  const year = (date: Date) => (timeZone ? date.getUTCFullYear() : date.getFullYear());
  const thisYear = year(new Date());
  const withYear = year(start) !== thisYear || year(end) !== thisYear;
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    timeZone,
    ...(withYear && { year: "numeric" }),
    ...(withTime && { hour: "numeric", minute: "2-digit" }),
  };
  return `${start.toLocaleString(locale, options)} – ${end.toLocaleString(locale, options)}`;
}

function formatCalendarPeriod(
  unit: CalendarUnit,
  since: Date,
  until: Date,
  locale: string,
  formatBoundary?: FormatBoundary,
  timeZone?: "UTC",
): string {
  if (formatBoundary && unit === "day") return formatBoundary(since, false);
  if (formatBoundary && unit === "month") {
    return formatSpan(since, new Date(until.getTime() - 1), false, locale, formatBoundary);
  }
  if (unit === "month") {
    const label = since.toLocaleDateString(locale, { month: "long", year: "numeric", timeZone });
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  if (unit === "day") {
    const withYear = since.getFullYear() !== new Date().getFullYear();
    return since.toLocaleDateString(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(withYear && { year: "numeric" }),
    });
  }
  // A past week's `until` is the next Monday at midnight: name the Sunday it ends on.
  return formatSpan(since, new Date(until.getTime() - 1), false, locale, formatBoundary);
}

/** A preset reads as its name while current; once shifted, as the period it now covers. Times
 *  are shown only where they carry information: short windows and custom hours. */
function formatRangeLabel(
  range: TimeRange,
  t: (k: string) => string,
  locale: string,
  formatBoundary?: FormatBoundary,
  today?: string,
): string {
  const preset = range.presetKey ? getPreset(range.presetKey) : undefined;
  if (preset && !range.offset) return t(preset.labelKey);
  if (today) {
    const since = new Date(range.since);
    if (range.until === "now") {
      return `${since.toLocaleDateString(locale, { dateStyle: "medium", timeZone: "UTC" })} - ${t("rework.analytics.timeRange.untilNow")}`;
    }
    const until = new Date(range.until);
    return range.presetKey === "thisMonth"
      ? formatCalendarPeriod("month", since, until, locale, undefined, "UTC")
      : formatSpan(since, until, false, locale, undefined, "UTC");
  }
  const since = new Date(range.since);
  const until = new Date(range.until);
  if (!preset) {
    return formatSpan(since, until, !(isMidnight(since) && isMidnight(until)), locale, formatBoundary);
  }
  const { period } = preset;
  if (period.kind === "calendar") return formatCalendarPeriod(period.unit, since, until, locale, formatBoundary);
  return formatSpan(since, until, period.kind === "rolling" && period.durationMs < TWO_DAYS_MS, locale, formatBoundary);
}

export default function TimeRangeSelector({
  value,
  onChange,
  presetKeys = DEFAULT_PRESET_KEYS,
  formatBoundary,
  compact,
  ariaLabel,
  calendarTimeZone,
  dropdownAlign = "end",
  disabled,
}: TimeRangeSelectorProps) {
  const { t, i18n } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const showDropdown = isOpen && !disabled;
  const [openDay, setOpenDay] = useState<string>();
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Opening lands on the selected preset, the dropdown's current choice.
  useFocusHandoff(
    showDropdown,
    dropdownRef,
    (surface) => surface.querySelector<HTMLElement>(`.${styles.active}`) ?? initialFocusTarget(surface),
  );

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isOpen]);

  useEffect(() => {
    if (!showDropdown || !calendarTimeZone) return;
    const timer = window.setInterval(() => setOpenDay(calendarDate(new Date(), calendarTimeZone)), 1_000);
    return () => window.clearInterval(timer);
  }, [calendarTimeZone, showDropdown]);

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isOpen]);

  // Closing also on the arrows: the open dropdown's custom dates and month scroll would go stale.
  const applyAndClose = (range: TimeRange) => {
    onChange(range);
    setIsOpen(false);
  };

  const currentDay = () => (calendarTimeZone ? calendarDate(new Date(), calendarTimeZone) : undefined);
  const today = showDropdown ? openDay : currentDay();
  const selectPreset = (key: TimePresetKey, offset = 0, shownDay?: string) => {
    const date = currentDay();
    // The chosen timeline month stays fixed if the day changed while the panel was open.
    const offsetFromToday = shownDay && date ? offset + calendarMonthOffset(shownDay, date) : offset;
    applyAndClose(date ? resolveDatePreset(key, date, offsetFromToday) : resolvePreset(key, offset));
  };
  const step = (direction: -1 | 1) => {
    const date = currentDay();
    applyAndClose(date ? shiftDateRange(value, direction, date) : shiftTimeRange(value, direction));
  };

  const applyCustom = (since: string, until: string) => applyAndClose({ since, until });

  const label = formatRangeLabel(value, t, i18n.language, formatBoundary, today);
  const hasNext = value.presetKey || !today ? canShiftForward(value) : value.until !== "now" && value.until < today;
  const initialCustomRange =
    today && value.presetKey && !value.offset ? resolveDatePreset(value.presetKey, today) : value;
  const selectedMonthOffset =
    value.presetKey === "thisMonth"
      ? today && value.offset
        ? calendarMonthOffset(value.since, today)
        : (value.offset ?? 0)
      : null;

  return (
    <div
      className={styles.container}
      ref={containerRef}
      data-open={showDropdown}
      data-compact={compact || undefined}
      data-dropdown-align={dropdownAlign}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <IconButton
        variant="icon"
        size="small"
        icon={{ category: "outlined", type: "chevron_left" }}
        onClick={() => step(-1)}
        disabled={disabled}
        title={t("rework.analytics.timeRange.previous")}
        aria-label={t("rework.analytics.timeRange.previous")}
      />
      <button
        type="button"
        className={styles.trigger}
        onClick={() => {
          if (!isOpen) setOpenDay(currentDay());
          setIsOpen(!isOpen);
        }}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={showDropdown}
        aria-label={ariaLabel ? `${ariaLabel}, ${label}` : undefined}
        title={label}
      >
        <div className={styles.triggerInner}>
          <Icon category="outlined" type="schedule" />
          <span className={styles.label}>{label}</span>
          <Icon category="outlined" type="arrow_drop_down" />
        </div>
      </button>
      <IconButton
        variant="icon"
        size="small"
        icon={{ category: "outlined", type: "chevron_right" }}
        onClick={() => step(1)}
        disabled={disabled || !hasNext}
        title={t("rework.analytics.timeRange.next")}
        aria-label={t("rework.analytics.timeRange.next")}
      />

      {showDropdown && (
        <div ref={dropdownRef} className={styles.dropdown} role="dialog" aria-label={ariaLabel ?? label}>
          <div className={styles.dropdownTop}>
            <CustomRangePanel
              initialSince={initialCustomRange.since}
              initialUntil={initialCustomRange.until}
              today={today}
              onApply={applyCustom}
            />

            <div className={styles.divider} />

            <div className={styles.presets}>
              {presetKeys.map(getPreset).map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  className={`${styles.presetItem} ${value.presetKey === preset.key && !value.offset ? styles.active : ""}`}
                  onClick={() => selectPreset(preset.key)}
                >
                  {t(preset.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <MonthStrip
            selectedOffset={selectedMonthOffset}
            today={today}
            onSelect={(offset) => selectPreset("thisMonth", offset, today)}
          />
        </div>
      )}
    </div>
  );
}
