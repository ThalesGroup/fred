// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { resolvePreset, type TimePresetKey, type TimeRange } from "@shared/molecules/TimeRangeSelector/timeRange.types";
import type {
  ListConversationTracesApiArg,
  TraceCatalogSort,
  TraceConsentFilter,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";

export type OutcomeFilter = NonNullable<ListConversationTracesApiArg["outcomes"]>[number];
export type QuickStatus = "all" | "completed" | "failed";

export const errorOutcomes: OutcomeFilter[] = [
  "http_5xx",
  "http_429",
  "http_400",
  "http_other_4xx",
  "stream_interrupted",
  "timeout_or_connection",
  "context_limit",
  "tool_or_capability",
  "internal_or_unknown",
  "failed",
];
export const normalOutcomes: OutcomeFilter[] = [
  "completed",
  "content_policy_blocked",
  "in_progress",
  "stop_requested",
  "paused",
];
const quickStatuses: QuickStatus[] = ["all", "completed", "failed"];
export const outcomes: OutcomeFilter[] = [...errorOutcomes, ...normalOutcomes, "unknown"];
export const TRACE_PRESETS: TimePresetKey[] = [
  "last24h",
  "last7d",
  "last30d",
  "last3Months",
  "last12Months",
  "today",
  "thisWeek",
  "thisMonth",
];
export const PERSONAL_SPACES_FILTER = "personal";
export const tracePageSizes = [20, 50, 100, 200] as const;

export const traceRefreshIntervals = [0, 30, 60, 300, 900, 1800] as const;

export function readTraceRefresh(params: URLSearchParams) {
  return traceRefreshIntervals.find((interval) => String(interval) === params.get("refresh")) ?? 300;
}

export function readTracePageSize(params: URLSearchParams) {
  return tracePageSizes.find((size) => String(size) === params.get("pageSize")) ?? 20;
}

const defaultPeriod = "last30d";
const consents: TraceConsentFilter[] = ["shared", "all", "masked"];
const sortFields = [
  "latest",
  "last_error",
  "title",
  "user",
  "team",
  "outcome",
] as const satisfies readonly TraceCatalogSort[];
export type CatalogSortField = (typeof sortFields)[number];
export const defaultSort = { field: "latest", direction: "desc" } as const;

type CatalogFilters = {
  status: QuickStatus;
  statusOutcomes: OutcomeFilter[];
  consent: TraceConsentFilter;
  teamIds: string[];
  period: TimeRange;
  sort: { field: CatalogSortField; direction: "asc" | "desc" };
};

function parsePeriod(params: URLSearchParams, openedAt: number): TimeRange {
  const presetKey = TRACE_PRESETS.find((key) => key === params.get("period"));
  const offset = Number(params.get("offset"));
  const since = Date.parse(params.get("since") ?? "");
  const until = Date.parse(params.get("until") ?? "");
  if (since <= until) {
    const start = new Date(since).toISOString();
    const end = new Date(until).toISOString();
    if (start.length === 24 && end.length === 24 && !start.startsWith("0000")) {
      return {
        since: start,
        until: end,
        ...(presetKey && Number.isInteger(offset) && offset >= -1000 && offset < 0 ? { presetKey, offset } : {}),
      };
    }
  }
  return resolvePreset(presetKey ?? defaultPeriod, 0, new Date(openedAt));
}

export function readCatalogFilters(params: URLSearchParams, openedAt: number): CatalogFilters {
  const status = quickStatuses.find((key) => key === params.get("status")) ?? "all";
  const requested = new Set(params.getAll("outcome"));
  const explicitOutcomes = outcomes.filter((outcome) => requested.has(outcome));
  const requestedSort = params.get("sort") ?? defaultSort.field;
  const field = sortFields.find((field) => field === requestedSort);
  return {
    status,
    statusOutcomes: explicitOutcomes,
    consent: consents.find((value) => value === params.get("consent")) ?? "shared",
    teamIds: [...new Set(params.getAll("team").filter((id) => id.trim() && id.length <= 255))].slice(0, 500),
    period: parsePeriod(params, openedAt),
    sort: field ? { field, direction: params.get("direction") === "asc" ? "asc" : defaultSort.direction } : defaultSort,
  };
}

export function writeCatalogFilters(params: URLSearchParams, filters: CatalogFilters): URLSearchParams {
  const { consent, period, sort, status, statusOutcomes, teamIds } = filters;
  const next = new URLSearchParams(params);
  for (const key of [
    "status",
    "outcome",
    "consent",
    "team",
    "period",
    "offset",
    "since",
    "until",
    "sort",
    "direction",
  ]) {
    next.delete(key);
  }
  next.set("status", status);
  if (statusOutcomes.length) statusOutcomes.forEach((outcome) => next.append("outcome", outcome));
  else next.set("outcome", "all");
  next.set("consent", consent);
  teamIds.forEach((id) => next.append("team", id));
  if (!teamIds.length) next.set("team", "");
  if (period.presetKey) next.set("period", period.presetKey);
  if (period.offset) next.set("offset", String(period.offset));
  if (!period.presetKey || period.offset) {
    next.set("since", period.since);
    next.set("until", period.until);
  }
  next.set("sort", sort.field);
  next.set("direction", sort.direction);
  return next;
}

const preferenceFields = [
  ["status"],
  ["outcome"],
  ["consent"],
  ["team"],
  ["period", "offset", "since", "until"],
  ["sort", "direction"],
  ["pageSize"],
  ["refresh"],
] as const;

export function tracePreferenceParams(params: URLSearchParams) {
  const stored = new URLSearchParams(params);
  for (const key of [...stored.keys()]) {
    if (!preferenceFields.some((field) => field.some((name) => name === key))) stored.delete(key);
  }
  return stored.toString();
}

export function withTracePreferences(params: URLSearchParams, preferences: string) {
  const effective = new URLSearchParams(params);
  const stored = new URLSearchParams(preferences);
  for (const field of preferenceFields) {
    if (field.some((name) => params.has(name))) continue;
    for (const name of field) {
      for (const value of stored.getAll(name)) effective.append(name, value);
    }
  }
  return effective;
}
