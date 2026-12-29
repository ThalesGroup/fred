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
import type { DocStatus } from "@shared/atoms/DocStatusBadge/DocStatusBadge.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import type { DataTableColumn } from "@shared/molecules/DataTable/DataTable.tsx";
import DocumentNameCell from "@shared/molecules/DocumentNameCell/DocumentNameCell.tsx";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu.tsx";
import { StatusChip } from "@shared/molecules/StatusChip/StatusChip.tsx";
import { formatBytes } from "@shared/utils/formatBytes.ts";
import { useTranslation } from "react-i18next";
import { FOLDER_ICON } from "../../../../utils/fileIconSpec.ts";
import { formatDateTime } from "../../../../utils/formatDateTime.ts";
import styles from "./DocumentWorkspace.module.css";
import { type TreeAction } from "./ResourceTreeDrawer/ResourceTreeDrawer.tsx";
import { type DocumentSortField } from "./documentOrdering.ts";

import { managerProcessingErrors, type ResourceDocument } from "../../../../features/imports/managerDocuments";
import { type FolderNode } from "./managerFolderNode.ts";

import type { Directory } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
export type Row = { kind: "folder"; node: FolderNode } | { kind: "document"; doc: ResourceDocument };

export function rowKey(row: Row): string {
  return row.kind === "folder" ? `folder:${row.node.full}` : `doc:${row.doc.identity.document_uid}`;
}

type DocMenuAction = TreeAction;

