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

export type TimePresetKey =
  | "last24h"
  | "last7d"
  | "last30d"
  | "today"
  | "thisWeek"
  | "thisMonth"
  | "last3Months"
  | "last12Months"
  | "lastCompletedMonth"
  | "last12CompletedMonths";

export type CalendarUnit = "day" | "week" | "month";

export interface TimeRange {
  since: string;
  until: string;
  presetKey?: TimePresetKey;
  /** Whole periods away from the preset's current one: 0 is now, -1 the period before. */
  offset?: number;
}

/** A rolling window ending now steps by its own length; a calendar period steps a whole unit, so
 *  "this month" goes back to the previous month, not to the previous 30 days. A month window runs
 *  from the same day `months` months earlier, so "3 months" on 27 Oct starts on 27 Jul. */
export type PresetPeriod =
  | { kind: "rolling"; durationMs: number }
  | { kind: "rollingMonths"; months: number }
  | { kind: "completedMonths"; months: number }
  | { kind: "calendar"; unit: CalendarUnit };

export interface TimePreset {
  key: TimePresetKey;
  labelKey: string;
  period: PresetPeriod;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const TIME_PRESETS: TimePreset[] = [
  { key: "last24h", labelKey: "rework.analytics.presets.last24h", period: { kind: "rolling", durationMs: DAY } },
  { key: "last7d", labelKey: "rework.analytics.presets.last7d", period: { kind: "rolling", durationMs: 7 * DAY } },
  { key: "last30d", labelKey: "rework.analytics.presets.last30d", period: { kind: "rolling", durationMs: 30 * DAY } },
  { key: "today", labelKey: "rework.analytics.presets.today", period: { kind: "calendar", unit: "day" } },
  { key: "thisWeek", labelKey: "rework.analytics.presets.thisWeek", period: { kind: "calendar", unit: "week" } },
  { key: "thisMonth", labelKey: "rework.analytics.presets.thisMonth", period: { kind: "calendar", unit: "month" } },
  {
    key: "last3Months",
    labelKey: "rework.analytics.presets.last3Months",
    period: { kind: "rollingMonths", months: 3 },
  },
  {
    key: "last12Months",
    labelKey: "rework.analytics.presets.last12Months",
    period: { kind: "rollingMonths", months: 12 },
  },
  {
    key: "lastCompletedMonth",
    labelKey: "rework.analytics.presets.lastCompletedMonth",
    period: { kind: "completedMonths", months: 1 },
  },
  {
    key: "last12CompletedMonths",
    labelKey: "rework.analytics.presets.last12CompletedMonths",
    period: { kind: "completedMonths", months: 12 },
  },
];

/** The presets a selector offers when its caller does not pick a subset. */
export const DEFAULT_PRESET_KEYS: TimePresetKey[] = ["last24h", "last7d", "last30d", "today", "thisWeek", "thisMonth"];

export function getPreset(key: TimePresetKey): TimePreset {
  return TIME_PRESETS.find((p) => p.key === key)!;
}

/** Local midnight starting the `unit` that contains `date`, moved `offset` whole units. Weeks start on Monday. */
export function startOfUnit(unit: CalendarUnit, date: Date, offset = 0, utc = false): Date {
  const d = new Date(date);
  if (utc) {
    d.setUTCHours(0, 0, 0, 0);
    if (unit === "month") d.setUTCFullYear(d.getUTCFullYear(), d.getUTCMonth() + offset, 1);
    else d.setUTCDate(d.getUTCDate() + (unit === "week" ? 7 * offset - ((d.getUTCDay() + 6) % 7) : offset));
    return d;
  }
  d.setHours(0, 0, 0, 0);
  if (unit === "day") {
    d.setDate(d.getDate() + offset);
  } else if (unit === "week") {
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * offset);
  } else {
    d.setFullYear(d.getFullYear(), d.getMonth() + offset, 1);
  }
  return d;
}

/** The same time `months` months away; a day the target month lacks becomes its last day. */
export function addMonths(date: Date, months: number, utc = false): Date {
  const d = new Date(date);
  if (utc) {
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + months;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    d.setUTCFullYear(year, month, Math.min(d.getUTCDate(), lastDay));
    return d;
  }
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d;
}

