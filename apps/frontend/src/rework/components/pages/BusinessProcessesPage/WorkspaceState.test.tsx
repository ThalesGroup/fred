// @vitest-environment happy-dom
// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceStateEditor, type WorkspaceEditTarget } from "./WorkspaceStateEditor";
import { WorkspaceProjection } from "./WorkspaceProjection";
import type { UpdateWorkspace, WorkspaceDetail } from "../../../../slices/controlPlane/controlPlaneOpenApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  browse: vi.fn(),
  saved: vi.fn(),
  close: vi.fn(),
  workspace: undefined as WorkspaceDetail | undefined,
  version: "current",
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@core/hooks/crossSessionRefresh", () => ({ useRefetchOnWindowFocus: () => {} }));
vi.mock("../../../../slices/controlPlane/controlPlaneOpenApi", () => ({
  useBpWorkspaceQuery: () => ({ currentData: mocks.workspace }),
  useBpUpdateWorkspaceMutation: () => {
    const [isLoading, setLoading] = useState(false);
    return [
      (args: unknown) => {
        setLoading(true);
        const pending = mocks.save(args);
        return { unwrap: () => pending.finally(() => setLoading(false)) };
      },
      { isLoading },
    ];
  },
}));
vi.mock("../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSpaceMembersQuery: () => ({ currentData: { items: [] } }),
  useMySpacesQuery: () => ({ currentData: [{ id: "project", name: "Project", path: ["project"] }] }),
  useLazyEntriesQuery: () => [mocks.browse],
}));

