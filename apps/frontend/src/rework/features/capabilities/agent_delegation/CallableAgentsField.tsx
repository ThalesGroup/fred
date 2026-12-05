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

// Picks the agents this agent may ask (#3799): those of its space and, for a
// project agent, of its team. The card shows a short summary; the picker,
// grouped by space, opens in a dialog whose choice applies on confirm.
// Each pick is asked autonomously, or only when the user mentions it with `@`.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { useListCallableAgentsQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { CapabilityConfigWidgetProps } from "../types";
import { callableAgentCandidates, groupBySpace, readCallableAgents, type CallableAgent } from "./callableAgents";
import { CallableAgentsPicker } from "./CallableAgentsPicker";
import styles from "./CallableAgentsField.module.css";

const FIELD_KEY = "callable_agents";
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
  const editing = draft ?? selected;
  // A stored pick that is no longer callable stays listed, so it can be removed.
  const stale = editing.filter((agent) => !candidates.some((c) => c.agent_instance_id === agent.agent_instance_id));
  const names = selected
    .map((agent) => candidates.find((c) => c.agent_instance_id === agent.agent_instance_id)?.display_name)
    .filter(Boolean)
    .join(", ");
  const title = t(`${KEY}.fields.callable_agents.title`);

  const apply = () => {
    if (draft) onConfigChange(FIELD_KEY, draft);
    setDraft(null);
  };

  return (
    <div className={styles.field}>
      <span className={styles.label}>{title}</span>
      <div className={styles.summary}>
        <div className={styles.summaryText}>
          <span className={styles.count}>
            {selected.length === 0 ? t(`${KEY}.summary.none`) : t(`${KEY}.summary.count`, { count: selected.length })}
          </span>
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
          {t(selected.length === 0 ? `${KEY}.choose` : `${KEY}.edit`)}
        </Button>
      </div>
      <Dialog
        open={draft !== null}
        title={title}
        confirmLabel={t(`${KEY}.apply`)}
        onConfirm={apply}
        onCancel={() => setDraft(null)}
        maxWidth={560}
        dividers
      >
        {groups.length === 0 && stale.length === 0 ? (
          <span className={styles.hint}>
            {isFetching ? t(`${KEY}.loading`) : isError ? t(`${KEY}.loadFailed`) : t(`${KEY}.noCandidates`)}
          </span>
        ) : (
          <CallableAgentsPicker
            groups={groups}
            stale={stale}
            selected={editing}
            onChange={setDraft}
            disabled={disabled}
          />
        )}
      </Dialog>
    </div>
  );
}
