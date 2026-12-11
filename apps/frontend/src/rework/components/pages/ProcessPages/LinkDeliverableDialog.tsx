// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button.tsx";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import SearchInput from "@shared/molecules/SearchInput/SearchInput.tsx";
import { FOLDER_ICON, fileIconSpec } from "../../../utils/fileIconSpec.ts";
import { useLazyEntriesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Document, Folder } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./LinkDeliverableDialog.module.css";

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

/** The project root: its documents have no folder. */
const ROOT = "";
const PAGE_SIZE = 200;

interface Listing {
  folders: Folder[];
  documents: Document[];
  /** Display names of the documents' `created_by`. */
  uploaders: Record<string, string>;
  /** The folder's own path, root first, itself last. */
  ancestors: Folder[];
}

/** Complete folder listings of one project, read on demand and kept for the dialog's life. */
function useProjectListings(spaceId: string) {
  const [browse] = useLazyEntriesQuery();
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const requests = useRef(new Map<string, Promise<Listing | undefined>>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    (parentId: string): Promise<Listing | undefined> => {
      const known = requests.current.get(parentId);
      if (known) return known;
      const request = (async () => {
        setFailed((prev) => ({ ...prev, [parentId]: false }));
        try {
          const listing: Listing = { folders: [], documents: [], uploaders: {}, ancestors: [] };
          let offset = 0;
          let total = 0;
          do {
            const page = await browse({
              id: spaceId,
              parentId: parentId || undefined,
              offset,
              limit: PAGE_SIZE,
              order: "name_asc",
            }).unwrap();
            for (const entry of page.items) {
              if (entry.kind === "folder") listing.folders.push(entry.data);
              else listing.documents.push(entry.data);
            }
            Object.assign(listing.uploaders, page.uploaders);
            listing.ancestors = page.ancestors;
            total = page.total;
            offset += page.items.length;
            if (!page.items.length) break;
          } while (offset < total);
          if (mounted.current) setListings((prev) => ({ ...prev, [parentId]: listing }));
          return listing;
        } catch {
          requests.current.delete(parentId);
          if (mounted.current) setFailed((prev) => ({ ...prev, [parentId]: true }));
          return undefined;
        }
      })();
      requests.current.set(parentId, request);
      return request;
    },
    [browse, spaceId],
  );

  // Search has no recursive endpoint: read every folder once, then filter here.
  const crawl = useCallback(async () => {
    const queue = [ROOT];
    for (let index = 0; index < queue.length; index++) {
      const listing = await load(queue[index]);
      if (!mounted.current) return;
      queue.push(...(listing?.folders.map((folder) => folder.id) ?? []));
    }
  }, [load]);

  return { listings, failed, load, crawl };
}

