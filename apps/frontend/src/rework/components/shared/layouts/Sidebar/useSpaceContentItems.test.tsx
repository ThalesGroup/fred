// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { MySpace } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { useSpaceContentItems } from "./useSpaceContentItems";

const state = vi.hoisted(() => ({
  enabled: true,
  error: false,
  query: vi.fn(),
  process: { hasProcess: true as boolean | undefined, settled: true },
  processOf: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useWikiAvailabilityQuery: (args: unknown, options: { skip: boolean }) => {
    state.query(args, options);
    return { currentData: options.skip ? undefined : { enabled: state.enabled }, isError: state.error };
  },
}));
vi.mock("@core/hooks/useProjectHasProcess", () => ({
  useProjectHasProcess: (projectId: string | undefined) => {
    state.processOf(projectId);
    return state.process;
  },
}));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({ useTeamCapabilities: () => ({}) }));
vi.mock("@rework/features/applications/useTeamApplications.ts", () => ({ useTeamApplications: () => ({}) }));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentIconName: "smart_toy", agentsNicknamePlural: "Agents" }),
}));
function Menu({ kind, canRead = true }: { kind: MySpace["kind"]; canRead?: boolean }) {
  const items = useSpaceContentItems({
    teamId: "selected-space",
    space: { id: "selected-space", kind } as MySpace,
    canReadContent: canRead,
    isPersonalTeam: kind === "personal",
  });
  return (
    <>
      {items.map((item) => (
        <span key={item.label}>{item.label}</span>
      ))}
    </>
  );
}
beforeEach(() => {
  state.enabled = true;
  state.error = false;
  state.query.mockClear();
  state.process = { hasProcess: true, settled: true };
  state.processOf.mockClear();
});
it.each(["team", "project", "personal"] as const)("asks for the selected %s's own Wiki availability", (kind) => {
  expect(renderToStaticMarkup(<Menu kind={kind} />)).toContain("rework.sidebar.team.menu.wiki");
  expect(state.query).toHaveBeenCalledWith({ spaceId: "selected-space" }, expect.objectContaining({ skip: false }));
});
it("does not offer Wiki without read rights, enablement or a successful availability check", () => {
  expect(renderToStaticMarkup(<Menu kind="project" canRead={false} />)).not.toContain("rework.sidebar.team.menu.wiki");
  expect(state.query).toHaveBeenLastCalledWith({ spaceId: "selected-space" }, expect.objectContaining({ skip: true }));
  state.enabled = false;
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.sidebar.team.menu.wiki");
  state.enabled = true;
  state.error = true;
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.sidebar.team.menu.wiki");
});

it("does not extend the Wiki journey to organizations", () => {
  expect(renderToStaticMarkup(<Menu kind="organization" />)).not.toContain("rework.sidebar.team.menu.wiki");
  expect(state.query).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ skip: true }));
});

it("offers a project's overview only once it is known to follow a process", () => {
  expect(renderToStaticMarkup(<Menu kind="project" />)).toContain("rework.processes.nav.overview");
  expect(state.processOf).toHaveBeenLastCalledWith("selected-space");
  state.process = { hasProcess: false, settled: true };
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.processes.nav.overview");
  state.process = { hasProcess: undefined, settled: false };
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.processes.nav.overview");
  // Only a project is asked.
  expect(renderToStaticMarkup(<Menu kind="team" />)).not.toContain("rework.processes.nav.overview");
  expect(state.processOf).toHaveBeenLastCalledWith(undefined);
});
