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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const probe = vi.hoisted(() => ({
  actor: "writer",
  download: vi.fn().mockResolvedValue(undefined),
  showInfo: vi.fn(),
  findEntries: vi.fn(),
  createConflict: false,
  refetch: vi.fn(),
  queryOptions: {} as Record<string, unknown>,
  processingEnabled: false,
  processing: {} as Record<string, import("../../../../../slices/controlPlane/controlPlaneOpenApi").Summary>,
  uploaders: {} as Record<string, string>,
  inclusion: vi.fn().mockResolvedValue({}),
  starts: vi.fn().mockResolvedValue({}),
  documents: [] as import("../../../../../slices/controlPlane/controlPlaneOpenApi").Document[],
  drawerProps: [] as Record<string, unknown>[],
  folders: [] as {
    id: string;
    name: string;
    parent_id: string | null;
    space_id: string;
    path: string;
    created_at: string;
  }[],
  query: {} as Record<string, unknown>,
  canWrite: true,
  error: false,
  fetching: false,
  creates: [] as Record<string, unknown>[],
  deletes: [] as string[],
  folderDeleteError: undefined as unknown,
  deleteDocument: vi.fn().mockResolvedValue({}),
  renameDocument: vi.fn().mockResolvedValue({}),
  copyDocument: vi.fn(),
  moveDocument: vi.fn(),
  moveFolder: vi.fn(),
  agents: {} as Record<string, string>,
  deliverables: {} as Record<
    string,
    import("../../../../../slices/controlPlane/controlPlaneOpenApi").FilledDeliverable[]
  >,
  showSuccess: vi.fn(),
  showError: vi.fn(),
  renames: [] as Record<string, unknown>[],
  deferDelete: false,
  deleteResolves: [] as (() => void)[],
  createResolve: undefined as (() => void) | undefined,
  confirm: undefined as undefined | { message: string; onConfirm: () => Promise<void> },
  legacyRequests: [] as string[],
  versionsCanWrite: undefined as boolean | undefined,
}));
vi.mock("../../../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useSetRetrievableMutation: () => [(args: unknown) => ({ unwrap: () => probe.inclusion(args) })],
  // Listings name the folders holding folders; none do unless a test says so.
  useLazyEntriesQuery: () => [
    (args: unknown) => ({
      unwrap: async () => ({ with_subfolders: [], ...(await probe.findEntries(args)) }),
    }),
  ],
  useEntriesQuery: (query: Record<string, unknown>, options: Record<string, unknown>) => {
    probe.queryOptions = options;
    probe.query = query;
    const parent = query.parentId as string | undefined;
    const ancestors = [];
    let node = probe.folders.find((f) => f.id === parent);
    while (node) {
      ancestors.unshift(node);
      node = probe.folders.find((f) => f.id === node!.parent_id);
    }
    const matches = probe.folders.filter(
      (f) => f.parent_id === (parent ?? null) && f.name.toLowerCase().includes(String(query.search).toLowerCase()),
    );
    const items = [
      ...matches.map((data) => ({ kind: "folder", data })),
      ...probe.documents.filter((d) => d.folder_id === parent).map((data) => ({ kind: "document", data })),
    ];
    return {
      currentData: {
        items: items.slice(Number(query.offset), Number(query.offset) + Number(query.limit)),
        ancestors,
        total: items.length,
        offset: query.offset,
        limit: query.limit,
        can_write: probe.canWrite,
        processing_enabled: probe.processingEnabled,
        processing: probe.processing,
        uploaders: probe.uploaders,
        agents: probe.agents,
        deliverables: probe.deliverables,
      },
      isSuccess: !probe.error,
      isError: probe.error,
      isFetching: probe.fetching,
      refetch: probe.refetch,
    };
  },
  useCreateFolderMutation: () => [
    (args: { createFolder: Record<string, unknown> }) => ({
      unwrap: () => {
        probe.creates.push(args.createFolder);
        if (probe.createConflict) return Promise.reject({ status: 409 });
        return new Promise<{ id: string }>((resolve) => {
          probe.createResolve = () => resolve({ id: "created" });
        });
      },
    }),
  ],
  useRenameFolderMutation: () => [
    (args: { id: string; rename: { name: string } }) => ({
      unwrap: async () => {
        probe.renames.push(args);
        probe.folders.find((f) => f.id === args.id)!.name = args.rename.name;
      },
    }),
  ],
  useDeleteDocumentMutation: () => [(args: unknown) => ({ unwrap: () => probe.deleteDocument(args) })],
  useRenameDocumentMutation: () => [(args: unknown) => ({ unwrap: () => probe.renameDocument(args) })],
  useCopyDocumentMutation: () => [(args: unknown) => ({ unwrap: () => probe.copyDocument(args) })],
  useMoveDocumentMutation: () => [(args: unknown) => ({ unwrap: () => probe.moveDocument(args) })],
  useMoveFolderMutation: () => [(args: unknown) => ({ unwrap: () => probe.moveFolder(args) })],
  useMySpacesQuery: () => ({
    currentData: [
      { id: "space-1", name: "BID", kind: "team", organization_id: "org-1" },
      { id: "space-2", name: "Offre", kind: "project", organization_id: "org-1" },
      { id: "elsewhere", name: "Other", kind: "team", organization_id: "org-2" },
    ],
  }),
  useDeleteFolderMutation: () => [
    (args: { id: string }) => ({
      unwrap: () => {
        probe.deletes.push(args.id);
        if (probe.folderDeleteError !== undefined) return Promise.reject(probe.folderDeleteError);
        return probe.deferDelete
          ? new Promise<void>((resolve) => probe.deleteResolves.push(resolve))
          : Promise.resolve();
      },
    }),
  ],
}));
vi.mock("../DocumentVersionsDialog/DocumentVersionsDialog", () => ({
  DocumentVersionsDialog: ({ canWrite }: { canWrite: boolean }) => {
    probe.versionsCanWrite = canWrite;
    return null;
  },
}));
vi.mock("../../../../features/imports/managerImportRun", () => ({
  startManagerProcessing: (...args: unknown[]) => probe.starts(...args),
  managerActor: () => probe.actor,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn(), useSelector: () => [] }));
