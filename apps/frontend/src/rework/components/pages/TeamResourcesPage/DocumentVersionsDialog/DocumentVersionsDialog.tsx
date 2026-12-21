// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A drive document's versions: the current one and the previous ones the space still
// keeps. An editor adds a new version from a file, or restores a previous one, which
// Control Plane adds again as the newest version; the document keeps its identity.

import { useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { useTranslation } from "react-i18next";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import FileDropzone from "@shared/molecules/FileDropzone/FileDropzone";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { formatBytes } from "@shared/utils/formatBytes";
import { formatDateTime } from "@rework/utils/formatDateTime";
import { downloadManagerDocument } from "@rework/features/imports/managerDocuments";
import {
  runManagerImport,
  managerImportsSnapshot,
  type ManagerDispatch,
} from "@rework/features/imports/managerImportRun";
import { useManagerImports } from "@rework/features/imports/useManagerImports";
import { writeFailure, writeRefusal } from "@rework/features/writeFailure";
import {
  useCopyVersionMutation,
  useVersionsQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { DocumentVersion } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./DocumentVersionsDialog.module.css";

const KEYS = "rework.resources.versions";

/** The most versions Control Plane lists, newest first. */
const LISTED = 50;

export interface DocumentVersionsDialogProps {
  document: { id: string; name: string; space_id: string; folder_id: string | null };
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
  const dispatch = useDispatch<ManagerDispatch>();
  const [adding, setAdding] = useState(false);
  const [copyVersion, restoring] = useCopyVersionMutation();
  const [refusal, setRefusal] = useState<string>();
  const { tasks } = useManagerImports(document.space_id);
  const awaiting = tasks.some(
    (task) =>
      task.target?.id === document.id &&
      task.stage === "upload" &&
      (["pending", "running"].includes(task.state) || task.step === "uncertain"),
  );
  const busy = adding || restoring.isLoading || awaiting;
  const extension = document.name.includes(".") ? document.name.slice(document.name.lastIndexOf(".")) : "";

  // Restoring over the current version is one intent until its receipt is confirmed.
  const keys = useRef(new Map<string, string>());

  const add = async (file: File) => {
    if (!document.folder_id) return;
    setRefusal(undefined);
    setAdding(true);
    try {
      const [receipt] = await runManagerImport(dispatch, document.space_id, [
        {
          file,
          folderId: document.folder_id,
          documentId: document.id,
        },
      ]);
      if (receipt?.status !== "stored") {
        const attempt = managerImportsSnapshot()
          .slice()
          .reverse()
          .find(
            (entry) =>
              entry.documentId === document.id && entry.name === file.name.normalize("NFC") && entry.size === file.size,
          );
        setRefusal(writeFailure(receipt?.error_code ?? attempt?.error ?? "storage_unavailable", t));
        return;
      }
      if (receipt.processing?.status === "failed") {
        setRefusal(t(`${KEYS}.failed`));
        return;
      }
      showSuccess({
        summary: t(`${KEYS}.added`),
        detail: ["pending", "running"].includes(receipt.processing?.status ?? "") ? t(`${KEYS}.processing`) : undefined,
      });
    } catch (error) {
      setRefusal(writeRefusal(error, t));
    } finally {
      setAdding(false);
    }
  };

  const restore = async (version: DocumentVersion) => {
    const current = versions.currentData?.find((item) => item.current)?.id;
    const intent = `${version.id}:${current}`;
    const key = keys.current.get(intent) ?? crypto.randomUUID();
    keys.current.set(intent, key);
    setRefusal(undefined);
    try {
      const receipt = await copyVersion({
        id: document.id,
        "Idempotency-Key": key,
        newVersion: { source_document_id: document.id, version_id: version.id, replaces: current },
      }).unwrap();
      keys.current.delete(intent);
      if (receipt.processing?.status === "failed") {
        setRefusal(t(`${KEYS}.failed`));
        return;
      }
      showSuccess({
        summary: t(`${KEYS}.restored`),
        detail: ["pending", "running"].includes(receipt.processing?.status ?? "") ? t(`${KEYS}.processing`) : undefined,
      });
    } catch (error) {
      setRefusal(writeRefusal(error, t));
    }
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
            {t(`${KEYS}.${awaiting ? "checking" : "adding"}`)}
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
