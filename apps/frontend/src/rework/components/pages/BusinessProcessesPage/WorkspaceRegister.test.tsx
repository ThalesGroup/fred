// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceRegister, WorkspaceAssistantAction } from "./WorkspaceRegister";
import type { ManagedAgentInstanceSummary, WorkspaceDetail } from "../../../../slices/controlPlane/controlPlaneOpenApi";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  reset: vi.fn(),
  query: vi.fn(),
  agents: [] as ManagedAgentInstanceSummary[],
  nextCursor: null as string | null,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => ({ allowed: true, offered: true }) }));
vi.mock("../../../../security/KeycloakService", () => ({ KeyCloakService: { GetUserId: () => "bob" } }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useBpResetWorkspaceMutation: () => [mocks.reset, {}],
  useBpRecordWorkspaceDecisionMutation: () => [vi.fn(), {}],
  useListAgentInstancesQuery: (args: unknown) => {
    mocks.query(args);
    return { currentData: { items: mocks.agents, next_cursor: mocks.nextCursor } };
  },
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useWikiPagesQuery: () => ({ currentData: { pages: [] } }),
  useSpaceMembersQuery: () => ({ currentData: { items: [] } }),
}));
vi.mock("./WorkspaceStateEditor", () => ({ WorkspaceStateEditor: () => null }));
vi.mock("./WorkspaceSummary", () => ({ WorkspaceSummary: () => null }));

let root: Root;
let container: HTMLDivElement;
const detail = (): WorkspaceDetail => ({
  instance_id: "instance-one",
  definition: {
    id: "method",
    version: 1,
    schema_version: 1,
    title: "A supplied method",
    sources: [],
    contexts: [{ id: "review", title: "Supplier review", purpose: "", origin: "proposal", references: [] }],
    roles: [{ id: "lead", title: "Capture Leader", description: "", origin: "proposal", references: [] }],
    case_fields: [],
    documents: [],
    guidance: [],
    questions: [],
    workspace: { origin: "proposal", references: [], folders: [], pages: [] },
  },
  state: { contexts: [], fields: [], roles: [], evidence: [], questions: [] },
  framework_source: { space_id: "team", page_id: "method-page", revision_id: "published" },
  source_content_md: "",
  revision: 1,
  folders: [],
  pages: [],
  created_by: "bob",
  created_at: "2026-12-06T12:00:00Z",
  decisions: [],
  issues: [],
  evidence_documents: [],
});
const assistant = (id: string, selected = true) =>
  ({
    agent_instance_id: id,
    display_name: id,
    status: "enabled",
    preparation_state: "ready",
    selected_capability_ids: selected ? ["business_process"] : [],
  }) as ManagedAgentInstanceSummary;
