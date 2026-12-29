// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The view emits edits on the YAML document, the editor's single source of truth.
// Nested activities and checkpoints use the same flow as the project.

import { Fragment, useState } from "react";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useTranslation } from "react-i18next";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { ProcessPriorities, PriorityBadge } from "./ProcessPriorities";
import { StepForm } from "./StepForm";
import Button from "@shared/atoms/Button/Button";
import Chip from "@shared/atoms/Chip/Chip";
import IconButton from "@shared/atoms/IconButton/IconButton";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
import { ProcessAgentBrief } from "./ProcessAgentBrief";
import { ProcessFlow } from "./ProcessFlow";
import { ProcessAgentChip, ProcessItem, ProcessItemGroup } from "./ProcessItem";
import {
  activityColumns,
  allCheckpoints,
  flowColumns,
  isLeaf,
  resolveAgent,
  workItems,
  type ProcessCheckpoint,
  type ProcessDefinition,
  type ProcessPhase,
  type ProcessStep,
  type ProcessViewEdit,
  type ProcessWork,
  type ProcessWorkItem,
} from "./processYaml";
import type { ResolvedProcessAgent } from "./processTypes";
import styles from "./ProcessEditorView.module.css";

export interface ProcessEditorViewProps {
  definition: ProcessDefinition;
  /** Agents the refs point at, by ref; `process/` refs fall back to the YAML `agents[]`. */
  agents: Record<string, ResolvedProcessAgent>;
  readOnly?: boolean;
  onEdit: (edit: ProcessViewEdit) => void;
}

