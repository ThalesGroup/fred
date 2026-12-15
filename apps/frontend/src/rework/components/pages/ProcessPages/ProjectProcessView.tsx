// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project's process (F2): a band of phase cards, left to right with
// parallel phases stacked, checkpoint diamonds standing where the phases they
// decide on converge, ending on a "Fin" card; under it, the selected phase's activities.
// The process guides and shares progress: nothing blocks. Statuses and possible actions
// come from the server's derived view; this component only draws them and emits the
// action a person clicks.

import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import ProgressBar from "@shared/atoms/ProgressBar/ProgressBar";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { CheckpointDialog, checkpointState, type CheckpointDialogProps } from "./CheckpointDialog";
import { ProcessAgentCard, ProcessItem, ProcessItemGroup } from "./ProcessItem";
import { ProcessRoleLine, ProcessRoleTag, UnassignedRoleNotice, type ProcessRoleEditing } from "./ProcessRoleAssign";
import { decidingRoles } from "./processApi";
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
  ProcessMember,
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
  todo: "neutral",
  in_progress: "info",
  done: "success",
};
const ACTIVITY_TONES: Record<ProcessActivityStatus, StatusBadgeTone> = {
  todo: "neutral",
  in_progress: "info",
  done: "success",
  skipped: "neutral",
};
const PROCESS_TONES: Record<ProcessStatus, StatusBadgeTone> = {
  running: "info",
  done: "success",
  no_go: "error",
};
/** An activity's buttons, from what the server offers; starting is never a button. */
const ACTIVITY_BUTTONS: { action: ProcessActivityAction; variant: "text" | "filled" | "outlined"; icon?: IconProps }[] =
  [
    { action: "skip_activity", variant: "text", icon: { category: "outlined", type: "block" } },
    { action: "finish_activity", variant: "filled", icon: { category: "outlined", type: "check" } },
    { action: "reopen_activity", variant: "outlined" },
  ];

