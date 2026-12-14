// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useDispatch, useStore } from "react-redux";
import { useTranslation } from "react-i18next";
import { fetchAuthedBlob } from "../../../../utils/downloadUtils";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import {
  useListAttachmentsQuery,
  useDeleteAttachmentMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Attachment } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { managerActor, type ManagerDispatch } from "../../../features/imports/managerImportRun";
import type { AttachmentSource, ChatAttachment, SessionAttachment } from "@rework/types/attachments";
import {
  unfinished,
  forgetAttachmentUpload,
  refreshAttachmentUploads,
  retryAttachmentUpload,
  uploadAttachments,
  type UploadScope,
} from "./attachmentUploads";

import { selectCapabilityBaseUrl, type CapabilityRoutingState } from "../../../../common/capabilityRoutingSlice";
import { chatAttachmentHandlersForCapabilities } from "../../../features/capabilities/chatAttachmentRegistry";
import type { ChatAttachmentContext, ChatAttachmentForget } from "../../../features/capabilities/types";

const NO_CAPABILITIES: readonly string[] = [];

export function attachmentStatus(document: Attachment): ChatAttachment["status"] {
  if (document.ready) return "ready";
  if (document.processing?.status === "pending" || document.processing?.status === "running") return "ingesting";
  return "error";
}
function documentError(document: Attachment) {
  return document.processing?.error_code ?? (attachmentStatus(document) === "error" ? "not_ready" : undefined);
}
interface UseChatAttachmentsParams {
  enabled?: boolean;
  showDraft?: boolean;
  canUpload?: boolean;
  spaceId: string;
  sessionId: string | null;
  scope: UploadScope;
  onRemove: () => void;
  capabilityIds?: readonly string[];
}
export function useChatAttachments({
  spaceId,
  sessionId,
  enabled = true,
  showDraft = true,
  canUpload = true,
  scope,
  onRemove,
  capabilityIds = NO_CAPABILITIES,
}: UseChatAttachmentsParams) {
  const dispatch = useDispatch<ManagerDispatch>();
  const store = useStore<{ capabilityRouting: CapabilityRoutingState }>();
  const capabilities = useRef(capabilityIds);
  capabilities.current = capabilityIds;
  const capabilityCopies = useRef(new Map<string, ChatAttachmentForget[]>());
  const notifyCapabilities = useCallback(
    async (file: File, sid: string, documentId: string, activeCapabilities: readonly string[]) => {
      const key = `${spaceId}/${sid}/${documentId}`;
      if (capabilityCopies.current.has(key)) return;
      capabilityCopies.current.set(key, []);
      const copies = await Promise.all(
        chatAttachmentHandlersForCapabilities(activeCapabilities).map(async ({ capabilityId, handle }) => {
          const baseUrl = selectCapabilityBaseUrl(store.getState(), capabilityId);
          if (!baseUrl) return;
          try {
            return await handle(file, {
              capabilityId,
              baseUrl,
              teamId: spaceId,
              sessionId: sid,
              dispatch: dispatch as ChatAttachmentContext["dispatch"],
            });
          } catch (error) {
            console.warn("[chat attachments] capability copy failed", capabilityId, error);
          }
        }),
      );
      const kept = copies.filter((copy): copy is ChatAttachmentForget => typeof copy === "function");
      if (capabilityCopies.current.has(key)) {
        if (kept.length) capabilityCopies.current.set(key, kept);
        else capabilityCopies.current.delete(key);
      } else await Promise.allSettled(kept.map((forget) => forget()));
    },
    [dispatch, spaceId, store],
  );
  const { t } = useTranslation();
  const { notifyApiError } = useApiErrorToast();
  const { showError } = useToast();
  const actor = managerActor();
  const [acceptedDeletions, setAcceptedDeletions] = useState<{ scope: UploadScope; ids: ReadonlySet<string> }>({
    scope,
    ids: new Set(),
  });
  const visibleScope = useRef<UploadScope | null>(scope);
  visibleScope.current = scope;
  useEffect(() => {
    visibleScope.current = scope;
    return () => {
      visibleScope.current = null;
    };
  }, [scope]);
  const subscribe = useCallback(
    (listener: () => void) => {
      scope.listeners.add(listener);
      return () => {
        scope.listeners.delete(listener);
      };
    },
    [scope],
  );
  const snapshot = useCallback(() => scope.entries, [scope]);
  const uploads = useSyncExternalStore(subscribe, snapshot);
  const {
    currentData: listedDocuments,
    isFetching,
    refetch,
    error: queryError,
  } = useListAttachmentsQuery(
    { spaceId, sessionId: sessionId ?? "" },
    { skip: !enabled || !spaceId || !sessionId, refetchOnMountOrArgChange: true },
  );
  // A just-retired conversation may disappear during navigation.
  const notCreatedYet = (queryError as { status?: unknown } | undefined)?.status === 404;
  const listError = notCreatedYet ? undefined : queryError;
  const documents = useMemo(
    () =>
      (notCreatedYet ? [] : listedDocuments)?.filter(
        (d) => acceptedDeletions.scope !== scope || !acceptedDeletions.ids.has(d.document_id),
      ),
    [acceptedDeletions, listedDocuments, notCreatedYet, scope],
  );
  // Replay capability copies from accepted originals after an uncertain upload or reload.
  // The capability's hash deduplication makes this harmless when the first copy succeeded.
  const recovering = useRef(new Set<string>());
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !sessionId || !documents || !capabilities.current.includes("word_template")) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      for (const document of documents) {
        if (stopped || managerActor() !== actor) return;
        if (!/^image\/(png|jpeg|gif)$/.test(document.mime) || document.size > 10 * 1024 * 1024) continue;
        const key = `${spaceId}/${sessionId}/${document.document_id}`;
        if (capabilityCopies.current.has(key) || recovering.current.has(key)) continue;
        recovering.current.add(key);
        try {
          const blob = await fetchAuthedBlob(
            `/control-plane/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(document.document_id)}/content`,
          );
          if (!stopped && managerActor() === actor)
            await notifyCapabilities(
              new File([blob], document.name, { type: document.mime }),
              sessionId,
              document.document_id,
              capabilities.current,
            );
        } catch (error) {
          console.warn("[chat attachments] capability copy recovery failed", error);
        } finally {
          recovering.current.delete(key);
        }
      }
      if (
        !stopped &&
        documents.some(
          (document) =>
            /^image\/(png|jpeg|gif)$/.test(document.mime) &&
            document.size <= 10 * 1024 * 1024 &&
            !capabilityCopies.current.has(`${spaceId}/${sessionId}/${document.document_id}`),
        )
      )
        timer = setTimeout(() => setRecoveryAttempt((attempt) => attempt + 1), 30_000);
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [actor, documents, enabled, notifyCapabilities, recoveryAttempt, sessionId, spaceId]);

  const [deleteDocument] = useDeleteAttachmentMutation();
  const needsFollowup = showDraft && uploads.some(unfinished);
  useEffect(() => {
    if (!enabled || !needsFollowup) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refreshAttachmentUploads(dispatch, scope);
      if (!stopped) timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [dispatch, enabled, scope, needsFollowup]);

  const attachments: ChatAttachment[] = (showDraft ? uploads : []).map((entry) => ({
    id: entry.key,
    name: entry.name,
    size: entry.size,
    mime: entry.mime,
    status: entry.receipt?.ready
      ? "ready"
      : unfinished(entry)
        ? entry.phase === "stored"
          ? "ingesting"
          : "uploading"
        : "error",
    documentUid: entry.receipt?.document_id ?? undefined,
    error: entry.error ?? entry.receipt?.processing?.error_code ?? undefined,
    canRetry: entry.phase === "failed" || entry.phase === "uncertain",
    canRemove: entry.phase !== "uploading",
  }));
  const persistedAttachments = useMemo(
    (): SessionAttachment[] =>
      (documents ?? []).map((d) => ({
        sessionId: sessionId ?? undefined,
        attachmentId: d.document_id,
        exchangeId: d.exchange_id ?? undefined,
        name: d.name,
        mime: d.mime,
        sizeBytes: d.size,
        documentUid: d.document_id,
        summaryMd: "",
        createdAt: d.created_at,
        status: attachmentStatus(d),
        error: documentError(d),
      })),
    [documents, sessionId],
  );
  const deletePersistedAttachment = useCallback(
    async (documentId: string) => {
      if (!enabled || !sessionId || managerActor() !== actor) return false;
      try {
        await deleteDocument({ spaceId, sessionId, documentId }).unwrap();
        if (managerActor() !== actor) return false;
        if (visibleScope.current === scope)
          setAcceptedDeletions((previous) => ({
            scope,
            ids: new Set([...(previous.scope === scope ? previous.ids : []), documentId]),
          }));
        const copyKey = `${spaceId}/${sessionId}/${documentId}`;
        const copies = capabilityCopies.current.get(copyKey) ?? [];
        capabilityCopies.current.delete(copyKey);
        await Promise.allSettled(copies.map((forget) => forget()));
        // Only the accepted lifecycle receipt authorizes removal; physical purge is separate.
        for (const entry of scope.entries)
          if (entry.receipt?.document_id === documentId) forgetAttachmentUpload(scope, entry.key);
        return true;
      } catch (error) {
        if (managerActor() === actor && visibleScope.current === scope)
          showError({
            summary: t("chatbot.errors.attachmentDeleteFailedSummary"),
            detail: t(`chatbot.attachments.errors.${(error as { data?: { code?: string } }).data?.code}`, {
              defaultValue: t("chatbot.errors.attachmentDeleteFailedDetail"),
            }),
          });
        return false;
      }
    },
    [actor, deleteDocument, enabled, scope, sessionId, showError, spaceId, t],
  );
  const addFiles = useCallback(
    async (files: File[], _source: AttachmentSource) => {
      if (!enabled || !canUpload || !spaceId || managerActor() !== actor) return;
      try {
        await uploadAttachments(dispatch, scope, files);
      } catch (error) {
        if (managerActor() === actor && visibleScope.current === scope)
          notifyApiError(error, {
            summary: t("chatbot.errors.attachmentUploadFailedDetail"),
            fallbackDetail: t("chatbot.errors.attachmentUploadFailedDetail"),
          });
      }
    },
    [actor, canUpload, dispatch, enabled, notifyApiError, scope, spaceId, t],
  );
  const retryUpload = useCallback(
    async (id: string, file: File) => {
      if (!enabled || !canUpload || managerActor() !== actor) return;
      try {
        await retryAttachmentUpload(dispatch, scope, id, file);
      } catch (error) {
        if (managerActor() === actor && visibleScope.current === scope)
          notifyApiError(error, {
            summary: t("chatbot.errors.attachmentUploadFailedDetail"),
            fallbackDetail: t("chatbot.errors.attachmentUploadFailedDetail"),
          });
      }
    },
    [actor, canUpload, dispatch, enabled, notifyApiError, scope, t],
  );
  const removeAttachment = useCallback(
    (id: string) => {
      forgetAttachmentUpload(scope, id);
      onRemove();
    },
    [scope, onRemove],
  );
  return {
    attachments,
    persistedAttachments,
    isHydratingAttachments: isFetching,
    listError,
    refreshAttachments: refetch,
    hasUploadingAttachments: enabled && attachments.some((a) => a.status !== "ready"),
    addFiles,
    retryUpload,
    removeAttachment,
    deletePersistedAttachment,
  };
}