vi.mock("../../../../../slices/legacyKnowledgeFlow/knowledgeFlowOpenApi", () => ({
  // The rollup reads the team's terminal ingestion history (#2384); no
  // history in these fixtures, so it falls back to the live task feed.
  useListTasksKnowledgeFlowV1TasksGetQuery: () => ({ data: undefined }),
  useListTagsQuery: (_args: unknown, options: { skip: boolean }) => {
    if (!options.skip) probe.legacyRequests.push("tags");
    return { data: undefined, isLoading: false, refetch: vi.fn() };
  },
  useBrowseDocumentsByTagKnowledgeFlowV1DocumentsMetadataBrowsePostMutation: () => [
    (_arg: unknown) => {
      probe.legacyRequests.push("browse");
      return { unwrap: async () => ({ documents: [], total: 0 }) };
    },
  ],
  useTagSizesKnowledgeFlowV1DocumentsMetadataTagSizesPostMutation: () => [() => probe.legacyRequests.push("sizes")],
  useProcessDocumentsKnowledgeFlowV1ProcessDocumentsPostMutation: () => [() => probe.legacyRequests.push("process")],
  useCreateTagMutation: () => [() => probe.legacyRequests.push("createTag"), {}],
  useDeleteTagMutation: () => [() => probe.legacyRequests.push("deleteTag")],
  useCancelTaskKnowledgeFlowV1TasksTaskIdCancelPostMutation: () => [vi.fn()],
  useUpdateDocumentMetadataRetrievableKnowledgeFlowV1DocumentMetadataDocumentUidPutMutation: () => [
    vi.fn(() => ({ unwrap: async () => ({}) })),
  ],
}));
vi.mock("../../../../features/tasks/taskSlice", () => ({ selectActiveTasks: () => [], selectAllTasks: () => [] }));
vi.mock("../../../../features/tasks/useRefetchOnTaskSettled", () => ({ useRefetchOnTaskSettled: () => {} }));
vi.mock("../../../../features/tasks/useNotifyOnNewTaskTarget", () => ({ useNotifyOnNewTaskTarget: () => {} }));
vi.mock("../../../../../components/documents/common/useDocumentCommands", () => ({
  useDocumentCommands: ({ setRetrievable }: { setRetrievable: (doc: any, value: boolean) => Promise<unknown> }) => ({
    previewTarget: null,
    closePreview: () => {},
    preview: () => {},
    download: async () => {},
    toggleRetrievable: async (doc: any) => {
      await setRetrievable(doc, !doc.source.retrievable);
      return !doc.source.retrievable;
    },
    removeFromLibrary: async () => {},
  }),
}));
vi.mock("@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider", () => ({
  useConfirmationDialog: () => ({
    showConfirmationDialog: (value: typeof probe.confirm) => {
      probe.confirm = value;
    },
  }),
}));
vi.mock("@shared/molecules/Toast/ToastProvider", () => ({
  useToast: () => ({ showSuccess: probe.showSuccess, showError: probe.showError, showInfo: probe.showInfo }),
}));
vi.mock("../../../../../slices/legacyControlPlane/legacyControlPlaneApiEnhancements", () => ({
  useGetTeamQuery: () => ({ data: { id: "team-1" } }),
  useUsersByIdsQuery: () => ({ data: [] }),
}));
vi.mock("@hooks/useTeamCapabilities.ts", () => ({
  useTeamCapabilities: () => ({ canUpdateResources: false }),
}));
vi.mock("@shared/organisms/DocumentUploadDrawer/DocumentUploadDrawer.tsx", () => ({
  DocumentUploadDrawer: (props: Record<string, unknown>) => {
    probe.drawerProps.push(props);
    return null;
  },
}));
vi.mock("@shared/organisms/DocumentViewer/DocumentViewer.tsx", () => ({ DocumentViewer: () => null }));
vi.mock("@shared/molecules/InlineDrawer/InlineDrawer.tsx", () => ({ InlineDrawer: () => null }));

vi.mock("../../../../features/imports/managerDocuments", async (original) => ({
  ...(await original<typeof import("../../../../features/imports/managerDocuments")>()),
  downloadManagerDocuments: (...args: unknown[]) => probe.download(...args),
}));
import DocumentWorkspace from "./DocumentWorkspace";

let container: HTMLDivElement;
let root: Root;
const view = (space = "space-1") => <DocumentWorkspace key={space} managerSpaceId={space} />;
const render = async (space = "space-1") => {
  await act(async () => {
    root.render(view(space));
  });
};
const click = async (element: Element | null) => {
  expect(element).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};
const namedFolder = (name: string) =>
  [...container.querySelectorAll("[data-row-activation]")].find((b) => b.textContent?.endsWith(name))!;
const action = (name: string) =>
  container.querySelector(`button[aria-label="rework.resources.${name}"]`) ??
  Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.endsWith(`rework.resources.${name}`),
  ) ??
  null;
