// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { DocumentLibraryScopePicker } from "@shared/molecules/DocumentLibraryScopePicker/DocumentLibraryScopePicker";
import type { DocumentLibrarySelection } from "@shared/molecules/DocumentLibraryScopePicker/documentLibrarySelection";
import styles from "./ProcessDialogs.module.css";

export interface LinkDeliverableDialogProps {
  open: boolean;
  /** The project: only its own documents can be linked. */
  spaceId: string;
  deliverableName: string;
  /** The producing activity's `Livrables` folder, opened first when known. */
  folderId?: string;
  busy?: boolean;
  onCancel: () => void;
  onLink: (documentId: string) => void;
}

/** Picks one existing project document for a deliverable. */
export function LinkDeliverableDialog({
  open,
  spaceId,
  deliverableName,
  folderId,
  busy = false,
  onCancel,
  onLink,
}: LinkDeliverableDialogProps) {
  const { t } = useTranslation();
  const [documentId, setDocumentId] = useState<string | null>(null);
  const value: DocumentLibrarySelection = { folderIds: [], documentIds: documentId ? [documentId] : [] };
  return (
    <Dialog
      open={open}
      title={t("rework.processes.project.linkTitle", { name: deliverableName })}
      confirmLabel={t("rework.processes.project.linkConfirm")}
      confirmDisabled={!documentId}
      onConfirm={() => documentId && onLink(documentId)}
      onCancel={onCancel}
      busy={busy}
      maxWidth={600}
      dividers
    >
      <div className={styles.body}>
        <span className={styles.muted}>{t("rework.processes.project.linkHelp")}</span>
        <DocumentLibraryScopePicker
          spaceId={spaceId}
          value={value}
          // One document: a newly checked one replaces the previous choice.
          onChange={(next) => setDocumentId(next.documentIds.find((id) => id !== documentId) ?? null)}
          showDocuments
          currentSpaceOnly
          disableLibrarySelection
          initialFolderId={folderId}
          disabled={busy}
        />
      </div>
    </Dialog>
  );
}
