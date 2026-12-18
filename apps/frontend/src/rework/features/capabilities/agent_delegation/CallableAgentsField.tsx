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

// Which agents this agent may ask (#3799). By default, every agent at its
// disposal where it is called, so an agent added to the space is callable at
// once. "Specific agents" opens the picker, grouped by space, in a dialog whose
// choice applies on confirm; each pick is asked autonomously, or only when the
// user mentions it with `@`.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import ButtonGroup from "@shared/atoms/ButtonGroup/ButtonGroup";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useListCallableAgentsQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { CapabilityConfigWidgetProps } from "../types";
import { callableAgentCandidates, groupBySpace, readCallableAgents, type CallableAgent } from "./callableAgents";
import { CallableAgentsPicker } from "./CallableAgentsPicker";
import styles from "./CallableAgentsField.module.css";

const FIELD_KEY = "callable_agents";
const SCOPE_KEY = "scope";
const SCOPES = ["all", "selected"] as const;
const KEY = "capability.agent_delegation";

export function CallableAgentsField({
  runtimeId,
  teamId,
  agentInstanceId,
  disabled,
  configValues,
  onConfigChange,
}: CapabilityConfigWidgetProps) {
  const { t } = useTranslation();
  // The picks being edited in the dialog; null while it is closed.
  const [draft, setDraft] = useState<CallableAgent[] | null>(null);
  const { currentData, isFetching, isError } = useListCallableAgentsQuery(
    { spaceId: teamId ?? "" },
    { skip: !teamId, refetchOnMountOrArgChange: true },
  );
  const candidates = useMemo(
    () => callableAgentCandidates(currentData ?? [], { selfId: agentInstanceId, runtimeId }),
    [currentData, agentInstanceId, runtimeId],
  );
  const groups = useMemo(() => groupBySpace(candidates, teamId), [candidates, teamId]);
  const selected = readCallableAgents(configValues[FIELD_KEY]);
  const scope = configValues[SCOPE_KEY] === "selected" ? "selected" : "all";
  const editing = draft ?? selected;
  // Which picks are no longer callable is known only once the list answered.
  const listed = currentData !== undefined;
  const isCallable = (agent: CallableAgent) => candidates.some((c) => c.agent_instance_id === agent.agent_instance_id);
  // A stored pick that is no longer callable stays listed, so it can be removed.
  const stale = listed ? editing.filter((agent) => !isCallable(agent)) : [];
  const unavailableCount = listed ? selected.filter((agent) => !isCallable(agent)).length : 0;
  const availableCount = selected.length - unavailableCount;
  const names = selected
    .map((agent) => candidates.find((c) => c.agent_instance_id === agent.agent_instance_id)?.display_name)
    .filter(Boolean)
    .join(", ");
  const summary =
    selected.length === 0
      ? t(`${KEY}.summary.none`)
      : [
          availableCount > 0 && t(`${KEY}.summary.count`, { count: availableCount }),
          unavailableCount > 0 && t(`${KEY}.summary.unavailable`, { count: unavailableCount }),
        ]
          .filter(Boolean)
          .join(" · ");
  const title = t(`${KEY}.fields.callable_agents.title`);

  const apply = () => {
    if (draft) {
      onConfigChange(FIELD_KEY, draft);
      onConfigChange(SCOPE_KEY, "selected");
    }
    setDraft(null);
  };
  const choose = (index: number) => {
    if (SCOPES[index] === "all") onConfigChange(SCOPE_KEY, "all");
    // Specific agents apply once picked: a cancelled dialog keeps the scope.
    else setDraft(selected);
  };

  return (
    <div className={styles.field}>
      <div className={styles.header}>
        <span className={styles.label}>{title}</span>
        <ButtonGroup
          size="small"
          color="primary"
          variant="radio"
          aria-label={title}
          selectedIndex={SCOPES.indexOf(scope)}
          items={SCOPES.map((value) => ({ label: t(`${KEY}.scope.${value}`), disabled }))}
          onSelectedIndexChange={choose}
        />
      </div>
      {scope === "selected" && (
        <div className={styles.summary}>
          <div className={styles.summaryText}>
            <span className={styles.count}>{summary}</span>
            {names && <span className={styles.names}>{names}</span>}
          </div>
          <Button
            type="button"
            color="primary"
            variant="outlined"
            size="small"
            disabled={disabled}
            aria-haspopup="dialog"
            onClick={() => setDraft(selected)}
          >
            {t(`${KEY}.edit`)}
          </Button>
        </div>
      )}
      <Dialog
        open={draft !== null}
        title={title}
        confirmLabel={t(`${KEY}.apply`)}
        onConfirm={apply}
        onCancel={() => setDraft(null)}
        maxWidth={560}
        dividers
      >
        <div className={styles.dialogBody}>
          {/* Shown even with stale picks: the list could not say which agents remain callable. */}
          {isError && (
            <span className={styles.hint} role="alert">
              {t(`${KEY}.loadFailed`)}
            </span>
          )}
          {groups.length > 0 || stale.length > 0 ? (
            <CallableAgentsPicker
              groups={groups}
              stale={stale}
              selected={editing}
              onChange={setDraft}
              disabled={disabled}
            />
          ) : (
            !isError && (
              <span className={styles.hint}>{isFetching ? t(`${KEY}.loading`) : t(`${KEY}.noCandidates`)}</span>
            )
          )}
        </div>
      </Dialog>
    </div>
  );
}
