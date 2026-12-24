// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The process assistant, on the right of the process editor: one conversation
// per draft with the organization's assistant. Reopening the editor resumes it;
// the first message opens it, as in the chat page. The assistant edits the draft
// itself; the page reloads it after each turn. Folding keeps the conversation.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import type { SessionAttachment } from "@rework/types/attachments";
import { KeyCloakService } from "../../../../security/KeycloakService";
import {
  useMySpacesQuery,
  useProcessAssistantCreateConversationMutation,
  useProcessAssistantGetQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ManagedChatContent, type EmbeddedChat } from "../ManagedChatPage/ManagedChatPage";
import { resolveAgentSpace } from "../TeamAgentsPage/weaverAgents";
import styles from "./ProcessAssistantPanel.module.css";

/** The conversation shown in the panel, kept in the page address like the chat page. */
const SESSION_PARAM = "session";

export interface ProcessAssistantPanelProps {
  spaceId: string;
  /** The team process; omitted for a project's process, or a team process not created yet. */
  processId?: string;
  /** A team process not created yet: creates it before its first conversation, giving its id. */
  ensureProcess?: () => Promise<string>;
  /** Folded, the panel stays mounted: its conversation survives. */
  open: boolean;
  /** Before the first flow, the assistant fills the workspace. */
  primary?: boolean;
  onClose: () => void;
  /** A turn starts (true) or ends (false). */
  onBusyChange: (busy: boolean) => void;
  /** Runs before a turn is sent (the draft is saved); false keeps the message. */
  beforeTurn?: () => Promise<boolean>;
  /** The panel goes away (the editor closes), a turn may still be running. */
  onLeave?: () => void;
}

