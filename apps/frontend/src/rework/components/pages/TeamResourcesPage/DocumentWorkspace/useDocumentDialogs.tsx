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

import { writeRefusal } from "@rework/features/writeFailure";
import { documentDisplayName } from "@shared/molecules/DocumentNameCell/documentNaming.ts";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { FolderChoiceDialog, type FolderDestination } from "@shared/organisms/FolderChoiceDialog/FolderChoiceDialog";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DocumentVersionsDialog } from "../DocumentVersionsDialog/DocumentVersionsDialog";
import RenameModal from "../RenameModal/RenameModal.tsx";

import {
  useCopyDocumentMutation,
  useMoveDocumentMutation,
  useMoveFolderMutation,
  useRenameDocumentMutation,
  useRenameFolderMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Folder, Document as ManagerDocument } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { type ResourceDocument } from "../../../../features/imports/managerDocuments";
import { type FolderNode } from "./managerFolderNode.ts";

/** What holds a new version of a drive document: a search inclusion change under way.
 * Processing does not: the version supersedes it. */
const versionHeld = (doc: ResourceDocument) => !!doc.managerDocument?.retrievable_pending;

// Keep the original file extension when renaming.
function documentExtension(doc: ResourceDocument): string {
  const dot = doc.identity.document_name.lastIndexOf(".");
  return dot > 0 ? doc.identity.document_name.slice(dot) : "";
}

