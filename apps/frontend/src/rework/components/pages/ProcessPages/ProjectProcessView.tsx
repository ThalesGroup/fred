// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The project's process (F2): the process card, then the graph filling the page: a band
// of phase cards, left to right with parallel phases stacked, checkpoint diamonds
// standing where the phases they decide on converge, ending on a "Fin" card. A phase
// card draws its own activities and checkpoints the same way inside it, and so does an
// activity holding activities: a graph in the graph, each card and diamond selecting its
// item. The selected item's work opens in a side panel over the graph's right side
// (under the graph on a narrow screen), named in the address so a reload or a shared
// link reopens it: a phase's or an activity's own work or checklist of children,
// a checkpoint's detail and decision, or the end's final deliverables. The
// process guides and shares progress; only a checkpoint not decided Go locks the work
// after it.
// Statuses and possible actions come from the server's derived view; this component
// only draws them and emits the action a person clicks.

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import { useSearchParams } from "react-router-dom";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import Icon, { type IconProps } from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge, { type StatusBadgeTone } from "@shared/atoms/StatusBadge/StatusBadge";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { lastInputWasKeyboard } from "@shared/utils/useFocusHandoff";
import { useMediaQuery } from "@rework/core/hooks/useMediaQuery";
import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { CheckpointDetail, CheckpointDiamond, checkpointState } from "./CheckpointDetail";
import {
  ProcessActionBar,
  ProcessAgentCard,
  ProcessDescription,
  ProcessGuidance,
  ProcessItem,
  ProcessItemGroup,
} from "./ProcessItem";
import { ProcessFlow } from "./ProcessFlow";
import { PriorityBadge } from "./ProcessPriorities";
import { ProcessMiniCards, ProcessWorkBadge } from "./ProcessMiniCards";
import { ProcessRoleLine, ProcessRoleTag, UnassignedRoleNotice, type ProcessRoleEditing } from "./ProcessRoleAssign";
import { decidingRoles } from "./processApi";
import { PROCESS_END, currentItem } from "./processSelection";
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
  /** The state is fresh from the server, not a cached snapshot: the arrival centring waits for it. */
  fresh?: boolean;
  /** `onDone` runs once the server accepted the action. */
  onAction: (action: ProcessActionInput, onDone?: () => void) => void;
  /** Opens the editor on the project's draft. */
  onAdjust?: () => void;
  /** Opens the process's history, from the process card. */
  onShowHistory?: () => void;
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