function setName(name: string) {
  const input = document.querySelector('[role="dialog"] input') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function menuAction(name: string) {
  await click(action("action.more"));
  await click(
    [
      ...document.querySelectorAll(
        '[role="presentation"] [role="menuitem"], [role="presentation"] li, [role="presentation"] button',
      ),
    ].find((b) => b.textContent?.includes(`rework.resources.action.${name}`))!,
  );
}
beforeEach(async () => {
  probe.actor = "writer";
  probe.download.mockReset().mockResolvedValue(undefined);
  probe.inclusion.mockReset().mockResolvedValue({});
  probe.documents = [];
  probe.deleteDocument.mockReset().mockResolvedValue({});
  probe.renameDocument.mockReset().mockResolvedValue({});
  probe.copyDocument.mockReset().mockResolvedValue({ name: "report-0.pdf" });
  probe.moveDocument.mockReset().mockResolvedValue({});
  probe.moveFolder.mockReset().mockResolvedValue({});
  probe.agents = {};
  probe.showSuccess.mockClear();
  probe.showError.mockClear();
  probe.showInfo.mockClear();
  probe.refetch.mockClear();
  probe.inclusion.mockClear();
  probe.findEntries.mockReset();
  probe.createConflict = false;
  probe.processingEnabled = false;
  probe.processing = {};
  probe.uploaders = {};
  probe.starts.mockClear();
  probe.folders = [
    {
      id: "root-id",
      name: "Library",
      parent_id: null,
      space_id: "space-1",
      path: "/root-id/",
      created_at: "2026-10-18T08:00:00Z",
    },
    {
      id: "child-id",
      name: "Child",
      parent_id: "root-id",
      space_id: "space-1",
      path: "/root-id/child-id/",
      created_at: "2026-10-18T08:00:01Z",
    },
  ];
  probe.canWrite = true;
  probe.error = false;
  probe.fetching = false;
  probe.creates = [];
  probe.renames = [];
  probe.deletes = [];
  probe.folderDeleteError = undefined;
  probe.legacyRequests = [];
  probe.drawerProps = [];
  probe.confirm = undefined;
  probe.deliverables = {};
  probe.createResolve = undefined;
  probe.deferDelete = false;
  probe.deleteResolves = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await render();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  act(() => root.unmount());
  container.remove();
  document.querySelectorAll('[role="presentation"]').forEach((el) => el.remove());
});

it("restores both original controls from manager authority, navigates by id and keeps uploads outside KF", async () => {
  expect(action("menu.newFolder")).not.toBeNull();
  expect(action("action.addFile")).toBeNull();
  await click(namedFolder("Library"));
  expect(probe.query.parentId).toBe("root-id");
  expect(namedFolder("Child")).toBeDefined();
  await click(action("action.addFile"));
  const drawer = probe.drawerProps[probe.drawerProps.length - 1]!;
  expect(drawer.isOpen).toBe(true);
  expect(drawer.managerDestination).toEqual({
    spaceId: "space-1",
    folderId: "root-id",
    folderDepth: 1,
    processingEnabled: false,
  });
  expect(drawer.unavailableReason).toBeUndefined();
  expect(drawer.metadata).toBeUndefined();
  expect(drawer.ensureFolderPath).toBeTypeOf("function");
  expect(probe.legacyRequests).toEqual([]);
});

it("uses the existing create modal, sends the owning space/parent once and ignores completion after navigation", async () => {
  await click(namedFolder("Library"));
  await click(action("menu.newFolder"));
  setName("Nested");
  const create = [...document.querySelectorAll('[role="dialog"] button')].find((b) =>
    b.textContent?.includes("folderModal.create"),
  )!;
  await click(create);
  await click(create);
  expect(probe.creates).toEqual([{ space_id: "space-1", parent_id: "root-id", name: "Nested" }]);
  await render("space-2");
  await act(async () => {
    probe.createResolve!();
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(probe.query.id).toBe("space-2");
  expect(probe.query.parentId).toBeUndefined();
  expect(probe.legacyRequests).toEqual([]);
});

it("renames through the original modal without rewriting descendants", async () => {
  await menuAction("rename");
  setName("Renamed");
  await click(
    [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes("renameModal.save"))!,
  );
  expect(probe.renames).toEqual([{ id: "root-id", rename: { name: "Renamed" } }]);
  await click(namedFolder("Renamed"));
  expect(probe.query.parentId).toBe("root-id");
  expect(namedFolder("Child")).toBeDefined();
  expect(probe.legacyRequests).toEqual([]);
});

it("confirms subtree deletion without enumerating documents and discards a stale confirmation", async () => {
  await menuAction("delete");
  expect(probe.confirm?.message).toContain("deleteManagerFolder");
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.deletes).toEqual(["root-id"]);
  await render("space-2");
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.deletes).toEqual(["root-id"]);
  expect(probe.legacyRequests).toEqual([]);
});

it("withholds old write authority during error/retry and restores only a fresh decision", async () => {
  probe.error = true;
  await render();
  expect(action("menu.newFolder")).toBeNull();
  probe.error = false;
  probe.fetching = true;
  await render();
  expect(action("menu.newFolder")).toBeNull();
  probe.fetching = false;
  probe.canWrite = false;
  await render();
  expect(action("menu.newFolder")).toBeNull();
  probe.canWrite = true;
  await render();
  expect(action("menu.newFolder")).not.toBeNull();
});

it("returns to a valid page when deletion empties the last page", async () => {
  const template = probe.folders[0];
  probe.folders = Array.from({ length: 51 }, (_, i) => ({ ...template, id: `folder-${i}`, name: `Folder ${i}` }));
  await render();
  await click(container.querySelector('button[aria-label="dataTable.pagination.next"]'));
  expect(probe.query.offset).toBe(50);
  probe.folders.pop();
  await render();
  expect(probe.query.offset).toBe(0);
  expect(namedFolder("Folder 0")).toBeDefined();
});

it("shares one pending deletion between repeated unit and bulk confirmations", async () => {
  probe.deferDelete = true;
  await menuAction("delete");
  let pending!: Promise<void>;
  await act(async () => {
    pending = probe.confirm!.onConfirm();
  });
  await menuAction("delete");
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
  });
  await click(action("bulkActions.delete"));
  let bulk!: Promise<void>;
  await act(async () => {
    bulk = probe.confirm!.onConfirm();
  });
  expect(probe.deletes).toEqual(["root-id"]);
  await act(async () => {
    probe.deleteResolves[0]();
    await Promise.all([pending, bulk]);
  });
});

it("releases bulk busy state even after navigating during deletion", async () => {
  probe.deferDelete = true;
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
  });
  await click(action("bulkActions.delete"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = probe.confirm!.onConfirm();
  });
  await click(namedFolder("Library"));
  await act(async () => {
    probe.deleteResolves[0]();
    await pending;
  });
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
  });
  expect((action("bulkActions.delete") as HTMLButtonElement).disabled).toBe(false);
});

it("keeps a root-row file drop targeted at that folder in the original upload panel", async () => {
  const file = new File(["a"], "report.pdf");
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files: [file], types: ["Files"] } });
  await act(async () => {
    namedFolder("Library").dispatchEvent(event);
  });
  const drawer = probe.drawerProps[probe.drawerProps.length - 1]!;
  expect(drawer.isOpen).toBe(true);
  expect(drawer.initialFiles).toEqual([file]);
  expect(drawer.requireFolderPerFile).toBe(false);
  expect(drawer.destinationPath).toBe("Library");
  expect(drawer.managerDestination).toEqual({
    spaceId: "space-1",
    folderId: "root-id",
    folderDepth: 1,
    processingEnabled: false,
  });
  expect(drawer.unavailableReason).toBeUndefined();
  expect(probe.legacyRequests).toEqual([]);
});

it("shows the uploader name the manager listing resolved, and the subject otherwise", async () => {
  probe.folders = probe.folders.filter((f) => !f.parent_id);
  const document = (id: string, created_by: string) => ({
    id,
    retrievable: true,
    retrievable_pending: false,
    space_id: "space-1",
    folder_id: "root-id",
    name: `${id}.txt`,
    mime: "text/plain",
    size: 5,
    sha256: "a".repeat(64),
    created_by,
    created_at: "2026-10-19T08:00:00Z",
  });
  probe.documents = [document("named", "writer"), document("unknown", "ghost")];
  probe.uploaders = { writer: "Priya Nair" };
  await render();
  await click(namedFolder("Library"));
  expect(container.textContent).toContain("Priya Nair");
  expect(container.textContent).not.toContain("writer");
  expect(container.textContent).toContain("ghost");
  expect(probe.legacyRequests).toEqual([]);
});

