// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// "Ajuster" opens the editor on the server's saved draft, closing saves the last
// typing at once, and a draft left in conflict reopens instead of doing nothing.
// Opening an activity's agent starts the activity silently. Without a process, a project
// has no overview, unless its settings asked it to write a process of the project's own.
// The server is a fake keeping the draft and its revision; the heavy children are stubs.

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SPEC_EXAMPLE_YAML } from "./process.testUtils";
import type { ApplyProcessRequest, ProcessApplyPreview } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { ProcessRoleEditing } from "./ProcessRoleAssign";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({
  revision: 3,
  yaml: "",
  saves: [] as { spaceId: string; yaml: string; base: number }[],
  projects: {} as Record<string, { revision: number; yaml: string }>,
  holdNextSave: undefined as Promise<void> | undefined,
  reloads: [] as string[],
  failReloads: 0,
  // The project has no process: the server answers 404.
  missing: false,
  // The project shown, and whether the server has answered for it yet.
  project: "project-1",
  fetching: false,
  rolePatches: [] as Record<string, string[]>[],
  preview: undefined as ProcessApplyPreview | undefined,
  applications: [] as ApplyProcessRequest[],
  applyConflict: false,
}));
const access = vi.hoisted(() => ({ settled: true, offered: true, visible: true, allowed: true }));
const toast = vi.hoisted(() => ({ showWarn: vi.fn(), showSuccess: vi.fn(), notifyApiError: vi.fn() }));
const acted = vi.hoisted(() => ({ requests: [] as { action: string; target: string | null }[] }));
const navigate = vi.hoisted(() => vi.fn());
const location = vi.hoisted(() => ({ pathname: "/team/project-1/overview", state: null as unknown }));

