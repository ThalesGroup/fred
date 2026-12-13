// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import Select from "@shared/molecules/Select/Select.tsx";
import {
  FolderPicker,
  FolderPickerList,
  FolderPickerNote,
  FolderPickerRow,
} from "@shared/molecules/FolderPicker/FolderPicker";
import { useFolderPicker } from "@shared/molecules/FolderPicker/useFolderPicker";
import { ROOT_FOLDER } from "@shared/molecules/FolderTree/useFolderListings";
import { FOLDER_ICON } from "../../../../utils/fileIconSpec.ts";
import { useMySpacesQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";

export interface FolderDestination {
  spaceId: string;
  folderId: string;
  folderName: string;
  /** Whether a copy there can be processed for search, as an upload is by default. */
  processingEnabled: boolean;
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

/** One space's folders, the current one's subfolders beside them. */
function Destination({
  spaceId,
  initialFolder,
  move,
  top,
  onChange,
}: {
  spaceId: string;
  initialFolder: string;
  /** Set when moving: the top level then receives a moved folder, and the current place is not a choice. */
  move?: { folderId?: string };
  top?: ReactNode;
  onChange: (folder: Chosen | null) => void;
}) {
  const { t } = useTranslation();
  const picker = useFolderPicker(spaceId, initialFolder, { foldersOnly: true });
  const { listings, failed, current } = picker;

  const root = t("rework.resources.copyDialog.root");
  const opened = listings[current];
  // Documents live in folders; only a moved folder may go to the top level.
  const choosable = current !== ROOT_FOLDER || !!move?.folderId;
  const here = !!move && current === initialFolder;
  const listing = choosable ? opened : undefined;
  const name = current ? (listing?.ancestors[listing.ancestors.length - 1]?.name ?? "") : root;
  useEffect(() => {
    onChange(
      listing && !here
        ? { id: current, name, canWrite: listing.canWrite, processingEnabled: listing.processingEnabled }
        : null,
    );
  }, [current, here, listing, name, onChange]);

  const path = current ? (opened?.ancestors.map((folder) => folder.name).join(" / ") ?? "") : root;
  const subfolders = opened?.folders.filter((folder) => folder.id !== move?.folderId) ?? [];

  return (
    <FolderPicker
      picker={picker}
      rootLabel={root}
      treeLabel={t("rework.resources.copyDialog.folders")}
      hidden={move?.folderId}
      treeNote={failed[ROOT_FOLDER] && <FolderPickerNote role="alert">{t("common.loadingError")}</FolderPickerNote>}
      top={top}
      header={path}
      footer={
        <FolderPickerNote kind="hint" role="status">
          {here
            ? t("rework.resources.moveDialog.here")
            : !choosable
              ? t(move ? "rework.resources.moveDialog.chooseFolder" : "rework.resources.copyDialog.chooseFolder")
              : listing && !listing.canWrite
                ? t("rework.resources.copyDialog.readOnly")
                : ""}
        </FolderPickerNote>
      }
    >
      {failed[current] && current !== ROOT_FOLDER && (
        <FolderPickerNote role="alert">{t("common.loadingError")}</FolderPickerNote>
      )}
      {!opened && !failed[current] && <FolderPickerNote>{t("rework.loading")}</FolderPickerNote>}
      {subfolders.length > 0 && (
        <FolderPickerList label={t("rework.resources.copyDialog.subfolders")}>
          {subfolders.map((folder) => (
            <FolderPickerRow
              key={folder.id}
              icon={FOLDER_ICON}
              name={folder.name}
              onClick={() => void picker.open(folder.id)}
            />
          ))}
        </FolderPickerList>
      )}
      {opened && !subfolders.length && (
        <FolderPickerNote>{t("rework.resources.copyDialog.noSubfolders")}</FolderPickerNote>
      )}
    </FolderPicker>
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
      maxWidth={680}
      scrollMode="children"
      compactTitle
    >
      <Destination
        spaceId={space}
        initialFolder={space === spaceId ? (folderId ?? ROOT_FOLDER) : ROOT_FOLDER}
        move={move}
        onChange={setFolder}
        top={
          !move &&
          options.length > 1 && (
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
          )
        }
      />
    </Dialog>
  );
}