it("enables canonical bulk download, search and delete actions", async () => {
  probe.folders = probe.folders.filter((f) => !f.parent_id);
  probe.documents = [
    {
      id: "document",
      retrievable: false,
      retrievable_pending: false,
      space_id: "space-1",
      folder_id: "root-id",
      name: "original.txt",
      mime: "text/plain",
      size: 5,
      sha256: "a".repeat(64),
      created_by: "writer",
      created_at: "2026-10-19T08:00:00Z",
    },
  ];
  await render();
  await click(namedFolder("Library"));
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
  });
  expect(container.textContent).toContain("rework.documentStorage.stored");
  expect(container.querySelector('[data-variant="pending"]')).toBeNull();
  // The registry alone determines this state, including a newly mounted page.
  await act(async () => {
    root.unmount();
  });
  root = createRoot(container);
  await render();
  await click(namedFolder("Library"));
  expect(container.textContent).toContain("rework.documentStorage.stored");
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
  });
  for (const name of ["download", "includeInSearch"]) {
    const button = action(`bulkActions.${name}`) as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(false);
  }
  expect(probe.deletes).toEqual([]);
  expect(probe.confirm).toBeUndefined();
  expect((action("bulkActions.delete") as HTMLButtonElement).disabled).toBe(false);
  expect(probe.legacyRequests).toEqual([]);
});

it.each(["row", "bulk"])(
  "starts a stored manager document through the %s control with no legacy tag",
  async (entry) => {
    probe.processingEnabled = true;
    probe.folders = probe.folders.slice(0, 1);
    probe.documents = [
      {
        id: "doc",
        retrievable: false,
        retrievable_pending: false,
        space_id: "space-1",
        folder_id: "root-id",
        name: "stored.txt",
        size: 5,
        mime: "text/plain",
        sha256: "a".repeat(64),
        created_by: "writer",
        created_at: "2026-10-19T08:00:00Z",
      },
    ];
    await render();
    await click(namedFolder("Library"));
    if (entry === "row") await menuAction("relaunchIngestion");
    else {
      await act(async () => (container.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click());
      await click(container.querySelector('button[aria-label^="rework.resources.bulkActions.relaunchIngestion"]'));
    }
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    await click(dialog.querySelector('button[aria-haspopup="listbox"]'));
    await click(
      [...document.querySelectorAll('[role="presentation"] li')].find((node) =>
        node.textContent?.includes("documentLibrary.profileMedium"),
      )!,
    );
    await click(
      [...dialog.querySelectorAll("button")].find(
        (button) => button.textContent === "rework.resources.action.relaunchIngestion",
      )!,
    );
    expect(probe.starts).toHaveBeenCalledWith(expect.any(Function), "doc", "medium", undefined);
    expect(probe.legacyRequests).toEqual([]);
  },
);

it("refreshes on focus and polls only active processing in the current directory", async () => {
  vi.useFakeTimers();
  expect(probe.queryOptions.pollingInterval ?? 0).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(probe.refetch).not.toHaveBeenCalled();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(probe.refetch).toHaveBeenCalledTimes(1);
  probe.refetch.mockClear();
  // Only status is consumed by this polling fixture; no document row is rendered.
  probe.processing = { doc: { status: "running" } as (typeof probe.processing)[string] };
  await render();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(probe.refetch).toHaveBeenCalledTimes(1);
  probe.processing = { doc: { status: "succeeded" } as (typeof probe.processing)[string] };
  await render();
  probe.refetch.mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(probe.refetch).not.toHaveBeenCalled();
});

it("finds an existing upload folder in mixed entry pages after a create conflict", async () => {
  await click(namedFolder("Library"));
  await click(action("action.addFile"));
  const drawer = probe.drawerProps[probe.drawerProps.length - 1]!;
  probe.createConflict = true;
  probe.findEntries
    .mockResolvedValueOnce({ items: [{ kind: "document", data: { id: "wrong", name: "Nested" } }], total: 2 })
    .mockResolvedValueOnce({ items: [{ kind: "folder", data: { id: "existing", name: "Nested" } }], total: 2 });
  const ensure = drawer.ensureFolderPath as (segments: string[], check: () => void) => Promise<string | null>;
  expect(await ensure(["Nested"], () => {})).toBe("existing");
  expect(probe.findEntries.mock.calls.map(([args]) => args.offset)).toEqual([0, 1]);
  expect(probe.findEntries.mock.calls[0][0]).toMatchObject({ id: "space-1", parentId: "root-id", search: "Nested" });
});

it("recovers an upload folder by its canonical name after a create conflict", async () => {
  await click(namedFolder("Library"));
  await click(action("action.addFile"));
  const drawer = probe.drawerProps[probe.drawerProps.length - 1]!;
  probe.createConflict = true;
  probe.findEntries.mockResolvedValueOnce({
    items: [{ kind: "folder", data: { id: "existing", name: "\u00c9t\u00e9" } }],
    total: 1,
  });
  const ensure = drawer.ensureFolderPath as (segments: string[], check: () => void) => Promise<string | null>;
  expect(await ensure([" E\u0301te\u0301 "], () => {})).toBe("existing");
  expect(probe.creates[probe.creates.length - 1]).toMatchObject({ name: "\u00c9t\u00e9" });
  expect(probe.findEntries.mock.calls[0][0]).toMatchObject({ search: "\u00c9t\u00e9" });
});

it("pauses active directory refresh while hidden and refreshes on focus", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  probe.processing = { doc: { status: "pending" } as (typeof probe.processing)[string] };
  await render();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(probe.refetch).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(probe.refetch).toHaveBeenCalledTimes(1);
  await render();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(probe.refetch).toHaveBeenCalledTimes(2);
});

it.each([true, false])("routes the unchanged inclusion menu to manager for inclusion=%s", async (retrievable) => {
  probe.folders = probe.folders.slice(0, 1);
  probe.documents = [
    {
      id: "doc",
      space_id: "space-1",
      folder_id: "root-id",
      name: "report.pdf",
      mime: "application/pdf",
      size: 42,
      sha256: "a".repeat(64),
      created_at: "2026-10-23",
      created_by: "writer",
      retrievable,
      retrievable_pending: false,
    },
  ];
  await render();
  await click(namedFolder("Library"));
  await menuAction(retrievable ? "searchable" : "includeInSearch");
  expect(probe.inclusion).toHaveBeenCalledWith({ id: "doc", setRetrievable: { retrievable: !retrievable } });
});

async function openDocuments(count = 1) {
  probe.folders = probe.folders.slice(0, 1);
  probe.documents = Array.from({ length: count }, (_, index) => ({
    id: `doc-${index}`,
    space_id: "space-1",
    folder_id: "root-id",
    name: `report-${index}.pdf`,
    mime: "application/pdf",
    size: 42,
    sha256: "a".repeat(64),
    created_at: "2026-10-24",
    created_by: "writer",
    retrievable: false,
    retrievable_pending: false,
  }));
  await render();
  await click(namedFolder("Library"));
}