const projectProcess = (spaceId = server.project) => ({
  source_definition_id: null,
  source_version: null,
  draft_valid: true,
  draft_differs: false,
  applied_yaml: SPEC_EXAMPLE_YAML,
  applied_revision: 1,
  draft_yaml: (server.projects[spaceId] ?? server).yaml,
  draft_revision: (server.projects[spaceId] ?? server).revision,
  draft_diagnostics: [],
  role_assignments: { lead: ["alice", "bob"], reviewer: ["carol"] },
  state_revision: 1,
  status: "running",
  view: {
    status: "running",
    current_phase: null,
    phases_done: 0,
    phases_total: 0,
    work: [],
    deliverables: [],
    checkpoints: [],
  },
  agents: [],
  journal: [],
  linked_documents: [],
  folders: {},
  wiki_pages: {},
});
// The page's cached process: the draft as it was before the last saves.
const cached = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({
  useParams: () => ({ teamId: server.project }),
  useNavigate: () => navigate,
  useLocation: () => location,
  Navigate: ({ to }: { to: string }) => <span>{`navigate:${to}`}</span>,
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showWarn: toast.showWarn, showSuccess: toast.showSuccess }),
}));
vi.mock("@core/hooks/useApiErrorToast.ts", () => ({
  useApiErrorToast: () => ({ notifyApiError: toast.notifyApiError }),
}));
vi.mock("@core/hooks/useSpaceAccess", () => ({ useSpaceAccess: () => access }));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => {
  const unwrapped = <T,>(value: () => Promise<T>) => ({ unwrap: value });
  const mutation = () => [vi.fn(() => unwrapped(() => new Promise(() => undefined))), { isLoading: false }];
  const listed = () => ({ currentData: { items: [] } });
  return {
    enhancedControlPlaneApi: { util: { upsertQueryData: vi.fn() } },
    // While it fetches another project, RTK keeps the previous `data` but no `currentData`.
    useProcessGetProjectQuery: ({ spaceId }: { spaceId: string }) => ({
      currentData: server.fetching || server.missing ? undefined : cached.current,
      data: cached.current,
      isLoading: false,
      isFetching: server.fetching,
      isError: !server.fetching && server.missing,
      error: !server.fetching && server.missing ? { status: 404 } : undefined,
      refetch: () =>
        unwrapped(async () => {
          server.reloads.push(spaceId);
          if (server.failReloads > 0) {
            server.failReloads -= 1;
            throw { status: 503 };
          }
          return projectProcess(spaceId);
        }),
    }),
    useProcessSaveProjectDraftMutation: () => [
      ({
        spaceId,
        saveProcessDraftRequest,
      }: {
        spaceId: string;
        saveProcessDraftRequest: { yaml: string; base_revision: number };
      }) =>
        unwrapped(async () => {
          const project = server.projects[spaceId] ?? server;
          const hold = server.holdNextSave;
          server.holdNextSave = undefined;
          if (hold) await hold;
          if (saveProcessDraftRequest.base_revision !== project.revision) throw { status: 409 };
          server.saves.push({
            spaceId,
            yaml: saveProcessDraftRequest.yaml,
            base: saveProcessDraftRequest.base_revision,
          });
          project.revision += 1;
          project.yaml = saveProcessDraftRequest.yaml;
          return { draft_revision: project.revision, draft_valid: true, diagnostics: [] };
        }),
      { isLoading: false },
    ],
    useListAgentInstancesQuery: listed,
    useListInheritedAgentInstancesQuery: listed,
    useSpaceMembersQuery: listed,
    useMySpacesQuery: () => ({ currentData: [] }),
    useProcessAvailableQuery: () => ({ currentData: undefined, isError: false }),
    useWikiPagesQuery: () => ({ currentData: undefined }),
    // Every action the page sends is refused: a silent start must stay silent.
    useProcessActMutation: () => [
      ({ processActionRequest }: { processActionRequest: { action: string; target: string | null } }) => {
        acted.requests.push(processActionRequest);
        return unwrapped(() => Promise.reject({ status: 500 }));
      },
      { isLoading: false },
    ],
    useProcessApplyMutation: () => [
      ({ applyProcessRequest }: { applyProcessRequest: ApplyProcessRequest }) =>
        unwrapped(async () => {
          server.applications.push(applyProcessRequest);
          if (server.applyConflict) throw { status: 409 };
          return projectProcess();
        }),
      { isLoading: false },
    ],
    useProcessAssignRolesMutation: () => [
      ({
        assignProcessRolesRequest,
      }: {
        assignProcessRolesRequest: { role_assignments: Record<string, string[]> };
      }) => {
        server.rolePatches.push(assignProcessRolesRequest.role_assignments);
        return unwrapped(async () => projectProcess());
      },
      { isLoading: false },
    ],
    useProcessAssociateMutation: mutation,
    useProcessOpenActivityPageMutation: mutation,
    useProcessPreviewApplyMutation: () => [() => unwrapped(async () => server.preview), { isLoading: false }],
    useProcessValidateMutation: mutation,
  };
});
vi.mock("./ProcessEditorHead", () => ({
  ProcessEditorHead: ({ actions }: { actions?: ReactNode }) => <header>{actions}</header>,
  AssistantToggle: () => null,
  processEditorStatus: () => "",
}));
vi.mock("./ProcessEditorPanel", () => ({
  ProcessEditorPanel: ({ yaml, onChange }: { yaml: string; onChange: (text: string, source: "yaml") => void }) => (
    <textarea aria-label="draft" value={yaml} onChange={(event) => onChange(event.target.value, "yaml")} />
  ),
}));
vi.mock("./ProjectProcessView", () => ({
  ProjectProcessView: ({
    onAdjust,
    onLaunchAgent,
    roleEditing,
  }: {
    onAdjust?: () => void;
    roleEditing?: ProcessRoleEditing;
    onLaunchAgent?: (activityKey: string, agent: { ref: string; agent_instance_id: string }) => void;
  }) => (
    <>
      <button type="button" onClick={onAdjust}>
        adjust
      </button>
      <button type="button" onClick={() => roleEditing?.onAssign("lead", ["bob"])}>
        remove Alice
      </button>
      <button type="button" onClick={() => roleEditing?.onAssign("lead", [])}>
        clear lead
      </button>
      {(["rediger", "bpu"] as const).map((key) => (
        <button
          key={key}
          type="button"
          onClick={() => onLaunchAgent?.(key, { ref: "team/redacteur-memoire", agent_instance_id: "agent-1" })}
        >
          {`launch ${key}`}
        </button>
      ))}
    </>
  ),
}));
vi.mock("./ProcessAssistantPanel", () => ({ ProcessAssistantPanel: () => null }));
vi.mock("./LinkDeliverableDialog", () => ({ LinkDeliverableDialog: () => null }));
vi.mock("./ApplyToProjectDialog", () => ({
  ApplyToProjectDialog: ({ onApply }: { onApply: (agents: string[]) => void }) => (
    <button type="button" onClick={() => onApply([])}>
      accept preview
    </button>
  ),
}));
vi.mock("./AssociateProcessDialog", () => ({ AssociateProcessDialog: () => null }));
vi.mock("@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer", () => ({ default: () => null }));

import ProjectOverviewPage from "./ProjectOverviewPage";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  server.revision = 3;
  server.yaml = "first: draft\n";
  server.saves = [];
  server.projects = {};
  server.holdNextSave = undefined;
  server.reloads = [];
  server.failReloads = 0;
  server.missing = false;
  server.project = "project-1";
  server.fetching = false;
  server.rolePatches = [];
  server.preview = undefined;
  server.applications = [];
  server.applyConflict = false;
  Object.assign(access, { settled: true, offered: true, visible: true, allowed: true });
  acted.requests = [];
  navigate.mockClear();
  location.state = null;
  cached.current = projectProcess();
  Object.values(toast).forEach((mock) => mock.mockClear());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<ProjectOverviewPage />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label)!;
