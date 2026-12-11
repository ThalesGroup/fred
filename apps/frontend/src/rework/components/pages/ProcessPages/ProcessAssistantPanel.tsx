// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The process assistant, on the right of the process editor: a conversation with
// the organization's assistant, linked to this draft. Reopening the editor resumes
// the latest conversation; "new conversation" starts another one. The assistant
// edits the draft itself; the page reloads it after each turn.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import type { SessionAttachment } from "@rework/types/attachments";
import { KeyCloakService } from "../../../../security/KeycloakService";
import {
  useMySpacesQuery,
  useProcessAssistantCreateConversationMutation,
  useProcessAssistantGetQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ManagedChatContent } from "../ManagedChatPage/ManagedChatPage";
import { resolveAgentSpace } from "../TeamAgentsPage/weaverAgents";
import styles from "./ProcessAssistantPanel.module.css";

/** The conversation shown in the panel, kept in the page address like the chat page. */
const SESSION_PARAM = "session";

export interface ProcessAssistantPanelProps {
  spaceId: string;
  /** The team process; omitted for a project's process. */
  processId?: string;
  onClose: () => void;
  /** A turn starts (true) or ends (false). */
  onBusyChange: (busy: boolean) => void;
}

export function ProcessAssistantPanel({ spaceId, processId, onClose, onBusyChange }: ProcessAssistantPanelProps) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const sessionId = searchParams.get(SESSION_PARAM);
  const spaces = useMySpacesQuery(undefined);
  const space = resolveAgentSpace(spaces.currentData, spaceId);
  const assistant = useProcessAssistantGetQuery({ spaceId, processId }, { refetchOnMountOrArgChange: true });
  const [createConversation, creation] = useProcessAssistantCreateConversationMutation();
  const [failed, setFailed] = useState(false);
  // Once a conversation was shown, its removal from the address asks for a new one.
  const shown = useRef(false);

  const bind = useCallback(
    (sid: string) =>
      setSearchParams(
        (params) => {
          const next = new URLSearchParams(params);
          next.set(SESSION_PARAM, sid);
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  const startNew = useCallback(async () => {
    setFailed(false);
    try {
      const created = await createConversation({
        spaceId,
        createProcessConversationRequest: { process_id: processId ?? null },
      }).unwrap();
      bind(created.session_id);
    } catch {
      setFailed(true);
    }
  }, [bind, createConversation, processId, spaceId]);

  useEffect(() => {
    if (sessionId) {
      shown.current = true;
      return;
    }
    if (!assistant.currentData || creation.isLoading || failed) return;
    if (!shown.current && assistant.currentData.session_id) bind(assistant.currentData.session_id);
    else void startNew();
  }, [sessionId, assistant.currentData, creation.isLoading, failed, bind, startNew]);

  // Leaving the editor ends any turn display; the draft lock goes with it.
  useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const embedded = useMemo(
    () =>
      assistant.currentData
        ? {
            agent: assistant.currentData.agent,
            header: (
              <div className={styles.header}>
                <Icon category="outlined" type="auto_awesome" />
                <span className={styles.title}>{t("rework.processes.assistant.title")}</span>
                <Tooltip text={t("rework.processes.assistant.newConversation")}>
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "add_comment" }}
                    aria-label={t("rework.processes.assistant.newConversation")}
                    disabled={creation.isLoading}
                    onClick={() => void startNew()}
                  />
                </Tooltip>
                <Tooltip text={t("rework.processes.assistant.close")}>
                  <IconButton
                    variant="icon"
                    size="medium"
                    color="on-surface-retreat"
                    icon={{ category: "outlined", type: "close" }}
                    aria-label={t("rework.processes.assistant.close")}
                    onClick={onClose}
                  />
                </Tooltip>
              </div>
            ),
            welcome: (
              <div className={styles.welcome}>
                <span className={styles.welcomeTitle}>{t("rework.processes.assistant.welcomeTitle")}</span>
                <span className={styles.welcomeText}>
                  {t(
                    processId ? "rework.processes.assistant.welcomeTeam" : "rework.processes.assistant.welcomeProject",
                  )}
                </span>
              </div>
            ),
            aboveComposer: (attachments: SessionAttachment[]) => <DocumentsRead attachments={attachments} />,
            onBusyChange,
          }
        : undefined,
    [assistant.currentData, creation.isLoading, onBusyChange, onClose, processId, startNew, t],
  );

  const unavailable = assistant.isError || failed || (!spaces.isFetching && spaces.currentData && !space);
  return (
    <aside className={styles.panel} aria-label={t("rework.processes.assistant.title")}>
      {unavailable ? (
        <div className={styles.notice}>
          <ServiceNotice
            icon="error"
            color="error"
            title={t("rework.processes.assistant.unavailable")}
            description={t("rework.processes.assistant.unavailableHelp")}
            action={
              <IconButton
                variant="icon"
                size="medium"
                color="on-surface-retreat"
                icon={{ category: "outlined", type: "close" }}
                aria-label={t("rework.processes.assistant.close")}
                onClick={onClose}
              />
            }
          />
        </div>
      ) : !embedded || !space || !sessionId ? (
        <div className={styles.loading}>
          <Spinner />
        </div>
      ) : (
        <ManagedChatContent
          key={`${KeyCloakService.GetSessionIdentity()}:${space.id}:${sessionId}`}
          space={space}
          agentInstanceId={embedded.agent.agent_instance_id}
          embedded={embedded}
        />
      )}
    </aside>
  );
}

/** "Documents lus": the files attached to this conversation, which the assistant reads. */
function DocumentsRead({ attachments }: { attachments: SessionAttachment[] }) {
  const { t } = useTranslation();
  if (attachments.length === 0) return null;
  return (
    <div className={styles.documents} role="group" aria-label={t("rework.processes.assistant.documentsRead")}>
      <span className={styles.documentsLabel}>{t("rework.processes.assistant.documentsRead")}</span>
      <ul className={styles.documentList}>
        {attachments.map((attachment) => (
          <li key={attachment.attachmentId} className={styles.document}>
            <Icon category="outlined" type={attachment.status === "error" ? "error" : "description"} />
            <span className={styles.documentName}>{attachment.name}</span>
            {attachment.status !== "ready" && (
              <span className={styles.documentState}>
                {t(
                  attachment.status === "error"
                    ? "rework.processes.assistant.documentUnreadable"
                    : "rework.processes.assistant.documentPending",
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
