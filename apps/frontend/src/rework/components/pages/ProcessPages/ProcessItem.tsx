// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Chip from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import type { IconType } from "@shared/utils/Type";
import { AGENT_ORIGIN_COLORS } from "../TeamAgentsPage/agentOrigin";
import type { ResolvedProcessAgent } from "./processTypes";
import styles from "./ProcessItem.module.css";

/**
 * A condensed outline card for an agent or a deliverable: name, an optional
 * chip, one grey line, and an optional "Retirer" button. Dashed while a
 * deliverable still waits for its document.
 */
export function ProcessItem({
  icon,
  name,
  chip,
  secondary,
  children,
  pending = false,
  onRemove,
  removeLabel,
}: {
  icon: IconType;
  name: string;
  chip?: ReactNode;
  secondary?: string | null;
  /** Extra lines or text actions under the grey line. */
  children?: ReactNode;
  pending?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  return (
    <div className={`${styles.item} ${pending ? styles.pending : ""}`}>
      <span className={styles.icon}>
        <Icon category="outlined" type={icon} />
      </span>
      <span className={styles.text}>
        <span className={styles.name}>
          <span className={styles.label}>{name}</span>
          {chip}
        </span>
        {secondary && <span className={styles.secondary}>{secondary}</span>}
        {children}
      </span>
      {onRemove && (
        <IconButton
          variant="icon"
          size="small"
          color="on-surface-retreat"
          icon={{ category: "outlined", type: "close" }}
          title={removeLabel}
          onClick={onRemove}
        />
      )}
    </div>
  );
}

/** A group of items under a kicker label, with its empty line. */
export function ProcessItemGroup({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) {
  return (
    <div className={styles.group}>
      <span className={styles.kicker}>{label}</span>
      {children.length > 0 ? children : <span className={styles.none}>{empty}</span>}
    </div>
  );
}

/**
 * The origin chip of an advised agent, with the Agents page colors and labels.
 * The editor explains why a team agent is there and that a `process/` agent is
 * created in the project; the project view uses the Agents page hints.
 */
export function ProcessAgentChip({ agent, context }: { agent: ResolvedProcessAgent; context: "editor" | "project" }) {
  const { t } = useTranslation();
  if (agent.missing) {
    return <Chip label={t("rework.processes.agent.missing")} title={t("rework.processes.agent.missingHint")} />;
  }
  if (agent.origin === "to_create") {
    return (
      <Chip
        label={t("rework.processes.agent.toCreate")}
        title={t("rework.processes.agent.toCreateHint")}
        color="success"
      />
    );
  }
  const hint =
    context === "editor" && agent.origin === "team"
      ? t("rework.processes.agent.teamHint")
      : t(`rework.teams.agents.originHint.${agent.origin}`);
  return (
    <Chip
      label={t(`rework.teams.agents.originKind.${agent.origin}`)}
      title={hint}
      color={AGENT_ORIGIN_COLORS[agent.origin]}
    />
  );
}
