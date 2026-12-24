// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import Icon from "@shared/atoms/Icon/Icon";
import { resolveAgentIcon } from "@shared/utils/agentIcon.ts";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import { filterAgents } from "../agentFilter";
import {
  useAddTeamAgentMutation,
  useListTeamAgentCandidatesQuery,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./AddTeamAgentsDialog.module.css";

interface AddTeamAgentsDialogProps {
  projectId: string;
  checkingAccess: boolean;
  onAdded: (count: number) => void;
  onError: (error: unknown) => void;
  onClose: () => void;
}

/** Picks the team agents a project starts using; the team keeps managing them. */
export default function AddTeamAgentsDialog({
  projectId,
  checkingAccess,
  onAdded,
  onError,
  onClose,
}: AddTeamAgentsDialogProps) {
  const { t } = useTranslation();
  const { agentIconName } = useFrontendProperties();
  const candidates = useListTeamAgentCandidatesQuery({ spaceId: projectId }, { refetchOnMountOrArgChange: true });
  const [add, adding] = useAddTeamAgentMutation();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const items = candidates.currentData?.items ?? [];
  const shown = filterAgents(items, search);
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const confirm = async () => {
    let added = 0;
    try {
      for (const agentInstanceId of selected) {
        await add({ spaceId: projectId, agentInstanceId }).unwrap();
        added += 1;
      }
      onAdded(added);
    } catch (error) {
      if (added > 0) onAdded(added);
      onError(error);
    }
  };
  return (
    <Dialog
      open
      maxWidth={520}
      title={t("rework.teams.agents.addTeamAgentDialog.title")}
      confirmLabel={t("rework.teams.agents.addTeamAgentDialog.confirm")}
      confirmDisabled={checkingAccess || selected.size === 0}
      busy={adding.isLoading}
      actionsAddon={
        selected.size > 0 ? (
          <span className={styles.selectedCount}>
            {t("rework.teams.agents.addTeamAgentDialog.selectedCount", { count: selected.size })}
          </span>
        ) : undefined
      }
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <div className={styles.content}>
        <span className={styles.subtitle}>{t("rework.teams.agents.addTeamAgentDialog.subtitle")}</span>
        {candidates.isFetching && !candidates.currentData ? (
          <span className={styles.status}>
            <Spinner size={16} />
            {t("rework.teams.agents.addTeamAgentDialog.loading")}
          </span>
        ) : items.length === 0 ? (
          <span className={styles.status}>{t("rework.teams.agents.addTeamAgentDialog.empty")}</span>
        ) : (
          <>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t("rework.teams.agents.searchPlaceholder")}
              clearAriaLabel={t("rework.teams.agents.clearSearch")}
              size="xs"
            />
            {shown.length === 0 ? (
              <span className={styles.status}>{t("rework.teams.agents.emptySearch")}</span>
            ) : (
              <div className={styles.list}>
                {shown.map((agent) => (
                  <label key={agent.agent_instance_id} className={styles.row}>
                    <Checkbox
                      checked={selected.has(agent.agent_instance_id)}
                      onChange={() => toggle(agent.agent_instance_id)}
                    />
                    <span className={styles.icon} aria-hidden>
                      <Icon category="outlined" type={resolveAgentIcon(agent, agentIconName)} />
                    </span>
                    <span className={styles.text}>
                      <span className={styles.name}>{agent.display_name}</span>
                      {agent.description && <span className={styles.description}>{agent.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
