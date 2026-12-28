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

// Where an import is followed once its dialog has closed.
//
// One element with two widths, not a rail plus a drawer: collapsed it is a
// narrow rail beside the documents card, expanded it is the panel itself. The
// button that opens it stays exactly where it was, and closes it again — so
// there is one thing on screen that grows and shrinks, rather than two that
// appear and disappear.
//
// It adds to the document rows, it does not replace them. A row stays the
// permanent home of its document's status; this is the same state gathered in
// one place, and later where actions on it are offered.

import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { TaskCard } from "@shared/molecules/TaskCard/TaskCard";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch, useSelector } from "react-redux";
import { importPhaseHintFor, importPhaseLabel } from "../../../../features/imports/importPhases";
import { managerProcessingFailure } from "../../../../features/imports/managerDocuments";
import {
  canCancelManagerImport,
  cancelManagerImport,
  dismissManagerImport,
  managerAwaitsFile,
  managerCanRetryWithoutFile,
  managerVersionFailed,
  retryManagerImport,
  type ManagerDispatch,
} from "../../../../features/imports/managerImportRun";
import { useManagerImports } from "../../../../features/imports/useManagerImports";
import { selectImportPanelOpenRequest } from "../../../../features/tasks/taskSlice";
import { TERMINAL_STATES, type TaskViewModel } from "../../../../features/tasks/taskTypes";
import { writeFailure } from "../../../../features/writeFailure";
import styles from "./ImportPanel.module.css";
import { ImportStepper } from "./ImportStepper";

/** Long enough to read that a file made it, short enough that the panel empties
 *  itself instead of becoming a list of things already done. */
const SETTLED_CARD_LINGER_MS = 3000;