const editor = () => container.querySelector<HTMLTextAreaElement>("textarea[aria-label='draft']");
const settle = () => act(async () => await vi.runAllTimersAsync());
const type = (text: string) =>
  act(() => {
    const area = editor()!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
const adjust = async () => {
  act(() => button("adjust").click());
  await settle();
};
const close = async () => {
  act(() => button("rework.processes.project.closeEditor").click());
  await settle();
};

it("reopens on the draft saved at its new revision, the last typing saved on close", async () => {
  await adjust();
  expect(editor()?.value).toBe("first: draft\n");
  // Closed within the typing pause: the text is still saved, at once.
  type("second: draft\n");
  await close();
  expect(editor()).toBeNull();
  expect(server.saves).toEqual([{ spaceId: "project-1", yaml: "second: draft\n", base: 3 }]);

  // The cache still holds revision 3: Ajuster opens on the server's revision 4.
  await adjust();
  expect(editor()?.value).toBe("second: draft\n");
  type("third: draft\n");
  await settle();
  expect(server.saves).toEqual([
    { spaceId: "project-1", yaml: "second: draft\n", base: 3 },
    { spaceId: "project-1", yaml: "third: draft\n", base: 4 },
  ]);
  expect(toast.showWarn).not.toHaveBeenCalled();
});

it("reopens a draft left in conflict even when its first reload failed", async () => {
  await adjust();
  // Someone else saved meanwhile, and the reload after the conflict fails.
  server.revision = 9;
  server.yaml = "theirs: draft\n";
  server.failReloads = 1;
  type("mine: draft\n");
  await close();
  expect(toast.showWarn).toHaveBeenCalledTimes(1);
  expect(server.saves).toEqual([]);

  await adjust();
  expect(editor()?.value).toBe("theirs: draft\n");
  type("mine again\n");
  await settle();
  expect(server.saves).toEqual([{ spaceId: "project-1", yaml: "mine again\n", base: 9 }]);
});

it.each([false, true])("keeps pending saves with their project on route reuse (inflight: %s)", async (inflight) => {
  server.projects["project-2"] = { revision: 3, yaml: "other: draft\n" };
  await adjust();
  let respond!: () => void;
  server.holdNextSave = new Promise<void>((resolve) => (respond = resolve));
  type("first project: saved\n");
  if (inflight) {
    await settle();
    // Another edit waits behind the first request while its response is delayed.
    type("first project: latest\n");
  }

  // React reuses the same route component with a different project parameter.
  server.project = "project-2";
  cached.current = projectProcess();
  act(() => root.render(<ProjectOverviewPage />));
  expect(editor()).toBeNull();
  await adjust();
  expect(editor()?.value).toBe("other: draft\n");
  type("second project: saved\n");
  await settle();
  expect(server.saves).toEqual([{ spaceId: "project-2", yaml: "second project: saved\n", base: 3 }]);

  // The old response and its queued save must not alter the new editor or revision.
  await act(async () => respond());
  await settle();
  expect(editor()?.value).toBe("second project: saved\n");
  expect(server.yaml).toBe(inflight ? "first project: latest\n" : "first project: saved\n");
  expect(server.saves.filter(({ spaceId }) => spaceId === "project-1")).toEqual([
    { spaceId: "project-1", yaml: "first project: saved\n", base: 3 },
    ...(inflight ? [{ spaceId: "project-1", yaml: "first project: latest\n", base: 4 }] : []),
  ]);
  type("second project: latest\n");
  await close();
  expect(server.saves[server.saves.length - 1]).toEqual({
    spaceId: "project-2",
    yaml: "second project: latest\n",
    base: 4,
  });
  expect(toast.showWarn).not.toHaveBeenCalled();
});

it.each([409, 503])("reports a late %s save failure without reloading the departed project", async (status) => {
  server.projects["project-2"] = { revision: 3, yaml: "other: draft\n" };
  await adjust();
  let reject!: (error: unknown) => void;
  server.holdNextSave = new Promise<void>((_, fail) => (reject = fail));
  type("first project: unsaved\n");
  await settle();

  server.project = "project-2";
  cached.current = projectProcess();
  act(() => root.render(<ProjectOverviewPage />));
  await adjust();
  server.reloads = [];
  await act(async () => reject({ status }));
  await settle();

  expect(server.reloads).toEqual([]);
  expect(toast.showWarn).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
  expect(toast.notifyApiError).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
  expect(editor()?.value).toBe("other: draft\n");
  type("second project: saved\n");
  await close();
  expect(server.saves).toEqual([{ spaceId: "project-2", yaml: "second project: saved\n", base: 3 }]);
});

it("starts an activity still to do when its agent opens, silently, and never one already done", async () => {
  const process = projectProcess();
  const work = (key: string, number: string, status: "todo" | "done", actions: string[]) => ({
    key,
    number,
    status,
    after: [],
    locked_by: [],
    required_done: 0,
    required_total: 0,
    actions,
    inputs: [],
  });
  cached.current = {
    ...process,
    view: {
      ...process.view,
      work: [
        work("memoire", "1", "todo", []),
        work("rediger", "1.1", "todo", ["finish_activity", "skip_activity"]),
        work("chiffrage", "2", "done", []),
        work("bpu", "2.1", "done", ["reopen_activity"]),
      ],
    },
  };
  act(() => root.render(<ProjectOverviewPage />));
  act(() => button("launch rediger").click());
  await settle();
  expect(acted.requests).toEqual([expect.objectContaining({ action: "start_activity", target: "rediger" })]);
  expect(navigate).toHaveBeenCalledWith("/team/project-1/managed-chat/agent-1", expect.anything());
  // The refusal is never shown: the conversation is what the person asked for.
  expect(toast.notifyApiError).not.toHaveBeenCalled();
  expect(toast.showWarn).not.toHaveBeenCalled();

  act(() => button("launch bpu").click());
  await settle();
  expect(acted.requests).toHaveLength(1);
  expect(navigate).toHaveBeenCalledTimes(2);
});

it("sends a project without a process to its agents, whoever the person", () => {
  server.missing = true;
  for (const allowed of [false, true]) {
    Object.assign(access, { offered: allowed, visible: allowed, allowed });
    act(() => root.render(<ProjectOverviewPage />));
    expect(container.textContent).toBe("navigate:/team/project-1/agents");
  }
});

it("opens the editor on a process of the project's own when its settings ask, once", () => {
  server.missing = true;
  location.state = { createOwnProcess: true };
  act(() => root.unmount());
  root = createRoot(container);
  act(() => root.render(<ProjectOverviewPage />));
  expect(editor()).not.toBeNull();
  expect(editor()!.value).toBe("");
  // The request is taken: a reload shows the overview.
  expect(navigate).toHaveBeenCalledWith("/team/project-1/overview", { replace: true, state: null });
});

it("waits for the answer about another project before sending a reader to its agents", () => {
  Object.assign(access, { offered: false, visible: false, allowed: false });
  act(() => root.render(<ProjectOverviewPage />));
  // Another project on the same route: its answer has not come yet.
  server.project = "project-2";
  server.fetching = true;
  server.missing = true;
  act(() => root.render(<ProjectOverviewPage />));
  expect(container.textContent).not.toContain("navigate:");
  expect(container.textContent).not.toContain("rework.processes.project.noProcess");
  server.fetching = false;
  act(() => root.render(<ProjectOverviewPage />));
  expect(container.textContent).toBe("navigate:/team/project-2/agents");
});

it("sends only the changed role, keeping an explicit empty list when clearing it", async () => {
  act(() => button("remove Alice").click());
  await settle();
  expect(server.rolePatches).toEqual([{ lead: ["bob"] }]);
  act(() => button("clear lead").click());
  await settle();
  expect(server.rolePatches).toEqual([{ lead: ["bob"] }, { lead: [] }]);
});

it.each([false, true])("applies only the reviewed preview and never retries a conflict (%s)", async (conflict) => {
  server.yaml = "schema: 2\nkey: simple\nname: Simple\nphases:\n  - { key: work, name: Work }\n";
  cached.current = projectProcess();
  server.preview = {
    draft_revision: 3,
    state_revision: 7,
    plan: { direct: [], to_confirm: [], agents_to_create: [], team_agents: [] },
    corpus: { folders_created: 0, folders_renamed: 1, pages_created: 0, pages_renamed: 0 },
  };
  server.applyConflict = conflict;
  act(() => root.render(<ProjectOverviewPage />));
  await adjust();
  await act(async () => button("rework.processes.apply.confirm").click());
  expect(button("accept preview")).toBeDefined();
  // The cached view's state_revision is 1; the accepted one is the preview's 7.
  await act(async () => button("accept preview").click());
  expect(server.applications).toEqual([
    {
      base_revision: 3,
      expected_state_revision: 7,
      expected_plan: server.preview.plan,
      expected_corpus: server.preview.corpus,
      create_agents: [],
    },
  ]);
  expect(button("accept preview")).toBeUndefined();
  if (conflict) expect(toast.showWarn).toHaveBeenCalledTimes(1);
  else expect(toast.showSuccess).toHaveBeenCalledTimes(1);
});
