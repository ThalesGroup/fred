// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The card of an agent action (arc42 §3.7): a write an agent proposed in this
// conversation, read from Control Plane, which resolved its space, folder and
// source when it was proposed. Accepting asks Control Plane to carry out the
// stored request with the person's own rights; refusing changes nothing. A
// failure keeps the card open, and accepting again retries it.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import Icon from "@shared/atoms/Icon/Icon";
import type { IconType } from "@shared/utils/Type";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import {
  useAcceptAgentActionMutation,
  useAgentActionQuery,
  useRefuseAgentActionMutation,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  AgentActionDenial,
  AgentActionKind,
  AgentActionView,
} from "../../../slices/controlPlane/controlPlaneOpenApi";
import type { CapabilityHitlRendererProps } from "../capabilities/types";
import { isDestructive } from "./agentActionStage";
import styles from "./AgentActionCard.module.css";

const ICON: Record<AgentActionKind, IconType> = {
  "folder.create": "create_new_folder",
  "document.copy": "drive_file_move",
  "document.version": "history",
  "document.rename": "edit",
  "folder.rename": "drive_file_rename_outline",
  "document.move": "drive_file_move",
  "folder.move": "drive_file_move",
  "document.delete": "delete",
  "folder.delete": "delete",
  "process.link_deliverable": "account_tree",
};

/** What the card says about a proposal no longer waiting for the person. */
function statusNotice(action: AgentActionView, t: TFunction): string | null {
  switch (action.status) {
    case "done":
      return t("rework.agentActions.status.done");
    case "executing":
      return t("rework.agentActions.status.inProgress");
    case "expired":
      return t("rework.agentActions.status.expired");
    case "refused":
    case "abandoned":
      return t("rework.agentActions.status.closed");
    case "failed":
      return action.failure?.denial ? denialNotice(action.failure.denial, t) : failureNotice(action.failure?.code, t);
    default:
      return null;
  }
}

/** Why the project's process refused a link, in the Process page's words. */
function denialNotice(denial: AgentActionDenial, t: TFunction): string {
  switch (denial.reason) {
    case "role_required":
      return t("rework.processes.project.decidedBy", { role: denial.role });
    case "decider_required":
      return t("rework.processes.project.deciderOnly", { role: denial.role });
    case "phase_decided":
      return t("rework.processes.project.phaseDecided", { phase: denial.phase });
    case "process_finished":
      return t("rework.processes.project.processFinished");
    default:
      return failureNotice("process_refused", t);
  }
}

function failureNotice(code: string | undefined, t: TFunction): string {
  return t(`rework.agentActions.failed.${code ?? "other"}`, {
    defaultValue: t("rework.agentActions.failed.other"),
  });
}

/** Why Control Plane refused the decision itself. */
function refusalNotice(error: unknown, t: TFunction): string {
  const { code, status } = normalizeApiError(error);
  if (code === "agent_action_expired") return t("rework.agentActions.status.expired");
  if (code === "agent_action_closed") return t("rework.agentActions.status.closed");
  if (code === "agent_action_in_progress") return t("rework.agentActions.status.inProgress");
  if (code === "agent_action_attempts") return t("rework.agentActions.status.tooManyAttempts");
  if (code === "conversation_deleted") return t("rework.agentActions.status.conversationDeleted");
  if (status === 429) return failureNotice("transfer_capacity", t);
  return failureNotice(undefined, t);
}

interface AgentActionCardProps {
  actionId: string;
  /** Registers what the person's choice does; absent for a past prompt. */
  onDecide?: CapabilityHitlRendererProps["onDecide"];
}

export function AgentActionCard({ actionId, onDecide }: AgentActionCardProps) {
  const { t } = useTranslation();
  const proposal = useAgentActionQuery({ id: actionId }, { refetchOnMountOrArgChange: true });
  const action = proposal.currentData;
  const [accept] = useAcceptAgentActionMutation();
  const [refuse] = useRefuseAgentActionMutation();
  const [notice, setNotice] = useState<string | null>(null);

  const decide = useCallback(
    async (choiceId: string, preflight?: boolean) => {
      // Refusing never needs the proposal; accepting needs one to show.
      if (preflight) return choiceId !== "proceed" || !!action;
      setNotice(null);
      try {
        if (choiceId === "proceed") {
          const decided = await accept({ id: actionId }).unwrap();
          if (decided.status === "done") return true;
          setNotice(statusNotice(decided, t));
          return false;
        }
        await refuse({ id: actionId }).unwrap();
        return true;
      } catch (error) {
        const { code, status } = normalizeApiError(error);
        // Carried out already, or gone with its conversation: nothing is left to refuse.
        if (choiceId !== "proceed" && (code === "agent_action_done" || status === 404)) return true;
        setNotice(refusalNotice(error, t));
        return false;
      }
    },
    [action, accept, refuse, actionId, t],
  );

  useEffect(() => {
    if (!onDecide) return;
    onDecide(decide);
    return () => onDecide(undefined);
  }, [onDecide, decide]);

  if (!action) {
    return (
      <div className={styles.review}>
        {proposal.isError ? (
          <span className={styles.question}>{t("rework.agentActions.unavailable")}</span>
        ) : (
          <Spinner size={16} />
        )}
      </div>
    );
  }
  const { preview } = action;
  const space = preview.space.kind === "personal" ? t("rework.agentActions.personalSpace") : preview.space.name;
  const place = (path: string) => (path ? path.split("/").join(" / ") : t("rework.agentActions.root"));
  const status = notice ?? (onDecide && action.status === "proposed" ? null : statusNotice(action, t));
  return (
    <div className={styles.review}>
      <span className={`${styles.icon} ${isDestructive(action.kind) ? styles.destructive : ""}`} aria-hidden>
        <Icon category="outlined" type={ICON[action.kind]} />
      </span>
      <div className={styles.content}>
        <span className={styles.question}>
          {t(`rework.agentActions.${action.kind}.summary`, {
            name: preview.name,
            newName: preview.new_name,
            folder: place(preview.folder.path),
            destination: preview.destination && place(preview.destination.path),
            space,
            activity: preview.link && `${preview.link.activity_number} ${preview.link.activity_name}`,
            deliverable: preview.link?.deliverable_name,
          })}
        </span>
        <span className={styles.summary}>{t("rework.agentActions.proposedBy", { agent: action.agent_name })}</span>
        {preview.source && (
          <span className={styles.summary}>
            {t(`rework.agentActions.source.${preview.source.kind}`, { name: preview.source.name })}
          </span>
        )}
        {!!preview.subfolders && (
          <span className={styles.summary}>{t("rework.agentActions.subfolders", { count: preview.subfolders })}</span>
        )}
        {preview.numbered_name && (
          <span className={styles.summary}>{t("rework.agentActions.numbered", { name: preview.numbered_name })}</span>
        )}
        {preview.processed && <span className={styles.summary}>{t("rework.agentActions.processed")}</span>}
        {status && (
          <span className={styles.summary} role={notice ? "alert" : undefined}>
            {status}
          </span>
        )}
      </div>
    </div>
  );
}