const END = PROCESS_END;
/** Below this width the panel stands under the graph, full width, without a handle. */
const NARROW = "(max-width: 1100px)";
/** The address's query parameter naming the item open in the panel. */
const ITEM_PARAM = "item";
/** The air kept between a selected card and the edges of the visible graph, in pixels. */
const REVEAL_MARGIN = 24;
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
  fresh = true,
  onAction,
  onAdjust,
  onShowHistory,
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
  const items = workItems(definition);
  const priorityOf = (work: ProcessWork) => definition.priorities.find((level) => level.key === work.priority);
  // Every checkpoint, between phases or inside the work, with the work holding it.
  const placedCheckpoints = checkpointItems(definition);
  const allCheckpoints = placedCheckpoints.map((item) => item.checkpoint);

  // A phase, an activity, a checkpoint (their keys never clash) or the end, named in the
  // address; none while the panel is closed. A key the process no longer has opens nothing.
  const [params, setParams] = useSearchParams();
  const requested = params.get(ITEM_PARAM);
  const selected =
    requested &&
    (requested === END ||
      items.some((item) => item.work.key === requested) ||
      allCheckpoints.some((checkpoint) => checkpoint.key === requested))
      ? requested
      : null;
  const setSelected = (key: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (key) next.set(ITEM_PARAM, key);
        else next.delete(ITEM_PARAM);
        return next;
      },
      // Selecting is not a navigation: Back leaves the page rather than stepping through cards.
      { replace: true },
    );
  const stage = useRef<HTMLDivElement | null>(null);
  const strip = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  // Its body scrolled under its header, which then shows a divider.
  const [bodyScrolled, setBodyScrolled] = useState(false);
  // Over the graph, the panel's left edge resizes it; the graph keeps room for it.
  const narrow = useMediaQuery(NARROW);
  const resize = usePaneResize({
    storageKey: "process-detail:width",
    initialWidth: 400,
    minWidth: 320,
    maxWidth: 720,
    maxViewportFraction: 0.6,
    paneRef: panel,
  });
  // Whether the focus is in the panel: a panel removed with it leaves the focus on nothing.
  const panelFocused = useRef(false);
  // An item the process no longer has (an applied change removed it) closes the panel.
  // The focus the panel held goes to the graph rather than being lost.
  useEffect(() => {
    if (!requested || selected) return;
    setSelected(null);
    if (panelFocused.current) {
      panelFocused.current = false;
      stage.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested, selected]);
  // Opened by a person, the panel takes the focus on its title; the ring only follows the keyboard.
  const detailTitle = useRef<HTMLHeadingElement | null>(null);
  // The item whose title takes the focus once its panel shows, and how it was opened.
  const [focusDetail, setFocusDetail] = useState<{ key: string; by: "keyboard" | "pointer" } | null>(null);
  const graphCard = (key: string) =>
    [...(strip.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])].find((node) => node.dataset.item === key);

  // Arriving with the panel closed, the graph centres where the work stands, once the state
  // is fresh: a cached snapshot may show an earlier point of the work.
  const arrived = useRef(false);
  useLayoutEffect(() => {
    if (arrived.current || !fresh) return;
    arrived.current = true;
    const container = strip.current;
    const card = selected ? undefined : graphCard(currentItem(definition, state));
    if (container && card) centreCard(container, card);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  // The selected card is never left behind the panel: the graph scrolls it into the part
  // the panel leaves visible, and the panel follows a change of the selection.
  useLayoutEffect(() => {
    const container = strip.current;
    const card = selected ? graphCard(selected) : undefined;
    if (container && card) revealCard(container, card, panel.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    // The address may change after the request: the focus waits for the item's panel.
    if (!focusDetail || focusDetail.key !== selected) return;
    // A pointer leaves the page where it is; the ring only follows the keyboard.
    detailTitle.current?.focus({
      preventScroll: focusDetail.by === "pointer",
      focusVisible: focusDetail.by === "keyboard",
    } as FocusOptions);
    // Under the graph (a narrow screen), a click brings the panel into sight.
    const shown = panel.current;
    const graph = strip.current?.getBoundingClientRect();
    if (focusDetail.by === "pointer" && shown && graph && shown.getBoundingClientRect().top >= graph.bottom)
      shown.scrollIntoView({ block: "nearest" });
    setFocusDetail(null);
  }, [focusDetail, selected]);
  const inputFocus = () => (lastInputWasKeyboard() ? "keyboard" : "pointer");
  // A phase, a small card or a checkpoint opens its work in the panel, which takes the focus.
  const select = (key: string) => {
    if (key !== selected) setSelected(key);
    setFocusDetail({ key, by: inputFocus() });
  };
  // Closing gives the focus back to the selected card in the graph.
  const close = () => {
    const card = selected ? graphCard(selected) : undefined;
    setSelected(null);
    // Without a ring: the card was the selection, a ring around it would read as another one.
    card?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  };
  // Escape closes the panel from the graph or the panel, not from a field being typed in
  // nor from a dialog opened over the page.
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || !selected) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    if (target.isContentEditable || target.closest("input, textarea, select")) return;
    event.preventDefault();
    close();
  };

  // Wide enough, the panel stands beside the page, over the graph's end.
  const beside = !!selected && !narrow;

  const itemOf = new Map(items.map((item) => [item.work.key, item]));
  const number = (key: string) => itemOf.get(key)?.number;
  const workView = (key: string) => state.work[key] ?? NO_WORK_VIEW;
  const roleName = (key?: string) => definition.roles.find((role) => role.key === key)?.name ?? key;
  const roleNames = (keys: string[]) =>
    keys.length ? keys.map((key) => roleName(key)).join(", ") : t("rework.processes.editor.everyone");
  const deciding = decidingRoles(definition);
  const editing = readOnly ? undefined : roleEditing;
  const [editingRoles, setEditingRoles] = useState(false);
  // The roles stand on one line, so the card never grows: the line wraps those that do
  // not fit whole out of sight, and only counts them here, for the way to all of them.
  const rolesRow = useRef<HTMLDivElement | null>(null);
  const [hiddenRoles, setHiddenRoles] = useState(0);
  useLayoutEffect(() => {
    const row = rolesRow.current;
    if (!row) return;
    const count = () => {
      const tags = [...row.children];
      const first = tags[0]?.getBoundingClientRect();
      // The line is as tall as one role, whatever the type scale: the rest wrap below it.
      row.style.height = first ? `${first.height}px` : "";
      setHiddenRoles(tags.filter((tag) => tag.getBoundingClientRect().top > (first?.top ?? 0) + 0.5).length);
    };
    count();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(count);
    observer.observe(row);
    for (const tag of row.children) observer.observe(tag);
    return () => observer.disconnect();
  }, [definition.roles, roleAssignments]);
  const holders = (key: string) => roleAssignments[key] ?? [];
  // A decision waits while its role has no member: it says so, with a way to assign.
  const unassigned = (key: string | null | undefined) =>
    key && holders(key).length === 0 ? (
      <UnassignedRoleNotice role={{ key, name: roleName(key) ?? key }} editing={editing} />
    ) : null;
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
  const checkpointName = (key: string) => allCheckpoints.find((checkpoint) => checkpoint.key === key)?.name ?? key;
  // The checkpoints not decided Go that keep a phase or an activity locked, with all
  // the work below it; none for workable work.
  const lockedBy = (key: string) => workView(key).locked_by;
  const lockedText = (keys: string[]) =>
    t("rework.processes.project.locked", { names: keys.map(checkpointName).join(", ") });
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
  // Link or Unlink a deliverable: always open to a writer. Linking stands out, unlinking stays quiet.
  const linkButton = (linked: boolean, onClick: () => void) => (
    <IconButton
      variant="icon"
      size="medium"
      color={linked ? "on-surface-retreat" : "primary"}
      icon={{ category: "outlined", type: linked ? "link_off" : "add_link" }}
      title={t(linked ? "rework.processes.project.unlinkDocument" : "rework.processes.project.linkDocument")}
      disabled={busy}
      onClick={onClick}
    />
  );
  // Open a linked document, wherever its link shows: an input, a deliverable, a requirement.
  const openButton = (documentId: string, fileName?: string) =>
    onOpenDocument && (
      <button type="button" className={styles.textAction} onClick={() => onOpenDocument(documentId, fileName)}>
        {t("rework.processes.project.openDocument")}
      </button>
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
        data-locked={locks.length > 0 || undefined}
      >
        <button
          type="button"
          className={styles.phaseMain}
          data-item={phase.key}
          aria-pressed={selected === phase.key}
          // Its cards show the progress; the button says it in words, in steps: its
          // activities and its checkpoints.
          aria-label={[
            t("rework.processes.editor.phase", { number: number(phase.key) }),
            phase.name,
            ...(phase.priority ? [priorityOf(phase)?.name] : []),
            locks.length > 0 ? locked : t(`rework.processes.phaseStatus.${status}`),
            ...(isLeaf(phase) ? [] : [t("rework.processes.project.progress", { done: view.done, total: view.total })]),
          ].join(", ")}
          onClick={() => select(phase.key)}
        >
          <span className={styles.cardHead}>
            <span className={styles.cardKicker} data-status={status}>
              {t("rework.processes.editor.phase", { number: number(phase.key) })}
            </span>
            <ProcessWorkBadge
              status={status}
              label={t(`rework.processes.phaseStatus.${status}`)}
              lock={locks.length > 0 ? locked : undefined}
            />
          </span>
          <span className={styles.cardName}>{phase.name}</span>
          <PriorityBadge level={priorityOf(phase)} />
        </button>
        {!isLeaf(phase) && (
          <ProcessMiniCards
            priorityOf={priorityOf}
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
    return (
      <>
        {view.after.length > 0 && (
          <span className={styles.meta}>{t("rework.processes.project.after", { numbers: view.after.join(", ") })}</span>
        )}
        {renderLockNotice(locks)}
      </>
    );
  };

  // A phase's or an activity's wiki page, beside the close button: open it, or create
  // it for a writer.
  const renderWikiAction = (work: ProcessWork) => {
    const wikiPage = workView(work.key).wiki_page_id;
    const open = wikiPage && onOpenWikiPage;
    if (!open && (wikiPage || !onCreateActivityPage || readOnly)) return null;
    const label = t(open ? "rework.processes.project.wikiPage" : "rework.processes.project.createWikiPage");
    return (
      <IconButton
        variant="icon"
        size="small"
        color="on-surface-retreat"
        icon={{ category: "outlined", type: open ? "article" : "add" }}
        title={label}
        aria-label={label}
        disabled={!open && busy}
        onClick={() => (open ? onOpenWikiPage(wikiPage) : onCreateActivityPage?.(work.key))}
      />
    );
  };

  // What a person works on in a leaf: its inputs, agents and deliverables, then its
  // buttons. A leaf behind a checkpoint not decided Go can be read, never worked on:
  // no buttons, no agent, no link.
  const renderLeafBody = (work: ProcessWork) => {
    const locked = lockedBy(work.key).length > 0;
    const view = workView(work.key);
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
                <ProcessItem
                  key={input.reference}
                  icon="description"
                  name={name}
                  pending={!input.available}
                  // A deliverable input shares its producer's link; a `document:` input is fixed.
                  action={
                    linkable && canWork
                      ? documentId
                        ? onUnlinkDeliverable && linkButton(true, () => onUnlinkDeliverable(key))
                        : onLinkDeliverable &&
                          linkButton(false, () => onLinkDeliverable(key, kind === "expected" ? work.key : undefined))
                      : undefined
                  }
                >
                  {!documentId && <span className={styles.meta}>{t("rework.processes.project.inputMissing")}</span>}
                  {documentId && !input.available && (
                    <span className={styles.meta}>{t("rework.processes.project.inputPending")}</span>
                  )}
                  {documentId && fileName && (
                    <span className={styles.meta}>{t("rework.processes.project.linked", { name: fileName })}</span>
                  )}
                  {documentId && openButton(documentId, fileName)}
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
                    action={
                      canWork
                        ? linked
                          ? onUnlinkDeliverable && linkButton(true, () => onUnlinkDeliverable(deliverable.key))
                          : onLinkDeliverable && linkButton(false, () => onLinkDeliverable(deliverable.key))
                        : undefined
                    }
                  >
                    {linked && (
                      <span className={styles.meta}>
                        {t("rework.processes.project.linked", { name: link.document_name ?? "" })}
                      </span>
                    )}
                    {linked && openButton(link.document_id ?? "", link.document_name ?? undefined)}
                  </ProcessItem>
                );
              })}
            </ProcessItemGroup>
          </div>
        )}
      </>
    );
  };

  // Skip on the left, Finish on the right; once done or skipped, only Reopen.
  const renderLeafActions = (work: ProcessWork) => {
    const view = workView(work.key);
    const buttons = readOnly ? [] : ACTIVITY_BUTTONS.filter(({ action }) => view.actions.includes(action));
    if (!buttons.length) return null;
    return (
      <ProcessActionBar>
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
      </ProcessActionBar>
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
        data-item={checkpoint.key}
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

  // The selected phase or activity, else the selected checkpoint.
  const selectedWork = selected ? itemOf.get(selected) : undefined;
  const selectedCheckpoint = placedCheckpoints.find((item) => item.checkpoint.key === selected)?.checkpoint;
  const finals = definition.completion?.deliverables.length
    ? definition.completion.deliverables
    : [...deliverables.keys()];
  const stoppedBy = allCheckpoints.find((checkpoint) => state.checkpoints[checkpoint.key]?.status === "no_go");
  // A deciding role without a member: its checkpoints wait for one.
  const unassignedDeciders = (checkpoints: ProcessCheckpoint[]) =>
    [...new Set(checkpoints.flatMap((checkpoint) => checkpoint.by))].map((role) => (
      <Fragment key={role}>{unassigned(role)}</Fragment>
    ));

  const closeButton = (
    <IconButton
      variant="icon"
      size="small"
      color="on-surface-retreat"
      icon={{ category: "outlined", type: "close" }}
      title={t("rework.processes.project.closeDetail")}
      aria-label={t("rework.processes.project.closeDetail")}
      onClick={close}
    />
  );

  // The checklist uses the same server actions as Finish and Reopen in the detail.
  const renderChecklist = (work: ProcessWork) => (
    <ul className={styles.checklist}>
      {work.activities.map((child) => {
        const { key } = child;
        const { status, actions } = workView(key);
        const lock = lockOf(key);
        const checkable = isLeaf(child) && status !== "skipped" && !lock;
        const done = status === "done";
        const action = done ? "reopen_activity" : "finish_activity";
        const name = `${number(key)} ${child.name}`;
        return (
          <li key={key}>
            {checkable && (
              <Checkbox
                checked={done}
                aria-label={`${t(`rework.processes.actions.${action}`)} · ${name}`}
                disabled={readOnly || busy || !actions.includes(action)}
                onChange={() => act({ action, target: key })}
              />
            )}
            <button type="button" className={styles.textAction} onClick={() => select(key)}>
              {name}
            </button>
            <PriorityBadge level={priorityOf(child)} />
            {(!checkable || status === "in_progress") && (
              <ProcessWorkBadge status={status} label={t(`rework.processes.activityStatus.${status}`)} lock={lock} />
            )}
          </li>
        );
      })}
    </ul>
  );

  const renderWorkDetail = (work: ProcessWork, number: string, isPhase: boolean) => {
    const view = workView(work.key);
    const leaf = isLeaf(work);
    // Work the process does not describe yet is still run and finished like the rest.
    const sparse =
      leaf &&
      !work.description &&
      !work.guidance?.trim() &&
      work.agent.length === 0 &&
      work.deliverables.length === 0 &&
      work.inputs.length === 0;
    return (
      <>
        <div className={styles.detailHead}>
          <span className={styles.phaseNumber} aria-hidden="true">
            {number}
          </span>
          <div className={styles.detailTitle}>
            {/* The kicker and the status share a line: the title stands alone. */}
            <span className={styles.phaseTitleLine}>
              {/* A phase is named by its kind alone: its number is on its badge. */}
              <span className={styles.kicker}>
                {isPhase
                  ? t("rework.processes.editor.phaseKind")
                  : t("rework.processes.editor.activityNumber", { number })}
                {"required" in work && !work.required && ` · ${t("rework.processes.editor.optional")}`}
              </span>
              <PriorityBadge level={priorityOf(work)} />
              <StatusBadge
                label={t(`rework.processes.${isPhase ? "phaseStatus" : "activityStatus"}.${view.status}`)}
                tone={WORK_TONES[view.status]}
              />
            </span>
            <h2 ref={detailTitle} tabIndex={-1} className={styles.phaseName}>
              {work.name}
            </h2>
          </div>
        </div>
        <div className={styles.panelBody}>
          {work.description && <ProcessDescription text={work.description} />}
          {!leaf && (
            <span className={styles.meta}>
              {t("rework.processes.project.progress", { done: view.done, total: view.total })}
            </span>
          )}
          {renderWorkMeta(work, lockedBy(work.key))}
          {/* A checkpoint still to decide after this work waits for its deciders. */}
          {unassignedDeciders(
            allCheckpoints.filter(
              (checkpoint) => checkpoint.needs.includes(work.key) && !state.checkpoints[checkpoint.key]?.record,
            ),
          )}
          {/* Its own guidance only: the phase's is on the phase. Agents, who cannot
            navigate, read the whole chain. */}
          <ProcessGuidance key={work.key} text={work.guidance} />
          {leaf && sparse && (
            <span className={styles.description}>
              {t(isPhase ? "rework.processes.project.sparsePhase" : "rework.processes.project.sparseActivity")}
            </span>
          )}
          {leaf ? renderLeafBody(work) : renderChecklist(work)}
        </div>
        {leaf && renderLeafActions(work)}
      </>
    );
  };

  const renderDetail = () => {
    if (selectedWork) return renderWorkDetail(selectedWork.work, selectedWork.number, !selectedWork.ancestors.length);
    if (selectedCheckpoint)
      return (
        <CheckpointDetail
          // A new decision or a reopening starts the form afresh.
          key={`${selectedCheckpoint.key}:${state.checkpoints[selectedCheckpoint.key]?.status ?? "upcoming"}`}
          checkpoint={selectedCheckpoint}
          // It waits for the decisions it comes after, and while the work holding it is locked.
          locked={renderLockNotice(state.checkpoints[selectedCheckpoint.key]?.locked_by ?? [])}
          state={state}
          roleName={(key) => roleName(key) ?? key}
          deliverableName={(key) => deliverables.get(key)?.name ?? key}
          holders={holders}
          personName={personName}
          whyNot={(action) => whyNotAtCheckpoint(selectedCheckpoint, action)}
          notices={
            state.checkpoints[selectedCheckpoint.key]?.record ? undefined : unassignedDeciders([selectedCheckpoint])
          }
          bodyClassName={styles.panelBody}
          readOnly={readOnly}
          busy={busy}
          titleRef={detailTitle}
          linkButton={linkButton}
          onLinkDeliverable={onLinkDeliverable}
          onUnlinkDeliverable={onUnlinkDeliverable}
          openButton={openButton}
          // The detail is drawn afresh once the server accepted: focus goes back to its title.
          onDecide={(input, onDone) =>
            act(input, () => {
              onDone();
              setFocusDetail({ key: selectedCheckpoint.key, by: inputFocus() });
            })
          }
        />
      );
    return (
      <>
        <div className={styles.detailHead}>
          <div className={styles.detailTitle}>
            <span className={styles.kicker}>{t("rework.processes.project.end")}</span>
            <h2 ref={detailTitle} tabIndex={-1} className={styles.phaseName}>
              {t("rework.processes.project.endName")}
            </h2>
          </div>
        </div>
        <div className={styles.panelBody}>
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
                  {link?.document_id && openButton(link.document_id, link.document_name ?? undefined)}
                </ProcessItem>
              );
            })}
          </ProcessItemGroup>
        </div>
      </>
    );
  };
  const panelLabel = selectedWork
    ? selectedWork.work.name
    : (selectedCheckpoint?.name ?? t("rework.processes.project.endName"));

  return (
    // Escape closes the panel from anywhere on the page but a field or a dialog.
    <div className={styles.view} onKeyDown={closeOnEscape}>
      <div className={styles.main}>
        <section className={styles.summary} aria-label={t("rework.processes.project.process")}>
          <div className={styles.summaryMain}>
            <span className={styles.kicker}>{t("rework.processes.project.process")}</span>
            <span className={styles.summaryTitle}>
              <span className={styles.processName}>{definition.name}</span>
              <BetaBadge />
              <StatusBadge
                label={t(`rework.processes.processStatus.${state.status}`)}
                tone={PROCESS_TONES[state.status]}
              />
            </span>
            {definition.roles.length > 0 && (
              <div className={styles.rolesLine}>
                <div
                  ref={rolesRow}
                  className={styles.roles}
                  role="group"
                  aria-label={t("rework.processes.roles.title")}
                >
                  {definition.roles.map((role, index) => (
                    <ProcessRoleTag
                      key={role.key}
                      role={role}
                      decides={deciding.has(role.key)}
                      ids={holders(role.key)}
                      personName={personName}
                      hidden={index >= definition.roles.length - hiddenRoles}
                    />
                  ))}
                </div>
                {hiddenRoles > 0 ? (
                  <Button
                    size="small"
                    color="primary"
                    variant="text"
                    className={styles.rolesMore}
                    icon={{ category: "outlined", type: "group" }}
                    onClick={() => setEditingRoles(true)}
                  >
                    {t("rework.processes.roles.more", { count: hiddenRoles })}
                  </Button>
                ) : (
                  editing && (
                    <IconButton
                      variant="icon"
                      size="medium"
                      color="primary"
                      className={styles.rolesMore}
                      icon={{ category: "outlined", type: "group" }}
                      title={t("rework.processes.roles.edit")}
                      onClick={() => setEditingRoles(true)}
                    />
                  )
                )}
              </div>
            )}
          </div>
          <span className={styles.summaryActions}>
            {onShowHistory && (
              <Button
                size="small"
                color="primary"
                variant="outlined"
                icon={{ category: "outlined", type: "history" }}
                onClick={onShowHistory}
              >
                {t("rework.processes.journal.title")}
              </Button>
            )}
            {onAdjust && !readOnly && (
              <Button
                size="small"
                color="primary"
                variant="outlined"
                icon={{ category: "outlined", type: "edit" }}
                disabled={busy}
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

        {definition.roles.length > 0 && (
          <Dialog
            open={editingRoles}
            title={t(editing ? "rework.processes.roles.edit" : "rework.processes.roles.title")}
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

        {/* The graph fills the rest of the page and, the panel open, runs on under it to the
            page's edge; it can scroll its last cards out from under the panel. */}
        <div
          ref={stage}
          className={styles.stage}
          tabIndex={-1}
          style={beside ? { marginRight: `calc(-${resize.width}px - 2 * var(--spacing-m))` } : undefined}
        >
          <section
            ref={strip}
            className={styles.strip}
            aria-label={t("rework.processes.project.phases")}
            style={
              beside
                ? { paddingRight: `calc(${resize.width}px + 2 * var(--spacing-m) + var(--spacing-xl))` }
                : undefined
            }
          >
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
                        data-item={END}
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
          </section>
        </div>
      </div>
      {/* The selected item's work, beside the page from its top to its bottom, or under the
          graph on a narrow screen. */}
      {selected && (
        <div className={styles.side} style={narrow ? undefined : { width: resize.width }}>
          {!narrow && (
            <div
              className={styles.resizeHandle}
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={t("rework.processes.project.resizeDetail")}
              aria-valuenow={resize.width}
              aria-valuemin={resize.min}
              aria-valuemax={resize.max}
              data-dragging={resize.dragging || undefined}
              {...resize.handleProps}
            />
          )}
          <section
            ref={panel}
            className={styles.panel}
            data-scrolled={bodyScrolled || undefined}
            // Scroll events do not bubble: the body's is caught on its way down.
            onScrollCapture={(event) =>
              setBodyScrolled(event.target !== event.currentTarget && (event.target as HTMLElement).scrollTop > 0)
            }
            aria-label={panelLabel}
            onFocus={() => (panelFocused.current = true)}
            onBlur={() => (panelFocused.current = false)}
          >
            {/* Pinned to the panel's corner, over the header: the title keeps the width.
                First, so the keyboard meets them before the detail. */}
            <span className={styles.panelActions}>
              {selectedWork && renderWikiAction(selectedWork.work)}
              {closeButton}
            </span>
            {renderDetail()}
          </section>
        </div>
      )}
    </div>
  );
}

/** How far to scroll so the span [start, end] fits in [min, max]; its start first when it cannot fit. */
function scrollShift(start: number, end: number, min: number, max: number) {
  if (start < min) return start - min;
  if (end > max) return Math.min(end - max, start - min);
  return 0;
}

/** Scrolls the graph so a card stands at its centre, as far as the graph's edges allow. */
function centreCard(container: HTMLElement, card: HTMLElement) {
  const box = container.getBoundingClientRect();
  const target = card.getBoundingClientRect();
  container.scrollLeft += (target.left + target.right - box.left - box.right) / 2;
  container.scrollTop += (target.top + target.bottom - box.top - box.bottom) / 2;
}

/** Scrolls the graph so a card stands whole in the part the panel leaves visible, or its
 *  start when it is wider. Only a panel over the graph hides cards; under it, none. */
function revealCard(container: HTMLElement, card: HTMLElement, panel: HTMLElement | null) {
  const box = container.getBoundingClientRect();
  let right = box.right;
  const covered = panel?.getBoundingClientRect();
  if (
    covered &&
    covered.left < box.right &&
    covered.right > box.left &&
    covered.top < box.bottom &&
    covered.bottom > box.top
  )
    right = Math.min(right, covered.left);
  const target = card.getBoundingClientRect();
  container.scrollLeft += scrollShift(target.left, target.right, box.left + REVEAL_MARGIN, right - REVEAL_MARGIN);
  container.scrollTop += scrollShift(target.top, target.bottom, box.top + REVEAL_MARGIN, box.bottom - REVEAL_MARGIN);
}
