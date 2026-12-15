// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project's process (F2): a band of phase cards, left to right with
// parallel phases stacked, checkpoint diamonds standing where the phases they
// decide on converge, ending on a "Fin" card; under it, the selected phase's activities. Statuses and possible actions come
// from the server's derived view; this component only draws them and emits
// the action a person clicks.

import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import ProgressBar from "@shared/atoms/ProgressBar/ProgressBar";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import TextArea from "@shared/atoms/TextArea/TextArea";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { CheckpointDialog, checkpointState, type CheckpointDialogProps } from "./CheckpointDialog";
import { ProcessAgentCard, ProcessItem, ProcessItemGroup } from "./ProcessItem";
import { ProcessRoleLine, ProcessRoleTag, UnassignedRoleNotice, type ProcessRoleEditing } from "./ProcessRoleAssign";
import { validatingRoles } from "./processApi";
import {
  flowColumns,
  resolveAgent,
  type ProcessActivity,
  type ProcessCheckpoint,
  type ProcessDefinition,
  type ProcessPhase,
  type ProcessStep,
  activityNumbers,
} from "./processYaml";
import type {
  ActionDenial,
  ProcessActionInput,
  ProcessActivityAction,
  ProcessActivityStatus,
  ProcessCheckpointAction,
  ProcessDeniedAction,
  ProcessMember,
  ProcessPhaseAction,
  ProcessPhaseStatus,
  ProcessStatus,
  ProcessViewState,
  ResolvedProcessAgent,
} from "./processTypes";
import styles from "./ProjectProcessView.module.css";

export interface ProjectProcessViewProps {
  definition: ProcessDefinition;
  state: ProcessViewState;
  /** Agents the refs point at, by ref (server-resolved for the project). */
  agents: Record<string, ResolvedProcessAgent>;
  /** Member ids per role key. */
  roleAssignments: Record<string, string[]>;
  /** Display name of a member id. */
  personName?: (id: string) => string;
  /** Space the members' profile pictures are read through; initials without it. */
  spaceId?: string;
  /** In-place role assignment, for a person who can write. */
  roleEditing?: ProcessRoleEditing;
  readOnly?: boolean;
  /** An action is in flight: buttons wait. */
  busy?: boolean;
  /** `onDone` runs once the server accepted the action. */
  onAction: (action: ProcessActionInput, onDone?: () => void) => void;
  /** Opens the editor on the project's draft. */
  onAdjust?: () => void;
  /** Opens the chat of the activity's agent, as the Agents page does. */
  onLaunchAgent?: (activityKey: string, agent: ResolvedProcessAgent) => void;
  /** Links a document to a deliverable or an expected document; `inputsOf` names the
   *  activity whose inputs folder the picker opens on, for an expected document. */
  onLinkDeliverable?: (deliverableKey: string, inputsOf?: string) => void;
  onUnlinkDeliverable?: (deliverableKey: string) => void;
  /** Opens a project document for reading, from an activity's inputs. */
  onOpenDocument?: (documentId: string, fileName?: string) => void;
  /** Opens a phase or activity page of the project wiki. */
  onOpenWikiPage?: (pageId: string) => void;
  /** Creates an activity's wiki page, then opens it. */
  onCreateActivityPage?: (activityKey: string) => void;
  /** Project members who can take part in a checkpoint decision. */
  members?: ProcessMember[];
  /** A project document picker, for a checkpoint decision's minutes. */
  renderDocumentPicker?: CheckpointDialogProps["renderDocumentPicker"];
}

const END = "__end__";
const PHASE_TONES: Record<ProcessPhaseStatus, StatusBadgeTone> = {
  locked: "neutral",
  ready: "tertiary",
  in_progress: "info",
  validated: "success",
  skipped: "neutral",
};
const ACTIVITY_TONES: Record<ProcessActivityStatus, StatusBadgeTone> = {
  todo: "neutral",
  in_progress: "info",
  awaiting_validation: "warning",
  done: "success",
  skipped: "neutral",
};
const PROCESS_TONES: Record<ProcessStatus, StatusBadgeTone> = {
  running: "info",
  to_validate: "warning",
  done: "success",
  no_go: "error",
};
type ButtonLook = "primary" | "secondary" | "validate" | "other";

/**
 * The buttons of an activity, secondary first. To do: Ignorer, Commencer. In progress:
 * Annuler, Valider (the reviewer's validation when theirs, else finishing). Otherwise
 * Valider stands out and the rest stays discreet. `offered` holds the person's actions
 * and those the state allows but their role does not, shown disabled.
 */