/** The range a preset covers `offset` periods away from now. `until` never goes past now. */
export function resolvePreset(key: TimePresetKey, offset = 0, now = new Date(), utc = false): TimeRange {
  const { period } = getPreset(key);
  let since: Date;
  let until: Date;
  if (period.kind === "rolling") {
    until = new Date(now.getTime() + offset * period.durationMs);
    since = new Date(until.getTime() - period.durationMs);
  } else if (period.kind === "rollingMonths") {
    until = offset ? addMonths(now, offset * period.months, utc) : now;
    since = addMonths(now, (offset - 1) * period.months, utc);
  } else if (period.kind === "completedMonths") {
    since = startOfUnit("month", now, (offset - 1) * period.months, utc);
    until = startOfUnit("month", now, offset * period.months, utc);
  } else {
    since = startOfUnit(period.unit, now, offset, utc);
    const end = startOfUnit(period.unit, now, offset + 1, utc);
    until = end < now ? end : now;
  }
  return { since: since.toISOString(), until: until.toISOString(), presetKey: key, offset };
}

/** Moves a range one period back (-1) or forward (1). A custom range moves by its own length,
 *  and stops at now rather than reaching into the future. */
export function shiftTimeRange(range: TimeRange, direction: -1 | 1, now = new Date()): TimeRange {
  if (range.presetKey) {
    return resolvePreset(range.presetKey, Math.min(0, (range.offset ?? 0) + direction), now);
  }
  const since = Date.parse(range.since);
  const length = Date.parse(range.until) - since;
  const until = Math.min(since + length + direction * length, now.getTime());
  return { since: new Date(until - length).toISOString(), until: new Date(until).toISOString() };
}

/** A custom range ending within the last minute counts as already current — its inputs only
 *  have minute precision. */
export function canShiftForward(range: TimeRange, now = new Date()): boolean {
  if (range.presetKey) return (range.offset ?? 0) < 0;
  return Date.parse(range.until) < now.getTime() - MIN;
}

/** Brings a current preset up to now. A past period or a custom range is fixed and comes back as is,
 *  so a refresh after midnight or a month end never jumps to a different period. */
export function refreshTimeRange(range: TimeRange): TimeRange {
  return range.presetKey && !range.offset ? resolvePreset(range.presetKey) : range;
}

export const calendarDate = (date: Date, timeZone: string) => date.toLocaleDateString("sv-SE", { timeZone });

// Compute on civil days in UTC so browser-zone DST cannot shift a boundary.
export function resolveDatePreset(key: TimePresetKey, today: string, offset = 0): TimeRange {
  const range = resolvePreset(key, offset, new Date(`${today}T12:00:00Z`), true);
  const since = range.since.slice(0, 10);
  const until = new Date(Date.parse(range.until) - 1).toISOString().slice(0, 10);
  return { ...range, since, until: key === "thisMonth" && !offset ? "now" : until };
}

export function calendarMonthOffset(date: string, reference: string): number {
  const monthIndex = (day: string) => {
    const time = new Date(day);
    return time.getUTCFullYear() * 12 + time.getUTCMonth();
  };
  return monthIndex(date) - monthIndex(reference);
}

export function shiftDateRange(range: TimeRange, direction: -1 | 1, today: string): TimeRange {
  if (range.presetKey) {
    const { period } = getPreset(range.presetKey);
    if (range.offset && (period.kind === "completedMonths" || range.presetKey === "thisMonth")) {
      // Shift a past selection from its saved dates even after the reporting month changes.
      const current = resolveDatePreset(range.presetKey, today);
      const months = period.kind === "completedMonths" ? period.months : 1;
      const start = addMonths(new Date(range.since), direction * months, true);
      const since = start.toISOString().slice(0, 10);
      if (since >= current.since) return current;
      return {
        presetKey: range.presetKey,
        offset: Math.floor(calendarMonthOffset(since, current.since) / months),
        since,
        until: new Date(addMonths(start, months, true).getTime() - DAY).toISOString().slice(0, 10),
      };
    }
    return resolveDatePreset(range.presetKey, today, Math.min(0, (range.offset ?? 0) + direction));
  }
  // Date-only strings parse as UTC. Stepping by whole days keeps the inclusive length across DST.
  const start = Date.parse(range.since);
  const end = Date.parse(range.until === "now" ? today : range.until);
  const length = end - start + DAY;
  const newEnd = Math.min(end + direction * length, Date.parse(today));
  return {
    since: new Date(newEnd - length + DAY).toISOString().slice(0, 10),
    until: new Date(newEnd).toISOString().slice(0, 10),
  };
}