export function ProcessEditorView({ definition, agents, readOnly = false, onEdit }: ProcessEditorViewProps) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState<ProcessWork | null>(null);
  const roles: SelectOption<string>[] = definition.roles.map((role) => ({
    value: role.key,
    key: role.key,
    label: role.name,
  }));
  const items = workItems(definition);
  const { priorities } = definition;
  const firstActivity = items.find((item) => item.ancestors.length === 1)?.work;
  const itemOf = new Map(items.map((item) => [item.work.key, item]));
  const checkpoints = allCheckpoints(definition);
  // The name of a phase, an activity or a checkpoint, at any level.
  const stepName = new Map(
    [...items.map((item) => item.work), ...checkpoints].map((step) => [step.key, step.name] as const),
  );
  const deliverableName = new Map(
    [...items.map((item) => item.work), ...checkpoints].flatMap((producer) =>
      producer.deliverables.map((item) => [item.key, item.name] as const),
    ),
  );
  const number = (key: string) => itemOf.get(key)?.number;
  const roleName = (key: string) => definition.roles.find((role) => role.key === key)?.name ?? key;
  // The brief of a `process/` agent to create; a team agent reference has none.
  const briefs = new Map<string, string>(
    definition.agents.flatMap((spec) =>
      spec.brief && !spec.team_agent ? [[`process/${spec.key}`, spec.brief] as const] : [],
    ),
  );

  const removeWork = (work: ProcessWork) => {
    const title = t("rework.processes.editor.deleteWork", { name: work.name });
    return (
      <IconButton
        variant="icon"
        size="small"
        color="on-surface-retreat"
        icon={{ category: "outlined", type: "delete" }}
        title={title}
        aria-label={title}
        onClick={() => setRemoving(work)}
      />
    );
  };
  // Never leave a decision with no predecessor or a group of only optional activities.
  const removalBlock = () => {
    if (!removing) return;
    const ancestors = itemOf.get(removing.key)?.ancestors ?? [];
    const parent = ancestors[ancestors.length - 1];
    if (!parent && definition.phases.length === 1) return t("rework.processes.editor.lastPhase");
    if (
      parent &&
      parent.activities.length > 1 &&
      !parent.activities.some((a) => a.key !== removing.key && a.required)
    ) {
      return t("rework.processes.editor.lastRequired");
    }
    const blocked = (parent ?? definition).checkpoints.find(
      (c) => !removing.needs.length && c.needs.length === 1 && c.needs[0] === removing.key,
    );
    if (blocked) return t("rework.processes.editor.orphan", { name: blocked.name });
  };
  const block = removalBlock();

  // Who carries the work and, for an activity, the ones beside it that come first.
  const renderWorkMeta = (work: ProcessWork, ordered: boolean, className = styles.description) => {
    const people = [
      work.owner && t("rework.processes.project.owner", { role: roleName(work.owner) }),
      work.contributors.length > 0 &&
        t("rework.processes.project.contributors", { roles: work.contributors.map(roleName).join(", ") }),
      ordered &&
        work.needs.length > 0 &&
        t("rework.processes.project.after", {
          numbers: work.needs.map((key) => number(key) ?? stepName.get(key) ?? key).join(", "),
        }),
    ].filter(Boolean);
    return people.length > 0 ? <span className={className}>{people.join(" · ")}</span> : null;
  };

  // A leaf's advised agents and deliverables.
  const renderResources = (work: ProcessWork) => {
    const resolved = work.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    if (resolved.length === 0 && work.deliverables.length === 0) return null;
    return (
      <div className={styles.activityBody}>
        <ProcessItemGroup label={t("rework.processes.editor.agents", { count: resolved.length })}>
          {resolved.map((agent) => (
            <ProcessItem
              key={agent.ref}
              icon="smart_toy"
              name={agent.display_name}
              chip={<ProcessAgentChip agent={agent} context="editor" />}
              secondary={agent.description}
              removeLabel={t("rework.processes.editor.remove", { name: agent.display_name })}
              onRemove={
                readOnly ? undefined : () => onEdit({ kind: "remove_agent", activityKey: work.key, ref: agent.ref })
              }
            >
              {briefs.has(agent.ref) && (
                <ProcessAgentBrief name={agent.display_name} brief={briefs.get(agent.ref) ?? ""} />
              )}
            </ProcessItem>
          ))}
        </ProcessItemGroup>
        <ProcessItemGroup label={t("rework.processes.editor.deliverables")}>
          {work.deliverables.map((deliverable) => (
            <ProcessItem
              key={deliverable.key}
              icon="description"
              name={deliverable.name}
              secondary={deliverable.description}
              removeLabel={t("rework.processes.editor.remove", { name: deliverable.name })}
              onRemove={
                readOnly
                  ? undefined
                  : () =>
                      onEdit({
                        kind: "remove_deliverable",
                        producerKey: work.key,
                        deliverableKey: deliverable.key,
                      })
              }
            />
          ))}
        </ProcessItemGroup>
      </div>
    );
  };

  // An activity, and under it the activities and checkpoints it holds, drawn as a flow.
  const renderActivity = (item: ProcessWorkItem) => {
    const work = item.work;
    const holder = item.ancestors[item.ancestors.length - 1];
    return (
      <article
        key={work.key}
        className={isLeaf(work) ? `${styles.activity} ${styles.leaf}` : styles.activity}
        aria-label={`${item.number} ${work.name}`}
      >
        <div className={styles.activityHead}>
          <div className={styles.activityTitle}>
            <span className={`${styles.kicker} ${styles.levelKicker}`}>
              {t("rework.processes.editor.activityNumber", { number: item.number })}
              {"required" in work && !work.required && ` · ${t("rework.processes.editor.optional")}`}
            </span>
            <span className={styles.activityName}>{work.name}</span>
            <PriorityBadge level={priorities.find((level) => level.key === work.priority)} />
            {work.description && <span className={styles.activityDescription}>{work.description}</span>}
            {renderWorkMeta(work, true)}
          </div>
          {!readOnly && (
            <div
              className={styles.stepActions}
              data-tour={work === firstActivity ? TOUR_ANCHORS.processActivity : undefined}
            >
              <StepForm priorities={priorities} step={work} parent={holder} onEdit={onEdit} />
              {removeWork(work)}
            </div>
          )}
        </div>
        {isLeaf(work) ? renderResources(work) : renderChildren(work)}
        {!readOnly && item.ancestors.length < 2 && (
          <div>
            <StepForm priorities={priorities} parent={work} onEdit={onEdit} />
          </div>
        )}
        {/* Between activities: only where another activity beside it comes after it. */}
        {holder?.activities.some((sibling) => sibling.needs.includes(work.key)) &&
          renderAddCheckpoint(work, holder.checkpoints)}
      </article>
    );
  };
  // A phase's or an activity's activities and checkpoints, left to right in their order.
  // It scrolls sideways when wider than its card: reachable from the keyboard.
  const renderChildren = (work: ProcessWork) => (
    <div
      className={styles.children}
      tabIndex={0}
      role="group"
      aria-label={t("rework.processes.editor.activityFlow", { name: work.name })}
    >
      <ProcessFlow
        diamonds={false}
        columns={activityColumns(work).map((column) =>
          column.map((step) => {
            const item = step.kind === "activity" ? itemOf.get(step.key) : undefined;
            return step.kind === "checkpoint"
              ? {
                  key: step.key,
                  node: renderCheckpoint(step.checkpoint, work.activities, work.checkpoints),
                  checkpoint: true,
                }
              : { key: step.key, node: item ? renderActivity(item) : null };
          }),
        )}
      />
    </div>
  );

  // After a phase, an activity or a checkpoint that no checkpoint beside it comes
  // after: a way to put one right after it.
  const renderAddCheckpoint = (work: { key: string; name: string }, besides: ProcessCheckpoint[]) =>
    readOnly || besides.some((checkpoint) => checkpoint.needs.includes(work.key)) ? null : (
      <div className={styles.checkpoint}>
        <span className={styles.checkpointHint}>{t("rework.processes.editor.noCheckpoint", { name: work.name })}</span>
        <Button
          size="small"
          color="primary"
          variant="text"
          icon={{ category: "outlined", type: "add" }}
          aria-label={t("rework.processes.editor.addCheckpointAfter", { name: work.name })}
          onClick={() =>
            onEdit({
              kind: "add_checkpoint",
              after: work.key,
              name: t("rework.processes.editor.checkpointDefaultName"),
            })
          }
        >
          {t("rework.processes.editor.addCheckpoint")}
        </Button>
      </div>
    );

  // A checkpoint, between phases or between activities: what it comes after, its
  // deciders, criteria, the documents presented to it and those it produces; beside
  // the work and checkpoints of its level, another checkpoint can follow it.
  const renderCheckpoint = (checkpoint: ProcessCheckpoint, works: ProcessWork[], besides: ProcessCheckpoint[]) => {
    const free = roles.filter((role) => !checkpoint.by.includes(role.value));
    const setBy = (roleKeys: string[]) =>
      onEdit({ kind: "set_checkpoint_by", checkpointKey: checkpoint.key, roleKeys });
    return (
      <section
        key={checkpoint.key}
        className={`${styles.checkpoint} ${styles.checkpointStep}`}
        aria-label={checkpoint.name}
      >
        <span className={styles.checkpointTitle}>
          <span className={styles.kicker}>{t("rework.processes.checkpoint.title")}</span>
          <span className={styles.checkpointName}>{checkpoint.name}</span>
          <span className={styles.checkpointHint}>
            {t("rework.processes.checkpoint.after", {
              phases: checkpoint.needs.map((key) => stepName.get(key) ?? key).join(` ${t("rework.processes.and")} `),
            })}
          </span>
        </span>
        {!readOnly && (
          <div className={styles.stepActions}>
            <StepForm step={checkpoint} onEdit={onEdit} />
            <IconButton
              variant="icon"
              size="medium"
              color="on-surface-retreat"
              icon={{ category: "outlined", type: "delete" }}
              title={t("rework.processes.editor.removeCheckpoint", { name: checkpoint.name })}
              aria-label={t("rework.processes.editor.removeCheckpoint", { name: checkpoint.name })}
              onClick={() => onEdit({ kind: "remove_checkpoint", checkpointKey: checkpoint.key })}
            />
          </div>
        )}
        <div className={styles.checkpointBody}>
          {checkpoint.description && <span className={styles.description}>{checkpoint.description}</span>}
          <span className={styles.kicker}>{t("rework.processes.checkpoint.deciders")}</span>
          <div className={styles.deciders}>
            {checkpoint.by.map((key) => {
              const name = roles.find((role) => role.value === key)?.label ?? key;
              return (
                <Chip
                  key={key}
                  label={name}
                  onRemove={readOnly ? undefined : () => setBy(checkpoint.by.filter((item) => item !== key))}
                  removeAriaLabel={t("rework.processes.editor.remove", { name })}
                />
              );
            })}
            {checkpoint.by.length === 0 && (
              <span className={styles.checkpointHint}>{t("rework.processes.editor.everyone")}</span>
            )}
            {!readOnly && free.length > 0 && (
              <div className={styles.smallSelect}>
                <Select<string>
                  size="xs"
                  compact
                  placeholder={t("rework.processes.editor.addDecider")}
                  ariaLabel={t("rework.processes.editor.addDeciderTo", { name: checkpoint.name })}
                  options={free}
                  onChange={(value) => setBy([...checkpoint.by, value])}
                />
              </div>
            )}
          </div>
          {checkpoint.criteria.length > 0 && (
            <>
              <span className={styles.kicker}>{t("rework.processes.checkpoint.criteria")}</span>
              <ul className={styles.criteria}>
                {checkpoint.criteria.map((criterion) => (
                  <li key={criterion}>{criterion}</li>
                ))}
              </ul>
            </>
          )}
          {checkpoint.requires.length > 0 && (
            <>
              <span className={styles.kicker}>{t("rework.processes.checkpoint.requires")}</span>
              <span className={styles.checkpointHint}>
                {checkpoint.requires.map((key) => deliverableName.get(key) ?? key).join(", ")}
              </span>
            </>
          )}
          {checkpoint.deliverables.length > 0 && (
            <ProcessItemGroup label={t("rework.processes.editor.deliverables")}>
              {checkpoint.deliverables.map((deliverable) => (
                <ProcessItem
                  key={deliverable.key}
                  icon="description"
                  name={deliverable.name}
                  secondary={deliverable.description}
                  removeLabel={t("rework.processes.editor.remove", { name: deliverable.name })}
                  onRemove={
                    readOnly
                      ? undefined
                      : () =>
                          onEdit({
                            kind: "remove_deliverable",
                            producerKey: checkpoint.key,
                            deliverableKey: deliverable.key,
                          })
                  }
                />
              ))}
            </ProcessItemGroup>
          )}
        </div>
        {/* Only where work beside it comes after it: a checkpoint then stands between. */}
        {works.some((work) => work.needs.includes(checkpoint.key)) && renderAddCheckpoint(checkpoint, besides)}
      </section>
    );
  };

  const renderPhase = (phase: ProcessPhase) => (
    <section key={phase.key} className={styles.phase} aria-label={phase.name}>
      <div className={styles.phaseHead}>
        <span className={styles.phaseNumber} aria-hidden="true">
          {number(phase.key)}
        </span>
        <span className={styles.phaseTitle}>
          <span className={`${styles.kicker} ${styles.levelKicker}`}>
            {t("rework.processes.editor.phase", { number: number(phase.key) })}
            {phase.optional && ` · ${t("rework.processes.editor.optional")}`}
          </span>
          <span className={styles.phaseName}>{phase.name}</span>
          <PriorityBadge level={priorities.find((level) => level.key === phase.priority)} />
        </span>
        <span className={styles.after}>
          {phase.needs.length === 0
            ? t("rework.processes.editor.noNeeds")
            : t("rework.processes.editor.after", {
                phases: phase.needs.map((key) => stepName.get(key) ?? key).join(` ${t("rework.processes.and")} `),
              })}
        </span>
        {!readOnly && (
          <div
            className={styles.stepActions}
            data-tour={phase === definition.phases[0] ? TOUR_ANCHORS.processPhase : undefined}
          >
            <StepForm priorities={priorities} step={phase} onEdit={onEdit} />
            {removeWork(phase)}
          </div>
        )}
        {phase.description && <span className={styles.phaseDescription}>{phase.description}</span>}
        {renderWorkMeta(phase, false, styles.phaseDescription)}
      </div>
      <div className={styles.phaseBody}>
        {/* A phase without activities carries its own agents and deliverables. */}
        {isLeaf(phase) ? renderResources(phase) : renderChildren(phase)}
        {!readOnly && (
          <div data-tour={phase === definition.phases[0] ? TOUR_ANCHORS.processAddActivity : undefined}>
            <StepForm priorities={priorities} parent={phase} onEdit={onEdit} />
          </div>
        )}
        {renderAddCheckpoint(phase, definition.checkpoints)}
      </div>
    </section>
  );
  const renderStep = (step: ProcessStep) =>
    step.kind === "phase"
      ? renderPhase(step.phase)
      : renderCheckpoint(step.checkpoint, definition.phases, definition.checkpoints);

  return (
    <div className={styles.view}>
      {!readOnly && (
        <div className={styles.toolbar}>
          <ProcessPriorities levels={priorities} items={items} onEdit={onEdit} />
          <StepForm priorities={priorities} count={definition.phases.length} onEdit={onEdit} />
        </div>
      )}
      {definition.roles.length > 0 && (
        <div className={styles.roles}>
          <span className={styles.rolesLabel}>{t("rework.processes.editor.roles")}</span>
          {definition.roles.map((role) => (
            <Chip key={role.key} label={role.name} title={role.description ?? undefined} />
          ))}
        </div>
      )}
      <span className={styles.hint}>{t("rework.processes.editor.unordered")}</span>
      {removing && (
        <ConfirmationDialog
          open
          title={t("rework.processes.editor.deleteWork", { name: removing.name })}
          message={block ?? t("rework.processes.editor.deleteWorkMessage")}
          criticalAction
          confirmLabel={t("common.delete")}
          cancelLabel={t("common.cancel")}
          confirmDisabled={readOnly || !!block}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            if (block || readOnly) return;
            onEdit({ kind: "remove_work", key: removing.key });
            setRemoving(null);
          }}
        />
      )}
      {flowColumns(definition).map((column, index) => (
        <Fragment key={column[0].key}>
          {index > 0 && <span className={styles.link} aria-hidden="true" />}
          {column.length > 1 ? (
            <div className={styles.parallel}>
              <span className={styles.parallelLabel}>{t("rework.processes.editor.parallel")}</span>
              <div className={styles.parallelRow}>{column.map(renderStep)}</div>
            </div>
          ) : (
            renderStep(column[0])
          )}
        </Fragment>
      ))}
    </div>
  );
}
