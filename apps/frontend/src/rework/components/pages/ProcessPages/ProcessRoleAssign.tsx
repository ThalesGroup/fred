// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Role holders on the project overview: a line of small labels in the
// summary, and a dialog with one dropdown per role to change them. A role left without a
// member is allowed; a checkpoint it decides waits, so the checkpoint says so and offers
// the same add menu.

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { MarkdownRenderer } from "@shared/molecules/MarkdownRenderer/MarkdownRenderer";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import Select, { type SelectOption } from "@shared/molecules/Select/Select";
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
  /** Its guidance, when it has some, opens under the dropdown from a button beside it. */
  role: { key: string; name: string; guidance?: string | null };
  /** The role decides at a checkpoint: without a member, its decisions wait. */
  decides: boolean;
  ids: string[];
  personName: (id: string) => string;
  editing?: ProcessRoleEditing;
}

/** One role as a dropdown: the role is the label, its holder the value.
 *  Picking a person replaces the holder; "Personne" leaves the role empty. Its
 *  guidance opens under it from a small button at the end of the line. */
export function ProcessRoleLine({ role, decides, ids, personName, editing }: ProcessRoleLineProps) {
  const { t } = useTranslation();
  const holder = ids[0] ?? "";
  const guidance = role.guidance?.trim();
  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const guidanceId = useId();
  const people = editing?.members ?? ids.map((id) => ({ id, name: personName(id) }));
  const options: SelectOption<string>[] = [
    { value: "", key: "none", label: t("rework.processes.roles.none") },
    ...people.map((member) => ({ value: member.id, key: member.id, label: member.name })),
  ];
  // A holder who is no longer a writer still shows, so the value is never blank.
  if (holder && !people.some((member) => member.id === holder)) {
    options.push({ value: holder, key: holder, label: personName(holder) });
  }
  return (
    <div className={styles.roleLine}>
      <div className={styles.roleRow}>
        <div className={styles.roleSelect}>
          <Select<string>
            size="small"
            compact
            label={role.name}
            options={options}
            value={holder}
            disabled={!editing || editing.busy}
            error={!holder && decides ? t("rework.processes.associate.noMemberDeciding") : undefined}
            onChange={(id) => editing?.onAssign(role.key, id ? [id] : [])}
          />
        </div>
        {guidance && (
          <IconButton
            variant="icon"
            size="small"
            color="on-surface-retreat"
            icon={{ category: "outlined", type: "notes" }}
            title={t("rework.processes.roles.guidance", { role: role.name })}
            aria-expanded={guidanceOpen}
            aria-controls={guidanceId}
            onClick={() => setGuidanceOpen((open) => !open)}
          />
        )}
      </div>
      {guidance && guidanceOpen && (
        <div id={guidanceId} className={styles.roleGuidance}>
          <MarkdownRenderer text={guidance} compact linksInNewTab externalImagesAsLinks />
        </div>
      )}
    </div>
  );
}

interface ProcessRoleTagProps {
  role: { key: string; name: string };
  decides: boolean;
  ids: string[];
  personName: (id: string) => string;
  /** Past the end of its line: kept in place, out of sight and of assistive tech. */
  hidden?: boolean;
}

/** A role over its holders, as one small label; a warning when a deciding role has none. */
export function ProcessRoleTag({ role, decides, ids, personName, hidden }: ProcessRoleTagProps) {
  const { t } = useTranslation();
  const warn = ids.length === 0 && decides;
  return (
    <span className={styles.roleTag} data-unassigned={warn} data-hidden={hidden || undefined} aria-hidden={hidden}>
      <span className={styles.roleTagName}>
        {warn && <Icon category="outlined" type="warning" />}
        {role.name}
      </span>
      <span>{ids.length > 0 ? ids.map(personName).join(", ") : t("rework.processes.project.noMember")}</span>
    </span>
  );
}

interface UnassignedRoleNoticeProps {
  role: { key: string; name: string };
  editing?: ProcessRoleEditing;
}

/** On a checkpoint whose deciding role has no member: why it waits, and a direct way to assign. */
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
