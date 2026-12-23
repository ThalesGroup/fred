// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import DocumentPreviewDrawer from "@shared/molecules/DocumentPreviewDrawer/DocumentPreviewDrawer";
import InheritedResourceBadge from "@shared/molecules/InheritedResourceBadge/InheritedResourceBadge";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useDocumentCommands } from "../../../../components/documents/common/useDocumentCommands";
import { useEntriesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { MySpace } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadManagerDocument, presentManagerDocument } from "@rework/features/imports/managerDocuments";
import styles from "./TeamResourcesPage.module.css";

/** A bounded server search of drive documents only; private conversation files have no entries here. */
export function DocumentSourceSearch({
  source,
  local,
  search,
  onOpenFolder,
}: {
  source: MySpace;
  local: boolean;
  search: string;
  onOpenFolder: (folderId: string | null) => void;
}) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const commands = useDocumentCommands();
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(20);
  const query = useEntriesQuery({ id: source.id, search, searchAllDocuments: true, offset, limit, order: "name_asc" });
  const directory = query.isError ? undefined : query.currentData;
  const documents = directory?.items.flatMap((entry) => (entry.kind === "document" ? [entry.data] : [])) ?? [];
  return (
    <section aria-label={source.name}>
      <h2 className={styles.sourceTitle}>{local ? source.name : <InheritedResourceBadge source={source} />}</h2>
      {query.isError ? (
        <p role="alert">{t("rework.resources.empty.loadError")}</p>
      ) : !directory ? (
        <Spinner />
      ) : (
        <DataTable
          data={documents}
          rowKey={(document) => `${source.id}:${document.id}`}
          columns={[
            {
              label: t("rework.resources.columns.name"),
              size: "minmax(12rem, 2fr)",
              cellRenderer: (document) => (
                <Button
                  variant="text"
                  color="primary"
                  size="small"
                  title={document.name}
                  onClick={() => commands.preview(presentManagerDocument(document, directory.processing[document.id]))}
                >
                  {document.name}
                </Button>
              ),
            },
            {
              label: t("rework.resources.copyDialog.folders"),
              size: "minmax(10rem, 1fr)",
              cellRenderer: (document) => (
                <Button
                  variant="text"
                  color="primary"
                  size="small"
                  title={directory.folder_paths?.[document.folder_id ?? ""] || source.name}
                  onClick={() => onOpenFolder(document.folder_id)}
                >
                  {directory.folder_paths?.[document.folder_id ?? ""] || source.name}
                </Button>
              ),
            },
            {
              label: t("rework.resources.action.download"),
              size: "6rem",
              cellRenderer: (document) => (
                <IconButton
                  variant="icon"
                  size="small"
                  icon={{ category: "outlined", type: "download" }}
                  aria-label={`${t("rework.resources.action.download")}: ${document.name}`}
                  onClick={() =>
                    void downloadManagerDocument(document).catch(() => showError({ summary: t("validation.error") }))
                  }
                />
              ),
            },
          ]}
          serverPagination={{
            totalCount: directory.total,
            offset,
            limit,
            onOffsetChange: setOffset,
            onLimitChange: (value) => {
              setLimit(value);
              setOffset(0);
            },
          }}
        />
      )}
      <DocumentPreviewDrawer target={query.isError ? null : commands.previewTarget} onClose={commands.closePreview} />
    </section>
  );
}
