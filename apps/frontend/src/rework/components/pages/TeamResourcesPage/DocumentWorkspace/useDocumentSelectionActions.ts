// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import {
  useLazyEntriesQuery,
  useSetRetrievableMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Document, Folder } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { resolveDocumentSelection, setSelectionRetrievable } from "../../../../features/imports/documentSelection";
import { downloadManagerDocuments } from "../../../../features/imports/managerDocuments";
import { managerActor } from "../../../../features/imports/managerImportRun";

/** Selection UI lifetime only; directory and mutation receipts remain owned by CP. */
export function useDocumentSelectionActions({
  spaceId,
  location,
  canWrite,
  documents,
  folders,
}: {
  spaceId: string;
  location: string;
  canWrite: boolean;
  documents: Document[];
  folders: Folder[];
}) {
  const { t } = useTranslation();
  const { showSuccess, showError, showInfo } = useToast();
  const [read] = useLazyEntriesQuery();
  const [setRetrievable] = useSetRetrievableMutation();
  const [busy, setBusy] = useState<"download" | "search" | null>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const actor = managerActor();
  const current = useRef({ location, actor, canWrite });
  current.current = { location, actor, canWrite };
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [location, actor],
  );

  const run = async (kind: "download" | "search", retrievable = false) => {
    if (pending.current || (kind === "search" && !canWrite)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(kind);
    const checkActive = () => {
      if (
        current.current.location !== location ||
        managerActor() !== actor ||
        (kind === "search" && !current.current.canWrite)
      )
        controller.abort();
      controller.signal.throwIfAborted();
    };
    try {
      const selected = await resolveDocumentSelection(
        spaceId,
        documents,
        folders,
        async (query) => {
          checkActive();
          const request = read(query);
          const abort = () => request.abort?.();
          controller.signal.addEventListener("abort", abort, { once: true });
          try {
            return await request.unwrap();
          } finally {
            controller.signal.removeEventListener("abort", abort);
          }
        },
        checkActive,
      );
      checkActive();
      if (!selected.length) {
        const key = kind === "download" ? "downloadEmpty" : retrievable ? "includeEmpty" : "excludeEmpty";
        showInfo({ summary: t(`rework.resources.toast.${key}`) });
        return;
      }
      if (kind === "download") {
        await downloadManagerDocuments(selected, controller.signal);
        return;
      }
      const result = await setSelectionRetrievable(
        selected,
        retrievable,
        (document, value) => setRetrievable({ id: document.id, setRetrievable: { retrievable: value } }).unwrap(),
        checkActive,
      );
      checkActive();
      const detail = t("rework.resources.bulkActions.searchResult", result);
      if (result.failed || result.unconfirmed)
        showError({ summary: t("rework.resources.bulkActions.partialFailure"), detail });
      else showSuccess({ summary: t("rework.resources.bulkActions.searchSubmitted"), detail });
    } catch (error) {
      if (controller.signal.aborted || managerActor() !== actor || current.current.location !== location) return;
      const code = error instanceof Error ? error.message : "";
      const key =
        code === "selection_too_large"
          ? "selectionLimit"
          : code === "file_too_large"
            ? "downloadLimit"
            : code === "download_busy"
              ? "downloadBusy"
              : "actionFailed";
      showError({ summary: t("validation.error"), detail: t(`rework.resources.bulkActions.${key}`) });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (mounted.current) setBusy(null);
      }
    }
  };
  // Navigation cancels future requests; a submitted command may still complete server-side.
  useEffect(() => {
    setBusy(null);
  }, [location, actor]);
  return { busy, download: () => run("download"), search: (value: boolean) => run("search", value) };
}
