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
import styles from "./FolderChoiceDialog.module.css";

export interface FolderDestination {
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

/** What the dialog chooses a folder for: a copy anywhere in the organization, or a move within the item's space. */
export type FolderChoice = { kind: "copy" } | { kind: "move"; folderId?: string };

export interface FolderChoiceDialogProps {
  open: boolean;
  documentName: string;
  /** The item's space, offered first; for a copy, other spaces of its organization follow. */
  spaceId: string;
  /** The item's current folder, chosen first. */
  folderId?: string | null;
  /** A copy by default; a moved folder (`folderId`) is not offered, the top level is. */
  choice?: FolderChoice;
  /** Replace the copy wording, e.g. for saving a conversation's files. */
  title?: string;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onChoose: (destination: FolderDestination) => void;
}

type Chosen = { id: string; name: string; canWrite: boolean; processingEnabled: boolean };

/** One space's folders; remounted per space so each keeps its own listings. */
function Destination({
  spaceId,
  initialFolder,
  move,
  onChange,
}: {
  spaceId: string;
  initialFolder: string;
  /** Set when moving: the top level then receives a moved folder, and the current place is not a choice. */
  move?: { folderId?: string };
  onChange: (folder: Chosen | null) => void;
}) {
  const { t } = useTranslation();
  const { listings, failed, load } = useFolderListings(spaceId, { foldersOnly: true });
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

  const root = t("rework.resources.copyDialog.root");
  // Documents live in folders; only a moved folder may go to the top level.
  const choosable = current !== ROOT_FOLDER || !!move?.folderId;
  const here = !!move && current === initialFolder;
  const listing = choosable ? listings[current] : undefined;
  const name = current ? (listing?.ancestors[listing.ancestors.length - 1]?.name ?? "") : root;
  useEffect(() => {
    onChange(
      listing && !here
        ? { id: current, name, canWrite: listing.canWrite, processingEnabled: listing.processingEnabled }
        : null,
    );
  }, [current, here, listing, name, onChange]);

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
        rootLabel={root}
        ariaLabel={t("rework.resources.copyDialog.folders")}
        hidden={move?.folderId}
      >
        {failed[ROOT_FOLDER] && (
          <span role="alert" className={styles.state}>
            {t("common.loadingError")}
          </span>
        )}
      </FolderTree>
      <span role="status" className={styles.state}>
        {here
          ? t("rework.resources.moveDialog.here")
          : !choosable
            ? t(move ? "rework.resources.moveDialog.chooseFolder" : "rework.resources.copyDialog.chooseFolder")
            : listing && !listing.canWrite
              ? t("rework.resources.copyDialog.readOnly")
              : ""}
      </span>
    </>
  );
}

/**
 * Chooses a folder for a document's copy, in this space or another of the organization,
 * or for moving a document or folder within its space.
 */
export function FolderChoiceDialog({
  open,
  documentName,
  spaceId,
  folderId,
  choice = { kind: "copy" },
  title,
  confirmLabel,
  busy = false,
  onCancel,
  onChoose,
}: FolderChoiceDialogProps) {
  const { t } = useTranslation();
  const { currentData: mySpaces } = useMySpacesQuery();
  const [space, setSpace] = useState(spaceId);
  const [folder, setFolder] = useState<Chosen | null>(null);

  const options = useMemo(() => {
    const organization = mySpaces?.find((item) => item.id === spaceId)?.organization_id;
    const spaces = (mySpaces ?? []).filter((item) => item.organization_id === organization);
    return spaces.map((item) => ({
      key: item.id,
      value: item.id,
      label: item.kind === "personal" ? t("rework.resources.copyDialog.personalSpace") : item.name,
    }));
  }, [mySpaces, spaceId, t]);

  const move = choice.kind === "move" ? choice : undefined;
  const wording = move ? "moveDialog" : "copyDialog";

  const confirm = () => {
    if (folder?.canWrite && !busy)
      onChoose({
        spaceId: space,
        folderId: folder.id,
        folderName: folder.name,
        processingEnabled: folder.processingEnabled,
      });
  };

  return (
    <Dialog
      open={open}
      title={title ?? t(`rework.resources.${wording}.title`, { name: documentName })}
      confirmLabel={confirmLabel ?? t(`rework.resources.${wording}.confirm`)}
      confirmDisabled={!folder?.canWrite}
      onConfirm={confirm}
      onCancel={onCancel}
      busy={busy}
      maxWidth={520}
      scrollMode="children"
      compactTitle
    >
      <div className={styles.body}>
        {!move && options.length > 1 && (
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
          move={move}
          onChange={setFolder}
        />
      </div>
    </Dialog>
  );
}
