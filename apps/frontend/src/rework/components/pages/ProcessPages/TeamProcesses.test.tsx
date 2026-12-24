// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A team process exists from its first change: "Nouveau processus" opens an
// empty editor, and only typing or a first message to the assistant creates the
// draft. An editor deletes a process after a confirmation naming the projects
// that keep using it. The server is a fake; the heavy children are stubs.

import type { ProcessAssistantPanelProps } from "./ProcessAssistantPanel";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const server = vi.hoisted(() => ({
  checking: false,
  created: [] as string[],
  saves: [] as { id: string; yaml: string; base: number }[],
  archived: [] as string[],
  processId: "new",
  navigate: vi.fn(),
  assistant: {} as Partial<ProcessAssistantPanelProps>,
  yaml: "",
  list: [] as unknown[],
  revision: 0,
  warn: vi.fn(),
}));

const detail = (id: string, yaml: string, revision: number) => ({
  agents: [],
  description: null,
  diagnostics: [],
  draft_revision: revision,
  draft_valid: false,
  draft_yaml: yaml,
  id,
  key: null,
  name: "",
  published_yaml: null,
  updated_at: "2026-12-15T10:00:00Z",
  versions: [],
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join("|")}` : key),
  }),
}));
vi.mock("react-router-dom", () => ({
  useParams: () => ({ teamId: "team-1", processId: server.processId }),
  useNavigate: () => server.navigate,
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showWarn: server.warn, showSuccess: vi.fn() }),
}));
vi.mock("@core/hooks/useApiErrorToast.ts", () => ({ useApiErrorToast: () => ({ notifyApiError: vi.fn() }) }));
vi.mock("@core/hooks/useSpaceAccess", () => ({
  useSpaceAccess: () => ({ allowed: !server.checking, offered: true, visible: true }),
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => {
  const unwrapped = <T,>(value: () => Promise<T>) => ({ unwrap: value });
  return {
    useProcessListQuery: () => ({ currentData: server.list, isLoading: false, isError: false }),
    // Once the address names the draft, the server answers with what it holds.
    useProcessGetQuery: ({ processId }: { processId: string }, options: { skip?: boolean }) => {
      if (options.skip) return { currentData: undefined, isFetching: false, isError: false };
      if (processId === "new") throw new Error("a new process is not read from the server");
      return { currentData: detail(processId, server.yaml, server.revision), isFetching: false, isError: false };
    },
    useLazyProcessGetQuery: () => [
      ({ processId }: { processId: string }) => unwrapped(async () => detail(processId, server.yaml, server.revision)),
    ],
    useListAgentInstancesQuery: () => ({ currentData: { items: [] } }),
    useProcessCreateMutation: () => [
      ({ createProcessRequest }: { createProcessRequest: { yaml: string } }) =>
        unwrapped(async () => {
          server.created.push(createProcessRequest.yaml);
          server.revision = 1;
          return detail("created-1", createProcessRequest.yaml, 1);
        }),
      { isLoading: false },
    ],
    useProcessSaveDraftMutation: () => [
      ({
        processId,
        saveProcessDraftRequest,
      }: {
        processId: string;
        saveProcessDraftRequest: { yaml: string; base_revision: number };
      }) =>
        unwrapped(async () => {
          if (saveProcessDraftRequest.base_revision !== server.revision) throw { status: 409 };
          server.saves.push({
            id: processId,
            yaml: saveProcessDraftRequest.yaml,
            base: saveProcessDraftRequest.base_revision,
          });
          server.revision += 1;
          return { draft_revision: server.revision, draft_valid: false, diagnostics: [] };
        }),
      { isLoading: false },
    ],
    useProcessPublishMutation: () => [vi.fn(), { isLoading: false }],
    useProcessArchiveMutation: () => [
      ({ processId }: { processId: string }) =>
        unwrapped(async () => {
          server.archived.push(processId);
        }),
      { isLoading: false },
    ],
  };
});
vi.mock("@shared/molecules/PageHeader/PageHeader", () => ({
  default: ({ actions }: { actions?: ReactNode }) => <header>{actions}</header>,
}));
vi.mock("./ProcessEditorHead", () => ({
  ProcessEditorHead: ({ actions }: { actions?: ReactNode }) => <header>{actions}</header>,
  AssistantToggle: ({ assistant }: { assistant: { show: () => void } }) => (
    <button onClick={assistant.show}>Assistant</button>
  ),
  processEditorStatus: () => "",
}));
vi.mock("./ProcessEditorPanel", () => ({
  ProcessEditorPanel: ({
    mode,
    yaml,
    onChange,
  }: {
    mode: string;
    yaml: string;
    onChange: (text: string, source: "view") => void;
  }) =>
    mode === "view" ? (
      <section aria-label="view" />
    ) : (
      <textarea aria-label="draft" value={yaml} onChange={(event) => onChange(event.target.value, "view")} />
    ),
}));
vi.mock("./ProcessAssistantPanel", () => ({
  ProcessAssistantPanel: (props: ProcessAssistantPanelProps) => {
    server.assistant = props;
    return <aside hidden={!props.open} />;
  },
}));

import ProcessEditorPage from "./ProcessEditorPage";
import TeamProcessesPage from "./TeamProcessesPage";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  server.checking = false;
  server.created = [];
  server.saves = [];
  server.archived = [];
  server.processId = "new";
  server.navigate.mockClear();
  server.assistant = {};
  server.yaml = "";
  server.list = [];
  server.revision = 0;
  server.warn.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
const type = (text: string) =>
  act(() => {
    const area = container.querySelector<HTMLTextAreaElement>("textarea[aria-label='draft']")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });

const openYaml = async () => {
  const yaml = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "rework.processes.editor.tabYaml",
  )!;
  act(() => yaml.click());
  await settle();
};

const flow = "name: Review\nphases:\n  - key: review\n    name: Review\n";

it("opens an existing flow on the view, with the assistant a click away", async () => {
  server.processId = "review";
  server.yaml = flow;
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  expect(container.querySelector('[aria-label="view"]')).not.toBeNull();
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.querySelector("aside")).toBeNull();
  const toggle = [...container.querySelectorAll("button")].find((button) => button.textContent === "Assistant")!;
  act(() => toggle.click());
  expect(container.querySelector("aside")?.hidden).toBe(false);
  await openYaml();
  expect(container.querySelector("textarea")?.value).toBe(flow);
  const view = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "rework.processes.editor.tabView",
  )!;
  act(() => view.click());
  expect(container.querySelector('[aria-label="view"]')).not.toBeNull();
  expect(server.saves).toEqual([]);
});

it("keeps the YAML editor stable while typing a first flow manually", async () => {
  act(() => root.render(<ProcessEditorPage />));
  await openYaml();
  const editor = container.querySelector("textarea");
  type(flow);
  await settle();
  expect(container.querySelector("textarea")).toBe(editor);
  expect(container.querySelector("aside")?.hidden).toBe(true);
  type("phases: [");
  await settle();
  expect(container.textContent).toContain("rework.processes.editor.tabView");
  expect(container.querySelector("textarea")).toBe(editor);
});

it("retains the assistant while a permission recheck prevents a new turn", async () => {
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  const panel = container.querySelector("aside");
  expect(panel).not.toBeNull();
  server.checking = true;
  act(() => root.render(<ProcessEditorPage />));
  expect(container.querySelector("aside")).toBe(panel);
  await expect(server.assistant.beforeTurn!()).resolves.toBe(false);
  expect(server.created).toEqual([]);
});

it("opens a new process without creating it, and creates it with the first change", async () => {
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  expect(server.assistant.primary).toBe(true);
  expect(container.querySelector("textarea, section")).toBeNull();
  expect(container.textContent).not.toContain("rework.processes.publish.title");
  await openYaml();
  expect(container.querySelector("textarea")?.value).toBe("");
  expect(server.created).toEqual([]);

  type("schema: 2\n");
  await settle();
  expect(server.created).toEqual(["schema: 2\n"]);
  expect(server.navigate).toHaveBeenCalledWith("/team/team-1/processes/created-1", { replace: true });
  expect(server.assistant.processId).toBe("created-1");

  // Later changes save on the draft created, from its revision.
  type("schema: 2\nkey: offer\n");
  await settle();
  expect(server.created).toHaveLength(1);
  expect(server.saves).toEqual([{ id: "created-1", yaml: "schema: 2\nkey: offer\n", base: 1 }]);
  await expect(server.assistant.ensureProcess!()).resolves.toBe("created-1");

  // The address now names the draft: the same editor goes on, its text kept.
  server.processId = "created-1";
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  expect(container.querySelector("textarea")?.value).toBe("schema: 2\nkey: offer\n");
  type("schema: 2\nkey: offers\n");
  await settle();
  expect(server.saves[server.saves.length - 1]).toEqual({ id: "created-1", yaml: "schema: 2\nkey: offers\n", base: 2 });
  expect(server.warn).not.toHaveBeenCalled();
});

it("keeps typing in order while the assistant creates the draft", async () => {
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  await openYaml();
  let created: Promise<string> = Promise.resolve("");
  await act(async () => {
    created = server.assistant.ensureProcess!();
    const area = container.querySelector<HTMLTextAreaElement>("textarea[aria-label='draft']")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "schema: 2\n");
    area.dispatchEvent(new Event("input", { bubbles: true }));
    await created;
  });
  await settle();
  await expect(created).resolves.toBe("created-1");
  expect(server.created).toHaveLength(1);
  expect(server.warn).not.toHaveBeenCalled();
  expect(server.saves[server.saves.length - 1]?.yaml ?? server.created[0]).toBe("schema: 2\n");
});

it("creates the draft once for a first message to the assistant", async () => {
  act(() => root.render(<ProcessEditorPage />));
  await settle();
  expect(server.assistant.processId).toBeUndefined();
  let first: Promise<string> = Promise.resolve("");
  let second: Promise<string> = Promise.resolve("");
  await act(async () => {
    first = server.assistant.ensureProcess!();
    second = server.assistant.ensureProcess!();
    await Promise.all([first, second]);
  });
  await expect(first).resolves.toBe("created-1");
  await expect(second).resolves.toBe("created-1");
  expect(server.created).toEqual([""]);
  const panel = container.querySelector("aside");
  server.processId = "created-1";
  act(() => root.render(<ProcessEditorPage />));
  expect(server.assistant.primary).toBe(true);
  expect(container.querySelector("section")).toBeNull();
  server.yaml = flow;
  act(() => server.assistant.onBusyChange!(true));
  act(() => server.assistant.onBusyChange!(false));
  await settle();
  expect(container.querySelector("section")).not.toBeNull();
  expect(container.querySelector("aside")).toBe(panel);
  expect(server.assistant.open).toBe(true);
  expect(server.assistant.primary).toBe(false);
  expect(container.textContent).toContain("rework.processes.publish.title");
});

it("opens the editor from the list without creating anything", () => {
  act(() => root.render(<TeamProcessesPage />));
  const create = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.endsWith("rework.processes.list.create"),
  )!;
  act(() => create.click());
  expect(server.navigate).toHaveBeenCalledWith("/team/team-1/processes/new");
  expect(server.created).toEqual([]);
});

it("deletes a process after a confirmation saying its projects keep it", async () => {
  server.list = [
    {
      id: "p-1",
      key: "offer",
      name: "Réponse à appel d'offres",
      description: null,
      latest_version: 2,
      draft_changed_since_publish: false,
      draft_valid: true,
      phases_count: 4,
      agents_count: 2,
      projects_count: 3,
      updated_at: "2026-12-15T10:00:00Z",
    },
  ];
  act(() => root.render(<TeamProcessesPage />));
  const more = container.querySelector<HTMLButtonElement>(
    'button[aria-label="rework.processes.list.actions:Réponse à appel d\'offres"]',
  )!;
  // A real press: the menu takes the focus only after a user action, never on a bare
  // click() whose timing would depend on how long ago the test page was created.
  act(() => {
    more.focus();
    more.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    more.click();
  });
  // The menu takes the focus; the tile does not open.
  const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
  await vi.waitFor(() => expect(document.activeElement).toBe(listbox));
  expect(server.navigate).not.toHaveBeenCalled();
  act(() => {
    listbox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  act(() => {
    listbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(server.navigate).not.toHaveBeenCalled();
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("rework.processes.list.deleteMessage:3");
  // The focus moves into the dialog, on the safe choice.
  expect(dialog.contains(document.activeElement)).toBe(true);
  const confirm = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "rework.processes.list.deleteConfirm",
  )!;
  server.checking = true;
  act(() => root.render(<TeamProcessesPage />));
  expect(confirm.disabled).toBe(true);
  await act(async () => confirm.click());
  expect(server.archived).toEqual([]);
  server.checking = false;
  act(() => root.render(<TeamProcessesPage />));
  expect(confirm.disabled).toBe(false);
  await act(async () => confirm.click());
  expect(server.archived).toEqual(["p-1"]);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  // The tile itself still opens the process.
  const open = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Réponse à appel d'offres",
  )!;
  act(() => open.click());
  expect(server.navigate).toHaveBeenCalledWith("/team/team-1/processes/p-1");
});
