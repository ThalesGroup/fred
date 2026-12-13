// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A drive document's versions: the current one and the previous ones the space still
// keeps. An editor adds a new version from a file, or restores a previous one, which
// Control Plane adds again as the newest version; the document keeps its identity.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import FileDropzone from "@shared/molecules/FileDropzone/FileDropzone";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { formatBytes } from "@shared/utils/formatBytes";
import { formatDateTime } from "@rework/utils/formatDateTime";
import { downloadManagerDocument } from "@rework/features/imports/managerDocuments";
import {
  useAddVersionMutation,
  useCopyVersionMutation,
  useVersionsQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { DocumentVersion, UploadReceipt } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./DocumentVersionsDialog.module.css";

const KEYS = "rework.resources.versions";

/** Why a version was not added, in the person's words; anything else stays generic. */
export function versionRefusal(error: unknown, t: TFunction): string {
  const { code, status } = normalizeApiError(error);
  switch (code) {
    case "processing_active":
    case "retrieval_pending":
    case "upload_in_progress":
      return t(`${KEYS}.busy`);
    case "extension_changed":
      return t(`${KEYS}.extension`);
    case "content_changed":
      return t(`${KEYS}.changed`);
    case "knowledge_base_managed":
      return t(`${KEYS}.managed`);
    case "quota_exceeded":
      return t(`${KEYS}.quota`);
    case "file_too_large":
      return t(`${KEYS}.tooLarge`);
  }
  if (status === 403) return t(`${KEYS}.forbidden`);
  return t(`${KEYS}.error`);
}

export interface DocumentVersionsDialogProps {
  document: { id: string; name: string };
  /** Whether the person may add a version: Write on the document's space. */
  canWrite: boolean;
  onClose: () => void;
}

export function DocumentVersionsDialog({ document, canWrite, onClose }: DocumentVersionsDialogProps) {
  const { t, i18n } = useTranslation();
  const { showSuccess } = useToast();
  const versions = useVersionsQuery({ id: document.id }, { refetchOnMountOrArgChange: true });
  const [addVersion, adding] = useAddVersionMutation();
  const [copyVersion, restoring] = useCopyVersionMutation();
  const [refusal, setRefusal] = useState<string>();
  // One key per chosen file or restored version: retrying the same choice replays it.
  const keys = useRef(new Map<File | string, string>());
  const keyFor = (choice: File | string) => {
    const key = keys.current.get(choice) ?? crypto.randomUUID();
    keys.current.set(choice, key);
    return key;
  };
  const busy = adding.isLoading || restoring.isLoading;
  const extension = document.name.includes(".") ? document.name.slice(document.name.lastIndexOf(".")) : "";

  const added = (receipt: UploadReceipt, restored: boolean) => {
    setRefusal(undefined);
    const pending = receipt.processing?.status === "pending" || receipt.processing?.status === "running";
    showSuccess({
      summary: t(restored ? `${KEYS}.restored` : `${KEYS}.added`),
      detail: pending ? t(`${KEYS}.processing`) : undefined,
    });
  };

  const add = async (file: File) => {
    if (busy) return;
    setRefusal(undefined);
    try {
      added(
        await addVersion({ id: document.id, "Idempotency-Key": keyFor(file), fileUpload: { file } }).unwrap(),
        false,
      );
    } catch (error) {
      setRefusal(versionRefusal(error, t));
    }
  };

  const restore = async (version: DocumentVersion) => {
    if (busy) return;
    setRefusal(undefined);
    try {
      const current = versions.currentData?.find((item) => item.current);
      added(
        await copyVersion({
          id: document.id,
          "Idempotency-Key": keyFor(version.id),
          newVersion: { source_document_id: document.id, version_id: version.id, replaces: current?.id },
        }).unwrap(),
        true,
      );
    } catch (error) {
      setRefusal(versionRefusal(error, t));
    }
  };

  const download = (version: DocumentVersion) =>
    void downloadManagerDocument({ id: document.id, name: document.name, size: version.size }, version.id).catch(() =>
      setRefusal(t("rework.resources.toast.downloadError")),
    );

  const author = (version: DocumentVersion) => {
    const person = version.added_by_name ?? version.added_by;
    return version.agent_name ? t(`${KEYS}.byAgent`, { person, agent: version.agent_name }) : person;
  };

  return (
    <Dialog
      open
      title={t(`${KEYS}.title`, { name: document.name })}
      confirmLabel={t("common.close")}
      hideConfirm
      cancelLabel={t("common.close")}
      onConfirm={onClose}
      onCancel={onClose}
      maxWidth={560}
      scrollMode="children"
      compactTitle
    >
      <div className={styles.body}>
        {canWrite && (
          <FileDropzone
            accept={extension}
            hint={t(`${KEYS}.drop`)}
            subHint={extension ? t(`${KEYS}.sameType`, { extension }) : undefined}
            onFile={(file) => void add(file)}
            error={refusal}
          />
        )}
        {!canWrite && refusal && (
          <span role="alert" className={styles.refusal}>
            {refusal}
          </span>
        )}
        {busy && (
          <span role="status" className={styles.state}>
            <Spinner size={16} />
            {t(`${KEYS}.adding`)}
          </span>
        )}
        {versions.isError && (
          <span role="alert" className={styles.state}>
            {t("common.loadingError")}
          </span>
        )}
        {!versions.currentData && !versions.isError && <Spinner size={16} />}
        <ul className={styles.list} aria-label={t(`${KEYS}.list`)}>
          {versions.currentData?.map((version) => (
            <li key={version.id} className={styles.entry} data-current={version.current}>
              <span className={styles.main}>
                <span className={styles.when}>{formatDateTime(version.added_at, { seconds: true })}</span>
                <span className={styles.meta}>
                  {author(version)} · {formatBytes(version.size, i18n.language)}
                </span>
                <span className={styles.meta}>
                  {version.current
                    ? t(`${KEYS}.current`)
                    : t(`${KEYS}.keptUntil`, { date: formatDateTime(version.kept_until) })}
                </span>
              </span>
              <IconButton
                size="medium"
                variant="icon"
                color="on-surface-retreat"
                icon={{ category: "outlined", type: "download" }}
                title={t(`${KEYS}.download`)}
                aria-label={t(`${KEYS}.download`)}
                onClick={() => download(version)}
              />
              {canWrite && !version.current && (
                <IconButton
                  size="medium"
                  variant="icon"
                  color="on-surface-retreat"
                  icon={{ category: "outlined", type: "history" }}
                  title={t(`${KEYS}.restore`)}
                  aria-label={t(`${KEYS}.restore`)}
                  disabled={busy}
                  onClick={() => void restore(version)}
                />
              )}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
