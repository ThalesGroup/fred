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

import type { OptionModel } from "@models/Option.model";
import { readOnce } from "@rework/core/utils/readOnce";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { RAG_TOUR } from "@rework/features/onboarding/tours";
import { cancelRequestedTour } from "@rework/features/onboarding/tutorialStore";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import Select from "@shared/molecules/Select/Select";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import UploadWarningBanner from "@shared/molecules/UploadWarningBanner/UploadWarningBanner";
import { formatBytes } from "@shared/utils/formatBytes";
import { Portal } from "@shared/utils/Portal";
import { useFocusHandoff } from "@shared/utils/useFocusHandoff";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { enhancedControlPlaneApi as managerApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Profile } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { leafFileName } from "../../../../../slices/streamDocumentUpload";
import {
  UPLOAD_PROFILE,
  managerActor,
  runManagerImport,
  type ManagerDispatch,
} from "../../../../features/imports/managerImportRun";
import { importPanelOpenRequested } from "../../../../features/tasks/taskSlice";
import styles from "./DocumentUploadDrawer.module.css";
import { MAX_FOLDER_DEPTH, displayPath, exceedsMaxFolderDepth, relativeDirSegments } from "./droppedPaths";
import { type ConflictDecision } from "./importConflicts";

interface DocumentUploadDrawerProps {
  isOpen: boolean;
  managerDestination: { spaceId: string; folderId?: string; folderDepth?: number; processingEnabled?: boolean };
  onClose: () => void;
  onUploadComplete?: () => void;
  /** Destination folder path shown prominently in the header, e.g. "CIR" or "CIR/Sub". */
  destinationPath?: string;
  /** Files picked before the drawer opened (dropped on a folder row) — seeded into the
   * list on open so the user only has to choose mode/profile and save. */
  initialFiles?: File[];
  /** Resolve or create the CP folder chain for a dropped directory. */
  ensureFolderPath?: (segments: string[], checkActive: () => void) => Promise<string | null>;
  /** The space root accepts folders only: each original needs a destination folder.
   * Filter loose files with an explanatory toast. */
  requireFolderPerFile?: boolean;
}

