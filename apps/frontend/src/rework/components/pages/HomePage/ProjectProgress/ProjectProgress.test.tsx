// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values && Object.keys(values).length ? `${key}:${Object.values(values).join("|")}` : key,
  }),
}));
vi.mock("@shared/molecules/SpaceAvatar/SpaceAvatar", () => ({ default: () => null }));
import type { ProjectProgress as HomeProjectProgress } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import ProjectProgress from "./ProjectProgress";

const project = (overrides: Partial<HomeProjectProgress> = {}): HomeProjectProgress => ({
  space_id: "atlas",
  space_name: "Atlas",
  process_name: "Appel d'offres",
  status: "running",
  phase_name: "Analyse",
  phase_index: 2,
  phase_count: 4,
  activity_name: "Lire le cahier des charges",
  pending_checkpoint_name: "Go/No-Go",
  progress: 0.4,
  changed_at: new Date().toISOString(),
  ...overrides,
});
const render = (props: Parameters<typeof ProjectProgress>[0]) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ProjectProgress {...props} />
    </MemoryRouter>,
  );

it("shows each project's phase, activity, progress and pending decision, linking to its progress page", () => {
  const html = render({ projects: [project()] });
  expect(html).toContain('href="/team/atlas/overview"');
  expect(html).toContain("Atlas");
  expect(html).toContain("Appel d&#x27;offres");
  expect(html).toContain("rework.home.projects.phase:2|4|Analyse · Lire le cahier des charges");
  expect(html).toContain('aria-valuenow="40"');
  expect(html).toContain("rework.home.projects.checkpoint:Go/No-Go");
  expect(html).toContain("rework.tasks.time.justNow");
});

it("shows a finished or stopped process by its status, without a pending decision", () => {
  const html = render({
    projects: [
      project({ status: "done", phase_name: null, phase_index: null, progress: 1, pending_checkpoint_name: null }),
      project({ space_id: "b", status: "no_go" }),
    ],
  });
  expect(html).toContain("rework.home.projects.status.done");
  expect(html).toContain("rework.home.projects.status.no_go");
  expect(html).not.toContain("rework.home.projects.checkpoint");
});

it("lists five projects at most and has an empty state", () => {
  const many = Array.from({ length: 7 }, (_, i) => project({ space_id: `p${i}` }));
  expect(render({ projects: many }).match(/<li>/g)).toHaveLength(5);
  expect(render({ projects: [] })).toContain("rework.home.projects.empty");
  expect(render({ isError: true })).toContain("rework.home.projects.error");
});
