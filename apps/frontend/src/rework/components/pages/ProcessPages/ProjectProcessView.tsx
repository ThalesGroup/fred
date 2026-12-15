// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project's process (F2): a band of phase cards, left to right with
// parallel phases stacked, checkpoint diamonds standing where the phases they
// decide on converge, ending on a "Fin" card; under it, the selected phase's
// activities, or the selected checkpoint's detail and decision. The process guides
// and shares progress; only a checkpoint not decided Go locks the phases after it.
// Statuses and possible actions come from the server's derived view; this component
// only draws them and emits the action a person clicks.

import { Fragment, useEffect, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import ProgressBar from "@shared/atoms/ProgressBar/ProgressBar";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { CheckpointDetail, CheckpointDiamond, checkpointState } from "./CheckpointDetail";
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
  /** Links a document to a deliverable (of an activity or a checkpoint) or an expected
   *  document; `inputsOf` names the activity whose inputs folder the picker opens on,
   *  for an expected document. */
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
const NO_ACTIVITY_VIEW: ProcessViewState["activities"][string] = { status: "todo", actions: [], inputs: [] };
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
}: ProjectProcessViewProps) {
  const { t } = useTranslation();
  const columns = flowColumns(definition);
  // A phase, a checkpoint (their keys never clash) or the end.
  const [selected, setSelected] = useState<string>(state.current_phase ?? definition.phases[0]?.key ?? END);
  const strip = useRef<HTMLDivElement | null>(null);
  // Opened from the keyboard, a detail takes the focus on its title.
  const detailTitle = useRef<HTMLHeadingElement | null>(null);
  const [focusDetail, setFocusDetail] = useState(false);

  // Centered on the current phase when it opens, without moving the page.
  useEffect(() => {
    const container = strip.current;
    const current = container?.querySelector<HTMLElement>("[data-current='true']");
    if (!container || !current) return;
    container.scrollLeft = current.offsetLeft - (container.clientWidth - current.offsetWidth) / 2;
  }, []);
  useEffect(() => {
    if (!focusDetail) return;
    detailTitle.current?.focus();
    setFocusDetail(false);
  }, [focusDetail, selected]);
  // A click from the keyboard has no pointer detail.
  const select = (key: string, event?: MouseEvent) => {
    if (key !== selected) setSelected(key);
    if (event?.detail === 0) setFocusDetail(true);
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
    [...definition.phases.flatMap((phase) => phase.activities), ...definition.checkpoints]
      .flatMap((producer) => producer.deliverables)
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
  // The checkpoints not decided Go that keep a phase locked; none for a workable phase.
  const lockedBy = (phase: ProcessPhase) => state.phases[phase.key]?.locked_by ?? [];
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

  const renderPhaseCard = (phase: ProcessPhase) => {
    const view = state.phases[phase.key];
    const status = view?.status ?? "todo";
    const locks = lockedBy(phase);
    const locked = t("rework.processes.project.locked", { names: locks.map(checkpointName).join(", ") });
    return (
      <button
        key={phase.key}
        type="button"
        className={`${styles.phaseCard} ${selected === phase.key ? styles.selected : ""}`}
        aria-pressed={selected === phase.key}
        data-current={state.current_phase === phase.key}
        onClick={(event) => select(phase.key, event)}
      >
        <span className={styles.cardHead}>
          <span className={styles.kicker}>{t("rework.processes.editor.phase", { number: number.get(phase.key) })}</span>
          {locks.length > 0 ? (
            // A locked phase: a small lock, the decision it waits for in the tooltip.
            <Tooltip text={locked} asChild>
              <span className={styles.lock} role="img" aria-label={locked}>
                <Icon category="outlined" type="lock" />
              </span>
            </Tooltip>
          ) : (
            <StatusBadge label={t(`rework.processes.phaseStatus.${status}`)} tone={PHASE_TONES[status]} />
          )}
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

  // An activity of a locked phase can be read, never worked on: no buttons, no agent,
  // no link.
  const renderActivity = (activity: ProcessActivity, locked: boolean) => {
    const view = state.activities[activity.key] ?? NO_ACTIVITY_VIEW;
    const buttons = readOnly ? [] : ACTIVITY_BUTTONS.filter(({ action }) => view.actions.includes(action));
    const resolved = activity.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    // Any writer can talk to the activity's agent, whatever its state, once unlocked.
    const canWork = !readOnly && !locked;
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
                    canWork &&
                    linkButton(true, () => onUnlinkDeliverable(key))}
                  {linkable &&
                    !documentId &&
                    onLinkDeliverable &&
                    canWork &&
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
                      canWork &&
                      linkButton(true, () => onUnlinkDeliverable(deliverable.key))}
                    {!linked &&
                      onLinkDeliverable &&
                      canWork &&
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

  // A checkpoint, a step of its own: its diamond on the links' line, its short name
  // under it, both in one card that selects it as a phase card does.
  const renderCheckpointNode = (checkpoint: ProcessCheckpoint) => {
    const current = checkpointState(state.checkpoints[checkpoint.key]?.status);
    return (
      <button
        type="button"
        className={`${styles.checkpointNode} ${selected === checkpoint.key ? styles.selected : ""}`}
        aria-pressed={selected === checkpoint.key}
        aria-label={`${checkpoint.name} · ${t(`rework.processes.checkpoint.state.${current}`)}`}
        onClick={(event) => select(checkpoint.key, event)}
      >
        <span className={styles.checkpointMark}>
          <CheckpointDiamond state={current} />
        </span>
        <span className={styles.checkpointName}>{checkpoint.name}</span>
      </button>
    );
  };

  // A step in its column. Steps stacked in parallel each get their own link to the
  // column's edges, where a bar joins them: their links converge on the next step and
  // fan out from the previous one.
  const renderStep = (step: ProcessStep, column: ProcessStep[]) => {
    const stub = column.length > 1 && (
      <span className={`${styles.connector} ${styles.connectorShort} ${styles.fill}`} aria-hidden="true" />
    );
    return (
      <span key={step.key} className={`${styles.slot} ${column.length > 1 ? styles.parallel : ""}`}>
        {stub}
        {step.kind === "phase" ? renderPhaseCard(step.phase) : renderCheckpointNode(step.checkpoint)}
        {stub}
      </span>
    );
  };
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
  // once the phase is done. Each opens its checkpoint's detail.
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
            onClick={(event) => select(checkpoint.key, event)}
          >
            {checkpoint.name}
          </Button>
        ))}
      </span>
    );
  };

  const selectedPhase = definition.phases.find((phase) => phase.key === selected);
  const selectedCheckpoint = definition.checkpoints.find((checkpoint) => checkpoint.key === selected);
  const phaseWikiPage = selectedPhase ? state.phases[selectedPhase.key]?.wiki_page_id : null;
  const finals = definition.completion?.deliverables.length
    ? definition.completion.deliverables
    : [...deliverables.keys()];
  const stoppedBy = definition.checkpoints.find((checkpoint) => state.checkpoints[checkpoint.key]?.status === "no_go");
  // A deciding role without a member: its checkpoints wait for one.
  const unassignedDeciders = (checkpoints: ProcessCheckpoint[]) =>
    [...new Set(checkpoints.flatMap((checkpoint) => checkpoint.by))].map((role) => (
      <Fragment key={role}>{unassigned(role)}</Fragment>
    ));

  return (
    <div className={styles.view}>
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

      {/* A No-Go stops the process: the phases after it stay locked until the decision is reopened. */}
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
              onClick={(event) => select(END, event)}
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
              <h2 ref={detailTitle} tabIndex={-1} className={styles.phaseName}>
                {selectedPhase.name}
              </h2>
              {selectedPhase.description && <span className={styles.description}>{selectedPhase.description}</span>}
              {phaseWikiPage && onOpenWikiPage && (
                <button type="button" className={styles.textAction} onClick={() => onOpenWikiPage(phaseWikiPage)}>
                  {t("rework.processes.project.wikiPage")}
                </button>
              )}
              {/* A checkpoint still to decide after this phase waits for its deciders. */}
              {unassignedDeciders(
                definition.checkpoints.filter(
                  (checkpoint) =>
                    checkpoint.needs.includes(selectedPhase.key) && !state.checkpoints[checkpoint.key]?.record,
                ),
              )}
            </div>
            {renderPhaseActions(selectedPhase)}
          </div>
          <div className={styles.activities}>
            {/* The process's own order: a status change never moves a card. */}
            {selectedPhase.activities.map((activity) => renderActivity(activity, lockedBy(selectedPhase).length > 0))}
          </div>
        </section>
      ) : selectedCheckpoint ? (
        <section className={styles.detail} aria-label={selectedCheckpoint.name}>
          <CheckpointDetail
            // A new decision or a reopening starts the form afresh.
            key={`${selectedCheckpoint.key}:${state.checkpoints[selectedCheckpoint.key]?.status ?? "upcoming"}`}
            checkpoint={selectedCheckpoint}
            state={state}
            phaseName={(key) => phaseName(key) ?? key}
            roleName={(key) => roleName(key) ?? key}
            deliverableName={(key) => deliverables.get(key)?.name ?? key}
            holders={holders}
            personName={personName}
            members={members}
            whyNot={(action) => whyNotAtCheckpoint(selectedCheckpoint, action)}
            notices={
              state.checkpoints[selectedCheckpoint.key]?.record ? undefined : unassignedDeciders([selectedCheckpoint])
            }
            readOnly={readOnly}
            busy={busy}
            titleRef={detailTitle}
            linkButton={linkButton}
            onLinkDeliverable={onLinkDeliverable}
            onUnlinkDeliverable={onUnlinkDeliverable}
            onOpenDocument={onOpenDocument}
            // The detail is drawn afresh once the server accepted: focus goes back to its title.
            onDecide={(input, onDone) =>
              act(input, () => {
                onDone();
                setFocusDetail(true);
              })
            }
          />
        </section>
      ) : (
        <section className={styles.detail} aria-label={t("rework.processes.project.endName")}>
          <div className={styles.endGrid}>
            <div className={styles.activity}>
              <span className={styles.kicker}>{t("rework.processes.project.end")}</span>
              <h2 ref={detailTitle} tabIndex={-1} className={styles.activityName}>
                {t("rework.processes.project.endName")}
              </h2>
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