export function ProcessAssistantPanel({
  spaceId,
  processId,
  ensureProcess,
  open,
  primary = false,
  onClose,
  onBusyChange,
  beforeTurn,
  onLeave,
}: ProcessAssistantPanelProps) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const sessionId = searchParams.get(SESSION_PARAM);
  const spaces = useMySpacesQuery(undefined);
  const space = resolveAgentSpace(spaces.currentData, spaceId);
  // Read once for the draft the panel opened on: a new process created meanwhile
  // keeps the conversation it just started, without a reload of the panel.
  const [openedOn] = useState(processId);
  const assistant = useProcessAssistantGetQuery({ spaceId, processId: openedOn }, { refetchOnMountOrArgChange: true });
  const teamProcess = !!processId || !!ensureProcess;
  const [createConversation] = useProcessAssistantCreateConversationMutation();
  // On opening, the address shows the draft's stored conversation or none: an
  // address may carry another conversation (an earlier visit, another draft), and
  // the chat reads the history of any conversation it is given. With none, the
  // first message opens one, as in the chat page. Afterwards the chat owns it.
  const [ready, setReady] = useState(false);
  const stored = assistant.currentData?.session_id ?? null;
  const known = !!assistant.currentData && !assistant.isFetching;
  useEffect(() => {
    if (ready || !known) return;
    if (sessionId === stored) {
      setReady(true);
      return;
    }
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        if (stored) next.set(SESSION_PARAM, stored);
        else next.delete(SESSION_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [ready, known, sessionId, stored, setSearchParams]);

  // Opening moves the focus into the panel: its composer when it shows one.
  const panelRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) {
      const panel = panelRef.current;
      (panel?.querySelector<HTMLElement>('[contenteditable="true"], textarea:not(:disabled)') ?? panel)?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  // The boundary with the editor moves like the chat's viewers: same hook, the
  // width persists for every process editor.
  const resize = usePaneResize({
    storageKey: "process-assistant:width",
    initialWidth: 400,
    minWidth: 320,
    maxWidth: 720,
    paneRef: panelRef,
  });

  // Leaving the editor ends any turn display; the draft lock goes with it.
  const leaveRef = useRef(onLeave);
  useEffect(() => {
    leaveRef.current = onLeave;
  });
  useEffect(() => () => leaveRef.current?.(), []);

  const createSession = useCallback(
    async (sid: string) => {
      const target = processId ?? (ensureProcess ? await ensureProcess() : null);
      return createConversation({
        spaceId,
        createProcessConversationRequest: { session_id: sid, process_id: target },
      }).unwrap();
    },
    [createConversation, ensureProcess, processId, spaceId],
  );
  const embedded = useMemo<EmbeddedChat | undefined>(
    () =>
      assistant.currentData
        ? {
            agent: assistant.currentData.agent,
            hidden: !open,
            welcome: primary ? (
              <div className={styles.welcome}>
                <h2 className={styles.question}>{t("rework.processes.assistant.question")}</h2>
                <span className={styles.welcomeText}>{t("rework.processes.assistant.intro")}</span>
              </div>
            ) : (
              <div className={styles.welcome}>
                <span className={styles.welcomeTitle}>{t("rework.processes.assistant.welcomeTitle")}</span>
                <span className={styles.welcomeText}>
                  {t(
                    teamProcess
                      ? "rework.processes.assistant.welcomeTeam"
                      : "rework.processes.assistant.welcomeProject",
                  )}
                </span>
              </div>
            ),
            starterPrompts: primary
              ? [
                  t("rework.processes.assistant.tender"),
                  t("rework.processes.assistant.onboarding"),
                  t("rework.processes.assistant.incident"),
                  t("rework.processes.assistant.review"),
                ]
              : undefined,
            placeholder: t(primary ? "rework.processes.assistant.describe" : "rework.processes.assistant.placeholder"),
            createSession,
            aboveComposer: (attachments: SessionAttachment[]) => <DocumentsRead attachments={attachments} />,
            onBusyChange,
            beforeTurn,
          }
        : undefined,
    [assistant.currentData, createSession, onBusyChange, beforeTurn, teamProcess, primary, open, t],
  );

  const unavailable = assistant.isError || (!spaces.isFetching && spaces.currentData && !space);
  return (
    <>
      {open && !primary && (
        <div
          className={styles.resizeHandle}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("rework.processes.assistant.resize")}
          aria-valuenow={resize.width}
          aria-valuemin={resize.min}
          aria-valuemax={resize.max}
          data-dragging={resize.dragging || undefined}
          {...resize.handleProps}
        />
      )}
      <aside
        ref={panelRef}
        className={styles.panel}
        data-primary={primary || undefined}
        // Inline only while open: folded, the stylesheet's zero width takes over and animates.
        style={open && !primary ? { width: `min(${resize.width}px, 45vw)` } : undefined}
        data-dragging={resize.dragging || undefined}
        hidden={!open}
        tabIndex={-1}
        aria-label={t("rework.processes.assistant.title")}
      >
        <div className={styles.content}>
          <div className={styles.header}>
            <Icon category="outlined" type="auto_awesome" />
            <span className={styles.title}>{t("rework.processes.assistant.title")}</span>
            {!primary && (
              <Tooltip text={t("rework.processes.assistant.close")}>
                <IconButton
                  variant="icon"
                  size="small"
                  color="on-surface-retreat"
                  icon={{ category: "outlined", type: "close" }}
                  aria-label={t("rework.processes.assistant.close")}
                  onClick={onClose}
                />
              </Tooltip>
            )}
          </div>
          {unavailable ? (
            <div className={styles.notice}>
              <ServiceNotice
                icon="error"
                color="error"
                title={t("rework.processes.assistant.unavailable")}
                description={t("rework.processes.assistant.unavailableHelp")}
              />
            </div>
          ) : !embedded || !space || !ready ? (
            <div className={styles.loading}>
              <Spinner />
            </div>
          ) : (
            <ManagedChatContent
              key={`${KeyCloakService.GetSessionIdentity()}:${space.id}:${embedded.agent.agent_instance_id}`}
              space={space}
              agentInstanceId={embedded.agent.agent_instance_id}
              embedded={embedded}
            />
          )}
        </div>
      </aside>
    </>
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
