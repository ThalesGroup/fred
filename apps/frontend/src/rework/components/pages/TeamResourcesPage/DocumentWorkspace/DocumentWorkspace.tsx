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

import type { OptionModel } from "@models/Option.model.ts";
import { deletedDeliverables } from "@rework/features/deletedDeliverables";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { writeRefusal } from "@rework/features/writeFailure";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import { useConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider";
import type { SortState } from "@shared/molecules/DataTable/DataTable.tsx";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { documentDisplayName } from "@shared/molecules/DocumentNameCell/documentNaming.ts";
import DocumentPreviewDrawer from "@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer.tsx";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import Select from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { DocumentUploadDrawer } from "@shared/organisms/DocumentUploadDrawer/DocumentUploadDrawer.tsx";
import {
  MAX_FOLDER_DEPTH,
  exceedsMaxFolderDepth,
  folderPathDepth,
  relativeDirSegments,
} from "@shared/organisms/DocumentUploadDrawer/droppedPaths.ts";
import ResourceExplorer from "@shared/organisms/ResourceExplorer/ResourceExplorer.tsx";
import { fromEvent } from "file-selector";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { useDocumentPreview } from "../../../../../components/documents/common/useDocumentPreview";
import type { Profile } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import BulkActionsBar from "../BulkActionsBar/BulkActionsBar.tsx";
import CreateFolderModal from "../CreateFolderModal/CreateFolderModal.tsx";
import styles from "./DocumentWorkspace.module.css";
import ResourceTreeDrawer, { type TreeAction } from "./ResourceTreeDrawer/ResourceTreeDrawer.tsx";
import {
  DEFAULT_ORDERING,
  SORTABLE_COLUMN_KEYS,
  orderingFromSortState,
  sortStateFromOrdering,
  type DocumentOrdering,
  type DocumentSortField,
} from "./documentOrdering.ts";
import { useDocumentSelectionActions } from "./useDocumentSelectionActions";

import {
  useCreateFolderMutation,
  useDeleteDocumentMutation,
  useDeleteFolderMutation,
  useLazyEntriesQuery,
  useSetRetrievableMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  downloadManagerDocument,
  presentManagerDocument,
  type ResourceDocument,
} from "../../../../features/imports/managerDocuments";
import { startManagerProcessing } from "../../../../features/imports/managerImportRun";
import { folderNode, type FolderNode } from "./managerFolderNode.ts";

import { rowKey, useDocumentColumns, type Row } from "./useDocumentColumns";

import { useDocumentDialogs } from "./useDocumentDialogs";

import { useDocumentDirectory } from "./useDocumentDirectory";

const DEFAULT_PAGE_SIZE = 50;

interface DocumentWorkspaceProps {
  managerSpaceId: string;
  /** Start and remain inside this managed folder. */
  rootFolderId?: string;
  /** Open a search result folder without restricting the source tree to it. */
  initialFolderId?: string;
  /** Notified after any action that adds or removes a document (upload,
   * single/bulk removal, folder deletion) — lets the parent page's storage
   * stats cards (file count/size by type) refresh without owning any of
   * this workspace's own mutation plumbing. */
  onDocumentsChanged?: () => void;
  /** Offer no way to write. A Knowledge Base library is filled by its pod and
   * the backend refuses every person-facing mutation against it, so upload,
   * folder creation, rename, move, deletion and the bulk selection they serve
   * are absent rather than shown disabled. Reading — opening, previewing,
   * downloading, searching — is untouched. */
  readOnly?: boolean;
}

/** Work in flight carries a drive document's content or placement: it cannot move yet. */
const managerBusy = (doc: ResourceDocument) =>
  doc.managerProcessing?.status === "pending" ||
  doc.managerProcessing?.status === "running" ||
  !!doc.managerDocument?.retrievable_pending;

type DocMenuAction = TreeAction;

/** An OS file drag (not a text/element drag) — shared by every drop surface. */
const isFileDrag = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");

/** Documents in one Control Plane space; all listing and write authority stays server-side. */
function DocumentWorkspace({
  managerSpaceId,
  rootFolderId,
  initialFolderId,
  onDocumentsChanged,
  readOnly = false,
}: DocumentWorkspaceProps) {
  const { t } = useTranslation();
  const corpusLabel = t("rework.resources.roots.resources");
  const dispatch = useDispatch();
  // One place the sortable columns get their label, shared by the column
  // definitions and by the sort-state translation both ways.
  const columnLabel = useCallback((field: DocumentSortField) => t(SORTABLE_COLUMN_KEYS[field]), [t]);
  const { showSuccess, showError, showWarn } = useToast();
  const { showConfirmationDialog } = useConfirmationDialog();

  const [currentFolderFull, setCurrentFolderFull] = useState<string | null>(initialFolderId ?? rootFolderId ?? null);
  const [search, setSearch] = useState("");
  const [rowsPerPage, setRowsPerPage] = useState(DEFAULT_PAGE_SIZE);
  const [ordering, setOrdering] = useState<DocumentOrdering>(DEFAULT_ORDERING);
  const [folderOffset, setFolderOffset] = useState(0);
  const {
    query: managerQuery,
    directory,
    failedRead,
  } = useDocumentDirectory({
    id: managerSpaceId,
    parentId: currentFolderFull ?? rootFolderId,
    search,
    order: `${ordering.by}_${ordering.order}`,
    offset: folderOffset,
    limit: rowsPerPage,
  });
  const [findManagerEntries] = useLazyEntriesQuery();
  const [createManagerFolder] = useCreateFolderMutation();
  const [deleteDocument] = useDeleteDocumentMutation();
  const [deleteManagerFolder] = useDeleteFolderMutation();
  const folderDeletions = useRef(new Map<string, Promise<unknown>>());
  const deleteManagerOnce = useCallback(
    (id: string) => {
      const existing = folderDeletions.current.get(id);
      if (existing) return existing;
      const request = deleteManagerFolder({ id }).unwrap();
      folderDeletions.current.set(id, request);
      void request.finally(() => folderDeletions.current.delete(id)).catch(() => {});
      return request;
    },
    [deleteManagerFolder],
  );
  // The explorer hides its table on an empty page, so its own pagination
  // cannot recover after the last row of the last page is removed.
  useEffect(() => {
    if (!directory) return;
    const last = Math.max(0, Math.ceil(directory.total / rowsPerPage) - 1) * rowsPerPage;
    if (folderOffset > last) {
      setFolderOffset(last);
      setSelectedKeys(new Set());
    }
  }, [directory, folderOffset, rowsPerPage]);
  const canCreateFolder = directory?.can_write === true && !readOnly;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const currentFull = currentFolderFull;
  const [, setNavigationHistory] = useState<(string | null)[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string | number>>(new Set());
  const [rowMenuRequest, setRowMenuRequest] = useState<{ key: string; x: number; y: number; id: number } | null>(null);
  const nextRowMenuRequestId = useRef(0);
  const clearHandledRowMenuRequest = useCallback((id: number) => {
    setRowMenuRequest((request) => (request?.id === id ? null : request));
  }, []);
  const workspaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const clearSelectedText = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const selection = window.getSelection();
      if (selection?.isCollapsed || !selection?.anchorNode || !workspaceRef.current?.contains(selection.anchorNode))
        return;
      selection.removeAllRanges();
    };
    document.addEventListener("pointerdown", clearSelectedText, true);
    return () => document.removeEventListener("pointerdown", clearSelectedText, true);
  }, []);
  const { setRenameTarget, setCopyTarget, setMoveTarget, setVersionsTarget, dialogs } = useDocumentDialogs({
    managerSpaceId,
    location: `${managerSpaceId}:${currentFolderFull ?? ""}`,
    canCreateFolder,
    processingEnabled: directory?.processing_enabled === true,
  });
  const relaunchRequests = useRef(new Set<string>());
  const [pendingRelaunches, setPendingRelaunches] = useState(new Set<string>());
  const [profilePromptOpen, setProfilePromptOpen] = useState(false);
  const [relaunchProfile, setRelaunchProfile] = useState<Profile>();
  const profileAnswer = useRef<((profile: Profile | undefined) => void) | null>(null);
  const answerProfile = (profile: Profile | undefined) => {
    setProfilePromptOpen(false);
    profileAnswer.current?.(profile);
    profileAnswer.current = null;
  };
  const isRelaunchable = (doc: ResourceDocument): boolean =>
    !pendingRelaunches.has(doc.identity.document_uid) &&
    (!doc.managerProcessing || doc.managerProcessing.status === "failed");
  const [uploadOpen, setUploadOpen] = useState(false);
  // Files dropped on a folder row, handed to the upload drawer as its initial list;
  // cleared on close so a later "+"-opened drawer starts empty.
  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>(undefined);
  // Set only when the upload drawer was opened by dropping files onto a
  // folder row — the drop target is not necessarily the folder currently
  // being viewed, so it overrides the destination for that one upload
  // without changing navigation. Cleared alongside droppedFiles on close.
  const [dropTargetNode, setDropTargetNode] = useState<FolderNode | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<{ full: string; surface: "table" | "tree" } | null>(null);
  // OS-file drag hovering anywhere over the opened folder's page (not a
  // specific folder row) — drives the full-page "drop here" overlay.
  const [pageDragOver, setPageDragOver] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [updateManagerRetrievable] = useSetRetrievableMutation();

  const managerNode = useMemo<FolderNode>(() => {
    const current = directory?.ancestors[directory.ancestors.length - 1];
    return {
      ...(current ? folderNode(current) : { name: "", full: "", children: new Map() }),
      children: new Map(
        (directory?.items ?? []).flatMap((entry) =>
          entry.kind === "folder" ? [[entry.data.id, folderNode(entry.data)] as const] : [],
        ),
      ),
    };
  }, [directory]);
  const currentNode: FolderNode = managerNode;
  const displayPath = directory?.ancestors.map((folder) => folder.name).join("/");
  const location = `${managerSpaceId}:${currentFull ?? ""}`;
  const locationRef = useRef(location);
  locationRef.current = location;
  const handleRowsPerPageChange = useCallback((limit: number) => {
    setRowsPerPage(limit);
    setFolderOffset(0);
    setSelectedKeys(new Set());
  }, []);

  // Sorting changes the whole directory order: reset pagination and selection.
  const handleSortChange = useCallback(
    (next: SortState | null) => {
      const sort = orderingFromSortState(next, columnLabel);
      setOrdering(sort);
      setFolderOffset(0);
      setSelectedKeys(new Set());
    },
    [columnLabel],
  );

  // Explicit refresh complements focus refresh and processing polling.
  const [refreshing, setRefreshing] = useState(false);
  const refreshView = useCallback(async () => {
    setRefreshing(true);
    try {
      await managerQuery.refetch();
      return;
    } finally {
      setRefreshing(false);
    }
  }, [managerQuery]);

  const navigateTo = useCallback(
    (full: string | null) => {
      setNavigationHistory((prev) => [...prev, currentFolderFull]);
      setCurrentFolderFull(full);

      setFolderOffset(0);
      setSearch("");
      setCreateOpen(false);
      setRenameTarget(null);
      setUploadOpen(false);

      setSelectedKeys(new Set());
    },
    [currentFolderFull, managerSpaceId],
  );

  const navigateBack = useCallback(() => {
    setNavigationHistory((prev) => {
      if (prev.length === 0) return prev;
      setCurrentFolderFull(prev[prev.length - 1]);

      setFolderOffset(0);
      setSearch("");
      setCreateOpen(false);
      setRenameTarget(null);
      setUploadOpen(false);

      setSelectedKeys(new Set());
      return prev.slice(0, -1);
    });
  }, [managerSpaceId]);

  const setDocumentRetrievable = useCallback(
    (doc: ResourceDocument, value: boolean) =>
      updateManagerRetrievable({ id: doc.identity.document_uid, setRetrievable: { retrievable: value } }).unwrap(),
    [updateManagerRetrievable],
  );
  const { preview, previewTarget, closePreview } = useDocumentPreview();

  const relaunchIngestion = useCallback(
    async (docs: ResourceDocument[]): Promise<boolean> => {
      if (docs.length === 0 || docs.some((doc) => relaunchRequests.current.has(doc.identity.document_uid)))
        return false;
      for (const doc of docs) relaunchRequests.current.add(doc.identity.document_uid);
      setPendingRelaunches(new Set(relaunchRequests.current));
      try {
        let selectedProfile: Profile | undefined;
        if (docs.some((doc) => !doc.processing?.profile)) {
          setRelaunchProfile(undefined);
          setProfilePromptOpen(true);
          selectedProfile = await new Promise<Profile | undefined>((resolve) => {
            profileAnswer.current = resolve;
          });
          if (!selectedProfile) return false;
        }
        try {
          for (const doc of docs)
            await startManagerProcessing(
              dispatch,
              doc.identity.document_uid,
              doc.managerProcessing?.profile ?? selectedProfile ?? "fast",
              doc.managerProcessing,
            );
          showSuccess?.({ summary: t("rework.resources.toast.relaunchStarted", { count: docs.length }) });
          return true;
        } catch (e: unknown) {
          showError?.({
            summary: t("validation.error"),
            detail: (e as { data?: { detail?: string } })?.data?.detail ?? t("rework.resources.toast.relaunchError"),
          });
          return false;
        }
      } finally {
        for (const doc of docs) relaunchRequests.current.delete(doc.identity.document_uid);
        setPendingRelaunches(new Set(relaunchRequests.current));
      }
    },
    [dispatch, showSuccess, showError, t],
  );

  // Confirmation covers recursive CP deletion; the server enforces activity and rights.
  const confirmDeleteFolder = useCallback(
    async (node: FolderNode) => {
      if (node.managerFolder) {
        const id = node.managerFolder.id;
        showConfirmationDialog({
          title: t("rework.resources.confirm.deleteFolderTitle"),
          message: t("rework.resources.confirm.deleteManagerFolder", { name: node.name }),
          onConfirm: async () => {
            if (!mounted.current || locationRef.current !== location || folderDeletions.current.has(id)) return;
            try {
              await deleteManagerOnce(id);
              if (mounted.current && locationRef.current === location)
                showSuccess?.({ summary: t("rework.resources.toast.deleteFolderSuccess") });
            } catch (e) {
              if (mounted.current && locationRef.current === location)
                showError?.({
                  summary: t("validation.error"),
                  detail: writeRefusal(e, t, { folder: true }),
                });
            }
          },
        });
        return;
      }
    },
    [deleteManagerOnce, location, showConfirmationDialog, showSuccess, showError, t],
  );

  /** Seed the ingestion drawer with an OS-file drop, targeting `node`.
   * `requireDir` (the corpus root, where a file can only live inside a
   * library): keep only files that came out of a dropped folder — their
   * chain becomes the library — and reject loose ones, with a toast. */
  const openDrawerWithDroppedFiles = (event: React.DragEvent, node: FolderNode, requireDir = false) => {
    event.preventDefault();
    // fromEvent must start synchronously: the DataTransfer entries needed to
    // walk a dropped directory are dead once the drop handler has returned.
    void fromEvent(event.nativeEvent).then((items) => {
      let dropped = items.filter((item): item is File => item instanceof File);
      if (requireDir) {
        const foldered = dropped.filter((file) => relativeDirSegments(file).length > 0);
        if (foldered.length === 0) {
          if (dropped.length > 0)
            showError?.({
              summary: t("rework.resources.rootDrop.rejectedTitle"),
              detail: t("rework.resources.rootDrop.rejectedDetail"),
            });
          return;
        }
        if (foldered.length < dropped.length)
          showWarn?.({
            summary: t("rework.resources.rootDrop.rejectedTitle"),
            detail: t("rework.resources.rootDrop.skippedDetail", { count: dropped.length - foldered.length }),
          });
        dropped = foldered;
      }
      // Depth guardrail (#2355): a file may not end up nested deeper than
      // MAX_FOLDER_DEPTH levels, destination included — the mirrored folder
      // chain is bounded the same way server-side (422 past the cap).
      const destinationDepth = folderPathDepth(node.managerFolder?.path);
      const shallow = dropped.filter((file) => !exceedsMaxFolderDepth(file, destinationDepth));
      if (shallow.length < dropped.length) {
        if (shallow.length === 0) {
          showError?.({
            summary: t("documentLibrary.tooDeepTitle"),
            detail: t("documentLibrary.tooDeepRejected", { max: MAX_FOLDER_DEPTH }),
          });
          return;
        }
        showWarn?.({
          summary: t("documentLibrary.tooDeepTitle"),
          detail: t("documentLibrary.tooDeepSkipped", {
            count: dropped.length - shallow.length,
            max: MAX_FOLDER_DEPTH,
          }),
        });
        dropped = shallow;
      }
      if (dropped.length === 0) return;
      setDropTargetNode(node);
      setDroppedFiles(dropped);
      setUploadOpen(true);
    });
  };

  /** OS-file drag-and-drop onto a folder row: pre-select that folder and open the
   * ingestion drawer seeded with the dropped files. Same gating as the row's
   * upload action. */
  const folderDropProps = (node: FolderNode, droppable: boolean, surface: "table" | "tree") => {
    if (!droppable) return {};
    return {
      "data-drag-over": (dragOverFolder?.full === node.full && dragOverFolder.surface === surface) || undefined,
      onDragOver: (event: React.DragEvent) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragEnter: (event: React.DragEvent) => {
        if (!isFileDrag(event)) return;
        setDragOverFolder({ full: node.full, surface });
      },
      onDragLeave: (event: React.DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragOverFolder((prev) => (prev?.full === node.full && prev.surface === surface ? null : prev));
      },
      onDrop: (event: React.DragEvent) => {
        // The whole page is a drop surface for the opened folder — a drop that
        // landed on this row must not bubble up and hit that target too.
        event.stopPropagation();
        setDragOverFolder(null);
        setPageDragOver(false);
        openDrawerWithDroppedFiles(event, node);
      },
    };
  };

  const childFolders = useMemo(() => [...managerNode.children.values()] as FolderNode[], [managerNode]);

  const rows: Row[] = useMemo(
    () => [
      ...childFolders.map((node): Row => ({ kind: "folder", node })),
      ...(directory?.items ?? [])
        .flatMap((entry) =>
          entry.kind === "document" ? [presentManagerDocument(entry.data, directory?.processing?.[entry.data.id])] : [],
        )
        .map((doc): Row => ({ kind: "document", doc })),
    ],
    [childFolders, directory],
  );

  const filteredRows = rows;

  const selectedDocs = useMemo(
    () =>
      filteredRows
        .filter((row): row is Row & { kind: "document" } => row.kind === "document" && selectedKeys.has(rowKey(row)))
        .map((row) => row.doc),
    [filteredRows, selectedKeys],
  );

  // Selected folder rows (#2446). Folder checkboxes have always rendered but did
  // nothing; these now drive the same contextual bar as documents, with every
  // action applied recursively to the folder's contents.
  const selectedFolders = useMemo(
    () =>
      filteredRows
        .filter((row): row is Row & { kind: "folder" } => row.kind === "folder" && selectedKeys.has(rowKey(row)))
        .map((row) => row.node),
    [filteredRows, selectedKeys],
  );

  const selectionActions = useDocumentSelectionActions({
    spaceId: managerSpaceId,
    location,
    canWrite: canCreateFolder,
    documents: selectedDocs.map((doc) => doc.managerDocument!),
    folders: selectedFolders.flatMap((node) => (node.managerFolder ? [node.managerFolder] : [])),
  });

  const hasSelection = selectedDocs.length > 0 || selectedFolders.length > 0;

  // Unlike the search toggle there is no direction to disambiguate here, so a
  // mixed selection has one unambiguous meaning: relaunch the stuck ones, leave
  // the rest alone. Computed per render rather than memoized — it reads the
  // same live inputs as getDocStatus, and the selection is one page at most.
  // Selected FOLDERS are ignored: their descendants are not resolved.
  const relaunchableSelection = selectedDocs.filter(isRelaunchable);
  const [bulkRelaunching, setBulkRelaunching] = useState(false);
  const bulkRelaunch = async () => {
    if (relaunchableSelection.length === 0) return;
    setBulkRelaunching(true);
    try {
      if (await relaunchIngestion(relaunchableSelection)) setSelectedKeys(new Set());
    } finally {
      setBulkRelaunching(false);
    }
  };

  // Folder deletion cascades server-side. One confirmation includes selected documents.
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const managerBulkPending = useRef(false);
  const bulkDelete = () => {
    if (!hasSelection) return;

    showConfirmationDialog({
      title: t("rework.resources.action.delete"),
      message: [
        selectedFolders.length === 0
          ? t("rework.resources.confirm.deleteManagerDocuments", { count: selectedDocs.length })
          : selectedDocs.length === 0
            ? t("rework.resources.confirm.deleteManagerFolders", { count: selectedFolders.length })
            : t("rework.resources.confirm.deleteManagerMixed", {
                folderCount: selectedFolders.length,
                docCount: selectedDocs.length,
              }),
        ...selectedDocs.flatMap((doc) =>
          deletedDeliverables(documentDisplayName(doc), directory?.deliverables?.[doc.managerDocument!.id], t),
        ),
      ].join(" "),
      onConfirm: async () => {
        if (!mounted.current || locationRef.current !== location || managerBulkPending.current) return;
        managerBulkPending.current = true;
        setBulkDeleting(true);
        const outcomes = await Promise.allSettled([
          ...selectedDocs.map((doc) => deleteDocument({ id: doc.managerDocument!.id }).unwrap()),
          ...selectedFolders.map((node) => deleteManagerOnce(node.managerFolder!.id)),
        ]);
        managerBulkPending.current = false;
        if (mounted.current) setBulkDeleting(false);
        if (!mounted.current || locationRef.current !== location) return;
        setSelectedKeys(new Set());
        const failures = outcomes.filter((result) => result.status === "rejected").length;
        if (failures) {
          const outcome = outcomes.length === 1 ? outcomes[0] : undefined;
          const detail =
            outcome?.status === "rejected"
              ? writeRefusal(outcome.reason, t, { folder: !selectedDocs.length })
              : undefined;
          showError?.({
            summary: t("validation.error"),
            detail:
              detail ??
              t("rework.resources.confirm.deleteManagerPartial", { failed: failures, count: outcomes.length }),
          });
        } else
          showSuccess?.({
            summary: t(
              selectedDocs.length ? "documentLibrary.removeSuccess" : "rework.resources.toast.deleteFolderSuccess",
            ),
          });
      },
    });
    return;
  };

  // Inclusion applies to every published document, including Parquet-only datasets.
  const searchToggleMode = useMemo<"exclude" | "include" | undefined>(() => {
    const toggleable = selectedDocs;
    if (toggleable.length === 0) return undefined;
    const excludedCount = toggleable.filter((doc) => doc.source.retrievable === false).length;
    if (excludedCount === 0) return "exclude";
    if (excludedCount === toggleable.length) return "include";
    return undefined;
  }, [selectedDocs]);

  const toggleSearchable = async (doc: ResourceDocument) => {
    try {
      await setDocumentRetrievable(doc, !doc.source.retrievable);
      if (mounted.current && locationRef.current === location)
        showSuccess({ summary: t("validation.updated"), detail: t("rework.resources.bulkActions.searchSubmitted") });
    } catch (error) {
      if (mounted.current && locationRef.current === location)
        showError({ summary: t("validation.error"), detail: writeRefusal(error, t) });
    }
  };

  const managerFolderPaths = useRef(new Map<string, Promise<string>>());
  const ensureManagerFolderPath = async (segments: string[], checkActive: () => void): Promise<string | null> => {
    let parent = uploadTargetNode.managerFolder?.id ?? null;
    for (const segment of segments) {
      checkActive();
      // The control plane stores folder names in NFC without surrounding whitespace.
      const name = segment.normalize("NFC").trim();
      const key = JSON.stringify([managerSpaceId, parent, name]);
      let pending = managerFolderPaths.current.get(key);
      if (!pending) {
        const parentId = parent;
        pending = (async () => {
          try {
            return (
              await createManagerFolder({
                createFolder: { space_id: managerSpaceId, parent_id: parentId, name },
              }).unwrap()
            ).id;
          } catch (error) {
            checkActive();
            if ((error as { status?: number }).status !== 409) throw error;
            let offset = 0;
            for (;;) {
              checkActive();
              const page = await findManagerEntries({
                id: managerSpaceId,
                parentId: parentId ?? undefined,
                search: name,
                limit: 200,
                offset,
              }).unwrap();
              checkActive();
              const match = page.items.find((entry) => entry.kind === "folder" && entry.data.name === name);
              if (match) return match.data.id;
              offset += page.items.length;
              if (!page.items.length || offset >= page.total) throw error;
            }
          }
        })();
        managerFolderPaths.current.set(key, pending);
        void pending.catch(() => managerFolderPaths.current.delete(key));
      }
      parent = await pending;
      checkActive();
    }
    return parent;
  };

  // Copying a name is a read: offered to everyone, before the actions that write.
  const copyNameOption: OptionModel<"copyName"> = {
    value: "copyName",
    key: "copyName",
    label: t("rework.resources.action.copyName"),
    icon: { category: "outlined", type: "content_copy" },
  };

  // Started inside a promise: without a secure context `navigator.clipboard` is
  // missing, and the error toast must still show.
  const copyName = (name: string) =>
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(name))
      .then(
        () => showSuccess?.({ summary: t("rework.resources.toast.nameCopied") }),
        () => showError?.({ summary: t("rework.resources.toast.copyNameError") }),
      );

  const moveToOption: OptionModel<"moveTo"> = {
    value: "moveTo",
    key: "moveTo",
    label: t("rework.resources.action.moveTo"),
    icon: { category: "outlined", type: "drive_file_move" },
  };

  const moreOptionsForFolder = (node: FolderNode): OptionModel<"copyName" | "rename" | "moveTo" | "delete">[] => {
    if (!canCreateFolder || !node.managerFolder) return [copyNameOption];
    return [
      copyNameOption,
      {
        value: "rename",
        key: "rename",
        label: t("rework.resources.action.rename"),
        icon: { category: "outlined", type: "drive_file_rename_outline" },
      },
      ...(node.managerFolder ? [moveToOption] : []),
      {
        value: "delete",
        key: "delete",
        label: t("rework.resources.action.delete"),
        icon: { category: "outlined", type: "delete" },
        destructive: true,
      },
    ];
  };

  const moreOptionsForDoc = (doc: ResourceDocument): OptionModel<DocMenuAction>[] => {
    const activeTask = doc.managerDocument
      ? doc.managerProcessing?.status === "pending" || doc.managerProcessing?.status === "running"
      : false;
    const options: OptionModel<DocMenuAction>[] = [copyNameOption];
    // No "error detail" entry here: the per-stage messages ride the "failed"
    // StatusChip itself, on hover (#2315).
    if (canCreateFolder) {
      options.push({
        value: "rename",
        key: "rename",
        label: t("rework.resources.action.rename"),
        icon: { category: "outlined", type: "drive_file_rename_outline" },
      });
    }
    // Download is read-only — offered regardless of canCreateFolder, unlike
    // the mutating actions around it.
    options.push({
      value: "download",
      key: "download",
      label: t("rework.resources.action.download"),
      icon: { category: "outlined", type: "download" },
    });
    // Copying reads this document: offered to every reader; the dialog picks a folder they can write.
    if (doc.managerDocument) {
      options.push({
        value: "copyTo",
        key: "copyTo",
        label: t("rework.resources.action.copyTo"),
        icon: { category: "outlined", type: "file_copy" },
      });
      // Moving sits under copying: both choose a folder, and moving also needs Write here.
      if (canCreateFolder) options.push(moveToOption);
      // Listing and downloading versions needs Read; adding one, Write (in the dialog).
      options.push({
        value: "versions",
        key: "versions",
        label: t("rework.resources.action.versions"),
        icon: { category: "outlined", type: "history" },
      });
    }
    if (canCreateFolder) {
      const excludedFromSearch = doc.source.retrievable === false;
      options.push(
        {
          value: "searchable" as const,
          key: "searchable",
          label: t(
            excludedFromSearch ? "rework.resources.action.includeInSearch" : "rework.resources.action.searchable",
          ),
          icon: {
            category: "outlined" as const,
            type: excludedFromSearch ? ("search" as const) : ("search_off" as const),
          },
        },
        ...(isRelaunchable(doc)
          ? [
              {
                value: "relaunch" as const,
                key: "relaunch",
                label: t("rework.resources.action.relaunchIngestion"),
                icon: { category: "outlined" as const, type: "refresh" as const },
              },
            ]
          : []),
        {
          value: "delete",
          key: "delete",
          label: t("rework.resources.action.delete"),
          icon: { category: "outlined", type: "delete" },
          destructive: true,
          // Deletion must wait until ingestion stops writing.
          disabled: !!activeTask,
          ...(activeTask ? { tooltip: t("rework.resources.action.deleteDisabledWhileProcessing") } : {}),
        },
      );
    }
    return doc.managerDocument
      ? options.map((option) =>
          option.value === "delete" ||
          option.value === "copyName" ||
          option.value === "copyTo" ||
          option.value === "versions"
            ? option
            : option.value === "rename"
              ? {
                  ...option,
                  // Work in flight carries the current name; the server refuses the rename too.
                  disabled: !!activeTask,
                  tooltip: activeTask ? t("rework.resources.action.renameDisabledWhileProcessing") : undefined,
                }
              : option.value === "moveTo"
                ? {
                    ...option,
                    // Search follows a move once nothing else is changing it; the server refuses too.
                    disabled: managerBusy(doc),
                    tooltip: managerBusy(doc) ? t("rework.resources.action.moveDisabledWhileProcessing") : undefined,
                  }
                : {
                    ...option,
                    disabled:
                      option.value !== "download" &&
                      option.value !== "searchable" &&
                      !(option.value === "relaunch" && directory?.processing_enabled),
                    tooltip:
                      option.value !== "download" &&
                      option.value !== "searchable" &&
                      !(option.value === "relaunch" && directory?.processing_enabled)
                        ? t("rework.resources.documentsUnavailable")
                        : undefined,
                  },
        )
      : options;
  };

  const handleFolderAction = (node: FolderNode, value: DocMenuAction) => {
    if (value === "copyName") void copyName(node.name);
    if (value === "rename") setRenameTarget({ kind: "folder", node });
    if (value === "moveTo" && node.managerFolder) setMoveTarget({ kind: "folder", folder: node.managerFolder });
    if (value === "delete") void confirmDeleteFolder(node);
  };

  const handleDocumentAction = (doc: ResourceDocument, value: DocMenuAction) => {
    if (value === "copyName") void copyName(doc.identity.document_name);
    if (value === "rename") setRenameTarget({ kind: "document", doc });
    if (value === "versions" && doc.managerDocument) setVersionsTarget(doc);
    if (value === "moveTo" && doc.managerDocument)
      setMoveTarget({ kind: "document", document: doc.managerDocument, name: documentDisplayName(doc) });
    if (value === "copyTo" && doc.managerDocument) {
      setCopyTarget(doc);
    }
    if (value === "download") {
      if (doc.managerDocument)
        void downloadManagerDocument(doc.managerDocument).catch(() =>
          showError({ summary: t("rework.resources.toast.downloadError") }),
        );
    }
    if (value === "searchable") void toggleSearchable(doc);
    if (value === "relaunch") void relaunchIngestion([doc]);
    if (value === "delete" && doc.managerDocument) {
      const id = doc.managerDocument.id;
      const name = documentDisplayName(doc);
      showConfirmationDialog({
        title: t("rework.resources.action.delete"),
        message: [
          t("rework.resources.confirm.deleteManagerDocument", { name }),
          ...deletedDeliverables(name, directory?.deliverables?.[id], t),
        ].join(" "),
        onConfirm: async () => {
          if (!mounted.current || locationRef.current !== location) return;
          try {
            await deleteDocument({ id }).unwrap();
            if (mounted.current && locationRef.current === location)
              showSuccess?.({ summary: t("documentLibrary.removeSuccess") });
          } catch (e) {
            if (mounted.current && locationRef.current === location)
              showError?.({
                summary: t("validation.error"),
                detail: writeRefusal(e, t),
              });
          }
        },
      });
    }
  };

  const columns = useDocumentColumns({
    filteredRows,
    directory,
    canCreateFolder,
    columnLabel,
    navigateTo,
    folderDropProps,
    moreOptionsForFolder,
    moreOptionsForDoc,
    handleFolderAction,
    handleDocumentAction,
    preview,
    rowMenuRequest,
    clearHandledRowMenuRequest,
  });

  // The tree's top node: the space's resources, or the Knowledge Base folder this view is rooted at.
  const managerRootName = rootFolderId
    ? (directory?.ancestors.find((folder) => folder.id === rootFolderId)?.name ?? "")
    : corpusLabel;
  const managerTreeRoot = useMemo<FolderNode>(
    () => ({ name: managerRootName, full: rootFolderId ?? "", children: new Map() }),
    [managerRootName, rootFolderId],
  );

  const breadcrumbSegments = useMemo(() => {
    return [
      ...(!rootFolderId
        ? [
            {
              label: corpusLabel,
              onClick: currentFull ? () => navigateTo(null) : undefined,
            },
          ]
        : []),
      ...(directory?.ancestors ?? [])
        .filter((_, i, all) => !rootFolderId || i >= all.findIndex((folder) => folder.id === rootFolderId))
        .map((folder, i, ancestors) => ({
          label: folder.name,
          onClick: i < ancestors.length - 1 ? () => navigateTo(folder.id) : undefined,
        })),
    ];
  }, [currentFull, corpusLabel, navigateTo, rootFolderId, directory]);

  const failedInitialLoad = failedRead;
  const isEmpty = !(managerQuery.isFetching && !directory) && filteredRows.length === 0;
  const emptyMessage = failedInitialLoad
    ? t("rework.resources.empty.loadError")
    : search.trim()
      ? t("rework.resources.empty.search")
      : !currentFull
        ? t("rework.resources.empty.documents")
        : t("rework.resources.empty.folder");

  // The upload drawer targets whichever folder triggered it: a drop target
  // (dropTargetNode) when opened by dragging files onto a folder row, or the
  // currently-viewed folder for the toolbar's "+"/manual upload.
  const uploadTargetNode = dropTargetNode ?? currentNode;
  const atRoot = currentFull === (rootFolderId ?? null);
  const canUpload = canCreateFolder && Boolean(currentFull && directory);
  const emptyRoot = atRoot && !search.trim() && !failedInitialLoad && isEmpty && directory?.total === 0;
  const pageDroppable = canCreateFolder;
  const pageDropProps = pageDroppable
    ? {
        onDragOver: (event: React.DragEvent) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        },
        onDragEnter: (event: React.DragEvent) => {
          if (!isFileDrag(event)) return;
          setPageDragOver(true);
        },
        onDragLeave: (event: React.DragEvent) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setPageDragOver(false);
        },
        onDrop: (event: React.DragEvent) => {
          setPageDragOver(false);
          openDrawerWithDroppedFiles(event, currentNode, atRoot);
        },
      }
    : {};
  const pageDragActive = pageDroppable && pageDragOver && !dragOverFolder;

  return (
    <div
      ref={workspaceRef}
      className={styles.workspace}
      data-page-drag-over={pageDragActive || undefined}
      {...pageDropProps}
    >
      <Dialog
        open={profilePromptOpen}
        title={t("rework.resources.action.relaunchIngestion")}
        confirmLabel={t("rework.resources.action.relaunchIngestion")}
        confirmDisabled={!relaunchProfile}
        onConfirm={() => answerProfile(relaunchProfile)}
        onCancel={() => answerProfile(undefined)}
      >
        <p>{t("rework.resources.relaunchProfileHelp")}</p>
        <Select<Profile>
          size="medium"
          label={t("rework.resources.relaunchProfileLabel")}
          value={relaunchProfile}
          onChange={setRelaunchProfile}
          options={(["fast", "medium", "rich"] as const).map((value) => ({
            key: value,
            value,
            label: t(`documentLibrary.profile${value[0].toUpperCase()}${value.slice(1)}`),
          }))}
        />
      </Dialog>
      {failedInitialLoad && childFolders.length > 0 && (
        <div className={styles.loadError} role="alert">
          {t("rework.resources.empty.loadError")}
        </div>
      )}
      <div className={styles.explorerLayout} data-tour={TOUR_ANCHORS.resourcesExplorer}>
        {!emptyRoot && (
          <ResourceTreeDrawer
            root={managerTreeRoot}
            rootLabel={managerTreeRoot.name}
            rootFull={rootFolderId ?? null}
            manager={{
              spaceId: managerSpaceId,
              rootFolderId,
              // The folders above the current one, so the tree opens down to it.
              currentAncestorIds: (directory?.ancestors ?? []).slice(0, -1).map((folder) => folder.id),
            }}
            currentFull={currentFull}
            onNavigate={navigateTo}
            folderOptions={moreOptionsForFolder}
            // A Control Plane drop needs the folder itself: the tree root of a Knowledge
            // Base view is only an id, and dropping there would upload to the space root.
            getFolderDropProps={(node) =>
              node.full && node.managerFolder ? folderDropProps(node, canCreateFolder, "tree") : {}
            }
            onFolderAction={handleFolderAction}
          />
        )}
        <ResourceExplorer<Row>
          resizableColumns
          onRowContextMenu={(row, event) => {
            const options = row.kind === "folder" ? moreOptionsForFolder(row.node) : moreOptionsForDoc(row.doc);
            if (options.length === 0) return;
            event.preventDefault();
            setRowMenuRequest({
              key: rowKey(row),
              x: event.clientX,
              y: event.clientY,
              id: ++nextRowMenuRequestId.current,
            });
          }}
          onRowDoubleClick={(row) => {
            if (row.kind === "folder") navigateTo(row.node.full);
            else preview(row.doc);
          }}
          rowSelectionMode="replace"
          rangeSelection
          breadcrumb={{
            segments: breadcrumbSegments,
            onBack: navigateBack,
            canGoBack: !atRoot,
            backLabel: t("rework.resources.action.back"),
          }}
          search={{
            value: search,
            onChange: (value) => {
              setSearch(value);

              setFolderOffset(0);
              setSelectedKeys(new Set());
            },
            placeholder: t("rework.resources.search.placeholder"),
            ariaLabel: t("rework.resources.search.ariaLabel"),
            clearAriaLabel: t("rework.resources.search.clearAriaLabel"),
          }}
          toolbarActions={
            hasSelection ? (
              <BulkActionsBar
                selectedCount={selectedDocs.length + selectedFolders.length}
                disabledReason={{
                  download: selectionActions.busy === "search" ? t("rework.resources.bulkActions.busy") : undefined,
                  search: selectionActions.busy === "download" ? t("rework.resources.bulkActions.busy") : undefined,
                  processing: directory?.processing_enabled ? undefined : t("rework.documentStorage.noProcessing"),
                }}
                // Selection survives read-only because bulk download is a read:
                // only the actions that write drop out, so the same rows can
                // still be picked and fetched as a ZIP.
                onDelete={canCreateFolder ? bulkDelete : undefined}
                deleteLoading={bulkDeleting}
                relaunch={
                  canCreateFolder && relaunchableSelection.length > 0
                    ? {
                        count: relaunchableSelection.length,
                        onClick: () => void bulkRelaunch(),
                        loading: bulkRelaunching,
                      }
                    : undefined
                }
                onClearSelection={() => setSelectedKeys(new Set())}
                searchToggle={
                  canCreateFolder
                    ? {
                        mode: selectedFolders.length ? "both" : (searchToggleMode ?? "both"),
                        onClick: (mode) => void selectionActions.search(mode === "include"),
                        loading: selectionActions.busy === "search",
                      }
                    : undefined
                }
                onDownload={() => void selectionActions.download()}
                downloadLoading={selectionActions.busy === "download"}
              />
            ) : (
              <>
                {canCreateFolder && (
                  <>
                    <Button
                      color="primary"
                      variant={canUpload ? "outlined" : "filled"}
                      size="small"
                      icon={{ category: "outlined", type: "create_new_folder" }}
                      onClick={() => setCreateOpen(true)}
                      data-tour={TOUR_ANCHORS.resourcesNewFolder}
                    >
                      {t("rework.resources.menu.newFolder")}
                    </Button>
                    {canUpload && (
                      <Button
                        color="primary"
                        variant="filled"
                        size="small"
                        icon={{ category: "outlined", type: "upload_file" }}
                        onClick={() => setUploadOpen(true)}
                        // Anchored only once usable: a tour waits for it to know a folder is open.
                        data-tour={TOUR_ANCHORS.resourcesUpload}
                      >
                        {t("rework.resources.action.addFile")}
                      </Button>
                    )}
                  </>
                )}
                {/* Outside the write gate on purpose: refreshing the view is not
                  a mutation, and a read-only member needs it as much as anyone. */}
                <Tooltip text={t("rework.resources.action.refresh")}>
                  <IconButton
                    variant="icon"
                    size="medium"
                    icon={{ category: "outlined", type: "refresh" }}
                    aria-label={t("rework.resources.action.refresh")}
                    loading={refreshing}
                    onClick={() => void refreshView()}
                  />
                </Tooltip>
              </>
            )
          }
          loading={managerQuery.isFetching && !directory}
          loadingMessage={t("rework.resources.loading")}
          empty={isEmpty}
          emptyMessage={
            failedInitialLoad ? (
              <span role="alert">{emptyMessage}</span>
            ) : (
              <PageEmptyState
                icon={search.trim() ? "search" : "folder"}
                message={emptyMessage}
                description={
                  !search.trim() && atRoot && !rootFolderId && canCreateFolder
                    ? t("rework.resources.empty.createLibrary")
                    : undefined
                }
                action={
                  search.trim() || !canCreateFolder
                    ? undefined
                    : canUpload
                      ? {
                          label: t("rework.resources.action.addFile"),
                          icon: "upload_file",
                          onClick: () => setUploadOpen(true),
                        }
                      : {
                          label: t("rework.resources.menu.newFolder"),
                          onClick: () => setCreateOpen(true),
                        }
                }
              />
            )
          }
          columns={columns}
          rows={filteredRows}
          rowKey={rowKey}
          selectedKeys={selectedKeys}
          onSelectedKeysChange={setSelectedKeys}
          serverPagination={
            directory
              ? {
                  totalCount: directory?.total ?? 0,
                  offset: folderOffset,
                  limit: rowsPerPage,
                  onOffsetChange: (offset) => {
                    setFolderOffset(offset);
                    setSelectedKeys(new Set());
                  },
                  onLimitChange: handleRowsPerPageChange,
                }
              : undefined
          }
          // Controlled: the server ordered the directory before cutting this
          // page, so the table must not re-sort the rows it was handed. And the
          // active header only ever flips direction — clearing would have to fall
          // back to a default column, which reads as the sort jumping elsewhere.
          sortState={sortStateFromOrdering(ordering, columnLabel)}
          onSortChange={handleSortChange}
          sortClearable={false}
        />
      </div>

      {pageDragActive && (
        <div className={styles.pageDropOverlay} aria-hidden>
          <Icon category="outlined" type="upload" />
          <span>
            {atRoot
              ? t("rework.resources.dropAtRoot")
              : t("rework.resources.dropInFolder", { folder: currentNode.name })}
          </span>
        </div>
      )}

      <DocumentPreviewDrawer target={previewTarget} onClose={closePreview} />
      <DocumentUploadDrawer
        isOpen={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setDroppedFiles(undefined);
          setDropTargetNode(null);

          managerFolderPaths.current.clear();
        }}
        initialFiles={droppedFiles}
        destinationPath={(dropTargetNode?.name ?? displayPath) || undefined}
        managerDestination={{
          spaceId: managerSpaceId,
          folderId: uploadTargetNode.managerFolder?.id,
          folderDepth: folderPathDepth(uploadTargetNode.managerFolder?.path),
          processingEnabled: directory?.processing_enabled,
        }}
        ensureFolderPath={canCreateFolder ? ensureManagerFolderPath : undefined}
        requireFolderPerFile={!uploadTargetNode.managerFolder}
        // Reached long after the drawer closed — the transfer is detached, and
        // by then this workspace may be gone. Refetching a query whose
        // subscription has ended throws, so nothing is refreshed once it is:
        // the next mount fetches anyway.
        onUploadComplete={() => {
          if (!mounted.current) return;

          void managerQuery.refetch();
          onDocumentsChanged?.();
          return;
        }}
      />
      <CreateFolderModal
        key={location}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        parentPath={displayPath ?? undefined}
        maxDepth={15}
        onSubmit={async (name) => {
          if (!canCreateFolder) throw new Error("forbidden");
          await createManagerFolder({
            createFolder: { space_id: managerSpaceId, parent_id: currentFull, name },
          }).unwrap();
        }}
      />
      {dialogs}
    </div>
  );
}

export default DocumentWorkspace;
