// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project's process (F2): a band of phase cards, left to right with
// parallel phases stacked, checkpoint diamonds standing where the phases they
// decide on converge, ending on a "Fin" card. A phase card draws its own activities
// and checkpoints the same way inside it, and so does an activity holding activities:
// a graph in the graph, each card and diamond selecting its item. Under the band, the
// selected phase's or activity's detail with its path: its activities' cards (a parent
// activity holds its own), or, without activities, its own work; else the selected
// checkpoint's detail and decision, with its path when it stands inside the work. The
// process guides and shares progress; only a checkpoint not decided Go locks the work
// after it.
// Statuses and possible actions come from the server's derived view; this component
// only draws them and emits the action a person clicks.

import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { Breadcrumb } from "@shared/molecules/Breadcrumb/Breadcrumb";
import { lastInputWasKeyboard } from "@shared/utils/useFocusHandoff";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { CheckpointDetail, CheckpointDiamond, checkpointState } from "./CheckpointDetail";
import { ProcessAgentCard, ProcessGuidance, ProcessItem, ProcessItemGroup } from "./ProcessItem";
import { ProcessFlow } from "./ProcessFlow";
import { ProcessMiniCards, ProcessWorkBadge } from "./ProcessMiniCards";
import { ProcessRoleLine, ProcessRoleTag, UnassignedRoleNotice, type ProcessRoleEditing } from "./ProcessRoleAssign";
import { decidingRoles } from "./processApi";
import {
  checkpointItems,
  flowColumns,
  isLeaf,
  resolveAgent,
  workItems,
  type ProcessCheckpoint,
  type ProcessDefinition,
  type ProcessPhase,
  type ProcessWork,
  type ProcessWorkItem,
} from "./processYaml";
import type {
  ActionDenial,
  ProcessActionInput,
  ProcessActivityAction,
  ProcessCheckpointAction,
  ProcessStatus,
  ProcessWorkStatus,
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
  /** Opens the chat of the agent of a leaf (an activity or a phase without activities). */
  onLaunchAgent?: (activityKey: string, agent: ResolvedProcessAgent) => void;
  /** Opens an agent's page, where an agent awaiting its review gets its Engagement validated. */
  onOpenAgent?: (agent: ResolvedProcessAgent) => void;
  /** Links a document to a deliverable (of an activity or a checkpoint) or an expected
   *  document; `inputsOf` names the activity whose inputs folder the picker opens on,
   *  for an expected document. */
  onLinkDeliverable?: (deliverableKey: string, inputsOf?: string) => void;
  onUnlinkDeliverable?: (deliverableKey: string) => void;
  /** Opens a project document for reading, from an activity's inputs. */
  onOpenDocument?: (documentId: string, fileName?: string) => void;
  /** Opens a phase or activity page of the project wiki. */
  onOpenWikiPage?: (pageId: string) => void;
  /** Creates a phase's or an activity's wiki page, then opens it. */
  onCreateActivityPage?: (activityKey: string) => void;
}

