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

import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { useNavigate } from "react-router-dom";
import { useGetTeamSessionsControlPlaneV1TeamsTeamIdSessionsGetQuery } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { useTeamAgentInstances } from "@hooks/useTeamAgentInstances.ts";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import IconButton from "@shared/atoms/IconButton/IconButton.tsx";
import { ChatListItem } from "./ChatListItem/ChatListItem.tsx";
import { ConversationSearchDialog } from "./ConversationSearchDialog.tsx";
import { DeleteChatDialog } from "./DeleteChatDialog.tsx";
import styles from "./ChatList.module.scss";
import { conversationHref } from "@core/hooks/useBackgroundTurnNotifications";
import {
  crossSessionRefreshOptions,
  FORK_REFRESH_INTERVAL_MS,
  useRefetchOnWindowFocus,
} from "@core/hooks/crossSessionRefresh";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";

type Session = NonNullable<
  ReturnType<typeof useGetTeamSessionsControlPlaneV1TeamsTeamIdSessionsGetQuery>["data"]
>[number];

interface ChatListProps {
  teamId?: string;
  canSearch: boolean;
}

// "12/03/26 - 13:03" — fixed DD/MM/YY - HH:mm, not locale-dependent
// (unlike `toLocaleDateString()`, which flips day/month order in en-US).
function formatSessionDate(dateStr: string | undefined): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = String(date.getFullYear()).slice(-2);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${day}/${month}/${year} - ${hours}:${minutes}`;
}

export default function ChatList({ teamId, canSearch }: ChatListProps) {
  const { t } = useTranslation();
  const { agentsNicknameSingular } = useFrontendProperties();
  const navigate = useNavigate();
  const [groupByAgent, setGroupByAgent] = useState(false);
  const [searchTeam, setSearchTeam] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<{
    sessionId: string;
    agentInstanceId: string;
    href: string;
    label: string;
  } | null>(null);

  const [preparingTeam, setPreparingTeam] = useState<string>();
  useEffect(() => setSearchTeam(undefined), [teamId, canSearch]);
  const { currentData: sessions, isLoading } = useGetTeamSessionsControlPlaneV1TeamsTeamIdSessionsGetQuery(
    { teamId: teamId! },
    { skip: !teamId, pollingInterval: preparingTeam === teamId ? FORK_REFRESH_INTERVAL_MS : 30_000 },
  );
  useEffect(() => {
    setPreparingTeam(sessions?.some((session) => session.fork_status === "preparing") ? teamId : undefined);
  }, [sessions, teamId]);
  const {
    currentData: agentInstances,
    isSuccess: agentsResolved,
    isError: agentsError,
    refetch: refetchAgents,
  } = useTeamAgentInstances(teamId, crossSessionRefreshOptions(!teamId));
  useRefetchOnWindowFocus(refetchAgents, !teamId);
  const agentsById = new Map(agentInstances?.map((instance) => [instance.agent_instance_id, instance]));

  const agentName = (session: Session) =>
    agentsById.get(session.agent_instance_id!)?.display_name ??
    session.agent_display_name ??
    t("rework.sidebar.chatList.unknownAgent", { agentsNicknameSingular });
  const agentDeleted = (id: string) => Boolean(agentsResolved && !agentsError && agentInstances && !agentsById.has(id));

  const managedSessions = (sessions ?? []).filter((session): session is Session & { agent_instance_id: string } =>
    Boolean(session.agent_instance_id),
  );
  const isEmpty = !isLoading && managedSessions.length === 0;

  const handleDelete =
    (sessionId: string, agentInstanceId: string, href: string, label: string) => (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDeleteTarget({ sessionId, agentInstanceId, href, label });
    };

  const renderItem = (session: Session & { agent_instance_id: string }, showAgentName: boolean) => {
    const href = conversationHref(teamId, session.agent_instance_id, session.session_id);
    const label = session.title || session.session_id.slice(0, 8) + "…";
    return (
      <ChatListItem
        key={session.session_id}
        sessionId={session.session_id}
        href={href}
        label={label}
        agentName={showAgentName ? agentName(session) : undefined}
        agentTooltipName={agentName(session)}
        agentDeleted={agentDeleted(session.agent_instance_id)}
        forkStatus={session.fork_status}
        dateLabel={formatSessionDate(session.updated_at)}
        onDelete={handleDelete(session.session_id, session.agent_instance_id, href, label)}
      />
    );
  };

  const groups = groupByAgent
    ? Array.from(
        managedSessions
          .reduce((byAgent, session) => {
            const id = session.agent_instance_id;
            (byAgent.get(id) ?? byAgent.set(id, []).get(id)!).push(session);
            return byAgent;
          }, new Map<string, (Session & { agent_instance_id: string })[]>())
          .entries(),
      ).sort(([, a], [, b]) => agentName(a[0]).localeCompare(agentName(b[0]), undefined, { sensitivity: "base" }))
    : null;

  return (
    <div className={styles.chatListContainer} data-team-id={teamId} data-tour={TOUR_ANCHORS.conversations}>
      <div className={styles.chatListHeader}>
        {t("rework.sidebar.chatList.title")}
        <div className={styles.chatListActions}>
          <Tooltip text={t("rework.sidebar.chatList.groupByAgent", { agentsNicknameSingular })}>
            <IconButton
              color={groupByAgent ? "primary" : "on-surface-retreat"}
              variant="icon"
              size="small"
              icon={{ category: "outlined", type: "category", filled: groupByAgent }}
              aria-pressed={groupByAgent}
              aria-label={t("rework.sidebar.chatList.groupByAgent", { agentsNicknameSingular })}
              onClick={() => setGroupByAgent((value) => !value)}
            />
          </Tooltip>
          {teamId && canSearch && (
            <Tooltip text={t("rework.sidebar.chatList.search.title")}>
              <IconButton
                type="button"
                variant="icon"
                size="small"
                icon={{ type: "search" }}
                aria-label={t("rework.sidebar.chatList.search.title")}
                aria-haspopup="dialog"
                data-tour={TOUR_ANCHORS.conversationSearch}
                onClick={() => setSearchTeam(teamId)}
              />
            </Tooltip>
          )}
        </div>
      </div>
      <div className={styles.chatListItems}>
        {isLoading && <div className={styles.chatListPlaceholder}>{t("rework.sidebar.chatList.loading")}</div>}
        {isEmpty && (
          <div className={styles.chatListPlaceholder}>
            {t("rework.sidebar.chatList.emptyManaged", { agentsNicknameSingular })}
          </div>
        )}
        {groups
          ? groups.map(([agentId, groupSessions]) => (
              <div key={agentId} className={styles.agentGroup}>
                <div
                  className={styles.groupHeader}
                  data-agent-deleted={agentDeleted(agentId)}
                  title={agentName(groupSessions[0])}
                >
                  <span className={styles.groupName}>{agentName(groupSessions[0])}</span>
                  {agentDeleted(agentId) && (
                    <span className={styles.deletedSuffix}> {t("chatbot.deletedAgentSuffix")}</span>
                  )}
                </div>
                {groupSessions.map((session) => renderItem(session, false))}
              </div>
            ))
          : managedSessions.map((session) => renderItem(session, true))}
      </div>
      {teamId && canSearch && searchTeam === teamId && (
        <ConversationSearchDialog
          key={teamId}
          teamId={teamId}
          agentsById={agentsById}
          onClose={() => setSearchTeam(undefined)}
        />
      )}
      {teamId && deleteTarget && (
        <DeleteChatDialog
          key={deleteTarget.sessionId}
          teamId={teamId}
          sessionId={deleteTarget.sessionId}
          agentInstanceId={deleteTarget.agentInstanceId}
          label={deleteTarget.label}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null);
            if (
              window.location.pathname === deleteTarget.href.split("?")[0] &&
              new URLSearchParams(window.location.search).get("session") === deleteTarget.sessionId
            ) {
              navigate(`/team/${teamId}/agents`);
            }
          }}
        />
      )}
    </div>
  );
}
