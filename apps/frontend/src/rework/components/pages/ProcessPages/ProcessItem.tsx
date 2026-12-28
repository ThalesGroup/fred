// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePaneResize } from "@rework/core/hooks/usePaneResize";
import Chip, { type ChipProps } from "@shared/atoms/Chip/Chip";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { ExpandableInfoContainer } from "@shared/molecules/ExpandableInfoContainer/ExpandableInfoContainer";
import { MarkdownRenderer } from "@shared/molecules/MarkdownRenderer/MarkdownRenderer";
import Button from "@shared/atoms/Button/Button";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import AgentChatButton from "@shared/organisms/AgentCard/AgentChatButton";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import type { IconType } from "@shared/utils/Type";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import { SPACE_ORIGIN_COLORS } from "@shared/utils/spaceOrigin";
import type { ResolvedProcessAgent } from "./processTypes";
import styles from "./ProcessItem.module.css";

/**
 * A condensed outline card for an agent or a deliverable: name, an optional
 * chip, one grey line, and an optional "Retirer" button or action at the end of
 * the name's row. Dashed while a deliverable still waits for its document.
 */
export function ProcessItem({
  icon,
  name,
  chip,
  secondary,
  children,
  pending = false,
  action,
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
  /** A button at the end of the card's first row, such as linking its document. */
  action?: ReactNode;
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
      {action && <span className={styles.action}>{action}</span>}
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

/** A group of items under a kicker label; an empty group renders nothing. */
export function ProcessItemGroup({ label, children }: { label: string; children: ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <div className={styles.group}>
      <span className={styles.kicker}>{label}</span>
      {children}
    </div>
  );
}

/**
 * The origin chip of an advised agent, with the Agents page colors and labels.
 * The editor explains why a team agent is there and that a `process/` agent is
 * created in the project; the project view uses the Agents page hints.
 */
export function ProcessAgentChip({
  agent,
  context,
  size,
}: {
  agent: ResolvedProcessAgent;
  context: "editor" | "project";
  size?: ChipProps["size"];
}) {
  const { t } = useTranslation();
  if (agent.awaiting_validation) {
    return (
      <Chip
        size={size}
        label={t("rework.processes.agent.toValidate")}
        title={t("rework.processes.agent.toValidateHint")}
      />
    );
  }
  if (agent.missing) {
    const notAdded = context === "project" && !!agent.agent_instance_id;
    return (
      <Chip
        size={size}
        label={t(notAdded ? "rework.processes.agent.notAdded" : "rework.processes.agent.missing")}
        title={t(notAdded ? "rework.processes.agent.notAddedHint" : "rework.processes.agent.missingHint")}
      />
    );
  }
  if (agent.origin === "to_create") {
    return (
      <Chip
        size={size}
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
      size={size}
      label={t(`rework.teams.agents.originKind.${agent.origin}`)}
      title={hint}
      color={SPACE_ORIGIN_COLORS[agent.origin]}
    />
  );
}

/**
 * An activity's agent on one compact row: icon, name with its origin chip below,
 * and the Chat icon button. Without onChat the button shows disabled; a missing agent or
 * one still to create has no button. An agent awaiting its Engagement review
 * offers its page instead, through onOpen.
 */
export function ProcessAgentCard({
  agent,
  onChat,
  onOpen,
}: {
  agent: ResolvedProcessAgent;
  onChat?: () => void;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const { agentIconName } = useFrontendProperties();
  const reachable = !agent.missing && !!agent.agent_instance_id;
  const icon = resolveAgentIcon(
    { display_name: agent.display_name, role: agent.role ?? "", description: agent.description },
    agentIconName,
  );
  return (
    <div className={styles.agentCard} data-reachable={reachable}>
      <span className={styles.agentPresentation}>
        <span className={styles.agentIcon}>
          <Icon category="outlined" type={icon} />
        </span>
        <span className={styles.agentIdentity}>
          <span className={styles.agentName}>{agent.display_name}</span>
          <ProcessAgentChip agent={agent} context="project" size="small" />
        </span>
      </span>
      <span className={styles.agentActions}>
        {reachable && (
          <AgentChatButton
            iconOnly
            onClick={onChat}
            aria-label={`${t("rework.agentCard.chat")} · ${agent.display_name}`}
          />
        )}
        {agent.awaiting_validation && agent.agent_instance_id && onOpen && (
          <Button
            size="small"
            color="primary"
            variant="text"
            onClick={onOpen}
            aria-label={`${t("rework.processes.agent.validate")} · ${agent.display_name}`}
          >
            {t("rework.processes.agent.validate")}
          </Button>
        )}
      </span>
    </div>
  );
}

/**
 * The guidance of a process, phase, activity or checkpoint: the full know-how in
 * Markdown, closed until asked for so cards stay short. Nothing without guidance.
 */
export function ProcessGuidance({ text }: { text?: string | null }) {
  const { t } = useTranslation();
  const paneRef = useRef<HTMLDivElement>(null);
  const resize = usePaneResize({
    storageKey: "process-guidance:height",
    anchor: "top",
    paneRef,
    initialWidth: 200,
    minWidth: 96,
    maxViewportFraction: 0.6,
  });
  if (!text?.trim()) return null;
  const resizeLabel = t("rework.processes.project.resizeGuidance");
  return (
    <ExpandableInfoContainer color="neutral" icon="notes" title={t("rework.processes.project.guidance")}>
      <div
        ref={paneRef}
        className={styles.guidance}
        style={{ maxHeight: `min(${resize.width}px, 60vh)` }}
        role="region"
        aria-label={t("rework.processes.project.guidance")}
        tabIndex={0}
      >
        <MarkdownRenderer text={text} compact linksInNewTab externalImagesAsLinks />
      </div>
      <div
        className={styles.guidanceHandle}
        role="separator"
        aria-label={resizeLabel}
        title={resizeLabel}
        aria-orientation="horizontal"
        aria-valuenow={resize.width}
        aria-valuemin={resize.min}
        aria-valuemax={resize.max}
        tabIndex={0}
        {...resize.handleProps}
      />
    </ExpandableInfoContainer>
  );
}

// Long enough that reading the text never pops it up, short enough to feel asked for.
const DESCRIPTION_TOOLTIP_DELAY_MS = 600;

/**
 * A description on three lines at most, then an ellipsis. Cut, it shows whole in a
 * tooltip once the pointer rests on it.
 */
/** A side panel's actions, at its foot under the scrolling body: always in sight. */
export function ProcessActionBar({ children }: { children: ReactNode }) {
  return <div className={styles.actionBar}>{children}</div>;
}

export function ProcessDescription({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  return (
    <Tooltip content={cut ? text : undefined} openDelayMs={DESCRIPTION_TOOLTIP_DELAY_MS} asChild>
      <span ref={ref} className={styles.description}>
        {text}
      </span>
    </Tooltip>
  );
}