let root: Root;
let container: HTMLDivElement;
const appraisal = (sha256 = "current") => ({
  document_id: "doc",
  sha256,
  category_id: "report",
  context_id: "review",
  status: "validated" as const,
  note: "Reviewed and approved",
});
const detail = (): WorkspaceDetail => ({
  instance_id: "instance",
  revision: 3,
  definition: {
    id: "method",
    version: 1,
    schema_version: 1,
    title: "Project method",
    sources: [],
    contexts: [{ id: "review", title: "Review", purpose: "", origin: "proposal", references: [] }],
    documents: [
      {
        id: "report",
        title: "Report",
        folder: "inputs",
        guidance: "",
        origin: "proposal",
        references: [],
        uses: [{ context: "review", expectation: "expected" }],
      },
    ],
    case_fields: [{ id: "name", title: "Project name", prompt: "", options: [], origin: "proposal", references: [] }],
    roles: [{ id: "lead", title: "Lead", description: "", origin: "proposal", references: [] }],
    questions: [{ id: "ready", text: "Ready?", contexts: [], origin: "proposal", references: [] }],
    guidance: [],
    workspace: { origin: "proposal", references: [], folders: [], pages: [] },
  },
  state: { contexts: ["review"], fields: [], roles: [], evidence: [appraisal()], questions: [] },
  framework_source: { space_id: "team", page_id: "method", revision_id: "published" },
  source_content_md: "",
  folders: [],
  pages: [],
  created_by: "author",
  created_at: "2026-12-01T12:00:00Z",
  decisions: [],
  issues: [],
  evidence_documents: [{ id: "doc", name: "Evidence report", space_id: "project", version: "current" }],
});
beforeEach(() => {
  mocks.browse.mockImplementation(() => ({
    abort: vi.fn(),
    unwrap: async () => ({
      total: 1,
      ancestors: [],
      items: [
        {
          kind: "document",
          data: {
            id: "doc",
            name: "Evidence report",
            space_id: "project",
            folder_id: null,
            sha256: mocks.version,
            mime: "text/plain",
            size: 12,
            created_at: "2026-12-01T12:00:00Z",
            created_by: "author",
            retrievable: true,
            retrievable_pending: false,
          },
        },
      ],
    }),
  }));
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.saved.mockClear();
  mocks.close.mockClear();
  mocks.version = "current";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const button = (label: string) =>
  Array.from(document.querySelectorAll("button")).find((item) => item.textContent === label)!;
async function renderEditor(
  value = detail(),
  target: WorkspaceEditTarget | null = { view: "evidence", categoryId: "report", contextId: "review" },
) {
  await act(async () =>
    root.render(
      <WorkspaceStateEditor
        spaceId="project"
        detail={value}
        target={target ?? undefined}
        onClose={mocks.close}
        onSaved={mocks.saved}
      />,
    ),
  );
}
async function adopt() {
  await act(async () => document.querySelector<HTMLInputElement>('input[aria-label="Evidence report"]')!.click());
  act(() => button("rework.businessProcess.adoptEvidence").click());
}
async function save() {
  await act(async () => button("rework.workspace.save").click());
}
const submitted = () =>
  (mocks.save.mock.calls[mocks.save.mock.calls.length - 1][0] as { updateWorkspace: UpdateWorkspace }).updateWorkspace;

it("retains an exact version's appraisal when selected again, including repeated adoption", async () => {
  await renderEditor();
  await adopt();
  await adopt();
  await save();
  expect(submitted()).toEqual({ expected_instance_id: "instance", expected_revision: 3, state: detail().state });
  expect(mocks.saved).toHaveBeenCalledOnce();
});

it("keeps the inspected version open when another version is removed", async () => {
  const value = detail();
  value.state.evidence = [appraisal("historical"), appraisal()];
  await renderEditor(value);
  const versions = Array.from(document.querySelectorAll("details")).filter(
    (node) => node.querySelector("summary")?.textContent === "rework.businessProcess.version",
  );
  act(() => versions[1].querySelector("summary")!.click());
  expect(versions[1].open).toBe(true);
  act(() => button("rework.businessProcess.remove").click());
  const remaining = document.querySelector("details")!;
  expect(remaining.textContent).toContain("current");
  expect(remaining.open).toBe(true);
  await save();
  expect(submitted().state.evidence).toEqual([appraisal()]);
});

it("preserves historical versions when adopting and saving the current version", async () => {
  const value = detail();
  value.state.evidence = [appraisal("historical")];
  await renderEditor(value);
  await adopt();
  await save();
  expect(submitted().state.evidence).toEqual([
    appraisal("historical"),
    { ...appraisal(), status: "present", note: "" },
  ]);
});

it("uses a fresh appraisal for a new use of the same version", async () => {
  const value = detail();
  value.definition.contexts.push({
    id: "delivery",
    title: "Delivery",
    purpose: "",
    origin: "proposal",
    references: [],
  });
  value.definition.documents[0].uses.push({ context: "delivery", expectation: "expected" });
  await renderEditor(value, { view: "evidence", categoryId: "report", contextId: "delivery" });
  await adopt();
  await save();
  expect(submitted().state.evidence).toEqual([
    appraisal(),
    { ...appraisal(), context_id: "delivery", status: "present", note: "" },
  ]);
});

it.each(["success", "conflict"])(
  "freezes all form and picker controls until a pending save ends in %s",
  async (outcome) => {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise<void>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    await renderEditor(detail(), null);
    await save();
    const dialog = document.querySelector('[role="dialog"]')!;
    const controls = Array.from(
      dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input, textarea, button"),
    );
    expect(controls.length).toBeGreaterThan(10);
    expect(controls.every((control) => control.disabled)).toBe(true);
    act(() => {
      button("rework.businessProcess.remove").click();
      document.querySelector<HTMLInputElement>('input[aria-label="Evidence report"]')!.click();
      button("common.cancel").click();
    });
    expect(document.querySelector("textarea")!.value).toBe("Reviewed and approved");
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.saved).not.toHaveBeenCalled();
    await act(async () => (outcome === "success" ? resolve() : reject({ status: 409 })));
    if (outcome === "success") expect(mocks.saved).toHaveBeenCalledOnce();
    else {
      expect(dialog.textContent).toContain("rework.workspace.conflict");
      expect(document.querySelector("textarea")!.disabled).toBe(false);
      expect(document.querySelector("textarea")!.value).toBe("Reviewed and approved");
      expect(mocks.saved).not.toHaveBeenCalled();
    }
  },
);

it("marks only unavailable or superseded evidence historical in the Wiki projection", () => {
  mocks.workspace = detail();
  mocks.workspace.state.evidence = [
    appraisal("historical"),
    appraisal(),
    { ...appraisal(), document_id: "unavailable" },
  ];
  act(() => root.render(<WorkspaceProjection spaceId="project" view="evidence" />));
  const historical = Array.from(container.querySelectorAll("span")).filter(
    (span) => span.textContent === "rework.workspace.dashboard.historical",
  );
  expect(historical).toHaveLength(2);
  expect(container.textContent).toContain("Reviewed and approved");
  expect(container.querySelector("a")?.getAttribute("href")).toBe("/team/project/processes");
  const currentVersion = container.querySelectorAll("details")[1];
  act(() => currentVersion.querySelector("summary")!.click());
  expect(currentVersion.open).toBe(true);
  mocks.workspace.state.evidence.shift();
  act(() => root.render(<WorkspaceProjection spaceId="project" view="evidence" />));
  expect(container.querySelector("details")!.textContent).toContain("current");
  expect(container.querySelector("details")!.open).toBe(true);
});

it("uses decision-time scope titles after contexts are renamed or removed", () => {
  mocks.workspace = detail();
  mocks.workspace.definition.contexts[0].title = "Current review title";
  mocks.workspace.decisions = [
    {
      id: "decision",
      actor_user_id: "author",
      decided_at: "2026-12-01T12:00:00Z",
      title: "Approved",
      outcome: "Proceed",
      comment: "",
      request_id: "request",
      workspace_revision: 2,
      contexts: ["review", "removed", "unresolved"],
      context_titles: { review: "Original review", removed: "Removed context" },
      evidence: [],
    },
  ];
  act(() => root.render(<WorkspaceProjection spaceId="project" view="decisions" />));
  expect(container.textContent).toContain("Original review, Removed context, unresolved");
  expect(container.textContent).not.toContain("Current review title");
});
