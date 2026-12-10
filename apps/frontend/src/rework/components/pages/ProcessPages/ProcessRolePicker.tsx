// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Select from "@shared/molecules/Select/Select";
import type { ProcessMember, ProcessRoleAssignments } from "./processTypes";
import styles from "./ProcessDialogs.module.css";

export interface ProcessRoleOption {
  key: string;
  name: string;
  /** The role validates or decides: without a member, its decisions wait. */
  validates: boolean;
}

export interface ProcessRolePickerProps {
  roles: ProcessRoleOption[];
  /** Project members who can write: the only ones who can be given a role. */
  members: ProcessMember[];
  assignments: ProcessRoleAssignments;
  onChange: (assignments: ProcessRoleAssignments) => void;
  /** Name of an assigned person, also one no longer offered. */
  nameOf?: (id: string) => string;
}

/** Validating roles left without a member: allowed, with a warning. */
export const unassignedRoles = (roles: ProcessRoleOption[], assignments: ProcessRoleAssignments) =>
  roles.filter((role) => role.validates && !(assignments[role.key]?.length > 0));

/** One line per business role: its members as chips and a picker to add one. */
export function ProcessRolePicker({ roles, members, assignments, onChange, nameOf }: ProcessRolePickerProps) {
  const { t } = useTranslation();
  const known = new Map(members.map((member) => [member.id, member.name]));
  const name = (id: string) => known.get(id) ?? nameOf?.(id) ?? id;
  const setRole = (role: string, ids: string[]) => onChange({ ...assignments, [role]: ids });

  return (
    <section className={styles.section} aria-label={t("rework.processes.associate.roles")}>
      <span className={styles.kicker}>{t("rework.processes.associate.roles")}</span>
      {roles.map((role) => {
        const ids = assignments[role.key] ?? [];
        const free = members.filter((member) => !ids.includes(member.id));
        return (
          <div key={role.key} className={styles.role}>
            <span className={styles.roleName}>{role.name}</span>
            <div className={styles.roleMembers}>
              {ids.map((id) => (
                <Chip
                  key={id}
                  label={name(id)}
                  onRemove={() =>
                    setRole(
                      role.key,
                      ids.filter((item) => item !== id),
                    )
                  }
                  removeAriaLabel={t("rework.processes.associate.removeMember", { name: name(id) })}
                />
              ))}
              {ids.length === 0 && (
                <span className={role.validates ? styles.error : styles.muted}>
                  {role.validates
                    ? t("rework.processes.associate.noMemberValidating")
                    : t("rework.processes.associate.external")}
                </span>
              )}
              {free.length > 0 && (
                <div className={styles.memberSelect}>
                  <Select<string>
                    size="xs"
                    compact
                    placeholder={t("rework.processes.associate.addMember")}
                    ariaLabel={t("rework.processes.associate.addMemberTo", { role: role.name })}
                    options={free.map((member) => ({ value: member.id, key: member.id, label: member.name }))}
                    onChange={(id) => setRole(role.key, [...ids, id])}
                  />
                </div>
              )}
            </div>
          </div>
        );
      })}
      <span className={styles.muted}>{t("rework.processes.associate.rolesHelp")}</span>
    </section>
  );
}
