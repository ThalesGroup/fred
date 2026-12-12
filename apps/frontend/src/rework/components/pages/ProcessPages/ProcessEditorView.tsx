// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The editor's Vue tab (F3). It draws the parsed YAML and emits edits; the page
// applies them with `applyProcessEdit` so the YAML stays the only source. It
// only sets the essentials (who validates); the rest is kept as written.

import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
import { ProcessAgentBrief } from "./ProcessAgentBrief";
import { ProcessAgentChip, ProcessItem, ProcessItemGroup } from "./ProcessItem";
import {
  phaseColumns,
  resolveAgent,
  type ProcessActivity,
  type ProcessDefinition,
  type ProcessPhase,
  type ProcessViewEdit,
  activityNumbers,
} from "./processYaml";
import type { ResolvedProcessAgent } from "./processTypes";
import styles from "./ProcessEditorView.module.css";

// Select values cannot be null: this one stands for "no role" (everyone / nobody).
const NO_ROLE = "";

export interface ProcessEditorViewProps {
  definition: ProcessDefinition;
  /** Agents the refs point at, by ref; `process/` refs fall back to the YAML `agents[]`. */
  agents: Record<string, ResolvedProcessAgent>;
  readOnly?: boolean;
  onEdit: (edit: ProcessViewEdit) => void;
}

export function ProcessEditorView({ definition, agents, readOnly = false, onEdit }: ProcessEditorViewProps) {
  const { t } = useTranslation();
  const roles: SelectOption<string>[] = definition.roles.map((role) => ({
    value: role.key,
    key: role.key,
    label: role.name,
  }));
  const phaseName = new Map(definition.phases.map((phase) => [phase.key, phase.name]));
  const number = new Map(definition.phases.map((phase, index) => [phase.key, index + 1]));
  const activityNumber = activityNumbers(definition);
  // The brief of a `process/` agent to create; a team agent reference has none.
  const briefs = new Map<string, string>(
    definition.agents.flatMap((spec) =>
      spec.brief && !spec.team_agent ? [[`process/${spec.key}`, spec.brief] as const] : [],
    ),
  );

  const renderActivity = (activity: ProcessActivity) => {
    const resolved = activity.agent.map((ref) => resolveAgent(ref, agents, definition.agents));
    return (
      <article key={activity.key} className={styles.activity} aria-label={activity.name}>
        <div className={styles.activityHead}>
          <div className={styles.activityTitle}>
            <span className={`${styles.kicker} ${styles.levelKicker}`}>
              {t("rework.processes.editor.activityNumber", { number: activityNumber.get(activity.key) })}
              {!activity.required && ` · ${t("rework.processes.editor.optional")}`}
            </span>
            <span className={styles.activityName}>{activity.name}</span>
            {activity.description && <span className={styles.activityDescription}>{activity.description}</span>}
          </div>
          <div className={styles.validation}>
            <span className={styles.kicker}>{t("rework.processes.editor.validation")}</span>
            <div className={styles.smallSelect}>
              <Select<string>
                size="xs"
                compact
                disabled={readOnly}
                ariaLabel={t("rework.processes.editor.reviewByLabel", { activity: activity.name })}
                value={activity.review_by ?? NO_ROLE}
                options={[{ value: NO_ROLE, key: "none", label: t("rework.processes.editor.nobody") }, ...roles]}
                onChange={(value) =>
                  onEdit({ kind: "set_review_by", activityKey: activity.key, roleKey: value || null })
                }
              />
            </div>
          </div>
        </div>
        <div className={styles.activityBody}>
          <ProcessItemGroup
            label={t("rework.processes.editor.agents", { count: resolved.length })}
            empty={t("rework.processes.editor.noAgent")}
          >
            {resolved.map((agent) => (
              <ProcessItem
                key={agent.ref}
                icon="smart_toy"
                name={agent.display_name}
                chip={<ProcessAgentChip agent={agent} context="editor" />}
                secondary={agent.description}
                removeLabel={t("rework.processes.editor.remove", { name: agent.display_name })}
                onRemove={
                  readOnly
                    ? undefined
                    : () => onEdit({ kind: "remove_agent", activityKey: activity.key, ref: agent.ref })
                }
              >
                {briefs.has(agent.ref) && (
                  <ProcessAgentBrief name={agent.display_name} brief={briefs.get(agent.ref) ?? ""} />
                )}
              </ProcessItem>
            ))}
          </ProcessItemGroup>
          <ProcessItemGroup
            label={t("rework.processes.editor.deliverables")}
            empty={t("rework.processes.editor.noDeliverable")}
          >
            {activity.deliverables.map((deliverable) => (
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
                          activityKey: activity.key,
                          deliverableKey: deliverable.key,
                        })
                }
              />
            ))}
          </ProcessItemGroup>
        </div>
      </article>
    );
  };

  const renderPhase = (phase: ProcessPhase) => (
    <section key={phase.key} className={styles.phase} aria-label={phase.name}>
      <div className={styles.phaseHead}>
        <span className={styles.phaseNumber} aria-hidden="true">
          {number.get(phase.key)}
        </span>
        <span className={styles.phaseTitle}>
          <span className={`${styles.kicker} ${styles.levelKicker}`}>
            {t("rework.processes.editor.phase", { number: number.get(phase.key) })}
            {phase.optional && ` · ${t("rework.processes.editor.optional")}`}
          </span>
          <span className={styles.phaseName}>{phase.name}</span>
        </span>
        <span className={styles.after}>
          {phase.needs.length === 0
            ? t("rework.processes.editor.noNeeds")
            : t("rework.processes.editor.after", {
                phases: phase.needs.map((key) => phaseName.get(key) ?? key).join(` ${t("rework.processes.and")} `),
              })}
        </span>
        {phase.description && <span className={styles.phaseDescription}>{phase.description}</span>}
      </div>
      <div className={styles.phaseBody}>
        {phase.activities.map(renderActivity)}
        <div className={styles.gate}>
          <span className={styles.kicker}>{t("rework.processes.editor.gate")}</span>
          <div className={styles.gateSelect}>
            <Select<string>
              size="xs"
              compact
              disabled={readOnly}
              ariaLabel={t("rework.processes.editor.gateLabel", { phase: phase.name })}
              value={phase.gate?.by ?? NO_ROLE}
              options={[{ value: NO_ROLE, key: "everyone", label: t("rework.processes.editor.everyone") }, ...roles]}
              onChange={(value) => onEdit({ kind: "set_gate_by", phaseKey: phase.key, roleKey: value || null })}
            />
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <div className={styles.view}>
      {definition.roles.length > 0 && (
        <div className={styles.roles}>
          <span className={styles.rolesLabel}>{t("rework.processes.editor.roles")}</span>
          {definition.roles.map((role) => (
            <Chip key={role.key} label={role.name} title={role.description ?? undefined} />
          ))}
        </div>
      )}
      <span className={styles.hint}>{t("rework.processes.editor.unordered")}</span>
      {phaseColumns(definition).map((column, index) => (
        <Fragment key={column[0].key}>
          {index > 0 && <span className={styles.link} aria-hidden="true" />}
          {column.length > 1 ? (
            <div className={styles.parallel}>
              <span className={styles.parallelLabel}>{t("rework.processes.editor.parallel")}</span>
              <div className={styles.parallelRow}>{column.map(renderPhase)}</div>
            </div>
          ) : (
            renderPhase(column[0])
          )}
        </Fragment>
      ))}
    </div>
  );
}