/** Stateful document dialogs own their mutations and idempotent copy receipts. */
export function useDocumentDialogs({
  managerSpaceId,
  location,
  canCreateFolder,
  processingEnabled,
}: {
  managerSpaceId: string;
  location: string;
  canCreateFolder: boolean;
  processingEnabled: boolean;
}) {
  const { t } = useTranslation();
  const { showSuccess, showError } = useToast();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const locationRef = useRef(location);
  locationRef.current = location;
  const [renameManagerFolder] = useRenameFolderMutation();
  const [renameManagerDocument] = useRenameDocumentMutation();
  const [copyManagerDocument] = useCopyDocumentMutation();
  const [moveManagerDocument] = useMoveDocumentMutation();
  const [moveManagerFolder] = useMoveFolderMutation();
  const [isCopying, setIsCopying] = useState(false);
  const [renameTarget, setRenameTarget] = useState<
    { kind: "folder"; node: FolderNode } | { kind: "document"; doc: ResourceDocument } | null
  >(null);
  const [copyTarget, updateCopyTarget] = useState<ResourceDocument | null>(null);
  const [moveTarget, setMoveTarget] = useState<
    { kind: "folder"; folder: Folder } | { kind: "document"; document: ManagerDocument; name: string } | null
  >(null);
  const [isMoving, setIsMoving] = useState(false);
  const [versionsTarget, setVersionsTarget] = useState<ResourceDocument | null>(null);
  // One request key per destination while the copy dialog is open: copying again after a
  // failure or a lost reply retries the same copy instead of adding another one.
  const copyKeys = useRef(new Map<string, string>());
  const setCopyTarget = (doc: ResourceDocument | null) => {
    copyKeys.current.clear();
    updateCopyTarget(doc);
  };
  useEffect(() => {
    setRenameTarget(null);
    updateCopyTarget(null);
    setMoveTarget(null);
    setVersionsTarget(null);
  }, [location]);
  // A replay of the dialog's key answers the same copy, or retries it after a failure.
  const copyDocument = async (doc: ResourceDocument, destination: FolderDestination) => {
    const source = doc.managerDocument;
    if (!source) return;
    const profile = processingEnabled ? doc.managerProcessing?.profile : undefined;
    const copyKey = copyKeys.current.get(destination.folderId) ?? crypto.randomUUID();
    copyKeys.current.set(destination.folderId, copyKey);
    setIsCopying(true);
    try {
      const receipt = await copyManagerDocument({
        id: destination.folderId,
        "Idempotency-Key": copyKey,
        documentCopy: { source_document_id: source.id, ...(profile ? { profile } : {}) },
      }).unwrap();
      if (!mounted.current || locationRef.current !== location) return;
      setCopyTarget(null);
      showSuccess?.({
        summary:
          receipt.name === source.name
            ? t("rework.resources.copyDialog.copied", { folder: destination.folderName })
            : t("rework.resources.copyDialog.copiedAs", { folder: destination.folderName, name: receipt.name }),
      });
    } catch (e) {
      if (mounted.current && locationRef.current === location)
        showError?.({ summary: t("validation.error"), detail: writeRefusal(e, t) });
    } finally {
      if (mounted.current) setIsCopying(false);
    }
  };

  const moveItem = async (destination: FolderDestination) => {
    if (!moveTarget) return;
    setIsMoving(true);
    try {
      if (moveTarget.kind === "document")
        await moveManagerDocument({
          id: moveTarget.document.id,
          documentFolder: { folder_id: destination.folderId },
        }).unwrap();
      else
        await moveManagerFolder({
          id: moveTarget.folder.id,
          folderParent: { parent_id: destination.folderId || null },
        }).unwrap();
      if (!mounted.current || locationRef.current !== location) return;
      setMoveTarget(null);
      showSuccess?.({ summary: t("rework.resources.moveDialog.moved", { folder: destination.folderName }) });
    } catch (e) {
      if (mounted.current && locationRef.current === location)
        showError?.({
          summary: t("validation.error"),
          detail: writeRefusal(e, t, { folder: moveTarget.kind === "folder" }),
        });
    } finally {
      if (mounted.current) setIsMoving(false);
    }
  };

  const dialogs = (
    <>
      {copyTarget?.managerDocument && (
        <FolderChoiceDialog
          key={`copy:${location}`}
          open
          documentName={documentDisplayName(copyTarget)}
          spaceId={managerSpaceId}
          folderId={copyTarget.managerDocument.folder_id}
          busy={isCopying}
          onCancel={() => setCopyTarget(null)}
          onChoose={(destination) => void copyDocument(copyTarget, destination)}
        />
      )}
      {moveTarget && (
        <FolderChoiceDialog
          key={`move:${location}`}
          open
          documentName={moveTarget.kind === "document" ? moveTarget.name : moveTarget.folder.name}
          spaceId={managerSpaceId}
          folderId={moveTarget.kind === "document" ? moveTarget.document.folder_id : moveTarget.folder.parent_id}
          choice={{ kind: "move", folderId: moveTarget.kind === "folder" ? moveTarget.folder.id : undefined }}
          busy={isMoving}
          onCancel={() => setMoveTarget(null)}
          onChoose={(destination) => void moveItem(destination)}
        />
      )}
      {versionsTarget?.managerDocument && (
        <DocumentVersionsDialog
          key={`versions:${location}`}
          document={versionsTarget.managerDocument}
          canWrite={canCreateFolder && !versionHeld(versionsTarget)}
          onClose={() => setVersionsTarget(null)}
        />
      )}
      {renameTarget && (
        <RenameModal
          key={`rename:${location}`}
          open={!!renameTarget}
          onClose={() => setRenameTarget(null)}
          initialName={renameTarget.kind === "folder" ? renameTarget.node.name : documentDisplayName(renameTarget.doc)}
          lockedSuffix={renameTarget.kind === "document" ? documentExtension(renameTarget.doc) : undefined}
          onSubmit={async (newName) => {
            if (renameTarget.kind === "folder") {
              if (renameTarget.node.managerFolder) {
                try {
                  await renameManagerFolder({
                    id: renameTarget.node.managerFolder.id,
                    rename: { name: newName },
                  }).unwrap();
                } catch (e) {
                  if (mounted.current && locationRef.current === location)
                    showError?.({ summary: t("validation.error"), detail: writeRefusal(e, t, { folder: true }) });
                  throw e;
                }
              }
            } else if (renameTarget.doc.managerDocument) {
              try {
                await renameManagerDocument({
                  id: renameTarget.doc.managerDocument.id,
                  documentRename: { name: newName },
                }).unwrap();
              } catch (e) {
                if (mounted.current && locationRef.current === location)
                  showError?.({ summary: t("validation.error"), detail: writeRefusal(e, t) });
                throw e;
              }
            }
          }}
        />
      )}
    </>
  );
  return { setRenameTarget, setCopyTarget, setMoveTarget, setVersionsTarget, dialogs };
}
