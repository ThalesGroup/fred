// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A drive document's versions: the current one and the previous ones the space still
// keeps. An editor adds a new version from a file, or restores a previous one, which
// Control Plane adds again as the newest version; the document keeps its identity.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import FileDropzone from "@shared/molecules/FileDropzone/FileDropzone";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { formatBytes } from "@shared/utils/formatBytes";
import { formatDateTime } from "@rework/utils/formatDateTime";
import { downloadManagerDocument } from "@rework/features/imports/managerDocuments";
import { writeRefusal } from "@rework/features/writeFailure";
import {
  useAddVersionMutation,
  useCopyVersionMutation,
  useVersionsQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { DocumentVersion, UploadReceipt } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./DocumentVersionsDialog.module.css";

const KEYS = "rework.resources.versions";

/** The most versions Control Plane lists, newest first. */
const LISTED = 50;

export interface DocumentVersionsDialogProps {
  document: { id: string; name: string };
  /** Whether a version can be added or restored now: Write on the document's folder, and no
   * search inclusion change under way. Processing in flight does not hold it: a version
   * supersedes it. */
  canWrite: boolean;
  onClose: () => void;
}

export function DocumentVersionsDialog({ document, canWrite, onClose }: DocumentVersionsDialogProps) {
  const { t, i18n } = useTranslation();
  const { showSuccess, showError } = useToast();
  const versions = useVersionsQuery({ id: document.id }, { refetchOnMountOrArgChange: true });
  const [addVersion, adding] = useAddVersionMutation();
  const [copyVersion, restoring] = useCopyVersionMutation();
  const [refusal, setRefusal] = useState<string>();
  const busy = adding.isLoading || restoring.isLoading;
  const extension = document.name.includes(".") ? document.name.slice(document.name.lastIndexOf(".")) : "";

  // One key per intent, a chosen file or a restore over the current version: retrying a
  // failed one replays it, and a later intent, even the same choice again, gets its own.
  const keys = useRef(new Map<File | string, string>());
  const attempt = async (intent: File | string, write: (key: string) => Promise<UploadReceipt>, restored: boolean) => {
    setRefusal(undefined);
    const key = keys.current.get(intent) ?? crypto.randomUUID();
    keys.current.set(intent, key);
    try {
      const receipt = await write(key);
      keys.current.delete(intent);
      const pending = receipt.processing?.status === "pending" || receipt.processing?.status === "running";
      showSuccess({
        summary: t(restored ? `${KEYS}.restored` : `${KEYS}.added`),
        detail: pending ? t(`${KEYS}.processing`) : undefined,
      });
    } catch (error) {
      setRefusal(writeRefusal(error, t));
    }
  };

  const add = (file: File) =>
    attempt(
      file,
      (key) => addVersion({ id: document.id, "Idempotency-Key": key, fileUpload: { file } }).unwrap(),
      false,
    );

  const restore = (version: DocumentVersion) => {
    const current = versions.currentData?.find((item) => item.current)?.id;
    return attempt(
      `${version.id}:${current}`,
      (key) =>
        copyVersion({
          id: document.id,
          "Idempotency-Key": key,
          newVersion: { source_document_id: document.id, version_id: version.id, replaces: current },
        }).unwrap(),
      true,
    );
  };

  const download = (version: DocumentVersion) =>
    void downloadManagerDocument({ id: document.id, name: document.name, size: version.size }, version.id).catch(() =>
      showError({ summary: t("rework.resources.toast.downloadError") }),
    );

  const author = (version: DocumentVersion) => {
    const person = version.added_by_name ?? version.added_by;
    return version.agent_name ? t("rework.resources.addedVia", { person, agent: version.agent_name }) : person;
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
            disabled={busy}
          />
        )}
        {refusal && (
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
        {versions.currentData?.length === LISTED && (
          <span className={styles.state}>{t(`${KEYS}.cap`, { count: LISTED })}</span>
        )}
      </div>
    </Dialog>
  );
}