function render(value = detail()) {
  act(() => root.render(<WorkspaceRegister spaceId="atlas" detail={value} onReload={vi.fn()} />));
}
function primary() {
  return Array.from(container.querySelectorAll("button")).find((button) =>
    ["rework.workspace.checkIn", "rework.workspace.chooseAssistant"].includes(button.textContent ?? ""),
  )!;
}
beforeEach(() => {
  mocks.agents = [assistant("organizer")];
  mocks.nextCursor = null;
  mocks.navigate.mockClear();
  mocks.reset.mockReset();
  mocks.query.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("does not infer a stage or business role from the available method", () => {
  render();
  const summary = container.querySelector("dl")!;
  expect(summary.textContent).toContain("rework.workspace.toConfirm");
  expect(summary.textContent).toContain("rework.workspace.unassigned");
  expect(summary.textContent).not.toContain("Capture Leader");
  expect(summary.textContent).not.toContain("Supplier review");
  expect(container.querySelectorAll("details[open]")).toHaveLength(0);
});
it("shows declared contexts and only the authenticated person's assigned role", () => {
  const value = detail();
  value.state.contexts = ["review"];
  value.state.roles = [{ role_id: "lead", user_id: "alice" }];
  render(value);
  expect(container.querySelector("dl")!.textContent).toContain("Supplier review");
  expect(container.querySelector("dl")!.textContent).not.toContain("Capture Leader");
  value.state.roles = [{ role_id: "lead", user_id: "bob" }];
  render(value);
  expect(container.querySelector("dl")!.textContent).toContain("Capture Leader");
});
it("opens the sole configured assistant in this project with the existing check-in prompt flow", () => {
  mocks.agents.push(assistant("unrelated", false));
  render();
  act(() => primary().click());
  expect(mocks.query).toHaveBeenCalledWith({ spaceId: "atlas" });
  expect(mocks.navigate).toHaveBeenCalledWith("/team/atlas/managed-chat/organizer", {
    state: { initialPrompt: "rework.workspace.checkInPrompt" },
  });
});
it.each(["pending", "pagination", "disabled"])("keeps assistant choice explicit when %s", (mode) => {
  if (mode === "pending") mocks.agents[0].preparation_state = "pending";
  if (mode === "pagination") mocks.nextCursor = "next";
  if (mode === "disabled") mocks.agents[0].status = "disabled";
  render();
  act(() => primary().click());
  expect(mocks.navigate).toHaveBeenCalledWith("/team/atlas/agents");
});

it("offers eligible assistant names before starting the organization dialogue", () => {
  mocks.agents.push(assistant("another"), assistant("unrelated", false));
  act(() => root.render(<WorkspaceAssistantAction spaceId="atlas" author />));
  act(() => container.querySelector("button")!.click());
  expect(mocks.navigate).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("another");
  expect(dialog.textContent).not.toContain("unrelated");
  const choice = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "another")!;
  act(() => choice.click());
  expect(mocks.navigate).toHaveBeenCalledWith("/team/atlas/managed-chat/another", {
    state: { initialPrompt: "rework.workspace.organizePrompt" },
  });
});

function button(label: string, scope: ParentNode = container) {
  return Array.from(scope.querySelectorAll("button")).find((item) => item.textContent === label)!;
}
it("starts an edit of the saved organization through the existing assistant dialogue", () => {
  render();
  act(() => button("rework.workspace.editOrganization").click());
  expect(mocks.navigate).toHaveBeenCalledWith("/team/atlas/managed-chat/organizer", {
    state: { initialPrompt: "rework.workspace.editOrganizationPrompt" },
  });
});
it("requires confirmation before clearing the register and sends frozen instance/revision preconditions", async () => {
  mocks.reset.mockReturnValue({ unwrap: () => Promise.resolve() });
  render();
  act(() => button("rework.workspace.reset").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("rework.workspace.resetHelp");
  expect(mocks.reset).not.toHaveBeenCalled();
  await act(async () => button("rework.workspace.reset", dialog).click());
  expect(mocks.reset).toHaveBeenCalledWith({
    spaceId: "atlas",
    resetWorkspace: {
      expected_instance_id: "instance-one",
      expected_revision: 1,
    },
  });
  expect(mocks.navigate).toHaveBeenCalledWith("/team/atlas/agents", { replace: true });
});
it("disables an open reset confirmation if a different organization arrives", () => {
  render();
  act(() => button("rework.workspace.reset").click());
  render({ ...detail(), instance_id: "instance-two" });
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(button("rework.workspace.reset", dialog).disabled).toBe(true);
  expect(dialog.textContent).toContain("rework.workspace.conflict");
  expect(mocks.reset).not.toHaveBeenCalled();
});
it("keeps a failed reset visible without navigating or pretending it succeeded", async () => {
  mocks.reset.mockReturnValue({ unwrap: () => Promise.reject({ status: 409 }) });
  render();
  act(() => button("rework.workspace.reset").click());
  const dialog = document.querySelector('[role="dialog"]')!;
  await act(async () => button("rework.workspace.reset", dialog).click());
  expect(dialog.textContent).toContain("rework.workspace.conflict");
  expect(mocks.navigate).not.toHaveBeenCalled();
});
