// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The card of an agent action (arc42 §3.7): a write an agent proposed in this
// conversation, read from Control Plane, which resolved its space, folder and
// source when it was proposed. Accepting asks Control Plane to carry out the
// stored request with the person's own rights; refusing changes nothing. A
// failure keeps the card open, and accepting again retries it. A card that can
// only be closed keeps its outcome.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import Icon from "@shared/atoms/Icon/Icon";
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
import { deletedDeliverables } from "../deletedDeliverables";
import { writeFailure, writeRefusal } from "../writeFailure";
import { AGENT_ACTION_KINDS, closable } from "./agentActionStage";
import styles from "./AgentActionCard.module.css";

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
      return t("rework.agentActions.status.refused");
    case "abandoned":
      return t("rework.agentActions.status.abandoned");
    case "failed":
      return action.failure?.denial
        ? denialNotice(action.failure.denial, t)
        : writeFailure(action.failure?.code, t, failureOptions(action.kind));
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
    case "checkpoint_decided":
      return t("rework.processes.project.checkpointDecided", { checkpoint: denial.checkpoint });
    case "process_finished":
      return t("rework.processes.project.processFinished");
    default:
      return writeFailure("process_refused", t);
  }
}

const failureOptions = (kind: AgentActionKind) => ({ folder: AGENT_ACTION_KINDS[kind].folder, agent: true });

/** Why Control Plane refused the decision itself; none when the proposal, read again, says it. */
function refusalNotice(error: unknown, kind: AgentActionKind | undefined, t: TFunction): string | null {
  const { code } = normalizeApiError(error);
  if (code && ["agent_action_expired", "agent_action_closed", "agent_action_in_progress"].includes(code)) return null;
  if (code === "agent_action_attempts") return t("rework.agentActions.status.tooManyAttempts");
  if (code === "conversation_deleted") return t("rework.agentActions.status.conversationDeleted");
  return writeRefusal(error, t, kind && failureOptions(kind));
}

interface AgentActionCardProps {
  actionId: string;
  /** The id of the line that names what the proposal changes, for the choices it describes. */
  summaryId?: string;
  /** Registers what the person's choice does; absent for a past prompt. */
  onDecide?: CapabilityHitlRendererProps["onDecide"];
}

export function AgentActionCard({ actionId, summaryId, onDecide }: AgentActionCardProps) {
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
      // Closing a card accepting can no longer act on only answers the prompt: a failure
      // or an expiry stays as it is, never turned into a refusal.
      if (choiceId !== "proceed" && action && closable(action)) return true;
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
        // Carried out already, by another acceptance, or gone with its conversation: nothing
        // is left to decide, and the card, read again, says it is done.
        if (code === "agent_action_done" || (choiceId !== "proceed" && status === 404)) return true;
        setNotice(refusalNotice(error, action?.kind, t));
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
  const space = preview.space.kind === "personal" ? t("rework.resources.copyDialog.personalSpace") : preview.space.name;
  const place = (path: string) => (path ? path.split("/").join(" / ") : t("rework.resources.copyDialog.root"));
  const status = notice ?? (onDecide && action.status === "proposed" ? null : statusNotice(action, t));
  const kind = AGENT_ACTION_KINDS[action.kind];
  return (
    <div className={styles.review}>
      <span className={`${styles.icon} ${kind.destructive ? styles.destructive : ""}`} aria-hidden>
        <Icon category="outlined" type={kind.icon} />
      </span>
      <div className={styles.content}>
        <span id={summaryId} className={styles.question}>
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
        {deletedDeliverables(preview.name, preview.deliverables, t).map((notice) => (
          <span key={notice} className={styles.summary}>
            {notice}
          </span>
        ))}
        {status && (
          <span className={styles.summary} role={notice ? "alert" : undefined}>
            {status}
          </span>
        )}
      </div>
    </div>
  );
}