const END = "__end__";
const WORK_TONES: Record<ProcessWorkStatus, StatusBadgeTone> = {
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
const NO_WORK_VIEW: ProcessViewState["work"][string] = {
  status: "todo",
  after: [],
  locked_by: [],
  done: 0,
  total: 0,
  actions: [],
  inputs: [],
};
/** A leaf's buttons, from what the server offers; starting is never a button. */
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
  onOpenAgent,
  onLinkDeliverable,
  onUnlinkDeliverable,
  onOpenDocument,
  onOpenWikiPage,
  onCreateActivityPage,
}: ProjectProcessViewProps) {
  const { t } = useTranslation();
  const columns = flowColumns(definition);
  // A phase, an activity, a checkpoint (their keys never clash) or the end.
  const [selected, setSelected] = useState<string>(state.current_phase ?? definition.phases[0]?.key ?? END);
  const strip = useRef<HTMLDivElement | null>(null);
  // Opened from the keyboard, a detail takes the focus on its title, with its ring.
  const detailTitle = useRef<HTMLHeadingElement | null>(null);
  const [focusDetail, setFocusDetail] = useState<"keyboard" | "pointer" | null>(null);

  // Centered on the current phase when it opens, without moving the page.
  useEffect(() => {
    const container = strip.current;
    const current = container?.querySelector<HTMLElement>("[data-current='true']");
    if (!container || !current) return;
    const left = current.getBoundingClientRect().left - container.getBoundingClientRect().left;
    container.scrollLeft += left - (container.clientWidth - current.offsetWidth) / 2;
  }, []);
  useEffect(() => {
    if (!focusDetail) return;
    // A pointer leaves the page where it is; the ring only follows the keyboard.
    detailTitle.current?.focus({
      preventScroll: focusDetail === "pointer",
      focusVisible: focusDetail === "keyboard",
    } as FocusOptions);
    setFocusDetail(null);
  }, [focusDetail, selected]);
  const inputFocus = () => (lastInputWasKeyboard() ? "keyboard" : "pointer");
  // A phase, a small card or a checkpoint: from the keyboard the detail takes the
  // focus; a click leaves it on the card clicked, which stays.
  const select = (key: string) => {
    if (key !== selected) setSelected(key);
    if (inputFocus() === "keyboard") setFocusDetail("keyboard");
  };
  // A step of the path is gone once its detail opens: the focus goes to the title
  // whatever opened it, so it is never lost.
  const openFromPath = (key: string) => {
    setSelected(key);
    setFocusDetail(inputFocus());
  };

  const items = workItems(definition);
  const itemOf = new Map(items.map((item) => [item.work.key, item]));
  const number = (key: string) => itemOf.get(key)?.number;
  const workView = (key: string) => state.work[key] ?? NO_WORK_VIEW;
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
  // Every checkpoint, between phases or inside the work, with the work holding it.
  const placedCheckpoints = checkpointItems(definition);
  const allCheckpoints = placedCheckpoints.map((item) => item.checkpoint);
  const deliverables = new Map(
    [...items.map((item) => item.work), ...allCheckpoints]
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
  const workName = (key: string) => itemOf.get(key)?.work.name ?? key;
  const checkpointName = (key: string) => allCheckpoints.find((checkpoint) => checkpoint.key === key)?.name ?? key;
  // The checkpoints not decided Go that keep a phase or an activity locked, with all
  // the work below it; none for workable work.
  const lockedBy = (key: string) => workView(key).locked_by;
  const lockedText = (keys: string[]) =>
    t("rework.processes.project.locked", { names: keys.map(checkpointName).join(", ") });
  // In a detail, a card shows the locks that start at it: the card holding it shows the others.
  const ownLocks = (key: string) => {
    const ancestors = itemOf.get(key)?.ancestors ?? [];
    const holder = ancestors[ancestors.length - 1];
    const inherited = holder ? lockedBy(holder.key) : [];
    return lockedBy(key).filter((checkpoint) => !inherited.includes(checkpoint));
  };
  // On the band, every locked card reads as locked, those inside a locked card too.
  const lockOf = (key: string) => {
    const locks = lockedBy(key);
    return locks.length > 0 ? lockedText(locks) : undefined;
  };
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

  // A phase card: its head selects the phase; its activities and checkpoints below,
  // drawn as the band draws the phases, select theirs. A phase without activities
  // shows none.
  const renderPhaseCard = (phase: ProcessPhase) => {
    const view = workView(phase.key);
    const status = view.status;
    const locks = lockedBy(phase.key);
    const locked = lockedText(locks);
    return (
      <div
        key={phase.key}
        className={`${styles.phaseCard} ${selected === phase.key ? styles.selected : ""}`}
        data-current={state.current_phase === phase.key}
        data-locked={locks.length > 0 || undefined}
      >
        <button
          type="button"
          className={styles.phaseMain}
          aria-pressed={selected === phase.key}
          // Its cards show the progress; the button says it in words, in steps: its
          // activities and its checkpoints.
          aria-label={[
            t("rework.processes.editor.phase", { number: number(phase.key) }),
            phase.name,
            locks.length > 0 ? locked : t(`rework.processes.phaseStatus.${status}`),
            ...(isLeaf(phase) ? [] : [t("rework.processes.project.progress", { done: view.done, total: view.total })]),
          ].join(", ")}
          onClick={() => select(phase.key)}
        >
          <span className={styles.cardHead}>
            <span className={styles.cardKicker}>
              {t("rework.processes.editor.phase", { number: number(phase.key) })}
            </span>
            <ProcessWorkBadge
              status={status}
              label={t(`rework.processes.phaseStatus.${status}`)}
              lock={locks.length > 0 ? locked : undefined}
            />
          </span>
          <span className={styles.cardName}>{phase.name}</span>
        </button>
        {!isLeaf(phase) && (
          <ProcessMiniCards
            work={phase}
            numberOf={number}
            statusOf={(key) => workView(key).status}
            lockOf={lockOf}
            selected={selected}
            onSelect={select}
            renderCheckpoint={renderCheckpointNode}
          />
        )}
      </div>
    );
  };

  // The decisions locked work opens after; nothing for workable work.
  const renderLockNotice = (locks: string[]) =>
    locks.length > 0 ? (
      <span className={styles.lockNotice}>
        <Icon category="outlined" type="lock" />
        {t("rework.processes.project.opensAfter", { names: locks.map(checkpointName).join(", ") })}
      </span>
    ) : undefined;

  // Who carries a piece of work, lightly, the work beside it that comes first, and the
  // decisions it opens after while locked. Nothing shows when there is none.
  const renderWorkMeta = (work: ProcessWork, locks: string[]) => {
    const view = workView(work.key);
    const people = [
      work.owner && t("rework.processes.project.owner", { role: roleName(work.owner) }),
      work.contributors.length > 0 &&
        t("rework.processes.project.contributors", { roles: work.contributors.map(roleName).join(", ") }),
    ].filter(Boolean);
    return (
      <>
        {people.length > 0 && <span className={styles.meta}>{people.join(" · ")}</span>}
        {view.after.length > 0 && (
          <span className={styles.meta}>{t("rework.processes.project.after", { numbers: view.after.join(", ") })}</span>
        )}
        {renderLockNotice(locks)}
      </>
    );
  };

  // A phase's or an activity's wiki page: open it, or create it for a writer.
  const renderWikiAction = (work: ProcessWork) => {
    const wikiPage = workView(work.key).wiki_page_id;
    if (wikiPage && onOpenWikiPage)
      return (
        <button type="button" className={styles.textAction} onClick={() => onOpenWikiPage(wikiPage)}>
          {t("rework.processes.project.wikiPage")}
        </button>
      );
    if (wikiPage || !onCreateActivityPage || readOnly) return null;
    return (
      <button
        type="button"
        className={styles.textAction}
        disabled={busy}
        onClick={() => onCreateActivityPage(work.key)}
      >
        {t("rework.processes.project.createWikiPage")}
      </button>
    );
  };

  // What a person works on in a leaf: its inputs, agents and deliverables, then its
  // buttons. A leaf behind a checkpoint not decided Go can be read, never worked on:
  // no buttons, no agent, no link.
  const renderLeafBody = (work: ProcessWork) => {
    const locked = lockedBy(work.key).length > 0;
    const view = workView(work.key);
    const buttons = readOnly ? [] : ACTIVITY_BUTTONS.filter(({ action }) => view.actions.includes(action));
    const resolved = work.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    // Any writer can talk to the leaf's agent, whatever its state, once unlocked.
    const canWork = !readOnly && !locked;
    return (
      <>
        {work.inputs.length > 0 && (
          // Only declared inputs show: they narrow and require what the activity works
          // from. Without them the agent receives every deliverable of a done upstream work.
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
                    linkButton(false, () => onLinkDeliverable(key, kind === "expected" ? work.key : undefined))}
                </ProcessItem>
              );
            })}
          </ProcessItemGroup>
        )}
        {(resolved.length > 0 || work.deliverables.length > 0) && (
          <div className={styles.resources}>
            <ProcessItemGroup label={t("rework.processes.editor.agents", { count: resolved.length })}>
              {resolved.map((agent) => (
                <ProcessAgentCard
                  key={agent.ref}
                  agent={agent}
                  onChat={onLaunchAgent && canWork ? () => onLaunchAgent(work.key, agent) : undefined}
                  onOpen={onOpenAgent && (() => onOpenAgent(agent))}
                />
              ))}
            </ProcessItemGroup>
            <ProcessItemGroup label={t("rework.processes.project.deliverables", { count: work.deliverables.length })}>
              {work.deliverables.map((deliverable) => {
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
                onClick={() => act({ action, target: work.key })}
              >
                {t(`rework.processes.actions.${action}`)}
              </Button>
            ))}
          </div>
        )}
      </>
    );
  };

  // An activity's card. A parent holds its activities' cards, in the process's
  // order; its status comes from them, so it has no buttons of its own.
  const renderActivity = (item: ProcessWorkItem, nested = false) => {
    const work = item.work;
    const view = workView(work.key);
    return (
      <article
        key={work.key}
        className={nested ? `${styles.activity} ${styles.nested}` : styles.activity}
        aria-label={`${item.number} ${work.name}`}
      >
        <div className={styles.activityTitle}>
          <span className={styles.cardHead}>
            <span className={styles.kicker}>
              {t("rework.processes.editor.activityNumber", { number: item.number })}
              {"required" in work && !work.required && ` · ${t("rework.processes.editor.optional")}`}
            </span>
            <StatusBadge label={t(`rework.processes.activityStatus.${view.status}`)} tone={WORK_TONES[view.status]} />
          </span>
          <span className={styles.activityName}>{work.name}</span>
          {work.description && <span className={styles.description}>{work.description}</span>}
          {renderWorkMeta(work, ownLocks(work.key))}
          {renderWikiAction(work)}
        </div>
        <ProcessGuidance text={work.guidance} />
        {isLeaf(work) ? (
          renderLeafBody(work)
        ) : (
          <div className={styles.children}>
            {work.activities.map((child) => {
              const childItem = itemOf.get(child.key);
              return childItem ? renderActivity(childItem, true) : null;
            })}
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
        onClick={() => select(checkpoint.key)}
      >
        <span className={styles.checkpointMark}>
          <CheckpointDiamond state={current} />
        </span>
        <span className={styles.checkpointName}>{checkpoint.name}</span>
      </button>
    );
  };

  // The selected phase or activity, else the selected checkpoint with the work holding it.
  const selectedWork = itemOf.get(selected);
  const selectedIsPhase = !!selectedWork && selectedWork.ancestors.length === 0;
  const selectedCheckpointItem = placedCheckpoints.find((item) => item.checkpoint.key === selected);
  const selectedCheckpoint = selectedCheckpointItem?.checkpoint;
  // The phase or activity holding it, for a checkpoint between activities.
  const selectedCheckpointHolder = selectedCheckpointItem?.path[selectedCheckpointItem.path.length - 1];
  const finals = definition.completion?.deliverables.length
    ? definition.completion.deliverables
    : [...deliverables.keys()];
  const stoppedBy = allCheckpoints.find((checkpoint) => state.checkpoints[checkpoint.key]?.status === "no_go");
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

      <ProcessGuidance text={definition.guidance} />

      {/* A No-Go stops the process: the work after it stays locked until the decision is reopened. */}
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
          <ProcessFlow
            columns={[
              ...columns.map((column) =>
                column.map((step) =>
                  step.kind === "phase"
                    ? { key: step.key, node: renderPhaseCard(step.phase) }
                    : { key: step.key, node: renderCheckpointNode(step.checkpoint), checkpoint: true },
                ),
              ),
              [
                {
                  key: END,
                  // The end is a milestone, not a phase: a circle whose colour carries the
                  // process status, which the label spells out for assistive tech.
                  node: (
                    <button
                      type="button"
                      className={`${styles.endNode} ${styles[`end_${state.status}`]} ${selected === END ? styles.selected : ""}`}
                      aria-pressed={selected === END}
                      aria-label={`${t("rework.processes.project.end")} · ${t(`rework.processes.processStatus.${state.status}`)}`}
                      onClick={() => select(END)}
                    >
                      {t("rework.processes.project.end")}
                    </button>
                  ),
                },
              ],
            ]}
          />
        </div>
      </section>

      {selectedWork ? (
        <section className={styles.detail} aria-label={selectedWork.work.name}>
          {/* Where it stands: its phase and the activities above it, each opening its
              own detail. */}
          <Breadcrumb
            compact
            label={t("rework.processes.project.path")}
            segments={[
              ...selectedWork.ancestors.map((ancestor) => ({
                label: `${number(ancestor.key)} ${ancestor.name}`,
                onClick: () => openFromPath(ancestor.key),
              })),
              { label: `${selectedWork.number} ${selectedWork.work.name}` },
            ]}
          />
          <div className={styles.detailHead}>
            <span className={styles.phaseNumber} aria-hidden="true">
              {selectedWork.number}
            </span>
            <div className={styles.detailTitle}>
              <span className={styles.kicker}>
                {selectedIsPhase
                  ? isLeaf(selectedWork.work)
                    ? t("rework.processes.editor.phase", { number: selectedWork.number })
                    : t("rework.processes.project.phaseActivities", { number: selectedWork.number })
                  : t("rework.processes.editor.activityNumber", { number: selectedWork.number })}
                {"required" in selectedWork.work &&
                  !selectedWork.work.required &&
                  ` · ${t("rework.processes.editor.optional")}`}
              </span>
              {/* The wiki page follows the title on its line, to keep the head short. */}
              <span className={styles.phaseTitleLine}>
                <h2 ref={detailTitle} tabIndex={-1} className={styles.phaseName}>
                  {selectedWork.work.name}
                </h2>
                {renderWikiAction(selectedWork.work)}
              </span>
              {selectedWork.work.description && (
                <span className={styles.description}>{selectedWork.work.description}</span>
              )}
              {renderWorkMeta(selectedWork.work, lockedBy(selectedWork.work.key))}
              {/* A checkpoint still to decide after this work waits for its deciders. */}
              {unassignedDeciders(
                allCheckpoints.filter(
                  (checkpoint) =>
                    checkpoint.needs.includes(selectedWork.work.key) && !state.checkpoints[checkpoint.key]?.record,
                ),
              )}
            </div>
          </div>
          {/* An activity shows its own guidance only: the path leads to its phase's.
              Agents, who cannot navigate, read the whole chain. */}
          <ProcessGuidance text={selectedWork.work.guidance} />
          {isLeaf(selectedWork.work) ? (
            // Work without activities is worked on here, in a card as wide as an activity's.
            <div className={styles.activities}>
              <div className={styles.activity}>
                <span className={styles.cardHead}>
                  <span className={styles.kicker}>
                    {t(
                      selectedIsPhase ? "rework.processes.project.phaseWork" : "rework.processes.project.activityWork",
                    )}
                  </span>
                  <StatusBadge
                    label={t(
                      `rework.processes.${selectedIsPhase ? "phaseStatus" : "activityStatus"}.${workView(selectedWork.work.key).status}`,
                    )}
                    tone={WORK_TONES[workView(selectedWork.work.key).status]}
                  />
                </span>
                {renderLeafBody(selectedWork.work)}
              </div>
            </div>
          ) : (
            <div className={styles.activities}>
              {/* The process's own order: a status change never moves a card. */}
              {selectedWork.work.activities.map((activity) => {
                const item = itemOf.get(activity.key);
                return item ? renderActivity(item) : null;
              })}
            </div>
          )}
        </section>
      ) : selectedCheckpointItem && selectedCheckpoint ? (
        <section className={styles.detail} aria-label={selectedCheckpoint.name}>
          {/* Inside the work, the path leads to the phase and the activities holding it. */}
          {selectedCheckpointItem.path.length > 0 && (
            <Breadcrumb
              compact
              label={t("rework.processes.project.path")}
              segments={[
                ...selectedCheckpointItem.path.map((work) => ({
                  label: `${number(work.key)} ${work.name}`,
                  onClick: () => openFromPath(work.key),
                })),
                { label: selectedCheckpoint.name },
              ]}
            />
          )}
          <CheckpointDetail
            // A new decision or a reopening starts the form afresh.
            key={`${selectedCheckpoint.key}:${state.checkpoints[selectedCheckpoint.key]?.status ?? "upcoming"}`}
            checkpoint={selectedCheckpoint}
            // Between activities, it waits while the work holding it is locked.
            locked={selectedCheckpointHolder && renderLockNotice(lockedBy(selectedCheckpointHolder.key))}
            state={state}
            workName={workName}
            roleName={(key) => roleName(key) ?? key}
            deliverableName={(key) => deliverables.get(key)?.name ?? key}
            holders={holders}
            personName={personName}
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
                setFocusDetail(inputFocus());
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
