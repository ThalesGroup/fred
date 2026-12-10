// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Role holders on the project overview: each role with its members, added or
// removed in place. A role left without a member is allowed; a validation it
// holds waits, so the validation says so and offers the same add menu.

import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import type { ProcessMember } from "./processTypes";
import styles from "./ProjectProcessView.module.css";

/** In-place role assignment; absent for a person who cannot write. */
export interface ProcessRoleEditing {
  /** Project members who can write: the only ones who can hold a role. */
  members: ProcessMember[];
  /** Replaces the holders of one role. */
  onAssign: (role: string, ids: string[]) => void;
  busy?: boolean;
}

interface RoleAddMenuProps {
  role: { key: string; name: string };
  ids: string[];
  editing: ProcessRoleEditing;
}

/** Opens the writers not holding the role yet; nothing when everyone holds it. */
export function RoleAddMenu({ role, ids, editing }: RoleAddMenuProps) {
  const { t } = useTranslation();
  const free = editing.members.filter((member) => !ids.includes(member.id));
  if (free.length === 0) return null;
  const label = t("rework.processes.roles.add", { role: role.name });
  return (
    <IconButtonMenu<string>
      iconButton={{
        variant: "icon",
        size: "medium",
        color: "on-surface-retreat",
        icon: { category: "outlined", type: "person_add" },
        title: label,
        "aria-label": label,
        disabled: editing.busy,
      }}
      align="start"
      options={free.map((member) => ({ value: member.id, key: member.id, label: member.name }))}
      onSelect={(id) => editing.onAssign(role.key, [...ids, id])}
    />
  );
}

interface ProcessRoleLineProps {
  role: { key: string; name: string };
  /** The role validates or decides: without a member, its decisions wait. */
  validates: boolean;
  ids: string[];
  personName: (id: string) => string;
  editing?: ProcessRoleEditing;
}

/** One role, its members as chips; removable and extendable for a writer. */
export function ProcessRoleLine({ role, validates, ids, personName, editing }: ProcessRoleLineProps) {
  const { t } = useTranslation();
  const empty = ids.length === 0;
  return (
    <div className={styles.roleLine} data-unassigned={empty && validates}>
      <span className={styles.roleName}>{role.name}</span>
      <span className={styles.roleMembers}>
        {ids.map((id) => (
          <Chip
            key={id}
            label={personName(id)}
            onRemove={
              editing && !editing.busy
                ? () =>
                    editing.onAssign(
                      role.key,
                      ids.filter((item) => item !== id),
                    )
                : undefined
            }
            removeAriaLabel={t("rework.processes.roles.remove", { name: personName(id), role: role.name })}
          />
        ))}
        {empty && (
          <span className={validates ? styles.unassigned : styles.meta}>
            {validates && <Icon category="outlined" type="warning" />}
            {validates ? t("rework.processes.associate.noMemberValidating") : t("rework.processes.project.noMember")}
          </span>
        )}
        {editing && <RoleAddMenu role={role} ids={ids} editing={editing} />}
      </span>
    </div>
  );
}

interface UnassignedRoleNoticeProps {
  role: { key: string; name: string };
  editing?: ProcessRoleEditing;
}

/** On a validation whose role has no member: why it waits, and a direct way to assign. */
export function UnassignedRoleNotice({ role, editing }: UnassignedRoleNoticeProps) {
  const { t } = useTranslation();
  return (
    <span className={styles.notice}>
      <span className={styles.unassigned}>
        <Icon category="outlined" type="warning" />
        {t("rework.processes.roles.noMemberFor", { role: role.name })}
      </span>
      {editing && <RoleAddMenu role={role} ids={[]} editing={editing} />}
    </span>
  );
}