it("confirms manager document deletion and reports success without using legacy tags", async () => {
  await openDocuments();
  await menuAction("delete");
  expect(probe.confirm?.message).toBe("rework.resources.confirm.deleteManagerDocument");
  expect(probe.deleteDocument).not.toHaveBeenCalled();
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.deleteDocument).toHaveBeenCalledExactlyOnceWith({ id: "doc-0" });
  expect(probe.showSuccess).toHaveBeenCalledWith({ summary: "documentLibrary.removeSuccess" });
  expect(probe.legacyRequests).toEqual([]);
});

it("says which process deliverables a deletion leaves with no linked document, alone or in a selection", async () => {
  probe.deliverables = {
    "doc-0": [
      {
        activity_number: "1.2",
        activity_name: "Relever les points ouverts",
        deliverable_key: "open_points_register",
        deliverable_name: "Registre",
      },
    ],
  };
  await openDocuments(2);
  await menuAction("delete");
  expect(probe.confirm?.message).toBe(
    "rework.resources.confirm.deleteManagerDocument rework.processes.project.deletesDeliverable",
  );
  probe.confirm = undefined;
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click();
  });
  await click(action("bulkActions.delete"));
  expect(probe.confirm?.message).toBe(
    "rework.resources.confirm.deleteManagerDocuments rework.processes.project.deletesDeliverable",
  );
});

it.each(["pending", "running"] as const)(
  "disables manager document deletion while processing is %s",
  async (status) => {
    probe.processing = {
      "doc-0": {
        id: "processing",
        document_id: "doc-0",
        status,
        stage: "extraction",
        profile: "fast",
        revision: 1,
        created_at: "2026-10-24T10:00:00Z",
        chunks: 0,
        vectors: 0,
      },
    };
    await openDocuments();
    await click(action("action.more"));
    const item = [...document.querySelectorAll('[role="presentation"] li')].find((node) =>
      node.textContent?.includes("rework.resources.action.delete"),
    )!;
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("rework.resources.action.deleteDisabledWhileProcessing");
    await click(item);
    expect(probe.confirm).toBeUndefined();
    expect(probe.deleteDocument).not.toHaveBeenCalled();
  },
);

it("attempts every selected manager document and reports a processing conflict as a partial failure", async () => {
  probe.deleteDocument
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce({ status: 409, data: { detail: "processing_active" } });
  await openDocuments(2);
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click();
  });
  await click(action("bulkActions.delete"));
  expect(probe.confirm?.message).toBe("rework.resources.confirm.deleteManagerDocuments");
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.deleteDocument.mock.calls).toEqual([[{ id: "doc-0" }], [{ id: "doc-1" }]]);
  expect(probe.showError).toHaveBeenCalledWith({
    summary: "validation.error",
    detail: "rework.resources.confirm.deleteManagerPartial",
  });
  expect(probe.showSuccess).not.toHaveBeenCalled();
});

it("explains why a single selected folder could not be deleted", async () => {
  probe.folderDeleteError = { status: 409, data: { code: "folder_not_empty", detail: "folder is not empty" } };
  await act(async () => {
    (container.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click();
  });
  await click(action("bulkActions.delete"));
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.deletes).toEqual(["root-id"]);
  expect(probe.showError).toHaveBeenCalledWith({
    summary: "validation.error",
    detail: "rework.writeFailure.folder_not_empty",
  });
});

it("says why a manager document deletion failed, from its code", async () => {
  probe.deleteDocument.mockRejectedValueOnce({ status: 409, data: { code: "processing_active", detail: "busy" } });
  await openDocuments();
  await menuAction("delete");
  await act(async () => {
    await probe.confirm!.onConfirm();
  });
  expect(probe.showError).toHaveBeenCalledWith({
    summary: "validation.error",
    detail: "rework.writeFailure.processing_active",
  });
});

const saveRename = () =>
  click(
    [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes("renameModal.save"))!,
  );