/** Presentation and accessible row interactions, independent of directory fetching and mutations. */
export function useDocumentColumns({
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
}: {
  filteredRows: Row[];
  directory?: Directory;
  canCreateFolder: boolean;
  columnLabel: (field: DocumentSortField) => string;
  navigateTo: (id: string) => void;
  folderDropProps: (node: FolderNode, enabled: boolean, surface: "table" | "tree") => React.HTMLAttributes<HTMLElement>;
  moreOptionsForFolder: (node: FolderNode) => OptionModel<TreeAction>[];
  moreOptionsForDoc: (doc: ResourceDocument) => OptionModel<TreeAction>[];
  handleFolderAction: (node: FolderNode, action: TreeAction) => void;
  handleDocumentAction: (doc: ResourceDocument, action: TreeAction) => void;
  preview: (doc: ResourceDocument) => void;
  rowMenuRequest: { key: string; x: number; y: number; id: number } | null;
  clearHandledRowMenuRequest: (id: number) => void;
}) {
  const { t } = useTranslation();
  const getDocStatus = (doc: ResourceDocument): DocStatus | "stored" => {
    if (doc.managerDocument) {
      const status = doc.managerProcessing?.status;
      return status === "succeeded" ? "ready" : status === "failed" ? "failed" : status ? "processing" : "stored";
    }
    return "stored";
  };
  // Two of the tracks after "Auteur" hold nothing most of the time: a settled
  // document shows no chip at all, and the search-exclusion icon is rare. They
  // still reserved their full width on every row, which is what made the table
  // refuse to narrow. Both grids read the same track list, so deciding this
  // once here keeps the header and the rows in step.
  const showsStatus = filteredRows.some((row) => {
    if (row.kind === "folder") return false;
    return getDocStatus(row.doc) !== "ready";
  });
  const showsExclusion = filteredRows.some(
    (row) => row.kind === "document" && getDocStatus(row.doc) === "ready" && row.doc.source.retrievable === false,
  );

  // Only present when some row actually has a state to report — a folder of
  // settled documents shows nothing here, and an always-there track would just
  // be 8rem of blank on every row. Fixed rather than "auto" for the same
  // dual-grid reason as the actions column below. Its width fits the widest
  // chip (FR "Traitement..."), and it never shrinks: a cut chip reads as broken,
  // while the labeled columns beside it truncate with an ellipsis.
  const statusColumn: DataTableColumn<Row> = {
    label: "",
    size: "8rem",
    cellRenderer: (row) => {
      if (row.kind === "folder") return null;
      return (
        <StatusChip
          status={getDocStatus(row.doc)}
          errors={managerProcessingErrors(row.doc.managerProcessing, t)}
          documentUid={row.doc.identity.document_uid}
        />
      );
    },
  };

  const columns: DataTableColumn<Row>[] = [
    {
      label: columnLabel("name"),
      sortable: true,
      size: "minmax(8rem, 2fr)",
      cellRenderer: (row) => {
        if (row.kind === "folder") {
          return (
            <span
              role="button"
              tabIndex={0}
              className={styles.folderName}
              data-row-activation
              onClick={(event) => {
                if (event.detail === 0) {
                  event.stopPropagation();
                  navigateTo(row.node.full);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  navigateTo(row.node.full);
                }
              }}
              {...folderDropProps(row.node, canCreateFolder, "table")}
            >
              <span className={styles.rowIcon} style={{ color: FOLDER_ICON.color }}>
                <Icon category="outlined" type={FOLDER_ICON.type} filled={FOLDER_ICON.filled} />
              </span>
              <span className={styles.nameText} title={row.node.name}>
                {row.node.name}
              </span>
            </span>
          );
        }
        return <DocumentNameCell doc={row.doc} />;
      },
    },
    {
      label: columnLabel("size"),
      sortable: true,
      size: "minmax(0, 6.5rem)",
      cellRenderer: (row) => {
        if (row.kind === "folder") {
          return <span className={styles.nowrapCell}>—</span>;
        }
        return (
          <span className={styles.nowrapCell} title={formatBytes(row.doc.file?.file_size_bytes ?? 0)}>
            {formatBytes(row.doc.file?.file_size_bytes ?? 0)}
          </span>
        );
      },
    },
    {
      // Documents: source.date_added_to_kb, not identity.created — the
      // latter is the file's OWN embedded metadata (e.g. a .docx's core
      // "created" property, or nothing at all for a PDF, since that
      // processor never extracts one), not when it landed in Fred.
      // date_added_to_kb is stamped server-side at ingestion (SourceInfo's
      // Pydantic default_factory, base_input_processor.py) and always set.
      label: columnLabel("created"),
      sortable: true,
      size: "minmax(0, 9rem)",
      cellRenderer: (row) => {
        const date = formatDateTime(
          row.kind === "folder" ? row.node.managerFolder?.created_at : row.doc.source.date_added_to_kb,
        );
        return (
          <span className={styles.nowrapCell} title={date}>
            {date}
          </span>
        );
      },
    },
    {
      // identity.author is the file's own embedded-metadata author, not the
      // Fred user who uploaded it — RFC §13.10 decision 10 / FRONT-09.L.
      // uploaded_by (the uid, stamped once at ingestion) is resolved to a
      // display name via the batched uploaderById lookup above; a document
      // ingested before this field existed has no uploaded_by and renders
      // "—", same as a folder (folders have no uploader concept at all).
      label: t("rework.resources.columns.author"),
      size: "minmax(0, 9rem)",
      cellRenderer: (row) => {
        const uid = row.kind === "document" ? row.doc.identity.uploaded_by : null;
        if (!uid) return <span className={styles.nowrapCell}>—</span>;
        // The manager listing resolves names itself, in the same response.
        const managerName = directory?.uploaders[uid];
        const agent =
          row.kind === "document" && row.doc.managerDocument && directory?.agents?.[row.doc.managerDocument.id];
        if (managerName) {
          const author = agent ? t("rework.resources.addedVia", { person: managerName, agent }) : managerName;
          return <span className={styles.nowrapCell}>{author}</span>;
        }
        return <span className={styles.nowrapCell}>{uid}</span>;
      },
    },
    ...(showsStatus ? [statusColumn] : []),
    {
      // Fixed, not "auto": DataTable renders the header and body as two
      // independent grids (RFC-tracked, for the scroll-starts-below-header
      // behavior), so an "auto" track sizes itself from each grid's OWN
      // content — the header's empty label vs. the row's icon buttons — and
      // the two grids disagree on this column's width. That leftover space
      // then gets absorbed differently by the flexible Name (2fr) column in
      // each grid, shifting every column after it out of alignment. A fixed
      // width both grids agree on avoids the whole class of drift. Two 2rem
      // buttons plus their gap and the cell's padding is the normal case; the
      // third slot is only reserved when a document on the page is actually
      // excluded from search.
      label: "",
      size: showsExclusion ? "8rem" : "5.75rem",
      cellRenderer: (row) => {
        // retrievable stays false for the entire ingestion window (it only
        // flips true once vectorization completes), not just for a deliberate
        // exclusion — gate on `ready` too, or this icon flags every
        // still-processing document as "excluded from search".
        const status = row.kind === "document" && getDocStatus(row.doc);
        return (
          <span className={styles.actionsCell}>
            {row.kind === "document" && status === "ready" && row.doc.source.retrievable === false && (
              <Tooltip text={t("rework.resources.status.excludedFromSearch")}>
                <span className={styles.excludedIcon} aria-label={t("rework.resources.status.excludedFromSearch")}>
                  <Icon category="outlined" type="search_off" />
                </span>
              </Tooltip>
            )}
            {row.kind === "document" && (
              <Tooltip text={t("rework.resources.action.preview")}>
                <IconButton
                  color="on-surface-retreat"
                  variant="icon"
                  size="small"
                  icon={{ category: "outlined", type: "visibility" }}
                  aria-label={t("rework.resources.action.preview")}
                  onClick={() => preview(row.doc)}
                />
              </Tooltip>
            )}
            <IconButtonMenu<DocMenuAction>
              iconButton={{
                color: "on-surface-retreat",
                variant: "icon",
                size: "small",
                icon: { category: "outlined", type: "more_vert" },
                "aria-label": t("rework.resources.action.more"),
              }}
              options={row.kind === "folder" ? moreOptionsForFolder(row.node) : moreOptionsForDoc(row.doc)}
              menuLabelFont="var(--font-body-medium)"
              contextMenuRequest={rowMenuRequest?.key === rowKey(row) ? rowMenuRequest : undefined}
              onContextMenuRequestHandled={clearHandledRowMenuRequest}
              onSelect={(value) => {
                if (row.kind === "folder") handleFolderAction(row.node, value);
                else handleDocumentAction(row.doc, value);
              }}
            />
          </span>
        );
      },
    },
  ];

  return columns;
}
