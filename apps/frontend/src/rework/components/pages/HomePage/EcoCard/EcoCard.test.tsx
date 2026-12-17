// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AnalyticsResponse, InactiveSession } from "../../../../../slices/controlPlane/controlPlaneOpenApi";

const DAY = 24 * 60 * 60 * 1000;
const h = vi.hoisted(() => ({
  confirm: vi.fn((options: { onConfirm: () => void }) => options.onConfirm()),
  items: [] as InactiveSession[],
  nextCursor: null as unknown,
  total: undefined as number | undefined,
  impact: undefined as AnalyticsResponse | undefined,
  query: vi.fn(),
  remove: vi.fn(async () => true),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values && Object.keys(values).length ? `${key}:${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("../useInactiveConversations", () => ({
  useInactiveConversations: () => ({
    organizationId: "org",
    inactive: { currentData: { items: h.items, next_cursor: h.nextCursor, total: h.total ?? h.items.length } },
    items: h.items,
    groups: [{ key: "s", label: "Space", items: h.items.map((i) => ({ id: i.session_id, title: i.title })) }],
    busy: false,
    outcome: undefined,
    remove: h.remove,
    state: undefined,
  }),
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApi", () => ({ sessionQueryArgs: (args: unknown) => args }));
vi.mock("../../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useQueryAnalyticsQuery: (args: unknown) => {
    h.query(args);
    return { currentData: h.impact, isError: false };
  },
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({ showConfirmationDialog: h.confirm }),
}));
vi.mock("../CleanupDialog/CleanupDialog", () => ({
  default: ({ open, groups }: { open: boolean; groups: { items: unknown[] }[] }) =>
    open ? <div data-cleanup>{groups[0].items.length}</div> : null,
}));
import EcoCard from "./EcoCard";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

const session = (n: number, days: number): InactiveSession => ({
  session_id: `s${n}`,
  space_id: "space",
  agent_instance_id: "agent",
  agent_display_name: "Agent",
  title: `Conversation ${n}`,
  updated_at: new Date(Date.now() - days * DAY).toISOString(),
});
const estimates = (grams: string, kwh: string) => ({
  "usage.co2e_grams": { value: grams, coverage: "complete" as const, fallback: false },
  "usage.energy_kwh": { value: kwh, coverage: "complete" as const, fallback: false },
});
const impact = (current: [string, string], previous?: [string, string]): AnalyticsResponse => {
  const result = (values?: [string, string]) => ({
    since: "",
    until: "",
    timezone: "UTC" as const,
    measures: [],
    truncated: false,
    rows: values ? [{ dimensions: { kind: "total" as const }, values: {}, estimates: estimates(...values) }] : [],
  });
  return {
    calculation: "mixed",
    collection_completeness: "unknown",
    results: { current: result(current), previous: result(previous) },
  } as AnalyticsResponse;
};
async function render() {
  await act(async () => root.render(<EcoCard />));
}

beforeEach(() => {
  h.items = [session(1, 41), session(2, 12), session(3, 6), session(4, 5)];
  h.nextCursor = null;
  h.total = undefined;
  h.impact = impact(["28.4", "0.0512"], ["32.2", "0.06"]);
  h.remove.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("shows the rounded 30-day footprint and its trend against the 30 days before", async () => {
  await render();
  expect(host.textContent).toContain("28 g CO₂e · 0.05 kWh");
  expect(host.textContent).toContain("rework.home.eco.period · ▼ 12 %");
  expect(h.query.mock.calls[0][0].analyticsRequest.queries.map((q: { name: string }) => q.name)).toEqual([
    "current",
    "previous",
  ]);
  h.impact = impact(["4.26", "0.01"]);
  await render();
  expect(host.textContent).toContain("4.3 g CO₂e · 0.01 kWh");
  expect(host.textContent).not.toContain("▼");
  expect(host.textContent).not.toContain("▲");
});

it("counts inactive conversations without listing them", async () => {
  await render();
  expect(host.textContent).toContain('rework.home.eco.inactive:{"count":4}');
  expect(host.querySelectorAll("li")).toHaveLength(0);
  expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
});
it("deletes every inactive conversation counted, after a confirmation", async () => {
  await render();
  const remove = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("rework.home.eco.deleteAll"),
  )!;
  expect(remove.textContent).toBe('rework.home.eco.deleteAll:{"count":4}');
  await act(async () => remove.click());
  expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ criticalAction: true }));
  expect(h.remove).toHaveBeenCalledWith(["s1", "s2", "s3", "s4"]);
});
it("reviews every inactive conversation of the page in the cleanup dialog, past the first page too", async () => {
  h.nextCursor = { session_id: "s4", updated_at: "" };
  h.total = 120;
  await render();
  const seeAll = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("rework.home.eco.seeAll"))!;
  expect(seeAll.textContent).toBe("rework.home.eco.seeAll");
  expect(host.textContent).toContain('rework.home.eco.inactive:{"count":120}');
  await act(async () => seeAll.click());
  expect(host.querySelector("[data-cleanup]")?.textContent).toBe("4");
});

it("hides the cleanup without inactive conversations and explains the estimate on demand", async () => {
  h.items = [];
  await render();
  expect(host.querySelector("li")).toBeNull();
  expect(host.textContent).not.toContain("rework.home.eco.inactive");
  const info = host.querySelector<HTMLButtonElement>(
    'button[aria-label="rework.home.responsible.footprintInfo.aria"]',
  )!;
  await act(async () => info.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("rework.home.responsible.footprintInfo.how");
  expect(dialog.textContent).toContain("rework.home.responsible.footprintInfo.limit3");
  expect(dialog.contains(document.activeElement)).toBe(true);
});
