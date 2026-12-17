// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import SearchInput from "@shared/molecules/SearchInput/SearchInput.tsx";
import {
  FolderPicker,
  FolderPickerList,
  FolderPickerNote,
  FolderPickerRow,
} from "@shared/molecules/FolderPicker/FolderPicker";
import { useFolderPicker } from "@shared/molecules/FolderPicker/useFolderPicker";
import { ROOT_FOLDER as ROOT } from "@shared/molecules/FolderTree/useFolderListings";
import { fileIconSpec } from "../../../utils/fileIconSpec.ts";
import type { Document, Folder } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./LinkDeliverableDialog.module.css";

export interface LinkDeliverableDialogProps {
  open: boolean;
  /** The project: only its own documents can be linked. */
  spaceId: string;
  deliverableName: string;
  /** Replaces the "expected deliverable" line, for a document that is not a deliverable. */
  subtitle?: string;
  /** Dialog title; "Link a document" by default. */
  title?: string;
  /** The producing activity's deliverables folder, opened first when known. */
  folderId?: string;
  busy?: boolean;
  onCancel: () => void;
  onLink: (documentId: string, name: string) => void;
}

/** Picks one existing project document for a deliverable: folders on the left, the current folder's subfolders then documents on the right. */
export function LinkDeliverableDialog({
  open,
  spaceId,
  deliverableName,
  subtitle,
  title,
  folderId,
  busy = false,
  onCancel,
  onLink,
}: LinkDeliverableDialogProps) {
  const { t, i18n } = useTranslation();
  const picker = useFolderPicker(spaceId, folderId ?? ROOT);
  const { listings, failed, load, crawl, current: currentFolder } = picker;
  const [selected, setSelected] = useState<Document | null>(null);
  const [query, setQuery] = useState("");
  const [crawling, setCrawling] = useState(false);
  const crawled = useRef(false);
  const search = query.trim().toLocaleLowerCase();

  useEffect(() => {
    if (!search || crawled.current) return;
    crawled.current = true;
    setCrawling(true);
    void crawl().finally(() => setCrawling(false));
  }, [search, crawl]);

  // Every folder seen so far, to name a document's place.
  const folders = useMemo(() => {
    const byId = new Map<string, Folder>();
    for (const listing of Object.values(listings)) {
      for (const folder of [...listing.folders, ...listing.ancestors]) byId.set(folder.id, folder);
    }
    return byId;
  }, [listings]);
  const folderPath = (id: string | null): string => {
    const names: string[] = [];
    for (let folder = id ? folders.get(id) : undefined; folder; ) {
      names.unshift(folder.name);
      folder = folder.parent_id ? folders.get(folder.parent_id) : undefined;
    }
    return names.length ? names.join(" / ") : t("rework.processes.project.linkRoot");
  };
  const uploaders = useMemo(
    () => Object.assign({}, ...Object.values(listings).map((listing) => listing.uploaders)) as Record<string, string>,
    [listings],
  );
  const date = new Intl.DateTimeFormat(i18n?.language, { dateStyle: "medium" });

  const link = (document: Document) => {
    if (!busy) onLink(document.id, document.name);
  };

  const documentRow = (document: Document, place?: string) => (
    <FolderPickerRow
      key={document.id}
      icon={fileIconSpec(document.name)}
      name={document.name}
      detail={place}
      meta={[date.format(new Date(document.created_at)), uploaders[document.created_by]].filter(Boolean).join(" · ")}
      selected={selected?.id === document.id}
      disabled={busy}
      onClick={() => setSelected(document)}
      onDoubleClick={() => link(document)}
    />
  );

  const loadError = (parentId: string) => (
    <FolderPickerNote role="alert">
      {t("common.loadingError")}{" "}
      <Button type="button" color="primary" variant="text" size="small" onClick={() => void load(parentId)}>
        {t("common.retry")}
      </Button>
    </FolderPickerNote>
  );

  const documentsLabel = t("rework.processes.project.linkDocuments");
  const renderPane = (): { header?: string; headerDetail?: string; content: ReactNode } => {
    if (search) {
      const matches = Object.values(listings)
        .flatMap((listing) => listing.documents)
        .filter((document) => document.name.toLocaleLowerCase().includes(search))
        .sort((a, b) => a.name.localeCompare(b.name));
      return {
        header: crawling
          ? t("rework.processes.project.linkSearching")
          : t("rework.processes.project.linkResults", { count: matches.length }),
        content: (
          <>
            {matches.length > 0 && (
              <FolderPickerList label={documentsLabel}>
                {matches.map((document) => documentRow(document, folderPath(document.folder_id)))}
              </FolderPickerList>
            )}
            {!crawling && !matches.length && (
              <FolderPickerNote>{t("rework.processes.project.linkNoMatch", { query: query.trim() })}</FolderPickerNote>
            )}
          </>
        ),
      };
    }
    const listing = listings[currentFolder];
    return {
      headerDetail: listing && t("rework.processes.project.linkCount", { count: listing.documents.length }),
      content: (
        <>
          {failed[currentFolder] && loadError(currentFolder)}
          {!listing && !failed[currentFolder] && <FolderPickerNote>{t("rework.loading")}</FolderPickerNote>}
          {listing && listing.documents.length > 0 && (
            <>
              <FolderPickerList label={documentsLabel}>
                {listing.documents.map((document) => documentRow(document))}
              </FolderPickerList>
              <FolderPickerNote kind="hint">{t("rework.processes.project.linkHint")}</FolderPickerNote>
            </>
          )}
          {listing && !listing.documents.length && (
            <FolderPickerNote>{t("rework.processes.project.linkEmptyFolder")}</FolderPickerNote>
          )}
        </>
      ),
    };
  };
  const pane = renderPane();

  return (
    <Dialog
      open={open}
      title={title ?? t("rework.processes.project.linkTitle")}
      confirmLabel={t("rework.processes.project.linkConfirm")}
      confirmDisabled={!selected}
      onConfirm={() => selected && link(selected)}
      onCancel={onCancel}
      busy={busy}
      maxWidth={760}
      scrollMode="children"
      dividers
      dense
    >
      <FolderPicker
        picker={picker}
        rootLabel={t("rework.processes.project.linkRoot")}
        treeLabel={t("rework.processes.project.linkFolders")}
        treeNote={failed[ROOT] && loadError(ROOT)}
        top={
          <div className={styles.header}>
            <span className={styles.subtitle}>
              {subtitle ?? t("rework.processes.project.linkExpected", { name: deliverableName })}
            </span>
            <div className={styles.search}>
              <SearchInput
                value={query}
                onChange={setQuery}
                size="xs"
                placeholder={t("rework.processes.project.linkSearch")}
                ariaLabel={t("rework.processes.project.linkSearch")}
                clearAriaLabel={t("rework.processes.project.linkClearSearch")}
              />
            </div>
          </div>
        }
        header={pane.header}
        headerDetail={pane.headerDetail}
      >
        {pane.content}
      </FolderPicker>
    </Dialog>
  );
}