it("renames a manager document by id, keeping its extension, then closes the dialog", async () => {
  await openDocuments();
  await menuAction("rename");
  const input = document.querySelector('[role="dialog"] input') as HTMLInputElement;
  expect(input.value).toBe("report-0");
  expect(document.activeElement).toBe(input);
  setName("Contrat Dupont");
  await saveRename();
  expect(probe.renameDocument).toHaveBeenCalledExactlyOnceWith({
    id: "doc-0",
    documentRename: { name: "Contrat Dupont.pdf" },
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(probe.legacyRequests).toEqual([]);
});

it.each([
  [{ status: 409, data: { code: "name_conflict", detail: "taken" } }, "rework.writeFailure.name_conflict"],
  [{ status: 409, data: { code: "processing_active", detail: "busy" } }, "rework.writeFailure.processing_active"],
  [{ status: 422, data: { code: "invalid_fields", detail: "bad" } }, "rework.writeFailure.invalid_fields"],
  [{ status: 500, data: { detail: "internal error" } }, "rework.writeFailure.other"],
])("keeps the rename dialog open and explains a refusal (%o)", async (error, detail) => {
  probe.renameDocument.mockRejectedValueOnce(error);
  await openDocuments();
  await menuAction("rename");
  setName("minutes");
  await saveRename();
  expect(probe.showError).toHaveBeenCalledWith({ summary: "validation.error", detail });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("disables manager document rename while processing is under way", async () => {
  probe.processing = {
    "doc-0": {
      id: "processing",
      document_id: "doc-0",
      status: "running",
      stage: "extraction",
      profile: "fast",
      revision: 1,
      created_at: "2026-10-24T10:00:00Z",
      chunks: 0,
      vectors: 0,
    },
  };
  await openDocuments();
  await click(action("action.more"));
  const item = [...document.querySelectorAll('[role="presentation"] li')].find((node) =>
    node.textContent?.includes("rework.resources.action.rename"),
  )!;
  expect(item.getAttribute("aria-disabled")).toBe("true");
  expect(item.textContent).toContain("rework.resources.action.renameDisabledWhileProcessing");
  await click(item);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("offers no document rename to a reader", async () => {
  probe.canWrite = false;
  await openDocuments();
  await click(action("action.more"));
  const labels = [...document.querySelectorAll('[role="presentation"] li')].map((node) => node.textContent);
  expect(labels.some((label) => label?.includes("rework.resources.action.rename"))).toBe(false);
});

/** Folder listings the copy dialog reads: the root holds Drafts and Archives. */
function copyListings(archivesWritable = true) {
  const folder = (id: string, name: string) => ({
    id,
    name,
    parent_id: null,
    space_id: "space-1",
    path: `/${id}/`,
    created_at: "2026-10-18T08:00:00Z",
  });
  const drafts = folder("drafts-id", "Drafts");
  const archives = folder("archives-id", "Archives");
  probe.findEntries.mockImplementation(async ({ parentId }: { parentId?: string }) => ({
    items: parentId ? [] : [drafts, archives].map((data) => ({ kind: "folder", data })),
    ancestors: parentId === "archives-id" ? [archives] : parentId === "drafts-id" ? [drafts] : [],
    total: parentId ? 0 : 2,
    can_write: parentId === "archives-id" ? archivesWritable : true,
    uploaders: {},
  }));
}
const dialogButton = (text: string) =>
  [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes(text))!;

it("copies a manager document into a folder the person picks and names the copy", async () => {
  copyListings();
  probe.copyDocument.mockResolvedValueOnce({ name: "report-0 (2).pdf" });
  await openDocuments();
  await menuAction("copyTo");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("rework.resources.copyDialog.title");
  // Only the organization's spaces are offered.
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.copyDialog.confirm"));
  expect(probe.copyDocument).toHaveBeenCalledExactlyOnceWith({
    id: "archives-id",
    "Idempotency-Key": expect.any(String),
    documentCopy: { source_document_id: "doc-0" },
  });
  expect(probe.showSuccess).toHaveBeenCalledWith({ summary: "rework.resources.copyDialog.copiedAs" });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(probe.legacyRequests).toEqual([]);
});

it("copies with the source's processing profile when processing is on", async () => {
  copyListings();
  probe.processingEnabled = true;
  probe.processing = {
    "doc-0": {
      id: "processing",
      document_id: "doc-0",
      status: "succeeded",
      stage: "indexing",
      profile: "rich",
      revision: 3,
      created_at: "2026-10-24T10:00:00Z",
      chunks: 1,
      vectors: 1,
    },
  };
  await openDocuments();
  await menuAction("copyTo");
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.copyDialog.confirm"));
  expect(probe.copyDocument.mock.calls[0][0].documentCopy).toEqual({ source_document_id: "doc-0", profile: "rich" });
  expect(probe.showSuccess).toHaveBeenCalledWith({ summary: "rework.resources.copyDialog.copied" });
});

it("offers Copy to to a reader but refuses a folder they cannot write", async () => {
  copyListings(false);
  probe.canWrite = false;
  await openDocuments();
  await menuAction("copyTo");
  await click(dialogButton("Archives"));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("rework.resources.copyDialog.readOnly");
  expect(dialogButton("rework.resources.copyDialog.confirm").hasAttribute("disabled")).toBe(true);
});

it.each([
  [{ status: 403, data: { code: "forbidden", detail: "forbidden" } }, "rework.writeFailure.forbidden"],
  [{ status: 422, data: { code: "quota_exceeded", detail: "full" } }, "rework.writeFailure.quota_exceeded"],
  [{ status: 500, data: { detail: "internal error" } }, "rework.writeFailure.other"],
])("keeps the copy dialog open and explains a refusal (%o)", async (error, detail) => {
  copyListings();
  probe.copyDocument.mockRejectedValueOnce(error);
  await openDocuments();
  await menuAction("copyTo");
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.copyDialog.confirm"));
  expect(probe.showError).toHaveBeenCalledWith({ summary: "validation.error", detail });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("names the agent next to the person who added a document from a conversation", async () => {
  probe.uploaders = { writer: "Priya Nair" };
  probe.agents = { "doc-0": "Assistant juridique" };
  await openDocuments(2);
  // One document came from a conversation; the other shows its uploader alone.
  const text = container.textContent ?? "";
  expect(text.split("rework.resources.addedVia").length - 1).toBe(1);
  expect(text).toContain("Priya Nair");
});

it("roots a KB explorer inside its managed folder and withholds writes", async () => {
  await act(async () =>
    root.render(<DocumentWorkspace key="kb" managerSpaceId="space-1" rootFolderId="child-id" readOnly />),
  );
  expect(probe.query.parentId).toBe("child-id");
  expect(action("menu.newFolder")).toBeNull();
  expect(container.textContent).not.toContain("rework.resources.roots.resources");
  const breadcrumb = container.querySelector('nav[aria-label="Breadcrumb"]');
  expect(breadcrumb?.textContent).toContain("Child");
  expect(breadcrumb?.textContent).not.toContain("Library");
  expect(probe.legacyRequests).toEqual([]);
});

it("moves a manager document to a folder of its own space, keeping its id", async () => {
  copyListings();
  await openDocuments();
  await menuAction("moveTo");
  const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
  expect(dialog()).toContain("rework.resources.moveDialog.title");
  // A move stays in the space: no space to choose.
  expect(dialog()).not.toContain("rework.resources.copyDialog.space");
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.moveDialog.confirm"));
  expect(probe.moveDocument).toHaveBeenCalledExactlyOnceWith({
    id: "doc-0",
    documentFolder: { folder_id: "archives-id" },
  });
  expect(probe.showSuccess).toHaveBeenCalledWith({ summary: "rework.resources.moveDialog.moved" });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  [{ status: 409, data: { code: "name_conflict", detail: "taken" } }, "rework.writeFailure.name_conflict"],
  [{ status: 409, data: { code: "processing_active", detail: "busy" } }, "rework.writeFailure.processing_active"],
  [{ status: 500, data: { detail: "internal error" } }, "rework.writeFailure.other"],
])("keeps the move dialog open and explains a refusal (%o)", async (error, detail) => {
  copyListings();
  probe.moveDocument.mockRejectedValueOnce(error);
  await openDocuments();
  await menuAction("moveTo");
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.moveDialog.confirm"));
  expect(probe.showError).toHaveBeenCalledWith({ summary: "validation.error", detail });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("disables a document move while it enters or leaves search", async () => {
  await openDocuments();
  probe.documents[0].retrievable_pending = true;
  await render();
  await click(action("action.more"));
  const item = [...document.querySelectorAll('[role="presentation"] li')].find((node) =>
    node.textContent?.includes("rework.resources.action.moveTo"),
  )!;
  expect(item.getAttribute("aria-disabled")).toBe("true");
  expect(item.textContent).toContain("rework.resources.action.moveDisabledWhileProcessing");
});

it("lists a document's folder choices together, moving under copying", async () => {
  await openDocuments();
  await click(action("action.more"));
  const labels = [...document.querySelectorAll('[role="presentation"] li')].map((node) => node.textContent ?? "");
  const at = (name: string) => labels.findIndex((label) => label.includes(`rework.resources.action.${name}`));
  expect(at("copyTo")).toBeGreaterThan(-1);
  expect(at("moveTo")).toBe(at("copyTo") + 1);
});

it("offers a new version while processing, which it supersedes, but not while search inclusion changes", async () => {
  probe.processing = {
    "doc-0": {
      id: "processing",
      document_id: "doc-0",
      status: "running",
      stage: "extraction",
      profile: "fast",
      revision: 1,
      created_at: "2026-10-24T10:00:00Z",
      chunks: 0,
      vectors: 0,
    },
  };
  await openDocuments();
  await menuAction("versions");
  expect(probe.versionsCanWrite).toBe(true);
  probe.documents[0].retrievable_pending = true;
  await render();
  await menuAction("versions");
  expect(probe.versionsCanWrite).toBe(false);
});

it("moves a folder elsewhere in its space, never into itself, and not where it already is", async () => {
  const folder = (id: string, name: string) => ({
    id,
    name,
    parent_id: null,
    space_id: "space-1",
    path: `/${id}/`,
    created_at: "2026-10-18T08:00:00Z",
  });
  const library = folder("root-id", "Library");
  const archives = folder("archives-id", "Archives");
  probe.findEntries.mockImplementation(async ({ parentId }: { parentId?: string }) => ({
    items: parentId ? [] : [library, archives].map((data) => ({ kind: "folder", data })),
    ancestors: parentId === "archives-id" ? [archives] : [],
    total: parentId ? 0 : 2,
    can_write: true,
    uploaders: {},
  }));
  await menuAction("moveTo");
  // It sits at the top level: choosing it again changes nothing, so it cannot be confirmed.
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("rework.resources.moveDialog.here");
  expect(dialogButton("rework.resources.moveDialog.confirm").hasAttribute("disabled")).toBe(true);
  expect(dialogButton("Library")).toBeUndefined();
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.moveDialog.confirm"));
  expect(probe.moveFolder).toHaveBeenCalledExactlyOnceWith({
    id: "root-id",
    folderParent: { parent_id: "archives-id" },
  });
});

it("opens an inherited search folder without write actions even for a source editor, retaining explicit copy", async () => {
  copyListings();
  await openDocuments();
  await act(async () =>
    root.render(<DocumentWorkspace key="inherited" managerSpaceId="space-1" initialFolderId="root-id" readOnly />),
  );
  expect(probe.query.parentId).toBe("root-id");
  expect(action("menu.newFolder")).toBeNull();
  expect(action("action.addFile")).toBeNull();
  await click(action("action.more"));
  const menu = document.querySelector('[role="presentation"]')?.textContent ?? "";
  for (const action of ["rename", "moveTo", "delete", "searchable", "relaunchIngestion"])
    expect(menu).not.toContain(`rework.resources.action.${action}`);
  expect(menu).toContain("rework.resources.action.copyTo");
  expect(menu).toContain("rework.resources.action.download");
  await click(
    [...document.querySelectorAll('[role="presentation"] li')].find((node) =>
      node.textContent?.includes("rework.resources.action.copyTo"),
    )!,
  );
  await click(dialogButton("Archives"));
  await click(dialogButton("rework.resources.copyDialog.confirm"));
  expect(probe.copyDocument).toHaveBeenCalledOnce();
  expect(probe.deleteDocument).not.toHaveBeenCalled();
});

async function selectAll() {
  await act(async () => {
    (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
  });
}
it("downloads selected CP originals and supports readers without exposing writes", async () => {
  probe.canWrite = false;
  await openDocuments(2);
  await selectAll();
  expect(action("bulkActions.includeInSearch")).toBeNull();
  expect(action("bulkActions.delete")).toBeNull();
  await click(action("bulkActions.download"));
  expect(probe.download).toHaveBeenCalledOnce();
  expect(
    probe.download.mock.calls[0][0].map((e: { document: { id: string }; filename: string }) => [
      e.document.id,
      e.filename,
    ]),
  ).toEqual([
    ["doc-0", "report-0.pdf"],
    ["doc-1", "report-1.pdf"],
  ]);
});
it("offers explicit include and exclude for a mixed selection and reports partial refusal", async () => {
  await openDocuments(2);
  probe.documents[1].retrievable = true;
  await render();
  await selectAll();
  expect(action("bulkActions.includeInSearch")).not.toBeNull();
  expect(action("bulkActions.excludeFromSearch")).not.toBeNull();
  probe.inclusion.mockRejectedValueOnce({ status: 409, data: { code: "document_not_indexed" } });
  await click(action("bulkActions.includeInSearch"));
  expect(probe.inclusion).toHaveBeenCalledWith({ id: "doc-0", setRetrievable: { retrievable: true } });
  expect(probe.showError).toHaveBeenCalledWith(
    expect.objectContaining({ summary: "rework.resources.bulkActions.partialFailure" }),
  );
});
it("offers both directions recursively for folders and preserves their names in downloads", async () => {
  const document = {
    id: "deep",
    name: "report.txt",
    size: 2,
    retrievable: false,
    retrievable_pending: false,
    space_id: "space-1",
    folder_id: "root-id",
    mime: "text/plain",
    sha256: "a",
    created_by: "writer",
    created_at: "today",
  };
  probe.findEntries.mockResolvedValue({ items: [{ kind: "document", data: document }], total: 1 });
  await selectAll();
  expect(action("bulkActions.includeInSearch")).not.toBeNull();
  await click(action("bulkActions.includeInSearch"));
  expect(probe.inclusion).toHaveBeenCalledWith({ id: "deep", setRetrievable: { retrievable: true } });
  await click(action("bulkActions.download"));
  expect(probe.download.mock.calls[0][0]).toEqual([{ document, filename: "Library/report.txt" }]);
});
it.each([
  ["download", "downloadEmpty"],
  ["includeInSearch", "includeEmpty"],
  ["excludeFromSearch", "excludeEmpty"],
])("explains an empty folder for %s without starting any operation", async (command, message) => {
  probe.findEntries.mockResolvedValue({ items: [], total: 0 });
  await selectAll();
  await click(action(`bulkActions.${command}`));
  expect(probe.showInfo).toHaveBeenCalledWith({ summary: `rework.resources.toast.${message}` });
  expect(probe.inclusion).not.toHaveBeenCalled();
  expect(probe.download).not.toHaveBeenCalled();
});
it("prevents repeated commands and stops remaining writes after an account switch", async () => {
  await openDocuments(2);
  await selectAll();
  let finish: (value: unknown) => void;
  probe.inclusion.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await click(action("bulkActions.includeInSearch"));
  await click(action("bulkActions.includeInSearch"));
  expect(probe.inclusion).toHaveBeenCalledTimes(1);
  probe.actor = "other";
  await act(async () => finish!({ retrievable_pending: true }));
  expect(probe.inclusion).toHaveBeenCalledTimes(1);
  expect(probe.showSuccess).not.toHaveBeenCalled();
});
it("cancels a folder enumeration on navigation and never publishes its ZIP", async () => {
  let finish: (value: unknown) => void;
  probe.findEntries.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await selectAll();
  await click(action("bulkActions.download"));
  await click(namedFolder("Library"));
  await act(async () => finish!({ items: [], total: 0 }));
  expect(probe.download).not.toHaveBeenCalled();
  expect(probe.showError).not.toHaveBeenCalled();
});
it("reports a failed ZIP without clearing the selection and allows retry", async () => {
  await openDocuments(2);
  await selectAll();
  probe.download.mockRejectedValueOnce(new Error("incomplete"));
  await click(action("bulkActions.download"));
  expect(probe.showError).toHaveBeenCalled();
  expect(action("bulkActions.download")).not.toBeNull();
  await click(action("bulkActions.download"));
  expect(probe.download).toHaveBeenCalledTimes(2);
});
it("navigates by keyboard and back through IDs, preserving the upload tour anchor", async () => {
  const folder = namedFolder("Library")!;
  await act(async () =>
    folder.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  expect(probe.query.parentId).toBe("root-id");
  expect(container.querySelector('[data-tour="resources-upload"]')).not.toBeNull();
  await click(namedFolder("Child"));
  expect(probe.query.parentId).toBe("child-id");
  await click(action("action.back"));
  expect(probe.query.parentId).toBe("root-id");
});
it("keeps a failed KB root scoped without exposing the space root", async () => {
  probe.error = true;
  await act(async () => root.render(<DocumentWorkspace managerSpaceId="space-1" rootFolderId="deleted" readOnly />));
  expect(probe.query.parentId).toBe("deleted");
  expect(container.textContent).not.toContain("Library");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});
it("keeps status and error detail from CP, independent of the local task feed", async () => {
  await openDocuments();
  probe.processing["doc-0"] = {
    id: "run",
    document_id: "doc-0",
    status: "failed",
    stage: "extraction",
    profile: "fast",
    error_code: "deadline_exceeded",
    revision: 2,
    created_at: "today",
    completed_at: null,
    retry_of: null,
    chunks: 0,
    vectors: 0,
    rows: null,
  };
  await render();
  await act(async () =>
    container.querySelector('[data-variant="failed"]')!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
  );
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    "rework.documentStorage.processingErrors.deadline_exceeded",
  );
});
it("releases selection busy state when write authority disappears during a command", async () => {
  await openDocuments(2);
  await selectAll();
  let finish: (value: unknown) => void;
  probe.inclusion.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await click(action("bulkActions.includeInSearch"));
  probe.canWrite = false;
  await render();
  await act(async () => finish!({ retrievable_pending: true }));
  probe.canWrite = true;
  await render();
  expect((action("bulkActions.includeInSearch") as HTMLButtonElement).disabled).toBe(false);
  await click(action("bulkActions.download"));
  expect(probe.download).toHaveBeenCalledOnce();
  expect(probe.inclusion).toHaveBeenCalledTimes(1);
});
it("applies server search and sorting with pagination and selection reset", async () => {
  await openDocuments(51);
  await click(container.querySelector('button[aria-label="dataTable.pagination.next"]'));
  expect(probe.query.offset).toBe(50);
  const sizeHeader = [...container.querySelectorAll('button, th, [role="columnheader"]')].find((e) =>
    e.textContent?.includes("rework.resources.columns.size"),
  )!;
  await click(sizeHeader);
  expect(probe.query).toMatchObject({ offset: 0, order: "size_asc" });
  await click(sizeHeader);
  expect(probe.query.order).toBe("size_desc");
  await click(sizeHeader);
  expect(probe.query.order).toBe("size_asc");
  await selectAll();
  const input = container.querySelector('input[aria-label="rework.resources.search.ariaLabel"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "report");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(probe.query).toMatchObject({ search: "report", offset: 0 });
  expect(action("bulkActions.delete")).toBeNull();
  await click(container.querySelector('button[aria-label="rework.resources.search.clearAriaLabel"]'));
  expect(probe.query.search).toBe("");
});
it("supports range selection and keeps portal menu clicks from changing selected rows", async () => {
  await openDocuments(3);
  const rows = [...container.querySelectorAll('[class*="datatable-row"]')].filter((e) =>
    e.querySelector('input[type="checkbox"]'),
  );
  await act(async () => rows[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  await act(async () => rows[2].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, shiftKey: true })));
  expect(container.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(4);
  const more = rows[1].querySelector('button[aria-label="rework.resources.action.more"]')!;
  await click(more);
  const labels = [...document.querySelectorAll('[role="option"]')].map((e) => e.textContent);
  await click(
    [...document.querySelectorAll('[role="option"]')].find((e) =>
      e.textContent?.includes("rework.resources.action.versions"),
    )!,
  );
  expect(container.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(4);
  await act(async () => rows[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
  expect([...document.querySelectorAll('[role="option"]')].map((e) => e.textContent)).toEqual(labels);
});
it("stops resolving an upload folder chain when its caller cancels during creation", async () => {
  await click(namedFolder("Library"));
  await click(action("action.addFile"));
  const ensure = probe.drawerProps[probe.drawerProps.length - 1].ensureFolderPath as (
    segments: string[],
    guard: () => void,
  ) => Promise<string | null>;
  let stopped = false;
  const pending = ensure(["one", "two"], () => {
    if (stopped) throw new Error("stopped");
  });
  const failed = expect(pending).rejects.toThrow("stopped");
  stopped = true;
  await act(async () => probe.createResolve!());
  await failed;
  expect(probe.creates).toHaveLength(1);
});

it("allows new selection commands after navigating away from a pending mutation", async () => {
  await openDocuments(2);
  await selectAll();
  let finishOld: (value: unknown) => void;
  let finishNew: (value: unknown) => void;
  probe.inclusion.mockReturnValueOnce(
    new Promise((resolve) => {
      finishOld = resolve;
    }),
  );
  await click(action("bulkActions.includeInSearch"));
  await click(container.querySelector('button[aria-label="rework.resources.action.back"]'));
  await click(namedFolder("Library"));
  await selectAll();
  probe.inclusion.mockReturnValueOnce(
    new Promise((resolve) => {
      finishNew = resolve;
    }),
  );
  await click(action("bulkActions.includeInSearch"));
  expect(probe.inclusion).toHaveBeenCalledTimes(2);
  await act(async () => finishOld!({ retrievable_pending: true }));
  expect((action("bulkActions.includeInSearch") as HTMLButtonElement).disabled).toBe(true);
  expect(probe.showSuccess).not.toHaveBeenCalled();
  await act(async () => finishNew!({ retrievable_pending: true }));
  expect(probe.inclusion).toHaveBeenCalledTimes(3);
  expect((action("bulkActions.includeInSearch") as HTMLButtonElement).disabled).toBe(false);
  expect(probe.showSuccess).toHaveBeenCalledOnce();
});