export function ProjectProcessView({
  definition,
  state,
  agents,
  roleAssignments,
  personName = (id) => id,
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
  // The checkpoint whose dialog is open.
  const [checkpointOf, setCheckpointOf] = useState<string | null>(null);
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
  const deciding = decidingRoles(definition);
  const editing = readOnly ? undefined : roleEditing;
  const [editingRoles, setEditingRoles] = useState(false);
  const holders = (key: string) => roleAssignments[key] ?? [];
  // A decision waits while its role has no member: it says so, with a way to assign.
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
  const act = (action: ProcessActionInput, onDone?: () => void) => {
    if (busy) return;
    if (onDone) onAction(action, onDone);
    else onAction(action);
  };
  const phaseName = (key?: string | null) => definition.phases.find((phase) => phase.key === key)?.name ?? key;
  const checkpointName = (key: string) =>
    definition.checkpoints.find((checkpoint) => checkpoint.key === key)?.name ?? key;
  // Why the server says this person cannot take a checkpoint action now.
  const denialText = (denial: ActionDenial) =>
    t(`rework.processes.project.${denial.reason === "decider_required" ? "deciderOnly" : "decidedBy"}`, {
      role: roleNames(denial.roles),
    });
  // Link or Unlink a deliverable: always open to a writer.
  const linkButton = (linked: boolean, onClick: () => void) => (
    <Button size="small" color="primary" variant="text" disabled={busy} onClick={onClick}>
      {t(linked ? "rework.processes.project.unlinkDocument" : "rework.processes.project.linkDocument")}
    </Button>
  );

  // A phase after a checkpoint still to decide says so; it stays workable meanwhile.
  const phaseLabel = (phase: ProcessPhase) => {
    const view = state.phases[phase.key];
    const status = view?.status ?? "todo";
    return status !== "done" && (view?.awaited.length ?? 0) > 0
      ? { label: t("rework.processes.project.decisionAwaited"), tone: "warning" as const }
      : { label: t(`rework.processes.phaseStatus.${status}`), tone: PHASE_TONES[status] };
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
          <StatusBadge label={badge.label} tone={badge.tone} />
        </span>
        <span className={styles.cardName}>{phase.name}</span>
        <ProgressBar
          theme={view?.status === "done" ? "success" : "primary"}
          current={view?.done ?? 0}
          max={Math.max(view?.total ?? 1, 1)}
          aria-label={t("rework.processes.project.progress", { done: view?.done ?? 0, total: view?.total ?? 0 })}
        />
      </button>
    );
  };

  const renderActivity = (activity: ProcessActivity) => {
    const view = state.activities[activity.key] ?? { status: "todo" as const, actions: [], inputs: [] };
    const buttons = readOnly ? [] : ACTIVITY_BUTTONS.filter(({ action }) => view.actions.includes(action));
    const resolved = activity.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    // Any writer can talk to the activity's agent, whatever its state: nothing is closed.
    const canWork = !readOnly;
    const wikiPage = view.wiki_page_id;
    return (
      <article key={activity.key} className={styles.activity} aria-label={activity.name}>
        <div className={styles.activityTitle}>
          <span className={styles.cardHead}>
            <span className={styles.kicker}>
              {t("rework.processes.editor.activityNumber", { number: activityNumber.get(activity.key) })}
              {!activity.required && ` · ${t("rework.processes.editor.optional")}`}
            </span>
            <StatusBadge
              label={t(`rework.processes.activityStatus.${view.status}`)}
              tone={ACTIVITY_TONES[view.status]}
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
          // from. Without them the agent receives every deliverable of a done upstream activity.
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
                    <span className={styles.meta}>{t("rework.processes.project.inputPending")}</span>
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
                    linkButton(true, () => onUnlinkDeliverable(key))}
                  {linkable &&
                    !documentId &&
                    onLinkDeliverable &&
                    !readOnly &&
                    linkButton(false, () => onLinkDeliverable(key, kind === "expected" ? activity.key : undefined))}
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
                      linkButton(true, () => onUnlinkDeliverable(deliverable.key))}
                    {!linked &&
                      onLinkDeliverable &&
                      !readOnly &&
                      linkButton(false, () => onLinkDeliverable(deliverable.key))}
                  </ProcessItem>
                );
              })}
            </ProcessItemGroup>
          </div>
        )}
        {/* Skip on the left, Finish on the right; once done or skipped, only Reopen. */}
        {buttons.length > 0 && (
          <div className={styles.activityFoot}>
            {buttons.map(({ action, variant, icon }) => (
              <Button
                key={action}
                size="small"
                color="primary"
                variant={variant}
                icon={icon}
                disabled={busy}
                onClick={() => act({ action, target: activity.key })}
              >
                {t(`rework.processes.actions.${action}`)}
              </Button>
            ))}
          </div>
        )}
      </article>
    );
  };

  /** Why the person cannot take a checkpoint action now, when the server does not offer it. */
  const whyNotAtCheckpoint = (checkpoint: ProcessCheckpoint, action: ProcessCheckpointAction) => {
    const view = state.checkpoints[checkpoint.key];
    if (view?.actions.includes(action)) return undefined;
    const denial = view?.denied?.find((item) => item.action === action)?.denial;
    return denial ? denialText(denial) : t("rework.processes.project.decidedBy", { role: roleNames(checkpoint.by) });
  };

  // A checkpoint diamond, a step of its own; its colour carries the decision. Its short
  // name stands under it, the link running through on the diamond's line.
  const renderCheckpointNode = (checkpoint: ProcessCheckpoint) => {
    const current = checkpointState(state.checkpoints[checkpoint.key]?.status);
    const label = `${checkpoint.name} · ${t(`rework.processes.checkpoint.state.${current}`)}`;
    return (
      <span className={styles.checkpointStep}>
        <span className={styles.checkpointLine}>
          <span className={`${styles.connector} ${styles.fill}`} aria-hidden="true" />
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
                <Icon
                  category="outlined"
                  type={current === "no_go" ? "close" : current === "go" ? "check" : "warning"}
                />
              )}
            </span>
          </button>
          <span className={`${styles.connector} ${styles.fill}`} aria-hidden="true" />
        </span>
        <span className={styles.checkpointName} aria-hidden="true">
          {checkpoint.name}
        </span>
      </span>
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

  // Under a phase's title, the checkpoints that decide on it; one to take stands out
  // once the phase is done.
  const renderPhaseActions = (phase: ProcessPhase) => {
    const after = definition.checkpoints.filter((checkpoint) => checkpoint.needs.includes(phase.key));
    if (readOnly || after.length === 0) return null;
    const done = state.phases[phase.key]?.status === "done";
    return (
      <span className={styles.phaseActions}>
        {after.map((checkpoint) => (
          <Button
            key={checkpoint.key}
            size="small"
            color="primary"
            variant={done && state.checkpoints[checkpoint.key]?.status === "pending" ? "filled" : "outlined"}
            icon={{ category: "outlined", type: "gavel" }}
            onClick={() => setCheckpointOf(checkpoint.key)}
          >
            {checkpoint.name}
          </Button>
        ))}
      </span>
    );
  };

  const selectedPhase = definition.phases.find((phase) => phase.key === selected);
  const phaseWikiPage = selectedPhase ? state.phases[selectedPhase.key]?.wiki_page_id : null;
  const finals = definition.completion?.deliverables.length
    ? definition.completion.deliverables
    : [...deliverables.keys()];
  const openCheckpoint = definition.checkpoints.find((checkpoint) => checkpoint.key === checkpointOf);
  const stoppedBy = definition.checkpoints.find((checkpoint) => state.checkpoints[checkpoint.key]?.status === "no_go");
  const awaited = selectedPhase ? (state.phases[selectedPhase.key]?.awaited ?? []) : [];

  return (
    <div className={styles.view}>
      {openCheckpoint && (
        <CheckpointDialog
          // A new decision form for each checkpoint and each status.
          key={`${openCheckpoint.key}:${state.checkpoints[openCheckpoint.key]?.status ?? ""}`}
          checkpoint={openCheckpoint}
          state={state}
          phaseName={(key) => phaseName(key) ?? key}
          roleName={(key) => roleName(key) ?? key}
          deliverableName={(key) => deliverables.get(key)?.name ?? key}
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
                  decides={deciding.has(role.key)}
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

      {/* A No-Go stops the process; its work stays open, and the decision can be reopened. */}
      {state.status === "no_go" && (
        <ServiceNotice
          color="error"
          icon="block"
          title={t("rework.processes.project.stopped")}
          description={t("rework.processes.project.stoppedBy", {
            checkpoint: stoppedBy?.name ?? t("rework.processes.checkpoint.title"),
          })}
        />
      )}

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
                decides={deciding.has(role.key)}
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
              {awaited.length > 0 && (
                <span className={styles.meta}>
                  {t("rework.processes.project.decisionAwaitedFor", {
                    names: awaited.map(checkpointName).join(", "),
                  })}
                </span>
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
              <span className={styles.cardHead}>
                <span className={styles.kicker}>{t("rework.processes.project.end")}</span>
                <StatusBadge
                  label={t(`rework.processes.processStatus.${state.status}`)}
                  tone={PROCESS_TONES[state.status]}
                />
              </span>
              <span className={styles.activityName}>{t("rework.processes.project.endName")}</span>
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
