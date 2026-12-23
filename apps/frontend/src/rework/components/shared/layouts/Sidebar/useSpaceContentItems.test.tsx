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
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSpaceKnowledgeBasesQuery: () => ({ currentData: [], isError: false }),
  useWikiAvailabilityQuery: (args: unknown, options: { skip: boolean }) => {
    state.query(args, options);
    return { currentData: options.skip ? undefined : { enabled: state.enabled }, isError: state.error };
  },
}));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({ useTeamCapabilities: () => ({}) }));
vi.mock("@rework/features/applications/useTeamApplications.ts", () => ({ useTeamApplications: () => ({}) }));
vi.mock("../../../../../hooks/useFrontendProperties.ts", () => ({
  useFrontendProperties: () => ({ agentIconName: "smart_toy", agentsNicknamePlural: "Agents" }),
}));
function Menu({
  kind,
  canRead = true,
  hasProcess = true,
}: {
  kind: MySpace["kind"];
  canRead?: boolean;
  hasProcess?: boolean;
}) {
  const items = useSpaceContentItems({
    teamId: "selected-space",
    space: { id: "selected-space", kind, has_process: hasProcess } as MySpace,
    canReadContent: canRead,
    canManageContent: false,
    isPersonalTeam: kind === "personal",
  });
  return (
    <>
      {[...items.primary, ...items.context, ...items.secondary].map((item) => (
        <span key={item.label}>{item.label}</span>
      ))}
    </>
  );
}
beforeEach(() => {
  state.enabled = true;
  state.error = false;
  state.query.mockClear();
});
it.each(["team", "project", "personal", "organization"] as const)(
  "asks for the selected %s's own Wiki availability",
  (kind) => {
    expect(renderToStaticMarkup(<Menu kind={kind} />)).toContain("rework.sidebar.team.menu.wiki");
    expect(state.query).toHaveBeenCalledWith({ spaceId: "selected-space" }, expect.objectContaining({ skip: false }));
  },
);
it("does not offer Wiki without read rights, enablement or a successful availability check", () => {
  expect(renderToStaticMarkup(<Menu kind="project" canRead={false} />)).not.toContain("rework.sidebar.team.menu.wiki");
  expect(state.query).toHaveBeenLastCalledWith({ spaceId: "selected-space" }, expect.objectContaining({ skip: true }));
  state.enabled = false;
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.sidebar.team.menu.wiki");
  state.enabled = true;
  state.error = true;
  expect(renderToStaticMarkup(<Menu kind="project" />)).not.toContain("rework.sidebar.team.menu.wiki");
});

it("offers organization agents according to read rights", () => {
  expect(renderToStaticMarkup(<Menu kind="organization" />)).toContain("Agents");
  expect(renderToStaticMarkup(<Menu kind="organization" canRead={false} />)).not.toContain("Agents");
});

it("offers a project's overview only when it follows a process", () => {
  expect(renderToStaticMarkup(<Menu kind="project" />)).toContain("rework.processes.nav.progress");
  expect(renderToStaticMarkup(<Menu kind="project" hasProcess={false} />)).not.toContain(
    "rework.processes.nav.progress",
  );
  expect(renderToStaticMarkup(<Menu kind="project" canRead={false} />)).not.toContain("rework.processes.nav.progress");
});
