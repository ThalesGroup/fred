// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The card of an agent action (arc42 §3.7): a write an agent proposed in this
// conversation, read from Control Plane, which resolved its space, folder and
// source when it was proposed. Accepting asks Control Plane to carry out the
// stored request with the person's own rights; refusing changes nothing. A
// transient failure keeps the card open, and accepting again retries it; any
// other failure is final and answers the card, so the agent reads it. A card that
// can only be closed keeps its outcome.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { stringify } from "yaml";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import {
  useAcceptAgentActionMutation,
  useAgentActionQuery,
  useRefuseAgentActionMutation,
} from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import type {
  AgentActionKind,
  AgentActionLink,
  AgentActionView,
} from "../../../slices/controlPlane/controlPlaneOpenApi";
import type { CapabilityHitlRendererProps } from "../capabilities/types";
import { deletedDeliverables, isPhaseNumber } from "../deletedDeliverables";
import { writeFailure, writeRefusal } from "../writeFailure";
import { AGENT_ACTION_KINDS, closable } from "./agentActionStage";
import { ProcessChangeList } from "@components/pages/ProcessPages/ProcessChangeList";
import { corpusLine, toApplyPlan } from "@components/pages/ProcessPages/processApi";
import { TOUR_ANCHORS } from "../onboarding/tourAnchors";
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
      return writeFailure(action.failure?.code, t, failureOptions(action.kind));
    default:
      return null;
  }
}

/** The summary of a card: a deliverable link names its checkpoint, phase or activity. */
function summaryKey(link: AgentActionLink | null | undefined): string {
  if (link?.checkpoint_name) return "summaryCheckpoint";
  if (link?.activity_number && isPhaseNumber(link.activity_number)) return "summaryPhase";
  return "summary";
}

const failureOptions = (kind: AgentActionKind) => ({ folder: AGENT_ACTION_KINDS[kind].folder, agent: true });

/** Why Control Plane refused the decision itself; none when the proposal, read again, says it. */
function refusalNotice(error: unknown, kind: AgentActionKind | undefined, t: TFunction): string | null {
  const { code } = normalizeApiError(error);
  if (code === "agent_action_in_progress") return null;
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
          // Done, or failed for good: the run resumes and the agent reads the outcome.
          if (closable(decided)) return true;
          setNotice(statusNotice(decided, t));
          return false;
        }
        await refuse({ id: actionId }).unwrap();
        return true;
      } catch (error) {
        const { code, status } = normalizeApiError(error);
        // Carried out already, closed or expired, or gone with its conversation: nothing is
        // left to decide. The card, read again, says how it ended, and the resumed call reads
        // the same outcome from Control Plane.
        if (
          code === "agent_action_done" ||
          code === "agent_action_closed" ||
          code === "agent_action_expired" ||
          (choiceId !== "proceed" && status === 404)
        )
          return true;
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
  const application = preview.process?.application;
  const labels = new Map<string, string>();
  for (const edit of preview.process?.operations ?? []) {
    if (edit.op !== "add" || !edit.value || typeof edit.value !== "object") continue;
    const { key, name } = edit.value as { key?: unknown; name?: unknown };
    if (typeof key === "string" && typeof name === "string") labels.set(key, name);
  }
  const plan = application && toApplyPlan(application.plan, application.corpus, labels, t);
  const space = preview.space.kind === "personal" ? t("rework.resources.copyDialog.personalSpace") : preview.space.name;
  const place = (path: string) => (path ? path.split("/").join(" / ") : t("rework.resources.copyDialog.root"));
  const status = notice ?? (onDecide && action.status === "proposed" ? null : statusNotice(action, t));
  const kind = AGENT_ACTION_KINDS[action.kind];
  // A deliverable link names the phase or activity producing it, by number and name.
  const summary = summaryKey(preview.link);
  const work = preview.link && `${preview.link.activity_number ?? ""} ${preview.link.activity_name ?? ""}`.trim();
  return (
    <div className={styles.review}>
      <span className={`${styles.icon} ${kind.destructive ? styles.destructive : ""}`} aria-hidden>
        <Icon category="outlined" type={kind.icon} />
      </span>
      <div className={styles.content}>
        <span id={summaryId} className={styles.question}>
          {t(`rework.agentActions.${action.kind}.${summary}`, {
            name: preview.name,
            newName: preview.new_name,
            folder: place(preview.folder.path),
            destination: preview.destination && place(preview.destination.path),
            space,
            [summary === "summaryPhase" ? "phase" : "activity"]: work,
            checkpoint: preview.link?.checkpoint_name,
            deliverable: preview.link?.deliverable_name,
          })}
        </span>
        <span className={styles.summary}>{t("rework.agentActions.proposedBy", { agent: action.agent_name })}</span>
        {preview.process && (
          <div
            className={styles.process}
            data-tour={onDecide && !closable(action) ? TOUR_ANCHORS.processReview : undefined}
          >
            {plan && (
              <>
                <ProcessChangeList title={t("rework.processes.apply.toConfirm")} changes={plan.to_confirm} />
                <ProcessChangeList title={t("rework.processes.apply.direct")} changes={plan.direct} />
                <span className={styles.summary}>{corpusLine(plan.corpus, t)}</span>
                <details>
                  <summary>{t("rework.agentActions.process.change.details")}</summary>
                  <pre>{stringify(preview.process.operations)}</pre>
                </details>
              </>
            )}
            {preview.process.actions.map(({ name, request }) => (
              <div key={request.target}>
                <strong>{t(`rework.processes.actions.${request.action}`)}</strong> · {name}
                {request.decision && (
                  <>
                    <div>
                      {t("rework.processes.checkpoint.decidedOn")} · {request.decision.decided_on}
                    </div>
                    {request.decision.conditions && (
                      <div>
                        {t("rework.processes.checkpoint.conditions")} · {request.decision.conditions}
                      </div>
                    )}
                    {request.action === "decide_no_go" && <div>{t("rework.processes.project.noGoConfirm")}</div>}
                    <div>{t("rework.agentActions.process.change.decision")}</div>
                  </>
                )}
                {request.comment && (
                  <div>
                    {t("rework.processes.project.comment")} · {request.comment}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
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
        {preview.link?.replaces && (
          <span className={styles.summary}>
            {t("rework.agentActions.process.link_deliverable.replaces", { name: preview.link.replaces })}
          </span>
        )}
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
