// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AnalyticsResponse } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const h = vi.hoisted(() => ({
  response: { currentData: undefined as AnalyticsResponse | undefined, isError: false },
  query: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@core/hooks/useWorkingOrganization", () => ({
  useWorkingOrganization: () => ({ organizationId: "org", loading: false }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useQueryAnalyticsQuery: (args: unknown) => {
    h.query(args);
    return h.response;
  },
}));
import ActivityCard from "./ActivityCard";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const result = (rows: { values: Record<string, string> }[]) => ({
  since: "",
  until: "",
  timezone: "UTC" as const,
  measures: [],
  truncated: false,
  rows: rows.map((row) => ({ dimensions: { kind: "total" as const }, ...row })),
});

beforeEach(() => {
  h.response = { currentData: undefined, isError: false };
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

it("counts the last 30 days' conversations and exchanges, with a daily trend, and opens the activity tab", async () => {
  h.response.currentData = {
    calculation: "exact",
    collection_completeness: "unknown",
    results: {
      totals: result([{ values: { "activity.observed_conversations": "1234", "activity.completed_turns": "56" } }]),
      daily: result([3, 0, 5].map((n) => ({ values: { "activity.completed_turns": String(n) } }))),
    },
  } as AnalyticsResponse;
  const onShowActivity = vi.fn();
  await act(async () => root.render(<ActivityCard onShowActivity={onShowActivity} />));
  const queries = h.query.mock.calls[0][0].analyticsRequest.queries;
  expect(queries[0]).toMatchObject({ scope: { kind: "self", organization_id: "org" } });
  expect(queries[1]).toMatchObject({ group_by: ["time"], time: { bucket: "day" } });
  expect(Date.parse(queries[0].time.until) - Date.parse(queries[0].time.since)).toBe(30 * 24 * 60 * 60 * 1000);
  expect(host.textContent).toContain("1,234rework.home.activityCard.conversations");
  expect(host.textContent).toContain("56rework.home.activityCard.exchanges");
  expect(host.querySelector("svg polyline")).not.toBeNull();
  await act(async () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === "rework.home.activityCard.details")!.click(),
  );
  expect(onShowActivity).toHaveBeenCalledOnce();
});

it("says so when the activity cannot be read instead of showing zeros", async () => {
  h.response = { currentData: undefined, isError: true };
  await act(async () => root.render(<ActivityCard onShowActivity={vi.fn()} />));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("rework.home.activity.error");
  expect(host.textContent).not.toContain("rework.home.activityCard.exchanges");
});