export function DocumentUploadDrawer({
  isOpen,
  managerDestination,
  onClose,
  onUploadComplete,
  destinationPath,
  initialFiles,
  ensureFolderPath,
  requireFolderPerFile,
}: DocumentUploadDrawerProps) {
  const { t } = useTranslation();
  const { showError } = useToast();

  const dispatch = useDispatch<ManagerDispatch>();
  const [uploadMode, setUploadMode] = useState<"upload" | "process">("process");
  const processingAvailable = managerDestination.processingEnabled === true;
  const effectiveMode = processingAvailable ? uploadMode : "upload";
  const [profile, setProfile] = useState<Profile>(UPLOAD_PROFILE);

  const uploadModeOptions = useMemo<OptionModel<"upload" | "process">[]>(
    () => [
      { key: "upload", value: "upload", label: t("documentLibrary.uploadOnly") },
      { key: "process", value: "process", label: t("documentLibrary.uploadAndProcess") },
    ],
    [t],
  );
  const profileOptions = useMemo<OptionModel<Profile>[]>(
    () => [
      {
        key: "fast",
        value: "fast",
        label: t("documentLibrary.profileFast"),
        description: t("documentLibrary.profileFastDesc"),
      },
      {
        key: "medium",
        value: "medium",
        label: t("documentLibrary.profileMedium"),
        description: t("documentLibrary.profileMediumDesc"),
      },
      {
        key: "rich",
        value: "rich",
        label: t("documentLibrary.profileRich"),
        description: t("documentLibrary.profileRichDesc"),
      },
    ],
    [t],
  );
  const [files, setFiles] = useState<File[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const preparation = useRef<symbol | null>(null);
  const destinationKey = JSON.stringify([managerDestination.spaceId, managerDestination.folderId, isOpen]);
  const currentDestination = useRef(destinationKey);
  currentDestination.current = destinationKey;
  useEffect(
    () => () => {
      preparation.current = null;
    },
    [],
  );

  // Depth guardrail (#2355): destination folder + a file's own subdirectory
  // chain may not exceed MAX_FOLDER_DEPTH — the backend rejects the mirrored
  // folder chain past that cap, so too-deep files are filtered out up front.
  const destinationDepth = managerDestination.folderDepth ?? 0;
  const withinDepth = (f: File) => !exceedsMaxFolderDepth(f, destinationDepth);

  // Seed on open only: `files` stays local state afterwards (user can still add
  // or remove entries), and closing resets it via handleClose as usual. The
  // caller already filters loose/too-deep files out of a drop seed — the
  // filters here are for any other opener.
  useEffect(() => {
    if (isOpen && initialFiles?.length) {
      const seeded = requireFolderPerFile
        ? initialFiles.filter((f) => relativeDirSegments(f).length > 0)
        : initialFiles;
      setFiles(seeded.filter(withinDepth));
    }
    // Depth is supplied by the canonical destination folder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialFiles, requireFolderPerFile, destinationDepth]);

  const newFilesSize = useMemo(() => files.reduce((acc, f) => acc + f.size, 0), [files]);

  // Distinct subdirectories carried by the listed files (a dropped folder) that
  // saving will mirror as nested folders — 0 when the list is flat or when
  // the caller provided no ensureFolderPath (structure is then ignored).
  const nestedDirCount = useMemo(() => {
    if (!ensureFolderPath) return 0;
    return new Set(files.map((f) => relativeDirSegments(f).join("/")).filter(Boolean)).size;
  }, [files, ensureFolderPath]);

  // Server-side quota verdict for the CURRENT batch (#2360), asked at Save
  // time with the declared sizes — one authoritative answer for team AND
  // personal quotas, replacing the old client-side team-only computation. A
  // denial keeps the drawer open with the server's numbers; editing the list
  // clears it (the next Save re-asks).
  const [quotaDenial, setQuotaDenial] = useState<{ current: number; limit: number } | null>(null);
  useEffect(() => setQuotaDenial(null), [files]);

  // Preflight hands clean files off immediately; conflicting names wait for an
  // explicit skip or new-version decision. Editing the selection resets answers.
  const handingOffManagerFiles = useRef(false);
  const [managerConflicts, setManagerConflicts] = useState<{ key: string; name: string; label: string }[]>([]);
  const [decisions, setDecisions] = useState<Map<string, ConflictDecision>>(new Map());
  useEffect(() => {
    if (handingOffManagerFiles.current) {
      handingOffManagerFiles.current = false;
      return;
    }
    setManagerConflicts([]);
    setDecisions(new Map());
  }, [files]);

  const displayedConflicts = managerConflicts;
  const unansweredCount = displayedConflicts.filter((conflict) => !decisions.has(conflict.key)).length;
  const decideOne = (key: string, decision: ConflictDecision) =>
    setDecisions((prev) => new Map(prev).set(key, decision));
  const decideAll = (decision: ConflictDecision) =>
    setDecisions((prev) => {
      const next = new Map(prev);
      for (const conflict of displayedConflicts) next.set(conflict.key, decision);
      return next;
    });

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    // Keyboard-accessible: the dropzone root becomes focusable (tabIndex) and
    // Enter/Space opens the file dialog (react-dropzone), so adding files no
    // longer depends on a mouse/drag. Focus-visible styling lives in the CSS.
    onDrop: (accepted) => {
      const foldered = requireFolderPerFile ? accepted.filter((f) => relativeDirSegments(f).length > 0) : accepted;
      if (foldered.length < accepted.length) {
        showError?.({
          summary: t("documentLibrary.uploadDrawerTitle"),
          detail: t("documentLibrary.folderRequired"),
        });
      }
      const usable = foldered.filter(withinDepth);
      if (usable.length < foldered.length) {
        showError?.({
          summary: t("documentLibrary.tooDeepTitle"),
          detail: t("documentLibrary.tooDeepSkipped", {
            count: foldered.length - usable.length,
            max: MAX_FOLDER_DEPTH,
          }),
        });
      }
      setFiles((prev) => {
        const existing = new Set(prev.map((f) => `${displayPath(f)}-${f.size}-${f.lastModified}`));
        return [...prev, ...usable.filter((f) => !existing.has(`${displayPath(f)}-${f.size}-${f.lastModified}`))];
      });
    },
  });

  const handleRemove = (index: number) => setFiles((prev) => prev.filter((_, i) => i !== index));

  const handleClose = () => {
    preparation.current = null;
    setFiles([]);
    setIsLoading(false);
    onClose();
  };

  /** The document of `folderId` named exactly `name`, read page by page from the listing
   * the search narrows; a name only a pending import holds has no document to take a version yet. */
  const documentNamed = async (folderId: string, name: string, checkActive: () => void) => {
    for (let offset = 0; ; ) {
      checkActive();
      const listing = await readOnce((options) =>
        dispatch(
          managerApi.endpoints.entries.initiate(
            { id: managerDestination.spaceId, parentId: folderId, search: name, offset, limit: 100 },
            options,
          ),
        ),
      );
      checkActive();
      const held = listing.items.find(
        (entry) => entry.kind === "document" && entry.data.name.normalize("NFC") === name,
      );
      if (held) return held.data.id;
      offset += listing.items.length;
      if (!listing.items.length || offset >= listing.total)
        throw new Error(t("rework.documentStorage.nameArriving", { name }));
    }
  };

  const saveOriginals = async () => {
    if (!files.length || preparation.current) return;
    const request = Symbol();
    const actor = managerActor();
    preparation.current = request;
    const checkActive = () => {
      if (preparation.current !== request || managerActor() !== actor || currentDestination.current !== destinationKey)
        throw new Error("upload_context_changed");
    };
    setIsLoading(true);
    try {
      if (files.length > 200) throw new Error(t("rework.documentStorage.batchLimit"));
      const destinations = new Map<string, { segments: string[]; files: File[] }>();
      for (const file of files) {
        if (file.size > 100 * 1024 * 1024) throw new Error(t("rework.documentStorage.fileLimit"));
        const segments = relativeDirSegments(file);
        const key = JSON.stringify(segments);
        const group = destinations.get(key) ?? { segments, files: [] };
        if (group.files.some((f) => leafFileName(f).normalize("NFC") === leafFileName(file).normalize("NFC")))
          throw new Error(t("documentLibrary.sameNameTwice", { count: 1, names: leafFileName(file) }));
        group.files.push(file);
        destinations.set(key, group);
      }
      const selected: { file: File; folderId: string; documentId?: string }[] = [];
      const found: typeof managerConflicts = [];
      let budget: { used: number; limit: number } | undefined;
      for (const group of destinations.values()) {
        checkActive();
        const folderId =
          group.segments.length && ensureFolderPath
            ? await ensureFolderPath(group.segments, checkActive)
            : managerDestination.folderId;
        checkActive();
        if (!folderId) throw new Error(t("documentLibrary.folderRequired"));
        const verdict = await dispatch(
          managerApi.endpoints.preflight.initiate({
            id: folderId,
            preflight: { files: group.files.map((file) => ({ name: leafFileName(file), size: file.size })) },
          }),
        ).unwrap();
        checkActive();
        if (group.files.some((file) => file.size > verdict.storage.max_file_bytes))
          throw new Error(t("rework.documentStorage.fileLimit"));
        if (effectiveMode === "process" && !verdict.storage.processing_enabled)
          throw new Error(t("rework.documentStorage.noProcessing"));
        if (!verdict.storage.uploads_enabled) throw new Error(t("rework.documentStorage.unavailable"));
        const taken = new Set(verdict.conflicts);
        budget = {
          used: verdict.storage.used_bytes + verdict.storage.reserved_bytes,
          limit: verdict.storage.quota_bytes,
        };
        for (const file of group.files) {
          const name = leafFileName(file).normalize("NFC");
          const key = JSON.stringify([folderId, name]);
          if (!taken.has(name)) selected.push({ file, folderId });
          else {
            found.push({ key, name, label: displayPath(file) });
            // Replacing adds the file as a new version of the document holding the name.
            if (decisions.get(key) === "overwrite")
              selected.push({ file, folderId, documentId: await documentNamed(folderId, name, checkActive) });
          }
        }
      }
      checkActive();
      setManagerConflicts(found);
      const awaitingAnswer = found.some((conflict) => !decisions.has(conflict.key));
      if (budget && selected.reduce((sum, { file }) => sum + file.size, 0) > budget.limit - budget.used) {
        setQuotaDenial({ current: budget.used, limit: budget.limit });
        return;
      }
      const completion = selected.length
        ? runManagerImport(
            dispatch,
            managerDestination.spaceId,
            selected,
            effectiveMode === "process" ? profile : undefined,
          )
        : Promise.resolve();
      if (awaitingAnswer) {
        if (selected.length) {
          handingOffManagerFiles.current = true;
          const launched = new Set(selected.map(({ file }) => file));
          setFiles(files.filter((file) => !launched.has(file)));
        }
      } else handleClose();
      if (selected.length) dispatch(importPanelOpenRequested());
      void completion
        .catch(() => showError({ summary: t("rework.documentStorage.unavailable") }))
        .finally(onUploadComplete);
    } catch (error) {
      if (preparation.current !== request || managerActor() !== actor || currentDestination.current !== destinationKey)
        return;
      showError({
        summary: t("documentLibrary.uploadDrawerTitle"),
        detail: error instanceof Error ? error.message : t("rework.documentStorage.unavailable"),
      });
    } finally {
      if (preparation.current === request) {
        preparation.current = null;
        setIsLoading(false);
      }
    }
  };

  const handleCancel = () => {
    cancelRequestedTour(RAG_TOUR.id);
    handleClose();
  };

  const handleSave = saveOriginals;

  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusHandoff(isOpen, dialogRef);

  // Dismissal is explicit only (close / cancel): no backdrop click, and Escape
  // only while nothing is picked or uploading, so a selection is never lost by accident.
  const escapeCloses = files.length === 0 && !isLoading;
  useEffect(() => {
    if (!isOpen || !escapeCloses) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      handleCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // handleClose only resets local state + calls onClose; a stale closure is harmless.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, escapeCloses]);

  if (!isOpen) return null;

  return (
    <Portal id="modal-portal">
      <div className={styles.overlay}>
        <div
          ref={dialogRef}
          className={styles.dialog}
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-modal-title"
          onClick={(e) => e.stopPropagation()}
          data-tour={TOUR_ANCHORS.uploadDrawer}
        >
          <div className={styles.header}>
            <div>
              <p id="upload-modal-title" className={styles.title}>
                {t("documentLibrary.uploadDrawerTitle")}
              </p>
              {destinationPath && (
                <p className={styles.destination}>
                  <span className={styles.destinationIcon} aria-hidden>
                    <Icon category="outlined" type="folder" />
                  </span>
                  {t("documentLibrary.uploadDestination")}
                  <code className={styles.path}>{destinationPath}</code>
                </p>
              )}
            </div>
            <IconButton
              variant="icon"
              size="2xs"
              icon={{ category: "outlined", type: "close" }}
              aria-label={t("common.close")}
              onClick={handleCancel}
            />
          </div>
          <div className={styles.body}>
            <UploadWarningBanner />
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label}>{t("documentLibrary.ingestionMode")}</label>
                {/* No error slot held open under a field that has no error
                    to report: neither of these can fail. */}
                <Select<"upload" | "process">
                  options={uploadModeOptions.map((option) => ({
                    ...option,
                    disabled: option.value === "process" && !processingAvailable,
                    tooltip:
                      option.value === "process" && !processingAvailable
                        ? t("rework.documentStorage.noProcessing")
                        : undefined,
                  }))}
                  value={effectiveMode}
                  onChange={setUploadMode}
                  size="small"
                  compact
                />
              </div>

              {
                <div className={styles.field}>
                  <label className={styles.label}>{t("documentLibrary.processingProfile")}</label>
                  <Select<Profile>
                    options={profileOptions}
                    disabled={effectiveMode === "upload"}
                    value={profile}
                    onChange={setProfile}
                    size="small"
                    compact
                  />
                </div>
              }
            </div>

            <div
              {...getRootProps()}
              className={styles.dropzone}
              data-active={isDragActive}
              data-filled={files.length > 0}
            >
              <input {...getInputProps()} />
              {files.length === 0 ? (
                <div className={styles.dropzoneEmpty}>
                  <span className={styles.dropzoneIcon} aria-hidden>
                    <Icon category="outlined" type="upload" />
                  </span>
                  <span className={styles.dropzoneHint}>{t("documentLibrary.dropFiles")}</span>
                  <span className={styles.dropzoneCaption}>{t("documentLibrary.maxSize")}</span>
                </div>
              ) : (
                <ul className={styles.fileList}>
                  {files.map((f, i) => (
                    <li key={`${f.name}-${i}`} className={styles.fileRow}>
                      <Tooltip content={displayPath(f)} asChild>
                        <span tabIndex={0} className={styles.fileName}>
                          {displayPath(f)}
                        </span>
                      </Tooltip>
                      <span className={styles.fileSize}>{formatBytes(f.size)}</span>
                      <IconButton
                        variant="icon"
                        size="2xs"
                        icon={{ category: "outlined", type: "close" }}
                        aria-label={`Remove ${f.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemove(i);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {nestedDirCount > 0 && (
              <p className={styles.formatsCaption}>
                {t("documentLibrary.nestedFoldersHint", { count: nestedDirCount })}
              </p>
            )}

            <p className={styles.formatsCaption}>{t("documentLibrary.supportedFormats")}</p>

            {displayedConflicts.length > 0 && (
              <div className={styles.conflicts} role="group" aria-labelledby="upload-conflicts-title">
                <strong id="upload-conflicts-title" className={styles.conflictsTitle}>
                  {t("documentLibrary.conflictsTitle", { count: displayedConflicts.length })}
                </strong>
                <p className={styles.conflictsMessage}>
                  {t("rework.documentStorage.replaceAddsVersion", {
                    names: displayedConflicts.map((conflict) => conflict.label).join(", "),
                  })}
                </p>
                <div className={styles.conflictsBulk}>
                  <Button color="on-surface" variant="outlined" size="small" onClick={() => decideAll("overwrite")}>
                    {t("documentLibrary.conflictReplaceAll")}
                  </Button>
                  <Button color="on-surface" variant="outlined" size="small" onClick={() => decideAll("skip")}>
                    {t("documentLibrary.conflictSkipAll")}
                  </Button>
                </div>
                <ul className={styles.conflictList}>
                  {displayedConflicts.map((conflict) => {
                    const decision = decisions.get(conflict.key);
                    return (
                      <li key={conflict.key} className={styles.conflictRow}>
                        <Tooltip content={conflict.label} asChild>
                          <span tabIndex={0} className={styles.fileName}>
                            {conflict.label}
                          </span>
                        </Tooltip>
                        {/* One pick per file, so the two options are one
                            control rather than two buttons that happen to be
                            mutually exclusive. Nothing is selected until the
                            user answers — the import waits on that. */}
                        <ButtonGroup
                          size="2xs"
                          color="on-surface"
                          variant="radio"
                          aria-label={t("documentLibrary.conflictDecisionFor", { name: conflict.label })}
                          // The block behind it is already surface-container.
                          surface="surface-container-high"
                          selectedIndex={decision === "overwrite" ? 0 : decision === "skip" ? 1 : -1}
                          onSelectedIndexChange={(index) => decideOne(conflict.key, index === 0 ? "overwrite" : "skip")}
                          items={[
                            { label: t("documentLibrary.conflictReplace") },
                            { label: t("documentLibrary.conflictSkip") },
                          ]}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {effectiveMode === "upload" && (
              <div className={styles.quotaWarning} role="status">
                {t("rework.documentStorage.storedHint")}
              </div>
            )}

            {quotaDenial && (
              <div className={styles.quotaWarning} role="alert">
                <strong className={styles.quotaTitle}>{t("documentLibrary.storageQuotaExceededTitle")}</strong>
                <p className={styles.quotaMessage}>{t("documentLibrary.storageQuotaExceededMessage")}</p>
                <div className={styles.quotaRow}>
                  <span>
                    {t("documentLibrary.currentUsage")} <strong>{formatBytes(quotaDenial.current ?? 0)}</strong>
                  </span>
                  <span>
                    {t("documentLibrary.limit")} <strong>{formatBytes(quotaDenial.limit ?? 0)}</strong>
                  </span>
                </div>
                <div className={styles.quotaRow}>
                  <span>
                    {t("documentLibrary.newFilesSize")} <strong>{formatBytes(newFilesSize)}</strong>
                  </span>
                  <span className={styles.quotaExcess}>
                    {t("documentLibrary.excessSize")}{" "}
                    {formatBytes((quotaDenial.current ?? 0) + newFilesSize - (quotaDenial.limit ?? 0))}
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className={styles.actions}>
            <Button color="on-surface" variant="outlined" size="small" onClick={handleCancel}>
              {t("documentLibrary.cancel")}
            </Button>
            <Button
              color="primary"
              variant="filled"
              size="small"
              onClick={handleSave}
              disabled={!files.length || isLoading || !!quotaDenial || unansweredCount > 0}
            >
              {/* What the button does, and to how many files — "Save" said
                  neither, and nothing is being saved here. */}
              {files.length ? t("documentLibrary.importCount", { count: files.length }) : t("documentLibrary.import")}
            </Button>
          </div>
        </div>
      </div>
    </Portal>
  );
}
