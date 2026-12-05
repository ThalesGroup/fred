// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// The callable agents picker (#3799), shown in the configuration dialog: the
// candidates grouped by space (this space first, then its team for a project, each headed by its level),
// each with its description, its invocation mode once picked, and the
// connectors it reaches (asking it gives the caller indirect use of them).

import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import Icon from "@shared/atoms/Icon/Icon";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { useFrontendProperties } from "../../../../hooks/useFrontendProperties";
import type { AgentProfile } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  MAX_CALLABLE_AGENTS,
  connectorNames,
  setInvocationMode,
  toggleCallableAgent,
  type CallableAgent,
  type CallableAgentGroup,
  type InvocationMode,
} from "./callableAgents";
import styles from "./CallableAgentsField.module.css";

const MODES: readonly InvocationMode[] = ["autonomous", "on_request"];

interface Row {
  id: string;
  name: string;
  profile?: AgentProfile;
  /** Tells apart stale picks, whose stored config holds nothing but the id. */
  idHint?: string;
}

/** A short piece of the id, enough to tell two unavailable agents apart. */
const shortId = (id: string) => id.slice(0, 6);

/** Says which level of the space tree the agents come from: organization, team or project. */
function groupTitle(t: TFunction, group: CallableAgentGroup): string {
  return t(`capability.agent_delegation.groups.${group.spaceKind}`, { name: group.spaceName });
}

interface CallableAgentsPickerProps {
  groups: readonly CallableAgentGroup[];
  /** Stored picks no longer callable, listed so they can be removed. */
  stale: readonly CallableAgent[];
  selected: readonly CallableAgent[];
  onChange: (next: CallableAgent[]) => void;
  disabled: boolean;
}

export function CallableAgentsPicker({ groups, stale, selected, onChange, disabled }: CallableAgentsPickerProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const { agentIconName } = useFrontendProperties();
  const selectedIds = new Set(selected.map((agent) => agent.agent_instance_id));
  const full = selected.length >= MAX_CALLABLE_AGENTS;
  const sections: { key: string; title: string; hint?: string; rows: Row[] }[] = groups.map((group) => ({
    key: group.spaceId,
    title: groupTitle(t, group),
    rows: group.agents.map((profile) => ({ id: profile.agent_instance_id, name: profile.display_name, profile })),
  }));
  if (stale.length > 0) {
    sections.push({
      key: "stale",
      title: t("capability.agent_delegation.groups.unavailable"),
      hint: t("capability.agent_delegation.unavailableHint"),
      rows: stale.map((agent) => ({
        id: agent.agent_instance_id,
        name: t("capability.agent_delegation.unavailableAgent"),
        idHint: shortId(agent.agent_instance_id),
      })),
    });
  }
  const renderRow = ({ id, name, profile, idHint }: Row) => {
    const checked = selectedIds.has(id);
    const mode = selected.find((agent) => agent.agent_instance_id === id)?.invocation_mode;
    const connectors = connectorNames(profile);
    const inputId = `${idPrefix}-${id}`;
    return (
      <div key={id} className={styles.row} data-checked={checked}>
        <Checkbox
          id={inputId}
          checked={checked}
          disabled={disabled || (!checked && full)}
          onChange={() => onChange(toggleCallableAgent(selected, id))}
        />
        {/* The icon its card shows, so the agent reads the same everywhere. */}
        <span className={styles.icon} aria-hidden>
          <Icon
            category="outlined"
            type={resolveAgentIcon(profile ?? { display_name: name, role: "" }, agentIconName)}
          />
        </span>
        <label htmlFor={inputId} className={styles.name}>
          {name}
          {idHint && <span className={styles.idHint}> · {idHint}</span>}
        </label>
        {/* Always laid out, hidden until picked: the row keeps its height when checked. */}
        <span className={styles.mode} data-hidden={!mode}>
          <ButtonGroup
            size="2xs"
            color="on-surface"
            variant="radio"
            aria-label={t("capability.agent_delegation.mode.label", { name })}
            surface="surface-container-high"
            selectedIndex={MODES.indexOf(mode ?? "autonomous")}
            onSelectedIndexChange={(index) => onChange(setInvocationMode(selected, id, MODES[index]))}
            items={MODES.map((value) => ({
              label: t(`capability.agent_delegation.mode.${value}`),
              title: t(`capability.agent_delegation.mode.hint.${value}`),
              disabled: disabled || !mode,
            }))}
          />
        </span>
        {profile?.description?.trim() && <span className={styles.description}>{profile.description.trim()}</span>}
        {/* Asking this agent reaches its connectors; shown checked or not, so the row keeps its height. */}
        {connectors.length > 0 && (
          <span className={styles.connectors}>
            {t("capability.agent_delegation.connectors", { names: connectors.join(", ") })}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className={styles.picker}>
      {/* Unchecked boxes are disabled at the limit: say why, only then. */}
      {full && (
        <span className={styles.hint} role="status">
          {t("capability.agent_delegation.limitReached", { max: MAX_CALLABLE_AGENTS })}
        </span>
      )}
      {/* Always headed, even alone: the user sees which level each agent belongs to. */}
      {sections.map((section) => (
        <section key={section.key} className={styles.group} aria-labelledby={`${idPrefix}-${section.key}`}>
          <span id={`${idPrefix}-${section.key}`} className={styles.groupTitle}>
            {section.title}
          </span>
          {section.hint && <span className={styles.hint}>{section.hint}</span>}
          <div className={styles.list}>{section.rows.map(renderRow)}</div>
        </section>
      ))}
    </div>
  );
}
