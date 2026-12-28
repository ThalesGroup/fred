// @vitest-environment happy-dom
// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Preflight separates clean files from conflicts: clean files can be handed off
// immediately; conflicting names require an explicit skip or new-version decision.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const probe = vi.hoisted(() => ({
  actor: "one",
  /** Files actually handed to the upload stream, with the metadata they carry. */
  sent: [] as { names: string[]; metadata: Record<string, unknown> }[],
  nameCheck: vi.fn(),
  /** Leaf names the fake server reports as conflicting at write time. */
  lateConflicts: [] as string[],
  showError: vi.fn(),
  showInfo: vi.fn(),
  dispatched: [] as { type: string; payload?: unknown }[],
  quotaPrecheck: vi.fn(),
  managerPreflight: vi.fn(),
  managerEntries: vi.fn(),
  managerRun: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("react-redux", () => ({
  useDispatch: () => (action: { type: string; payload?: unknown }) =>
    action.type === "managerPreflight"
      ? { unwrap: () => probe.managerPreflight(action.payload) }
      : action.type === "managerEntries"
        ? Object.assign(Promise.resolve({ status: "fulfilled", data: probe.managerEntries(action.payload) }), {
            unsubscribe: () => {},
          })
        : probe.dispatched.push(action),
}));
vi.mock("react-dropzone", () => ({
  useDropzone: () => ({ getRootProps: () => ({}), getInputProps: () => ({}), isDragActive: false }),
}));
vi.mock("@shared/utils/Portal", () => ({ Portal: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showError: probe.showError, showInfo: probe.showInfo }),
}));
vi.mock("@shared/molecules/Select/Select", () => ({ default: () => null }));
vi.mock("@shared/molecules/UploadWarningBanner/UploadWarningBanner", () => ({ default: () => null }));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({ useTeamCapabilities: () => ({ canUpdateResources: true }) }));
vi.mock("../../../../../slices/streamDocumentUpload", () => ({
  leafFileName: (file: File) => file.name.split("/").pop() || file.name,
  streamUploadOrProcessDocument: (
    files: File[],
    _mode: string,
    metadata: Record<string, unknown>,
    _onTask: unknown,
    _onFailed: unknown,
    onResolved?: (filename: string) => void,
    onConflicted?: (filename: string) => void,
  ) => {
    probe.sent.push({ names: files.map((f) => f.name), metadata });
    for (const file of files) {
      const leaf = file.name.split("/").pop() || file.name;
      if (probe.lateConflicts.includes(leaf)) onConflicted?.(leaf);
      else onResolved?.(leaf);
    }
    return Promise.resolve([]);
  },
}));
vi.mock("../../../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi", () => ({
  useImportNameCheckKnowledgeFlowV1DocumentsNameCheckPostMutation: () => [probe.nameCheck],
  useQuotaPrecheckKnowledgeFlowV1QuotaPrecheckPostMutation: () => [probe.quotaPrecheck],
}));

vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  enhancedControlPlaneApi: {
    endpoints: {
      preflight: { initiate: (payload: unknown) => ({ type: "managerPreflight", payload }) },
      entries: { initiate: (payload: unknown) => ({ type: "managerEntries", payload }) },
    },
  },
}));
vi.mock("../../../../features/imports/managerImportRun", () => ({
  managerActor: () => probe.actor,
  runManagerImport: probe.managerRun,
  UPLOAD_PROFILE: "fast",
}));

import { DocumentUploadDrawer } from "./DocumentUploadDrawer";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  probe.actor = "one";
  probe.managerRun.mockReset().mockResolvedValue(undefined);
  probe.managerPreflight.mockReset();
  probe.managerEntries.mockReset();
  probe.sent.length = 0;
  probe.lateConflicts.length = 0;
  probe.nameCheck.mockReset();
  probe.quotaPrecheck.mockReset();
  probe.quotaPrecheck.mockReturnValue({ unwrap: () => Promise.resolve({ allowed: true }) });
  probe.showError.mockClear();
  probe.showInfo.mockClear();
  probe.dispatched.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

