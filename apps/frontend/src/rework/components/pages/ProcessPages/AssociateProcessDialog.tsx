// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import SelectableCard from "@shared/molecules/SelectableCard/SelectableCard";
import { ProcessItem } from "./ProcessItem";
import { ProcessRolePicker, unassignedRoles } from "./ProcessRolePicker";
import type { AvailableProcess, ProcessMember, ProcessRoleAssignments } from "./processTypes";
import styles from "./ProcessDialogs.module.css";

export interface AssociateProcessInput {
  definition_id: string;
  version: number;
  role_assignments: ProcessRoleAssignments;
  /** Keys of the `process/` agents still listed: the server creates them in the project. */
  create_agents: string[];
}

export interface AssociateProcessDialogProps {
  open: boolean;
  /** Published processes of the project's teams, latest version each. */
  options: AvailableProcess[];
  /**
   * The project's own process, written in the editor: the dialog only confirms
   * its roles and agents, without the list of team processes.
   */
  process?: AvailableProcess;
  /** Project members who can be given a role. */
  members: ProcessMember[];
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: string;
  onCancel: () => void;
  onAssociate: (input: AssociateProcessInput) => void;
  /** Opens the editor on a process of the project's own; absent with `process`. */
  onCreateOwn?: () => void;
}

const OWN = "own";
const optionId = (option: AvailableProcess) => `${option.definition_id}@${option.version}`;

/** Board 3: pick a team process (or the project's own) and give its roles to members. */
export function AssociateProcessDialog({
  open,
  options,
  process,
  members,
  busy = false,
  confirmDisabled = false,
  error,
  onCancel,
  onAssociate,
  onCreateOwn,
}: AssociateProcessDialogProps) {
  const { t } = useTranslation();
  const first = process ?? options[0];
  const [selected, setSelected] = useState<string | null>(first ? optionId(first) : null);
  const [assignments, setAssignments] = useState<ProcessRoleAssignments>({});
  const [removedAgents, setRemovedAgents] = useState<Set<string>>(new Set());
  const chosen = process ?? options.find((option) => optionId(option) === selected);
  const agents = (chosen?.agents ?? []).filter((agent) => !removedAgents.has(agent.key));
  // A deciding role may stay without a member: its decisions wait, with a warning.
  const unassigned = chosen ? unassignedRoles(chosen.roles, assignments) : [];
  const teams = [...new Set(options.map((option) => option.team_name))];
  const summary = (option: AvailableProcess) =>
    [
      t("rework.processes.count.phases", { count: option.phases_count }),
      option.agents_count > 0 && t("rework.processes.count.agents", { count: option.agents_count }),
      ...option.roles
        .filter((role) => role.decides)
        .map((role) => t("rework.processes.associate.role", { role: role.name })),
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <Dialog
      open={open}
      title={process ? t("rework.processes.associate.ownTitle") : t("rework.processes.associate.title")}
      confirmLabel={
        selected === OWN ? t("rework.processes.associate.createOwnConfirm") : t("rework.processes.associate.confirm")
      }
      confirmDisabled={confirmDisabled || !selected}
      onConfirm={() => {
        if (selected === OWN) onCreateOwn?.();
        else if (chosen)
          onAssociate({
            definition_id: chosen.definition_id,
            version: chosen.version,
            role_assignments: Object.fromEntries(chosen.roles.map((role) => [role.key, assignments[role.key] ?? []])),
            create_agents: agents.map((agent) => agent.key),
          });
      }}
      onCancel={onCancel}
      busy={busy}
      maxWidth={600}
      dividers
    >
      <div className={styles.body}>
        {process && <span className={styles.text}>{process.name}</span>}
        {!process && (
          <section className={styles.section} aria-label={t("rework.processes.associate.processes")}>
            <span className={styles.kicker}>{t("rework.processes.associate.processes")}</span>
            {options.length === 0 && <span className={styles.muted}>{t("rework.processes.associate.none")}</span>}
            {teams.map((team) => (
              <div key={team} className={styles.group}>
                <span className={styles.groupLabel}>{t("rework.processes.associate.team", { team })}</span>
                {options
                  .filter((option) => option.team_name === team)
                  .map((option) => (
                    <SelectableCard
                      key={optionId(option)}
                      title={option.name}
                      description={summary(option)}
                      selected={selected === optionId(option)}
                      onSelect={() => {
                        setSelected(optionId(option));
                        setRemovedAgents(new Set());
                      }}
                    />
                  ))}
              </div>
            ))}
            {onCreateOwn && (
              <div className={styles.group}>
                <span className={styles.groupLabel}>{t("rework.processes.associate.projectOnly")}</span>
                <SelectableCard
                  icon="add"
                  title={t("rework.processes.associate.createOwn")}
                  description={t("rework.processes.associate.createOwnHelp")}
                  selected={selected === OWN}
                  onSelect={() => setSelected(OWN)}
                />
              </div>
            )}
          </section>
        )}
        {chosen && chosen.roles.length > 0 && (
          <ProcessRolePicker
            roles={chosen.roles}
            members={members}
            assignments={assignments}
            onChange={setAssignments}
          />
        )}
        {selected !== OWN && unassigned.length > 0 && (
          <span role="status" className={styles.error}>
            {t("rework.processes.associate.unassignedWarning", {
              roles: unassigned.map((role) => role.name).join(", "),
            })}
          </span>
        )}
        {chosen && (chosen.agents?.length ?? 0) > 0 && (
          <section className={styles.section} aria-label={t("rework.processes.apply.agentsTitle")}>
            <span className={styles.kicker}>{t("rework.processes.apply.agentsTitle")}</span>
            {agents.length === 0 ? (
              <span className={styles.muted}>{t("rework.processes.apply.noAgent")}</span>
            ) : (
              agents.map((agent) => (
                <ProcessItem
                  key={agent.key}
                  icon="smart_toy"
                  name={agent.name}
                  secondary={agent.mission}
                  removeLabel={t("rework.processes.editor.remove", { name: agent.name })}
                  onRemove={() => setRemovedAgents((current) => new Set(current).add(agent.key))}
                />
              ))
            )}
            <span className={styles.muted}>{t("rework.processes.apply.agentsHelp")}</span>
          </section>
        )}
        {chosen && <span className={styles.muted}>{t("rework.processes.associate.corpusHelp")}</span>}
        {error && (
          <span role="alert" className={styles.error}>
            {error}
          </span>
        )}
      </div>
    </Dialog>
  );
}
