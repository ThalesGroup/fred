// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The approval card of `create_folder` and `save_to_folder`: an agent asks to
// create a folder or save a copy in the conversation's space. The card names
// the action, the document, the folder and the space, read with the person's
// own rights. On acceptance it does it with their token through the Documents
// routes, the copy keyed by the tool call, before the run resumes; the tool
// then only reads the outcome. Refusing changes nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { copyRefusal } from "@shared/organisms/CopyToFolderDialog/CopyToFolderDialog";
import { resolveAgentSpace } from "../../../components/pages/TeamAgentsPage/weaverAgents";
import {
  useCopyDocumentMutation,
  useCreateFolderMutation,
  useEntriesQuery,
  useMySpacesQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { CapabilityHitlRendererProps } from "../types";
import { useOpenSessionId } from "../useOpenSessionId";
import { agentActionKey, documentActionFrom } from "./documentAction";
import styles from "./DocumentActionReview.module.css";

export function DocumentActionReview({ call, metadata, onDecide }: CapabilityHitlRendererProps) {
  const { t } = useTranslation();
  const { teamId } = useParams<{ teamId: string }>();
  const space = resolveAgentSpace(useMySpacesQuery().currentData, teamId);
  const sessionId = useOpenSessionId();
  const action = useMemo(() => documentActionFrom(call.tool_name, call.args_preview), [call]);
  const declared = (key: string) => (typeof metadata?.[key] === "string" ? (metadata[key] as string) : null);
  const name =
    action?.kind === "create" ? action.name : (action?.name ?? declared("source_name") ?? action?.sourceName ?? null);
  const folderId = action?.kind === "save" ? action.folderId : (action?.parentId ?? undefined);
  const listing = useEntriesQuery(
    { id: space?.id ?? "", parentId: folderId, search: name ?? undefined, limit: 200 },
    { skip: !space || !action, refetchOnMountOrArgChange: true },
  );
  const directory = listing.currentData;
  const [copy] = useCopyDocumentMutation();
  const [createFolder] = useCreateFolderMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const deciding = useRef(false);

  const folder =
    directory?.ancestors.map((entry) => entry.name).join(" / ") ||
    (folderId ? declared("folder_name") : null) ||
    t("rework.resources.copyDialog.root");
  const spaceName = space?.kind === "personal" ? t("rework.resources.copyDialog.personalSpace") : (space?.name ?? "");
  const taken = (kind: "folder" | "document") =>
    !!name && !!directory?.items.some((entry) => entry.kind === kind && entry.data.name === name);
  const exists = action?.kind === "create" && taken("folder");
  const fallback =
    action?.kind === "save"
      ? t(`capability.document_organization.approval.source.${action.sourceKind}`)
      : t("capability.document_organization.approval.source.document");

  const decide = useCallback(
    async (choiceId: string, preflight?: boolean) => {
      if (choiceId !== "proceed" || preflight) return true;
      if (deciding.current) return false;
      setFailure(null);
      if (!space || !action || !sessionId || !call.tool_call_id || listing.isError) {
        setFailure(t("capability.document_organization.approval.unavailable"));
        return false;
      }
      deciding.current = true;
      try {
        if (action.kind === "create") {
          if (exists) return true;
          try {
            await createFolder({
              createFolder: { space_id: space.id, parent_id: action.parentId, name: action.name },
            }).unwrap();
          } catch (error) {
            // Created meanwhile: the agent receives the folder that is there.
            if (normalizeApiError(error).status !== 409) throw error;
          }
          return true;
        }
        await copy({
          id: action.folderId,
          "Idempotency-Key": agentActionKey(sessionId, call.tool_call_id),
          documentCopy: {
            ...action.source,
            session_id: sessionId,
            name: action.name,
            profile: directory?.processing_enabled ? "fast" : null,
            tool_call_id: call.tool_call_id,
          },
        }).unwrap();
        return true;
      } catch (error) {
        const { code, status } = normalizeApiError(error);
        setFailure(
          code === "outside_conversation_space"
            ? t("capability.document_organization.approval.unavailable")
            : status === 403
              ? t("capability.document_organization.approval.readOnly")
              : action.kind === "save"
                ? copyRefusal(error, t)
                : t("capability.document_organization.approval.failed"),
        );
        return false;
      } finally {
        deciding.current = false;
      }
    },
    [space, action, sessionId, call.tool_call_id, listing.isError, exists, directory, copy, createFolder, t],
  );

  useEffect(() => {
    if (!onDecide) return;
    onDecide(decide);
    return () => onDecide(undefined);
  }, [onDecide, decide]);

  const question = !action
    ? t("capability.document_organization.approval.unavailable")
    : action.kind === "create"
      ? t(`capability.document_organization.approval.${exists ? "exists" : "create"}`, {
          name: action.name,
          folder,
          space: spaceName,
        })
      : t("capability.document_organization.approval.save", { name: name ?? fallback, folder, space: spaceName });

  return (
    <div className={styles.review}>
      <span className={styles.icon} aria-hidden>
        <Icon category="outlined" type={action?.kind === "create" ? "create_new_folder" : "drive_file_move"} />
      </span>
      <div className={styles.content}>
        {listing.isFetching && !directory ? (
          <Spinner size={16} />
        ) : (
          <>
            <span className={styles.question}>
              {listing.isError ? t("capability.document_organization.approval.unavailable") : question}
            </span>
            {action?.kind === "save" && taken("document") && (
              <span className={styles.summary}>{t("capability.document_organization.approval.numbered")}</span>
            )}
            {action?.kind === "save" && directory?.processing_enabled && (
              <span className={styles.summary}>{t("capability.document_organization.approval.processed")}</span>
            )}
          </>
        )}
        {failure && (
          <span className={styles.summary} role="alert">
            {failure}
          </span>
        )}
      </div>
    </div>
  );
}