/** Picks one existing project document for a deliverable: folders on the left, documents on the right. */
export function LinkDeliverableDialog({
  open,
  spaceId,
  deliverableName,
  folderId,
  busy = false,
  onCancel,
  onLink,
}: LinkDeliverableDialogProps) {
  const { t, i18n } = useTranslation();
  const { listings, failed, load, crawl } = useProjectListings(spaceId);
  const [currentFolder, setCurrentFolder] = useState(folderId ?? ROOT);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [selected, setSelected] = useState<Document | null>(null);
  const [query, setQuery] = useState("");
  const [crawling, setCrawling] = useState(false);
  const crawled = useRef(false);
  const search = query.trim().toLocaleLowerCase();

  // Open on the activity's Livrables folder, its ancestors expanded.
  useEffect(() => {
    void load(ROOT);
    if (!folderId) return;
    void load(folderId).then((listing) => {
      if (!listing) {
        setCurrentFolder(ROOT);
        return;
      }
      const path = listing.ancestors.map((folder) => folder.id).filter((id) => id !== folderId);
      path.forEach((id) => void load(id));
      setExpanded((prev) => [...new Set([...prev, ...path])]);
    });
  }, [folderId, load]);

  useEffect(() => {
    void load(currentFolder);
  }, [currentFolder, load]);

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
    if (!busy) onLink(document.id);
  };

  const toggle = (id: string) => {
    if (expanded.includes(id)) setExpanded((prev) => prev.filter((item) => item !== id));
    else {
      setExpanded((prev) => [...prev, id]);
      void load(id);
    }
  };

  const renderFolders = (parentId: string, depth: number): ReactNode => {
    const listing = listings[parentId];
    if (!listing?.folders.length) return null;
    return (
      <ul className={styles.list}>
        {listing.folders.map((folder) => {
          const isExpanded = expanded.includes(folder.id);
          const children = listings[folder.id];
          const leaf = children !== undefined && children.folders.length === 0;
          return (
            <li key={folder.id}>
              <div
                className={`${styles.folderRow} ${currentFolder === folder.id ? styles.selected : ""}`}
                style={{ paddingLeft: `calc(${depth} * var(--spacing-s))` }}
              >
                {leaf ? (
                  <span className={styles.chevronSpace} aria-hidden />
                ) : (
                  <IconButton
                    type="button"
                    variant="icon"
                    size="2xs"
                    icon={{ category: "outlined", type: isExpanded ? "expand_more" : "chevron_right" }}
                    aria-label={t(
                      isExpanded ? "rework.processes.project.linkCollapse" : "rework.processes.project.linkExpand",
                      { name: folder.name },
                    )}
                    aria-expanded={isExpanded}
                    onClick={() => toggle(folder.id)}
                  />
                )}
                <button
                  type="button"
                  className={styles.folderButton}
                  aria-pressed={currentFolder === folder.id}
                  onClick={() => setCurrentFolder(folder.id)}
                >
                  <span className={styles.icon} style={{ color: FOLDER_ICON.color }} aria-hidden>
                    <Icon category="outlined" type={FOLDER_ICON.type} filled={FOLDER_ICON.filled} />
                  </span>
                  <span className={styles.name}>{folder.name}</span>
                </button>
              </div>
              {isExpanded && renderFolders(folder.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  const documentRow = (document: Document, place?: string) => {
    const spec = fileIconSpec(document.name);
    const author = uploaders[document.created_by];
    const isSelected = selected?.id === document.id;
    return (
      <li key={document.id}>
        <button
          type="button"
          className={`${styles.documentRow} ${isSelected ? styles.selected : ""}`}
          aria-pressed={isSelected}
          disabled={busy}
          onClick={() => setSelected(document)}
          onDoubleClick={() => link(document)}
        >
          <span className={styles.icon} style={{ color: spec.color }} aria-hidden>
            <Icon category="outlined" type={spec.type} filled={spec.filled} />
          </span>
          <span className={styles.documentText}>
            <span className={styles.name}>{document.name}</span>
            {place !== undefined && <span className={styles.meta}>{place}</span>}
          </span>
          <span className={styles.meta}>
            {[date.format(new Date(document.created_at)), author].filter(Boolean).join(" · ")}
          </span>
        </button>
      </li>
    );
  };

  const loadError = (parentId: string) => (
    <span role="alert" className={styles.state}>
      {t("common.loadingError")}{" "}
      <Button type="button" color="primary" variant="text" size="small" onClick={() => void load(parentId)}>
        {t("common.retry")}
      </Button>
    </span>
  );

  const renderDocuments = () => {
    if (search) {
      const matches = Object.values(listings)
        .flatMap((listing) => listing.documents)
        .filter((document) => document.name.toLocaleLowerCase().includes(search))
        .sort((a, b) => a.name.localeCompare(b.name));
      return (
        <>
          <span className={styles.paneHeader}>
            {crawling
              ? t("rework.processes.project.linkSearching")
              : t("rework.processes.project.linkResults", { count: matches.length })}
          </span>
          {matches.length > 0 && (
            <ul className={styles.list} aria-label={t("rework.processes.project.linkDocuments")}>
              {matches.map((document) => documentRow(document, folderPath(document.folder_id)))}
            </ul>
          )}
          {!crawling && !matches.length && (
            <span className={styles.state}>{t("rework.processes.project.linkNoMatch", { query: query.trim() })}</span>
          )}
        </>
      );
    }
    const listing = listings[currentFolder];
    return (
      <>
        <span className={styles.paneHeader}>
          {listing
            ? `${folderPath(currentFolder || null)} · ${t("rework.processes.project.linkCount", { count: listing.documents.length })}`
            : folderPath(currentFolder || null)}
        </span>
        {failed[currentFolder] && loadError(currentFolder)}
        {!listing && !failed[currentFolder] && <span className={styles.state}>{t("rework.loading")}</span>}
        {listing && listing.documents.length > 0 && (
          <ul className={styles.list} aria-label={t("rework.processes.project.linkDocuments")}>
            {listing.documents.map((document) => documentRow(document))}
          </ul>
        )}
        {listing && !listing.documents.length && (
          <span className={styles.state}>{t("rework.processes.project.linkEmptyFolder")}</span>
        )}
      </>
    );
  };

  return (
    <Dialog
      open={open}
      title={t("rework.processes.project.linkTitle")}
      confirmLabel={t("rework.processes.project.linkConfirm")}
      confirmDisabled={!selected}
      onConfirm={() => selected && link(selected)}
      onCancel={onCancel}
      busy={busy}
      maxWidth={880}
      scrollMode="children"
      dividers
    >
      <div className={styles.body}>
        <div className={styles.header}>
          <span className={styles.subtitle}>
            {t("rework.processes.project.linkExpected", { name: deliverableName })}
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
        <div className={styles.panes}>
          <nav className={styles.tree} aria-label={t("rework.processes.project.linkFolders")}>
            <div className={`${styles.folderRow} ${currentFolder === ROOT ? styles.selected : ""}`}>
              <span className={styles.chevronSpace} aria-hidden />
              <button
                type="button"
                className={styles.folderButton}
                aria-pressed={currentFolder === ROOT}
                onClick={() => setCurrentFolder(ROOT)}
              >
                <span className={styles.icon} style={{ color: FOLDER_ICON.color }} aria-hidden>
                  <Icon category="outlined" type={FOLDER_ICON.type} filled={FOLDER_ICON.filled} />
                </span>
                <span className={styles.name}>{t("rework.processes.project.linkRoot")}</span>
              </button>
            </div>
            {failed[ROOT] && loadError(ROOT)}
            {renderFolders(ROOT, 1)}
          </nav>
          <div className={styles.documents}>{renderDocuments()}</div>
        </div>
      </div>
    </Dialog>
  );
}