async function click(target: HTMLButtonElement) {
  await act(async () => {
    target.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("manager sends clean originals at once, then a replaced name as a version of its document", async () => {
  probe.managerRun.mockClear();
  probe.managerPreflight.mockResolvedValue({
    conflicts: ["existing.txt"],
    storage: { uploads_enabled: true, max_file_bytes: 104857600, quota_bytes: 1000, used_bytes: 1, reserved_bytes: 0 },
  });
  act(() =>
    root.render(
      <DocumentUploadDrawer
        isOpen
        onClose={() => {}}
        managerDestination={{ spaceId: "space", folderId: "folder" }}
        initialFiles={[new File(["old"], "existing.txt"), new File(["new"], "new.txt")]}
      />,
    ),
  );
  await click(button("documentLibrary.importCount"));
  expect(probe.managerRun).toHaveBeenCalledTimes(1);
  expect(probe.managerRun.mock.calls[0][2].map((entry: { file: File }) => entry.file.name)).toEqual(["new.txt"]);
  expect(container.querySelector('[role="group"]')?.textContent).toContain("rework.documentStorage.replaceAddsVersion");
  expect(container.querySelector('[role="group"]')?.textContent).toContain("existing.txt");
  // The search matches substrings: the exact name may only come on a later page.
  probe.managerEntries
    .mockReturnValueOnce({
      items: [{ kind: "document", data: { id: "doc-other", name: "existing.txt.bak" } }],
      total: 2,
    })
    .mockReturnValueOnce({
      items: [{ kind: "document", data: { id: "doc-existing", name: "existing.txt" } }],
      total: 2,
    });
  await click(button("documentLibrary.conflictReplaceAll"));
  await click(button("documentLibrary.importCount"));
  expect(probe.managerEntries.mock.calls.map(([query]) => query)).toEqual([
    { id: "space", parentId: "folder", search: "existing.txt", offset: 0, limit: 100 },
    { id: "space", parentId: "folder", search: "existing.txt", offset: 1, limit: 100 },
  ]);
  expect(probe.managerRun).toHaveBeenCalledTimes(2);
  expect(
    probe.managerRun.mock.calls[1][2].map((entry: { file: File; documentId?: string }) => [
      entry.file.name,
      entry.documentId,
    ]),
  ).toEqual([["existing.txt", "doc-existing"]]);
  expect(probe.nameCheck).not.toHaveBeenCalled();
  expect(probe.quotaPrecheck).not.toHaveBeenCalled();
  expect(probe.sent).toEqual([]);
});

const allowed = (conflicts: string[] = []) => ({
  conflicts,
  storage: {
    uploads_enabled: true,
    processing_enabled: true,
    max_file_bytes: 104857600,
    quota_bytes: 1000,
    used_bytes: 0,
    reserved_bytes: 0,
  },
});
function openFiles(files: File[], overrides: Partial<React.ComponentProps<typeof DocumentUploadDrawer>> = {}) {
  act(() =>
    root.render(
      <DocumentUploadDrawer
        isOpen
        managerDestination={{ spaceId: "space", folderId: "folder" }}
        onClose={() => {}}
        initialFiles={files}
        {...overrides}
      />,
    ),
  );
}
function nestedFile(path: string) {
  const file = new File(["ok"], path.split("/").slice(-1)[0]);
  Object.defineProperty(file, "path", { value: path });
  return file;
}
it("preserves nested files and groups each CP folder once, including identical leaf names", async () => {
  probe.managerPreflight.mockResolvedValue(allowed());
  const files = [
    nestedFile("/batch/a/report.txt"),
    nestedFile("/batch/a/other.txt"),
    nestedFile("/batch/b/report.txt"),
  ];
  const ensure = vi.fn(async (segments) => segments.join("/"));
  openFiles(files, { ensureFolderPath: ensure });
  await click(button("documentLibrary.importCount"));
  expect(ensure.mock.calls.map(([segments]) => segments)).toEqual([
    ["batch", "a"],
    ["batch", "b"],
  ]);
  expect(probe.managerRun.mock.calls[0][2]).toEqual([
    { file: files[0], folderId: "batch/a" },
    { file: files[1], folderId: "batch/a" },
    { file: files[2], folderId: "batch/b" },
  ]);
});
it("filters loose files at the root and refuses a failed folder resolution before sending", async () => {
  probe.managerPreflight.mockResolvedValue(allowed());
  openFiles([new File(["x"], "loose.txt"), nestedFile("/batch/a.txt")], {
    requireFolderPerFile: true,
    ensureFolderPath: async () => {
      throw new Error("folder refused");
    },
  });
  expect(container.textContent).not.toContain("loose.txt");
  await click(button("documentLibrary.importCount"));
  expect(probe.managerRun).not.toHaveBeenCalled();
  expect(probe.showError).toHaveBeenCalled();
});
it.each(["quota", "disabled", "size", "transport"])(
  "keeps files after a %s preflight refusal and sends nothing",
  async (reason) => {
    const verdict = allowed();
    if (reason === "quota") verdict.storage.quota_bytes = 1;
    if (reason === "disabled") verdict.storage.uploads_enabled = false;
    if (reason === "size") verdict.storage.max_file_bytes = 1;
    if (reason === "transport") probe.managerPreflight.mockRejectedValue({ status: 503 });
    else probe.managerPreflight.mockResolvedValue(verdict);
    const close = vi.fn();
    openFiles([new File(["contents"], "a.txt")], { onClose: close });
    await click(button("documentLibrary.importCount"));
    expect(probe.managerRun).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(container.textContent).toContain("a.txt");
    if (reason === "quota") expect(container.querySelector('[role="alert"]')).not.toBeNull();
    else expect(probe.showError).toHaveBeenCalled();
  },
);
it.each(["count", "file", "duplicate"])("rejects %s overflow before preflight", async (kind) => {
  const files =
    kind === "count"
      ? Array.from({ length: 201 }, (_, i) => new File(["x"], `${i}.txt`))
      : kind === "duplicate"
        ? [new File(["x"], "é.txt"), new File(["x"], "e\u0301.txt")]
        : [new File(["x"], "large.txt")];
  if (kind === "file") Object.defineProperty(files[0], "size", { value: 104857601 });
  openFiles(files);
  await click(button("documentLibrary.importCount"));
  expect(probe.managerPreflight).not.toHaveBeenCalled();
  expect(probe.managerRun).not.toHaveBeenCalled();
});
it("skips all conflicting files without sending or creating versions", async () => {
  probe.managerPreflight.mockResolvedValue(allowed(["old.txt"]));
  openFiles([new File(["x"], "old.txt")]);
  await click(button("documentLibrary.importCount"));
  await click(button("documentLibrary.conflictSkipAll"));
  await click(button("documentLibrary.importCount"));
  expect(probe.managerRun).not.toHaveBeenCalled();
  expect(probe.managerEntries).not.toHaveBeenCalled();
});
it("hands off exact files, opens the panel and finishes after the drawer closes", async () => {
  probe.managerPreflight.mockResolvedValue(allowed());
  let finish: () => void;
  probe.managerRun.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const close = vi.fn(),
    complete = vi.fn(),
    file = new File(["content"], "a.txt");
  openFiles([file], { onClose: close, onUploadComplete: complete });
  await click(button("documentLibrary.importCount"));
  expect(close).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
  expect(probe.managerRun.mock.calls[0][2][0].file).toBe(file);
  expect(probe.dispatched.some((a) => a.type === "tasks/importPanelOpenRequested")).toBe(true);
  await act(async () => finish!());
  expect(complete).toHaveBeenCalledOnce();
});
it.each(["account", "close", "destination"])("does not hand off stale preparation after %s changes", async (kind) => {
  let finish: (value: ReturnType<typeof allowed>) => void;
  probe.managerPreflight.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  openFiles([new File(["x"], "a.txt")]);
  await click(button("documentLibrary.importCount"));
  if (kind === "account") probe.actor = "two";
  if (kind === "close") await click(button("documentLibrary.cancel"));
  if (kind === "destination")
    openFiles([new File(["x"], "b.txt")], { managerDestination: { spaceId: "elsewhere", folderId: "other" } });
  await act(async () => finish!(allowed()));
  expect(probe.managerRun).not.toHaveBeenCalled();
});
it("stops a version-name lookup after an identity change between pages", async () => {
  probe.managerPreflight.mockResolvedValue(allowed(["old.txt"]));
  openFiles([new File(["x"], "old.txt")]);
  await click(button("documentLibrary.importCount"));
  await click(button("documentLibrary.conflictReplaceAll"));
  probe.managerEntries.mockImplementationOnce(() => {
    probe.actor = "other";
    return { items: [{ kind: "document", data: { name: "old.txt.bak", id: "other" } }], total: 2 };
  });
  await click(button("documentLibrary.importCount"));
  expect(probe.managerEntries).toHaveBeenCalledOnce();
  expect(probe.managerRun).not.toHaveBeenCalled();
});

it("keeps a reopened preparation busy when an older preflight finishes", async () => {
  let finishOld: (value: ReturnType<typeof allowed>) => void;
  let finishNew: (value: ReturnType<typeof allowed>) => void;
  probe.managerPreflight.mockReturnValueOnce(
    new Promise((resolve) => {
      finishOld = resolve;
    }),
  );
  openFiles([new File(["old"], "old.txt")]);
  await click(button("documentLibrary.importCount"));
  await click(button("documentLibrary.cancel"));
  openFiles([], { isOpen: false });
  openFiles([new File(["new"], "new.txt")]);
  probe.managerPreflight.mockReturnValueOnce(
    new Promise((resolve) => {
      finishNew = resolve;
    }),
  );
  await click(button("documentLibrary.importCount"));
  expect(probe.managerPreflight).toHaveBeenCalledTimes(2);
  await act(async () => finishOld!(allowed()));
  expect(button("documentLibrary.importCount").disabled).toBe(true);
  expect(probe.managerRun).not.toHaveBeenCalled();
  await act(async () => finishNew!(allowed()));
  expect(probe.managerRun).toHaveBeenCalledOnce();
  expect(probe.managerRun.mock.calls[0][2][0].file.name).toBe("new.txt");
});