/** Follow durable Control Plane receipts for this space, including locally queued files. */
export function ImportPanel({ managerSpaceId }: { managerSpaceId: string }) {
  const { t } = useTranslation();
  const dispatch = useDispatch<ManagerDispatch>();
  const { showError } = useToast();
  const manager = useManagerImports(managerSpaceId);
  const allImports = manager.tasks;
  const runningCount = allImports.filter((vm) => !TERMINAL_STATES.has(vm.state) && !vm.untracked).length;
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());
  const pendingDismissals = useRef(new Set<string>());
  const dismiss = useCallback(
    async (taskId: string) => {
      if (pendingDismissals.current.has(taskId)) return;
      pendingDismissals.current.add(taskId);
      setDismissing(new Set(pendingDismissals.current));
      try {
        await dismissManagerImport(dispatch, taskId);
        setSettled((ids) => new Set(ids).add(taskId));
      } catch {
        showError({ summary: t("rework.documentStorage.retryFailed") });
      } finally {
        pendingDismissals.current.delete(taskId);
        setDismissing(new Set(pendingDismissals.current));
      }
    },
    [dispatch, showError, t],
  );
  const [expanded, setExpanded] = useState(false);

  // An import that has just handed off opens the panel itself. Otherwise the
  // work carries on behind a closed rail, which reads as nothing happening —
  // the complaint the panel exists to answer. The counter starts where it
  // stands, so mounting the page does not reopen it for an import already under
  // way.
  // A file that arrived has nothing left to say, and a panel that keeps every
  // success is a panel nobody reads. It stays long enough to be seen finishing,
  // then is acknowledged through its durable receipt. Document rows keep
  // following the directory, independently of this panel.
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  // What the panel still has to show: everything it follows, minus the
  // successes it has already let go of.
  const imports = useMemo(() => allImports.filter((vm) => !settled.has(vm.taskId)), [allImports, settled]);
  const settling = useRef(new Map<string, number>());
  useEffect(() => {
    const timers = settling.current;
    for (const task of allImports) {
      // `settled` is part of the guard, not just `timers`: the timer removes
      // itself when it fires, and this effect re-runs on every task event, so
      // without it each event would schedule the same card's exit again.
      if (task.state !== "succeeded" || timers.has(task.taskId) || settled.has(task.taskId)) continue;
      timers.set(
        task.taskId,
        window.setTimeout(() => {
          timers.delete(task.taskId);
          void dismiss(task.taskId);
        }, SETTLED_CARD_LINGER_MS),
      );
    }
  }, [allImports, settled, dismiss]);

  // Ids of tasks the store has since dropped: keeping them would grow for the
  // life of the tab. Only rebuilt when it has actually drifted.
  useEffect(() => {
    setSettled((ids) => {
      if (ids.size <= allImports.length) return ids;
      const live = new Set(allImports.map((vm) => vm.taskId));
      return new Set([...ids].filter((id) => live.has(id)));
    });
  }, [allImports]);
  useEffect(
    () => () => {
      for (const timer of settling.current.values()) window.clearTimeout(timer);
      settling.current.clear();
    },
    [],
  );

  const openRequest = useSelector(selectImportPanelOpenRequest);
  const lastHandledRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === lastHandledRequest.current) return;
    lastHandledRequest.current = openRequest;
    setExpanded(true);
  }, [openRequest]);

  const resumeInput = useRef<HTMLInputElement>(null);
  const resending = useRef<string | null>(null);
  const onFilesPicked = (picked: File[]) => {
    const taskId = resending.current;
    resending.current = null;
    if (taskId && picked[0])
      void retryManagerImport(dispatch, taskId, picked[0]).catch(() =>
        showError({ summary: t("rework.documentStorage.wrongFile") }),
      );
  };
  const onResend = useCallback((taskId: string) => {
    resending.current = taskId;
    resumeInput.current?.click();
  }, []);
  const onRetry = useCallback(
    (taskId: string) => {
      void retryManagerImport(dispatch, taskId).catch(() =>
        showError({ summary: t("rework.documentStorage.retryFailed") }),
      );
    },
    [dispatch, t, showError],
  );
  const onCancel = useCallback(
    (taskId: string) => {
      if (!cancelManagerImport(taskId))
        showError({ summary: t("rework.imports.panel.title"), detail: t("rework.imports.cancel.tooLate") });
    },
    [t, showError],
  );
  const onDismiss = useCallback(
    (task: TaskViewModel) => {
      void dismiss(task.taskId);
    },
    [dismiss],
  );

  const toggleLabel = expanded ? t("rework.imports.panel.collapse") : t("rework.imports.panel.expand");

  // Drag the open panel wider or narrower from its left edge, exactly as the
  // chat's viewers do — same hook, same clamping, same per-key persistence, so
  // the width survives closing the panel and reloading the page.
  const panelRef = useRef<HTMLElement>(null);
  const resize = usePaneResize({
    storageKey: "import-panel:width",
    initialWidth: 360,
    minWidth: 280,
    maxWidth: 720,
    paneRef: panelRef,
  });

  // The last card leaving means there is nothing left to follow: fold back into
  // the rail rather than leave an empty panel open. Only on that transition, so
  // a panel opened by hand with nothing in it stays open.
  const cardCount = imports.length;
  const previousCardCount = useRef(cardCount);
  useEffect(() => {
    const hadCards = previousCardCount.current > 0;
    previousCardCount.current = cardCount;
    if (!hadCards || cardCount > 0) return;
    // The card that held focus is already gone, which drops focus to the body:
    // hand it to the toggle that stays, but never take it from elsewhere.
    const focusLost = document.activeElement === document.body;
    const focusInside = panelRef.current?.contains(document.activeElement) ?? false;
    setExpanded(false);
    if (focusLost || focusInside) panelRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus();
  }, [cardCount]);

  return (
    <aside
      ref={panelRef}
      className={styles.panel}
      data-expanded={expanded}
      data-dragging={expanded && resize.dragging ? "true" : undefined}
      // The collapsed rail is the button's own width; only the open panel
      // carries a chosen one.
      style={expanded ? ({ "--import-panel-width": `${resize.width}px` } as React.CSSProperties) : undefined}
      aria-label={t("rework.imports.panel.title")}
      // Collapsed it is a launcher, not a region: nothing inside it is
      // reachable, and announcing an empty landmark would be noise.
      role={expanded ? "region" : undefined}
    >
      {expanded && (
        <div
          className={styles.resizeHandle}
          role="separator"
          aria-orientation="vertical"
          aria-label={t("rework.imports.panel.resize")}
          {...resize.handleProps}
        />
      )}

      {/* The toggle hugs the right edge, which is the edge that does not move
          when the panel widens — so the button stays exactly where it was and
          everything else grows away from it. */}
      <div className={styles.head}>
        {expanded && <span className={styles.title}>{t("rework.imports.panel.title")}</span>}
        {/* No tooltip: the button sits at the panel's own edge, where a hint
            covers what it is about to reveal. The label is on the button. */}
        <IconButton
          variant="icon"
          size="small"
          // Open, the arrow points back the way the panel folds.
          icon={{ category: "outlined", type: expanded ? "keyboard_arrow_right" : "download" }}
          aria-label={toggleLabel}
          aria-expanded={expanded}
          badgeCount={runningCount}
          onClick={() => setExpanded((open) => !open)}
        />
      </div>

      {expanded && (
        <div className={styles.body}>
          {/* The browser cannot reopen a file it no longer holds, so the user
              picks it again; only the entry the button belongs to is sent, to
              where it was headed. */}
          <input
            ref={resumeInput}
            type="file"
            hidden
            onChange={(event) => {
              onFilesPicked([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          {manager.error && (
            <p role="alert" className={styles.empty}>
              {t("rework.documentStorage.unavailable")}
            </p>
          )}
          {imports.length === 0 ? (
            <p className={styles.empty}>{t("rework.imports.panel.empty")}</p>
          ) : (
            <>
              {imports.map((task) => (
                <ImportItem
                  key={task.taskId}
                  task={task}
                  onRetry={onRetry}
                  onCancel={onCancel}
                  onDismiss={onDismiss}
                  dismissing={dismissing.has(task.taskId)}
                  onResend={task.state === "failed" && managerAwaitsFile(task.taskId) ? onResend : undefined}
                />
              ))}
            </>
          )}
        </div>
      )}
    </aside>
  );
}

/** One file of an import.
 *
 *  The card itself is the shared one; what it cannot know is what a failure
 *  means for this file and whether anything can still be done about it. That
 *  is this component's whole job. */
const ImportItem = memo(function ImportItem({
  task,
  onRetry,
  onCancel,
  onDismiss,
  dismissing,
  onResend,
}: {
  task: TaskViewModel;
  onRetry: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onDismiss: (task: TaskViewModel) => void;
  dismissing: boolean;
  /** Set only for a file the record still lists. The browser no longer holds
   *  it, so the offer is to send it again from disk, not to retry. */
  onResend?: (entryId: string) => void;
}) {
  const { t } = useTranslation();
  const failed = task.state === "failed";
  const storageOnly = task.stage === "upload";
  const failure = failed && !storageOnly ? managerProcessingFailure(task.error, t) : null;
  const stillHeld = managerCanRetryWithoutFile(task.taskId);

  // The single line the markers opposite are about: the phase in flight, or —
  // when something interrupted it — why it stopped, or the question holding it.
  const statusText = storageOnly
    ? t(`rework.documentStorage.${task.step}`)
    : task.untracked
      ? t("rework.imports.untracked.summary")
      : (failure ?? importPhaseLabel(task, t));
  // What that line means, for a reader who has not imported before. The same
  // sentence the stepper's markers carry, on whichever phase the line names.
  const statusDetail = managerVersionFailed(task.taskId)
    ? t("rework.resources.versions.failed")
    : storageOnly
      ? task.step === "uncertain"
        ? t("rework.documentStorage.retryFailed")
        : task.state === "failed"
          ? writeFailure(task.error, t)
          : t("rework.documentStorage.storedHint")
      : task.untracked
        ? t("rework.imports.untracked.detail")
        : importPhaseHintFor(task, t);
  // Sending it again cannot change what the folder holds, and the transfer is
  // not what went wrong — only clearing the duplicate name will do.
  const retryable = failed && stillHeld;

  return (
    <div className={styles.item}>
      <TaskCard
        task={task}
        // A failure gets its cause named rather than the sentence the backend
        // wrote for a log.
        statusText={statusText}
        statusDetail={statusDetail}
        // No row of its own: the markers go in the footer, facing the name of
        // the phase they are on, and give the card back the height a bar took.
        progressSlot={null}
        // Only while something is moving — once the file is settled the footer
        // goes back to saying when.
        trailingSlot={TERMINAL_STATES.has(task.state) || task.untracked ? undefined : <ImportStepper task={task} />}
        actions={
          // Sending it again from disk: the only offer left once the browser no
          // longer holds the file. Not for a cause re-sending cannot change.
          onResend ? (
            <Tooltip text={t("rework.imports.resend.action")}>
              <IconButton
                variant="icon"
                size="small"
                icon={{ category: "outlined", type: "upload_file" }}
                aria-label={t("rework.imports.resend.action")}
                onClick={() => onResend(task.taskId)}
              />
            </Tooltip>
          ) : retryable ? (
            <Tooltip text={t("rework.imports.retry.action")}>
              <IconButton
                variant="icon"
                size="small"
                icon={{ category: "outlined", type: "refresh" }}
                aria-label={t("rework.imports.retry.action")}
                onClick={() => onRetry(task.taskId)}
              />
            </Tooltip>
          ) : canCancelManagerImport(task.taskId) ? (
            // Only while its request has not left. A file already on the wire
            // is the server's, and offering to call it back would leave a
            // document behind that the panel said was cancelled.
            <Tooltip text={t("rework.imports.cancel.action")}>
              <IconButton
                variant="icon"
                size="small"
                icon={{ category: "outlined", type: "close" }}
                aria-label={t("rework.imports.cancel.action")}
                onClick={() => onCancel(task.taskId)}
              />
            </Tooltip>
          ) : undefined
        }
        onAcknowledge={() => onDismiss(task)}
        acknowledging={dismissing}
      />

      {/* Only for a file the browser was still carrying: once the server has
          it, re-selecting it would import a second copy. A failure after the
          hand-off is relaunched from the document's own row. */}
      {failed && !stillHeld && task.localOnly && !onResend && (
        <p className={styles.reselect}>{t("rework.imports.retry.unavailable")}</p>
      )}
      {failed && !stillHeld && !task.localOnly && (
        <p className={styles.reselect}>{t("rework.imports.retry.relaunchFromRow")}</p>
      )}
    </div>
  );
});
