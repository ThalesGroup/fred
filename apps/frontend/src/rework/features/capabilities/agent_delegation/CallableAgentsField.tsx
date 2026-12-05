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

// Picks the agents of the space this agent may ask (#3799). Under each pick, its
// description and, when it has some, the connectors it reaches: asking it gives
// the caller indirect use of them.
// Each pick is asked autonomously, or only when the user mentions it with `@`.

import { useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import { useListAgentInstancesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { CapabilityConfigWidgetProps } from "../types";
import {
  MAX_CALLABLE_AGENTS,
  callableAgentCandidates,
  connectorNames,
  readCallableAgents,
  setInvocationMode,
  toggleCallableAgent,
  type InvocationMode,
} from "./callableAgents";
import styles from "./CallableAgentsField.module.css";

const FIELD_KEY = "callable_agents";
const MODES: readonly InvocationMode[] = ["autonomous", "on_request"];

export function CallableAgentsField({
  runtimeId,
  teamId,
  agentInstanceId,
  disabled,
  configValues,
  onConfigChange,
}: CapabilityConfigWidgetProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const { currentData, isFetching, isError } = useListAgentInstancesQuery({ spaceId: teamId ?? "" }, { skip: !teamId });
  const instances = useMemo(() => currentData?.items ?? [], [currentData]);
  const selected = readCallableAgents(configValues[FIELD_KEY]);
  const selectedIds = new Set(selected.map((agent) => agent.agent_instance_id));
  const candidates = useMemo(
    () => callableAgentCandidates(instances, { selfId: agentInstanceId, runtimeId }),
    [instances, agentInstanceId, runtimeId],
  );
  // A stored pick that is no longer callable stays listed, so it can be removed.
  const stale = selected.filter((agent) => !candidates.some((c) => c.agent_instance_id === agent.agent_instance_id));
  const rows = [
    ...candidates.map((instance) => ({ id: instance.agent_instance_id, name: instance.display_name, instance })),
    ...stale.map((agent) => {
      const instance = instances.find((candidate) => candidate.agent_instance_id === agent.agent_instance_id);
      return {
        id: agent.agent_instance_id,
        name: instance?.display_name ?? t("capability.agent_delegation.unavailableAgent"),
        instance: undefined,
      };
    }),
  ];
  const full = selected.length >= MAX_CALLABLE_AGENTS;

  return (
    <fieldset className={styles.field} disabled={disabled}>
      <legend className={styles.label}>{t("capability.agent_delegation.fields.callable_agents.title")}</legend>
      {rows.length === 0 ? (
        <span className={styles.hint}>
          {isFetching
            ? t("capability.agent_delegation.loading")
            : isError
              ? t("capability.agent_delegation.loadFailed")
              : t("capability.agent_delegation.noCandidates")}
        </span>
      ) : (
        <div className={styles.list}>
          {rows.map(({ id, name, instance }) => {
            const checked = selectedIds.has(id);
            const mode = selected.find((agent) => agent.agent_instance_id === id)?.invocation_mode;
            const connectors = connectorNames(instance);
            const inputId = `${idPrefix}-${id}`;
            return (
              <div key={id} className={styles.row} data-checked={checked}>
                <Checkbox
                  id={inputId}
                  checked={checked}
                  disabled={disabled || (!checked && full)}
                  onChange={() => onConfigChange(FIELD_KEY, toggleCallableAgent(selected, id))}
                />
                <label htmlFor={inputId} className={styles.name}>
                  {name}
                </label>
                {mode && (
                  <ButtonGroup
                    size="2xs"
                    color="on-surface"
                    variant="radio"
                    aria-label={t("capability.agent_delegation.mode.label", { name })}
                    surface="surface-container-high"
                    selectedIndex={MODES.indexOf(mode)}
                    onSelectedIndexChange={(index) =>
                      onConfigChange(FIELD_KEY, setInvocationMode(selected, id, MODES[index]))
                    }
                    items={MODES.map((value) => ({
                      label: t(`capability.agent_delegation.mode.${value}`),
                      disabled,
                    }))}
                  />
                )}
                {instance?.description?.trim() && (
                  <span className={styles.description}>{instance.description.trim()}</span>
                )}
                {/* Only worth a line when asking this agent reaches connectors the caller may lack. */}
                {checked && connectors.length > 0 && (
                  <span className={styles.connectors}>
                    {t("capability.agent_delegation.connectors", { names: connectors.join(", ") })}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