function activityButtons(
  status: ProcessActivityStatus,
  actions: ProcessActivityAction[],
  offered: ProcessActivityAction[],
): { action: ProcessActivityAction; look: ButtonLook }[] {
  const has = (action: ProcessActivityAction) => offered.includes(action);
  const pick = (...items: [ProcessActivityAction, ButtonLook][]) =>
    items.filter(([action]) => has(action)).map(([action, look]) => ({ action, look }));
  if (status === "todo") return pick(["skip_activity", "secondary"], ["start_activity", "primary"]);
  if (status === "in_progress")
    return pick(
      ["cancel_activity", "secondary"],
      [
        actions.includes("validate_activity") || !actions.includes("finish_activity")
          ? "validate_activity"
          : "finish_activity",
        "validate",
      ],
    );
  return offered.map((action) => ({ action, look: action === "validate_activity" ? "validate" : "other" }));
}
const NEEDS_COMMENT: ProcessPhaseAction[] = ["reopen_phase"];
const DECIDED: ProcessPhaseStatus[] = ["validated", "skipped"];

export function ProjectProcessView({
  definition,
  state,
  agents,
  roleAssignments,
  personName = (id) => id,
  spaceId,
  roleEditing,
  readOnly = false,
  busy = false,
  onAction,
  onAdjust,
  onLaunchAgent,
  onLinkDeliverable,
  onUnlinkDeliverable,
  onOpenDocument,
  onOpenWikiPage,
  onCreateActivityPage,
  members = [],
  renderDocumentPicker,
}: ProjectProcessViewProps) {
  const { t } = useTranslation();
  const columns = flowColumns(definition);
  const [selected, setSelected] = useState<string>(state.current_phase ?? definition.phases[0]?.key ?? END);
  // A decision comment belongs to the phase and the status it was typed for:
  // once that phase is decided or reopened, the box starts empty again.
  const commentKey = `${selected}:${state.phases[selected]?.status ?? ""}`;
  const [typed, setTyped] = useState({ key: commentKey, text: "" });
  const comment = typed.key === commentKey ? typed.text : "";
  const setComment = (text: string) => setTyped({ key: commentKey, text });
  // A phase action waiting for its comment (validate, skip, reopen).
  const [deciding, setDeciding] = useState<ProcessPhaseAction | null>(null);
  // The checkpoint whose dialog is open.
  const [checkpointOf, setCheckpointOf] = useState<string | null>(null);
  // The activity being skipped, and the reason typed for it.
  const [skipping, setSkipping] = useState<{ key: string; reason: string } | null>(null);
  const strip = useRef<HTMLDivElement | null>(null);

  // Centered on the current phase when it opens, without moving the page.
  useEffect(() => {
    const container = strip.current;
    const current = container?.querySelector<HTMLElement>("[data-current='true']");
    if (!container || !current) return;
    container.scrollLeft = current.offsetLeft - (container.clientWidth - current.offsetWidth) / 2;
  }, []);
  const select = (key: string) => {
    if (key !== selected) setSelected(key);
  };

  const number = new Map(definition.phases.map((phase, index) => [phase.key, index + 1]));
  const activityNumber = activityNumbers(definition);
  const roleName = (key?: string) => definition.roles.find((role) => role.key === key)?.name ?? key;
  const roleNames = (keys: string[]) =>
    keys.length ? keys.map((key) => roleName(key)).join(", ") : t("rework.processes.editor.everyone");
  const validating = validatingRoles(definition);
  const editing = readOnly ? undefined : roleEditing;
  const [editingRoles, setEditingRoles] = useState(false);
  const holders = (key: string) => roleAssignments[key] ?? [];
  // A validation waits while its role has no member: it says so, with a way to assign.
  const unassigned = (key: string | null | undefined) =>
    key && holders(key).length === 0 ? (
      <UnassignedRoleNotice role={{ key, name: roleName(key) ?? key }} editing={editing} />
    ) : null;
  const deliverables = new Map(
    definition.phases
      .flatMap((phase) => phase.activities.flatMap((activity) => activity.deliverables))
      .map((item) => [item.key, item]),
  );
  // An input's name and the file name of its document, when linked.
  const resolveInput = (reference: string): { name: string; fileName?: string } => {
    const [kind, key] = reference.split(":", 2);
    if (kind === "document") return { name: t("rework.processes.project.projectDocument") };
    const name =
      kind === "deliverable"
        ? (deliverables.get(key)?.name ?? key)
        : (definition.expected.find((item) => item.key === key)?.name ?? key);
    return { name, fileName: state.deliverables[key]?.document_name ?? undefined };
  };
  // A skipped activity or phase owes nothing: its deliverables no longer hold a checkpoint.
  const excused = (deliverableKey: string) =>
    definition.phases.some((phase) =>
      phase.activities.some(
        (activity) =>
          activity.deliverables.some((deliverable) => deliverable.key === deliverableKey) &&
          (state.activities[activity.key]?.status === "skipped" || state.phases[phase.key]?.status === "skipped"),
      ),
    );
  const act = (action: ProcessActionInput, onDone?: () => void) => {
    if (busy) return;
    if (onDone) onAction(action, onDone);
    else onAction(action);
  };
  // Why the server says this person cannot take an action now.
  const phaseName = (key?: string | null) => definition.phases.find((phase) => phase.key === key)?.name ?? key;
  const checkpointName = (key?: string | null) =>
    definition.checkpoints.find((checkpoint) => checkpoint.key === key)?.name ?? key;
  const denialText = (denial: ActionDenial) => {
    switch (denial.reason) {
      case "role_required":
        return t("rework.processes.project.decidedBy", { role: roleNames(denial.roles) });
      case "decider_required":
        return t("rework.processes.project.deciderOnly", { role: roleNames(denial.roles) });
      case "phase_decided":
        return t("rework.processes.project.phaseDecided", { phase: phaseName(denial.phase) });
      case "checkpoint_decided":
        return t("rework.processes.project.checkpointDecided", { checkpoint: checkpointName(denial.checkpoint) });
      case "process_finished":
        return t("rework.processes.project.processFinished");
    }
  };
  const deniedReason = <T extends string>(denied: ProcessDeniedAction[] | undefined, action: T) => {
    const denial = denied?.find((item) => item.action === action)?.denial;
    return denial ? denialText(denial) : undefined;
  };
  // Link or Unlink a deliverable: disabled, with the reason, while its link is frozen.
  const linkButton = (deliverableKey: string, linked: boolean, onClick: () => void) => {
    const denial = state.deliverables[deliverableKey]?.link_denied;
    return (
      <Button
        size="small"
        color="primary"
        variant="text"
        disabled={busy || !!denial}
        disabledReason={denial ? denialText(denial) : undefined}
        onClick={onClick}
      >
        {t(linked ? "rework.processes.project.unlinkDocument" : "rework.processes.project.linkDocument")}
      </Button>
    );
  };

  const phaseLabel = (phase: ProcessPhase) => {
    const view = state.phases[phase.key];
    // A phase waits for its validation whoever looks at it: a denied one counts too.
    const toValidate = [...(view?.actions ?? []), ...(view?.denied ?? []).map((item) => item.action)].includes(
      "validate_phase",
    );
    return toValidate && !DECIDED.includes(view?.status ?? "locked")
      ? { label: t("rework.processes.project.toValidate"), tone: "warning" as const }
      : {
          label: t(`rework.processes.phaseStatus.${view?.status ?? "locked"}`),
          tone: PHASE_TONES[view?.status ?? "locked"],
        };
  };

  const renderPhaseCard = (phase: ProcessPhase) => {
    const view = state.phases[phase.key];
    const badge = phaseLabel(phase);
    return (
      <button
        key={phase.key}
        type="button"
        className={`${styles.phaseCard} ${selected === phase.key ? styles.selected : ""}`}
        aria-pressed={selected === phase.key}
        data-current={state.current_phase === phase.key}
        onClick={() => select(phase.key)}
      >
        <span className={styles.cardHead}>
          <span className={styles.kicker}>{t("rework.processes.editor.phase", { number: number.get(phase.key) })}</span>
          {(view?.status ?? "locked") === "locked" ? (
            // A locked phase is the common case: a small lock, its word in the tooltip.
            <Tooltip text={badge.label} asChild>
              <span className={styles.lock} role="img" aria-label={badge.label}>
                <Icon category="outlined" type="lock" />
              </span>
            </Tooltip>
          ) : (
            <StatusBadge label={badge.label} tone={badge.tone} />
          )}
        </span>
        <span className={styles.cardName}>{phase.name}</span>
        <ProgressBar
          theme={view?.status === "validated" ? "success" : "primary"}
          current={view?.done ?? 0}
          max={Math.max(view?.total ?? 1, 1)}
          aria-label={t("rework.processes.project.progress", { done: view?.done ?? 0, total: view?.total ?? 0 })}
        />
      </button>
    );
  };

  const renderActivity = (activity: ProcessActivity) => {
    const view = state.activities[activity.key] ?? { status: "todo" as const, actions: [], denied: [], inputs: [] };
    const offered = [...view.actions, ...(view.denied ?? []).map((item) => item.action)];
    const resolved = activity.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    // An agent is launched only for an activity someone can still work on.
    const canWork = !readOnly && (view.status === "todo" || view.status === "in_progress") && view.actions.length > 0;
    const validated = view.status === "done" && !!view.validated_by;
    const wikiPage = view.wiki_page_id;
    return (
      <article key={activity.key} className={styles.activity} aria-label={activity.name}>
        <div className={styles.activityTitle}>
          <span className={styles.cardHead}>
            <span className={styles.kicker}>
              {t("rework.processes.editor.activityNumber", { number: activityNumber.get(activity.key) })}
            </span>
            {/* Before work starts, the badge says whether the activity is owed at all. */}
            <StatusBadge
              label={
                view.status === "todo"
                  ? t(`rework.processes.project.${activity.required ? "required" : "optional"}`)
                  : t(`rework.processes.activityStatus.${view.status}`)
              }
              tone={view.status === "todo" ? (activity.required ? "tertiary" : "neutral") : ACTIVITY_TONES[view.status]}
            />
          </span>
          <span className={styles.activityName}>{activity.name}</span>
          {activity.description && <span className={styles.description}>{activity.description}</span>}
          {wikiPage && onOpenWikiPage ? (
            <button type="button" className={styles.textAction} onClick={() => onOpenWikiPage(wikiPage)}>
              {t("rework.processes.project.wikiPage")}
            </button>
          ) : (
            !wikiPage &&
            onCreateActivityPage &&
            !readOnly && (
              <button
                type="button"
                className={styles.textAction}
                disabled={busy}
                onClick={() => onCreateActivityPage(activity.key)}
              >
                {t("rework.processes.project.createWikiPage")}
              </button>
            )
          )}
        </div>
        {activity.inputs.length > 0 && (
          // Only declared inputs show: they narrow and require what the activity works
          // from. Without them the agent receives every validated upstream deliverable.
          <ProcessItemGroup label={t("rework.processes.project.inputs")}>
            {view.inputs.map((input) => {
              const { name, fileName } = resolveInput(input.reference);
              const [kind, key] = input.reference.split(":", 2);
              const documentId = input.document_id ?? null;
              const linkable = kind !== "document";
              return (
                <ProcessItem key={input.reference} icon="description" name={name} pending={!input.available}>
                  {!documentId && <span className={styles.meta}>{t("rework.processes.project.inputMissing")}</span>}
                  {documentId && !input.available && (
                    <span className={styles.meta}>{t("rework.processes.project.inputNotValidated")}</span>
                  )}
                  {documentId && fileName && (
                    <span className={styles.meta}>{t("rework.processes.project.linked", { name: fileName })}</span>
                  )}
                  {documentId && onOpenDocument && (
                    <button
                      type="button"
                      className={styles.textAction}
                      onClick={() => onOpenDocument(documentId, fileName)}
                    >
                      {t("rework.processes.project.openDocument")}
                    </button>
                  )}
                  {/* A deliverable input shares its producer's link; a `document:` input is fixed. */}
                  {linkable &&
                    documentId &&
                    onUnlinkDeliverable &&
                    !readOnly &&
                    linkButton(key, true, () => onUnlinkDeliverable(key))}
                  {linkable &&
                    !documentId &&
                    onLinkDeliverable &&
                    !readOnly &&
                    linkButton(key, false, () =>
                      onLinkDeliverable(key, kind === "expected" ? activity.key : undefined),
                    )}
                </ProcessItem>
              );
            })}
          </ProcessItemGroup>
        )}
        {(resolved.length > 0 || activity.deliverables.length > 0) && (
          <div className={styles.resources}>
            <ProcessItemGroup label={t("rework.processes.editor.agents", { count: resolved.length })}>
              {resolved.map((agent) => (
                <ProcessAgentCard
                  key={agent.ref}
                  agent={agent}
                  onChat={onLaunchAgent && canWork ? () => onLaunchAgent(activity.key, agent) : undefined}
                />
              ))}
            </ProcessItemGroup>
            <ProcessItemGroup
              label={t("rework.processes.project.deliverables", { count: activity.deliverables.length })}
            >
              {activity.deliverables.map((deliverable) => {
                const link = state.deliverables[deliverable.key];
                const linked = !!link?.document_id;
                return (
                  <ProcessItem
                    key={deliverable.key}
                    icon="description"
                    name={deliverable.name}
                    secondary={deliverable.description}
                    pending={!linked}
                  >
                    {linked && (
                      <span className={styles.meta}>
                        {t("rework.processes.project.linked", { name: link.document_name ?? "" })}
                      </span>
                    )}
                    {linked &&
                      onUnlinkDeliverable &&
                      !readOnly &&
                      linkButton(deliverable.key, true, () => onUnlinkDeliverable(deliverable.key))}
                    {!linked &&
                      onLinkDeliverable &&
                      !readOnly &&
                      linkButton(deliverable.key, false, () => onLinkDeliverable(deliverable.key))}
                  </ProcessItem>
                );
              })}
            </ProcessItemGroup>
          </div>
        )}
        {(activity.review_by || validated || (!readOnly && offered.length > 0)) && (
          <div className={styles.activityFoot}>
            {activity.review_by && (
              <span className={styles.review}>
                <span className={styles.kicker}>{t("rework.processes.project.reviewBy")}</span>
                <span className={styles.reviewRole}>
                  <span className={`${styles.text} ${styles.reviewRoleName}`}>{roleName(activity.review_by)}</span>
                  {holders(activity.review_by).map((id) => (
                    <Tooltip key={id} text={personName(id)} asChild>
                      <span className={styles.reviewAvatar} role="img" aria-label={personName(id)}>
                        <UserAvatar
                          name={personName(id)}
                          size="x-small"
                          subject={spaceId ? { spaceId, userId: id } : undefined}
                        />
                      </span>
                    </Tooltip>
                  ))}
                </span>
                {!validated && unassigned(activity.review_by)}
              </span>
            )}
            {(validated || (!readOnly && offered.length > 0)) && (
              <span className={styles.actions}>
                {/* Shown only while validated: a reopened activity drops it. */}
                {validated && (
                  <span className={`${styles.meta} ${styles.validatedBy}`}>
                    {t("rework.processes.project.validatedBy", { name: view.validated_by })}
                  </span>
                )}
                {activityButtons(view.status, view.actions, offered).map(({ action, look }) => (
                  <Button
                    key={action}
                    size="small"
                    color={look === "validate" ? "success" : "primary"}
                    variant={look === "secondary" ? "outlined" : look === "other" ? "text" : "filled"}
                    icon={look === "validate" ? { category: "outlined", type: "check" } : undefined}
                    disabled={busy || !view.actions.includes(action)}
                    disabledReason={deniedReason(view.denied, action)}
                    onClick={() =>
                      action === "skip_activity"
                        ? setSkipping({ key: activity.key, reason: "" })
                        : act({ action, target: activity.key })
                    }
                  >
                    {t(
                      look === "validate"
                        ? "rework.processes.actions.validate_activity"
                        : `rework.processes.actions.${action}`,
                    )}
                  </Button>
                ))}
              </span>
            )}
          </div>
        )}
      </article>
    );
  };

  // Deliverables a checkpoint is presented, still to link (a skipped activity owes none).
  const unlinked = (keys: string[]) =>
    keys
      .filter((key) => !state.deliverables[key]?.document_id && !excused(key))
      .map((key) => deliverables.get(key)?.name ?? key);
  // What a phase produces for a checkpoint after it: linked before the phase closes.
  const presentedBy = (phase: ProcessPhase) => {
    const produced = new Set(phase.activities.flatMap((activity) => activity.deliverables.map((item) => item.key)));
    return definition.checkpoints.flatMap((checkpoint) => checkpoint.requires.filter((key) => produced.has(key)));
  };

  /** Why the person cannot take a phase action now, when the server does not offer it. */
  const whyNot = (phase: ProcessPhase, action: ProcessPhaseAction) => {
    const view = state.phases[phase.key];
    if (view?.actions.includes(action)) return undefined;
    const reason = deniedReason(view?.denied, action);
    if (reason) return reason;
    if ((view?.done ?? 0) < (view?.total ?? 0)) return t("rework.processes.project.activitiesFirst");
    const missing = unlinked(presentedBy(phase));
    if (action === "validate_phase" && missing.length > 0)
      return t("rework.processes.project.deliverablesFirst", { names: missing.join(", ") });
    return undefined;
  };

  /** Why the person cannot take a checkpoint action now, when the server does not offer it. */
  const whyNotAtCheckpoint = (checkpoint: ProcessCheckpoint, action: ProcessCheckpointAction) => {
    const view = state.checkpoints[checkpoint.key];
    if (view?.actions.includes(action)) return undefined;
    const reason = deniedReason(view?.denied, action);
    if (reason) return reason;
    if (view?.status === "locked")
      return t("rework.processes.checkpoint.phasesFirst", {
        phases: checkpoint.needs.map((key) => phaseName(key)).join(", "),
      });
    const missing = unlinked(checkpoint.requires);
    if (action !== "decide_no_go" && action !== "reopen_checkpoint" && missing.length > 0)
      return t("rework.processes.project.deliverablesFirst", { names: missing.join(", ") });
    return t("rework.processes.project.decidedBy", { role: roleNames(checkpoint.by) });
  };

  // A checkpoint diamond, a step of its own; its colour carries the decision.
  const renderCheckpointNode = (checkpoint: ProcessCheckpoint) => {
    const current = checkpointState(state.checkpoints[checkpoint.key]?.status);
    const label = `${checkpoint.name} · ${t(`rework.processes.checkpoint.state.${current}`)}`;
    return (
      <button
        type="button"
        className={styles.checkpointNode}
        data-state={current}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => setCheckpointOf(checkpoint.key)}
      >
        <span className={styles.diamond} aria-hidden="true">
          {current !== "upcoming" && (
            <Icon category="outlined" type={current === "no_go" ? "close" : current === "go" ? "check" : "warning"} />
          )}
        </span>
      </button>
    );
  };

  // A step in its column. A diamond sharing its column with phase cards reaches the
  // column's edges, so its links meet the next columns.
  const renderStep = (step: ProcessStep, column: ProcessStep[]) =>
    step.kind === "phase" ? (
      <span key={step.key} className={styles.slot}>
        {renderPhaseCard(step.phase)}
      </span>
    ) : (
      <span key={step.key} className={styles.slot}>
        {column.some((other) => other.kind === "phase") && (
          <span className={`${styles.connector} ${styles.fill}`} aria-hidden="true" />
        )}
        {renderCheckpointNode(step.checkpoint)}
        {column.some((other) => other.kind === "phase") && (
          <span className={`${styles.connector} ${styles.fill}`} aria-hidden="true" />
        )}
      </span>
    );
  // The links on either side of a column of diamonds are short.
  const diamonds = (column?: ProcessStep[]) => !!column?.length && column.every((step) => step.kind === "checkpoint");
  const connector = (before?: ProcessStep[], after?: ProcessStep[]) => (
    <span
      className={
        diamonds(before) || diamonds(after) ? `${styles.connector} ${styles.connectorShort}` : styles.connector
      }
      aria-hidden="true"
    />
  );

  // A phase's own actions under its title: validating, skipping or reopening it, and
  // opening the checkpoints that decide on it.
  const renderPhaseActions = (phase: ProcessPhase) => {
    const view = state.phases[phase.key];
    if (readOnly || !view) return null;
    const offered = [...view.actions, ...(view.denied ?? []).map((item) => item.action)];
    const open = view.status === "ready" || view.status === "in_progress";
    const secondary = offered.filter((action) => action === "skip_phase" || action === "reopen_phase");
    const after = definition.checkpoints.filter((checkpoint) => checkpoint.needs.includes(phase.key));
    if (after.length === 0 && secondary.length === 0 && !open) return null;
    return (
      <span className={styles.phaseActions}>
        {secondary.map((action) => (
          <Button
            key={action}
            size="small"
            color="primary"
            variant="outlined"
            disabled={busy || !view.actions.includes(action)}
            disabledReason={whyNot(phase, action)}
            onClick={() => setDeciding(action)}
          >
            {t(`rework.processes.actions.${action}`)}
          </Button>
        ))}
        {after.map((checkpoint) => (
          <Button
            key={checkpoint.key}
            size="small"
            color="primary"
            variant={state.checkpoints[checkpoint.key]?.status === "ready" ? "filled" : "outlined"}
            icon={{ category: "outlined", type: "gavel" }}
            onClick={() => setCheckpointOf(checkpoint.key)}
          >
            {checkpoint.name}
          </Button>
        ))}
        {open && (
          <Button
            size="small"
            color="success"
            variant="filled"
            icon={{ category: "outlined", type: "check" }}
            disabled={busy || !view.actions.includes("validate_phase")}
            disabledReason={whyNot(phase, "validate_phase")}
            onClick={() => setDeciding("validate_phase")}
          >
            {t("rework.processes.actions.validate_phase")}
          </Button>
        )}
      </span>
    );
  };

  const selectedPhase = definition.phases.find((phase) => phase.key === selected);
  const phaseWikiPage = selectedPhase ? state.phases[selectedPhase.key]?.wiki_page_id : null;
  const finals = definition.completion?.deliverables.length
    ? definition.completion.deliverables
    : [...deliverables.keys()];

  const decidingPhase = selectedPhase && deciding && state.phases[selectedPhase.key]?.actions.includes(deciding);
  const openCheckpoint = definition.checkpoints.find((checkpoint) => checkpoint.key === checkpointOf);

  return (
    <div className={styles.view}>
      {decidingPhase && deciding && (
        <Dialog
          open
          title={t(`rework.processes.actions.${deciding}`)}
          confirmLabel={t(`rework.processes.actions.${deciding}`)}
          confirmColor={deciding === "validate_phase" ? "success" : "primary"}
          confirmDisabled={NEEDS_COMMENT.includes(deciding) && !comment.trim()}
          busy={busy}
          maxWidth={480}
          onCancel={() => setDeciding(null)}
          onConfirm={() => {
            act({ action: deciding, target: selectedPhase.key, comment: comment.trim() || undefined });
            setDeciding(null);
          }}
        >
          <div className={styles.decisionForm}>
            <TextArea
              label={t("rework.processes.project.comment")}
              value={comment}
              rows={3}
              onChange={(event) => setComment(event.target.value)}
              required={NEEDS_COMMENT.includes(deciding)}
            />
          </div>
        </Dialog>
      )}
      {openCheckpoint && (
        <CheckpointDialog
          // A new decision form for each checkpoint and each status.
          key={`${openCheckpoint.key}:${state.checkpoints[openCheckpoint.key]?.status ?? ""}`}
          checkpoint={openCheckpoint}
          state={state}
          phaseName={(key) => phaseName(key) ?? key}
          roleName={(key) => roleName(key) ?? key}
          deliverableName={(key) => deliverables.get(key)?.name ?? key}
          excused={excused}
          holders={holders}
          personName={personName}
          members={members}
          whyNot={(action) => whyNotAtCheckpoint(openCheckpoint, action)}
          readOnly={readOnly}
          busy={busy}
          renderDocumentPicker={renderDocumentPicker}
          onOpenDocument={onOpenDocument}
          onDecide={act}
          onClose={() => setCheckpointOf(null)}
        />
      )}
      {skipping && (
        <Dialog
          open
          title={t("rework.processes.project.skipTitle", {
            name: definition.phases.flatMap((phase) => phase.activities).find((item) => item.key === skipping.key)
              ?.name,
          })}
          confirmLabel={t("rework.processes.actions.skip_activity")}
          confirmDisabled={!skipping.reason.trim()}
          busy={busy}
          maxWidth={480}
          onCancel={() => setSkipping(null)}
          onConfirm={() => {
            act({ action: "skip_activity", target: skipping.key, comment: skipping.reason.trim() });
            setSkipping(null);
          }}
        >
          <div className={styles.decisionForm}>
            <span className={styles.text}>{t("rework.processes.project.skipConfirm")}</span>
            <TextArea
              label={t("rework.processes.project.skipReason")}
              value={skipping.reason}
              rows={3}
              onChange={(event) => setSkipping({ ...skipping, reason: event.target.value })}
              required
            />
          </div>
        </Dialog>
      )}
      <section className={styles.summary} aria-label={t("rework.processes.project.process")}>
        <div className={styles.summaryMain}>
          <span className={styles.kicker}>{t("rework.processes.project.process")}</span>
          <span className={styles.summaryTitle}>
            <span className={styles.processName}>{definition.name}</span>
            <StatusBadge
              label={t(`rework.processes.processStatus.${state.status}`)}
              tone={PROCESS_TONES[state.status]}
            />
          </span>
          {definition.roles.length > 0 && (
            <div className={styles.roles} role="group" aria-label={t("rework.processes.roles.title")}>
              {definition.roles.map((role) => (
                <ProcessRoleTag
                  key={role.key}
                  role={role}
                  validates={validating.has(role.key)}
                  ids={holders(role.key)}
                  personName={personName}
                />
              ))}
            </div>
          )}
        </div>
        <span className={styles.summaryActions}>
          {editing && definition.roles.length > 0 && (
            <IconButton
              variant="icon"
              size="medium"
              color="on-surface-retreat"
              icon={{ category: "outlined", type: "group" }}
              title={t("rework.processes.roles.edit")}
              aria-label={t("rework.processes.roles.edit")}
              onClick={() => setEditingRoles(true)}
            />
          )}
          {onAdjust && !readOnly && (
            <Button
              size="small"
              color="primary"
              variant="outlined"
              icon={{ category: "outlined", type: "edit" }}
              onClick={onAdjust}
            >
              {t("rework.processes.project.adjust")}
            </Button>
          )}
        </span>
      </section>

      {editing && (
        <Dialog
          open={editingRoles}
          title={t("rework.processes.roles.edit")}
          confirmLabel={t("rework.processes.roles.close")}
          hideConfirm
          cancelLabel={t("rework.processes.roles.close")}
          maxWidth={480}
          onConfirm={() => setEditingRoles(false)}
          onCancel={() => setEditingRoles(false)}
        >
          <div className={styles.roleForm}>
            {definition.roles.map((role) => (
              <ProcessRoleLine
                key={role.key}
                role={role}
                validates={validating.has(role.key)}
                ids={holders(role.key)}
                personName={personName}
                editing={editing}
              />
            ))}
          </div>
        </Dialog>
      )}

      <section className={styles.band} aria-label={t("rework.processes.project.phases")}>
        <span className={styles.bandHead}>
          <span className={styles.bandTitle}>{t("rework.processes.project.phases")}</span>
          <span className={styles.meta}>{t("rework.processes.project.phasesHint")}</span>
        </span>
        <div ref={strip} className={styles.strip}>
          {columns.map((column, index) => (
            <Fragment key={column[0].key}>
              {index > 0 && connector(columns[index - 1], column)}
              <div className={styles.column}>{column.map((step) => renderStep(step, column))}</div>
            </Fragment>
          ))}
          {connector(columns[columns.length - 1])}
          <div className={styles.column}>
            {/* The end is a milestone, not a phase: a circle whose colour carries the
                process status, which the label spells out for assistive tech. */}
            <button
              type="button"
              className={`${styles.endNode} ${styles[`end_${state.status}`]} ${selected === END ? styles.selected : ""}`}
              aria-pressed={selected === END}
              aria-label={`${t("rework.processes.project.end")} · ${t(`rework.processes.processStatus.${state.status}`)}`}
              onClick={() => select(END)}
            >
              {t("rework.processes.project.end")}
            </button>
          </div>
        </div>
      </section>

      {selectedPhase ? (
        <section className={styles.detail} aria-label={selectedPhase.name}>
          <div className={styles.detailHead}>
            <span className={styles.phaseNumber} aria-hidden="true">
              {number.get(selectedPhase.key)}
            </span>
            <div className={styles.detailTitle}>
              <span className={styles.kicker}>
                {t("rework.processes.project.phaseActivities", { number: number.get(selectedPhase.key) })}
              </span>
              <h2 className={styles.phaseName}>{selectedPhase.name}</h2>
              {selectedPhase.description && <span className={styles.description}>{selectedPhase.description}</span>}
              {phaseWikiPage && onOpenWikiPage && (
                <button type="button" className={styles.textAction} onClick={() => onOpenWikiPage(phaseWikiPage)}>
                  {t("rework.processes.project.wikiPage")}
                </button>
              )}
              {state.phases[selectedPhase.key]?.comment && (
                <span className={styles.meta}>« {state.phases[selectedPhase.key]?.comment} »</span>
              )}
              {/* A checkpoint still to decide after this phase waits for its deciders. */}
              {[
                ...new Set(
                  definition.checkpoints
                    .filter(
                      (checkpoint) =>
                        checkpoint.needs.includes(selectedPhase.key) && !state.checkpoints[checkpoint.key]?.record,
                    )
                    .flatMap((checkpoint) => checkpoint.by),
                ),
              ].map((role) => (
                <Fragment key={role}>{unassigned(role)}</Fragment>
              ))}
            </div>
            {renderPhaseActions(selectedPhase)}
          </div>
          <div className={styles.activities}>
            {/* The process's own order: a status change never moves a card. */}
            {selectedPhase.activities.map(renderActivity)}
          </div>
        </section>
      ) : (
        <section className={styles.detail} aria-label={t("rework.processes.project.endName")}>
          <div className={styles.endGrid}>
            <div className={styles.activity}>
              <span className={styles.kicker}>{t("rework.processes.project.end")}</span>
              <span className={styles.activityName}>{t("rework.processes.project.endName")}</span>
              <span className={styles.endBy}>
                {t("rework.processes.project.by", {
                  who: definition.completion?.by
                    ? roleName(definition.completion.by)
                    : t("rework.processes.editor.everyone"),
                })}
              </span>
              {state.status !== "done" && state.status !== "no_go" && unassigned(definition.completion?.by)}
              {!readOnly && (state.completion_actions.includes("complete_process") || state.completion_denied) && (
                <span className={styles.actions}>
                  <Button
                    size="small"
                    color="primary"
                    variant="filled"
                    disabled={busy || !state.completion_actions.includes("complete_process")}
                    disabledReason={state.completion_denied ? denialText(state.completion_denied) : undefined}
                    onClick={() => act({ action: "complete_process", target: "" })}
                  >
                    {t("rework.processes.actions.complete_process")}
                  </Button>
                </span>
              )}
            </div>
            <div className={styles.activity}>
              <ProcessItemGroup label={t("rework.processes.project.finalDeliverables")}>
                {finals.map((key) => {
                  const link = state.deliverables[key];
                  return (
                    <ProcessItem
                      key={key}
                      icon="description"
                      name={deliverables.get(key)?.name ?? key}
                      secondary={deliverables.get(key)?.description}
                      pending={!link?.document_id}
                    >
                      {link?.document_id && (
                        <span className={styles.meta}>
                          {t("rework.processes.project.linked", { name: link.document_name ?? "" })}
                        </span>
                      )}
                    </ProcessItem>
                  );
                })}
              </ProcessItemGroup>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
