// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select from "@shared/molecules/Select/Select.tsx";
import { FolderTree } from "@shared/molecules/FolderTree/FolderTree";
import { ROOT_FOLDER, useFolderListings } from "@shared/molecules/FolderTree/useFolderListings";
import { useMySpacesQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./CopyToFolderDialog.module.css";

export interface CopyDestination {
  spaceId: string;
  folderId: string;
  folderName: string;
  /** Whether a copy there can be processed for search, as an upload is by default. */
  processingEnabled: boolean;
}

/** The copy refusals a person can act on, in their words; anything else stays generic. */
export function copyRefusal(error: unknown, t: TFunction): string {
  const { code, status } = normalizeApiError(error);
  if (code === "quota_exceeded") return t("rework.resources.copyDialog.quota");
  if (code === "file_too_large") return t("rework.resources.copyDialog.tooLarge");
  if (code === "content_changed") return t("rework.resources.copyDialog.changed");
  if (status === 403) return t("rework.resources.copyDialog.forbidden");
  if (status === 404) return t("rework.resources.copyDialog.gone");
  return t("rework.resources.copyDialog.error");
}

export interface CopyToFolderDialogProps {
  open: boolean;
  documentName: string;
  /** The document's space, offered first; other spaces of its organization follow. */
  spaceId: string;
  /** The document's folder, chosen first. */
  folderId?: string | null;
  /** Replace the copy wording, e.g. for saving a conversation's files. */
  title?: string;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onCopy: (destination: CopyDestination) => void;
}

type Chosen = { id: string; name: string; canWrite: boolean; processingEnabled: boolean };

/** One space's folders; remounted per space so each keeps its own listings. */
function Destination({
  spaceId,
  initialFolder,
  onChange,
}: {
  spaceId: string;
  initialFolder: string;
  onChange: (folder: Chosen | null) => void;
}) {
  const { t } = useTranslation();
  const { listings, failed, load } = useFolderListings(spaceId);
  const [current, setCurrent] = useState(initialFolder);
  const [expanded, setExpanded] = useState<string[]>([]);

  // Open on the initial folder, its ancestors expanded.
  useEffect(() => {
    void load(ROOT_FOLDER);
    if (!initialFolder) return;
    void load(initialFolder).then((listing) => {
      if (!listing) {
        setCurrent(ROOT_FOLDER);
        return;
      }
      const path = listing.ancestors.map((folder) => folder.id).filter((id) => id !== initialFolder);
      path.forEach((id) => void load(id));
      setExpanded((prev) => [...new Set([...prev, ...path])]);
    });
  }, [initialFolder, load]);

  useEffect(() => {
    if (current) void load(current);
  }, [current, load]);

  const listing = current ? listings[current] : undefined;
  const name = listing?.ancestors[listing.ancestors.length - 1]?.name ?? "";
  useEffect(() => {
    onChange(
      current && listing
        ? { id: current, name, canWrite: listing.canWrite, processingEnabled: listing.processingEnabled }
        : null,
    );
  }, [current, listing, name, onChange]);

  const toggle = (id: string) => {
    setExpanded((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
    void load(id);
  };

  return (
    <>
      <FolderTree
        className={styles.tree}
        listings={listings}
        load={load}
        expanded={expanded}
        onToggle={toggle}
        current={current}
        onSelect={setCurrent}
        rootLabel={t("rework.resources.copyDialog.root")}
        ariaLabel={t("rework.resources.copyDialog.folders")}
        expandLabel={(folder) => t("rework.processes.project.linkExpand", { name: folder })}
        collapseLabel={(folder) => t("rework.processes.project.linkCollapse", { name: folder })}
      >
        {failed[ROOT_FOLDER] && (
          <span role="alert" className={styles.state}>
            {t("common.loadingError")}
          </span>
        )}
      </FolderTree>
      <span role="status" className={styles.state}>
        {!current
          ? t("rework.resources.copyDialog.chooseFolder")
          : listing && !listing.canWrite
            ? t("rework.resources.copyDialog.readOnly")
            : ""}
      </span>
    </>
  );
}

/** Chooses a folder, in this space or another space of the organization, for a document's copy. */
export function CopyToFolderDialog({
  open,
  documentName,
  spaceId,
  folderId,
  title,
  confirmLabel,
  busy = false,
  onCancel,
  onCopy,
}: CopyToFolderDialogProps) {
  const { t } = useTranslation();
  const { currentData: mySpaces } = useMySpacesQuery();
  const [space, setSpace] = useState(spaceId);
  const [folder, setFolder] = useState<Chosen | null>(null);

  const options = useMemo(() => {
    const organization = mySpaces?.find((item) => item.id === spaceId)?.organization_id;
    const spaces = (mySpaces ?? []).filter((item) => item.organization_id === organization);
    const list = spaces.some((item) => item.id === spaceId)
      ? spaces
      : [{ id: spaceId, name: "", kind: "team" as const }, ...spaces];
    return list.map((item) => ({
      key: item.id,
      value: item.id,
      label: item.kind === "personal" ? t("rework.resources.copyDialog.personalSpace") : item.name,
    }));
  }, [mySpaces, spaceId, t]);

  const copy = () => {
    if (folder?.canWrite && !busy)
      onCopy({
        spaceId: space,
        folderId: folder.id,
        folderName: folder.name,
        processingEnabled: folder.processingEnabled,
      });
  };

  return (
    <Dialog
      open={open}
      title={title ?? t("rework.resources.copyDialog.title", { name: documentName })}
      confirmLabel={confirmLabel ?? t("rework.resources.copyDialog.confirm")}
      confirmDisabled={!folder?.canWrite}
      onConfirm={copy}
      onCancel={onCancel}
      busy={busy}
      maxWidth={520}
      scrollMode="children"
      compactTitle
    >
      <div className={styles.body}>
        {options.length > 1 && (
          <Select
            size="medium"
            label={t("rework.resources.copyDialog.space")}
            options={options}
            value={space}
            compact
            onChange={(value) => {
              setFolder(null);
              setSpace(value);
            }}
          />
        )}
        <Destination
          key={space}
          spaceId={space}
          initialFolder={space === spaceId ? (folderId ?? ROOT_FOLDER) : ROOT_FOLDER}
          onChange={setFolder}
        />
      </div>
    </Dialog>
  );
}
