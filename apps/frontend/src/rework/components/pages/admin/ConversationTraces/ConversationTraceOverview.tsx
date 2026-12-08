// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import TextInput from "@shared/atoms/TextInput/TextInput";
import UserAvatar from "@shared/atoms/UserAvatar/UserAvatar";
import { resolveAgentIcon } from "@shared/utils/agentIcon";
import { isPersonalTeamId } from "@shared/utils/teamId";
import { useFrontendProperties } from "src/hooks/useFrontendProperties";
import type { ConversationTraceDetail } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { MaskedConversationTitle } from "./MaskedConversationTitle";
import { TRACE_TRANSLATION_PREFIX, TraceIdentifier, useTraceChatHref, useTraceCopy } from "./traceControls";
import styles from "./ConversationTraces.module.css";

export function ConversationTraceTitle({ conversation }: { conversation: ConversationTraceDetail }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { copied, copyFailed, copy } = useTraceCopy();
  const chatHref = useTraceChatHref(conversation);
  const canCopyLink = Boolean(conversation.agent_instance_id && !conversation.retained_after_delete);
  const chatUrl = () => new URL(chatHref, window.location.origin).href;
  return (
    <div className={styles.inspectorTitle}>
      <h1>{conversation.title || <MaskedConversationTitle sessionId={conversation.session_id} />}</h1>
      <div className={styles.traceHeaderMeta}>
        <span>{t("conversationId")}</span>
        <TraceIdentifier label={t("conversationId")} value={conversation.session_id} truncate />
        {canCopyLink && (
          <IconButton
            size="2xs"
            variant="icon"
            icon={{ category: "outlined", type: copied ? "check" : "link" }}
            title={t(copied ? "copied" : "copyChatLink")}
            aria-label={t(copied ? "copied" : "copyChatLink")}
            onClick={() => void copy(chatUrl())}
          />
        )}
        {conversation.retained_after_delete && <span>{t("retainedAfterDelete")}</span>}
      </div>
      {copyFailed && canCopyLink && (
        <div className={styles.overviewCopyFallback}>
          <p role="alert">{t("chatLinkCopyFailed")}</p>
          <TextInput
            size="small"
            aria-label={t("chatLink")}
            readOnly
            value={chatUrl()}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );
}

function IdentityRow({
  avatar,
  name,
  secondary,
  copy,
}: {
  avatar: ReactNode;
  name: string;
  secondary?: ReactNode;
  copy?: ReactNode;
}) {
  return (
    <div className={styles.inspectorIdentityRow}>
      <span className={styles.inspectorIdentityIcon} aria-hidden>
        {avatar}
      </span>
      <div className={styles.inspectorIdentityName}>
        <strong>{name}</strong>
        {secondary}
      </div>
      {copy}
    </div>
  );
}

export function ConversationTraceOverview({ conversation }: { conversation: ConversationTraceDetail }) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { agentIconName, defaultPersonalAvatarFile, defaultTeamAvatarFile, agentsNicknameSingular } =
    useFrontendProperties();
  const { copied, copyFailed, copy } = useTraceCopy();
  const unavailable = t("unavailable");
  const userName = conversation.user_display_name || unavailable;
  const userId = conversation.user_id;
  const userCopyLabel = copied ? t("copied") : t("copy", { label: t("userId") });
  const isPersonal = isPersonalTeamId(conversation.team_id);
  const teamName = isPersonal ? i18n.t("rework.home.topTeams.personalSpace") : conversation.team_name || unavailable;
  const defaultTeamPicture = isPersonal ? defaultPersonalAvatarFile : defaultTeamAvatarFile;
  const teamPicture =
    conversation.team_avatar_image_url || (defaultTeamPicture ? `/images/${defaultTeamPicture}` : null);
  const agentName = conversation.agent_display_name || unavailable;
  const role = conversation.agent_role?.trim();
  const description = conversation.agent_description?.trim();
  const agentKind = conversation.agent_kind;
  const agentId = conversation.agent_instance_id;
  // These built-in template IDs identify distinct, fixed execution engines.
  const engine =
    agentKind === "fred.github.assistant" ? "ReAct" : agentKind === "fred.github.deep_assistant" ? "Deep" : null;
  const icon = resolveAgentIcon(
    { display_name: conversation.agent_display_name, role: role || "", description },
    agentIconName,
  );
  const agentRow = (
    <IdentityRow
      avatar={<Icon type={icon} />}
      name={agentName}
      secondary={role && role !== agentName ? <small>{role}</small> : undefined}
    />
  );

  return (
    <section className={styles.inspectorIdentity} aria-label={t("overviewTitle", { agent: agentsNicknameSingular })}>
      <IdentityRow
        avatar={<UserAvatar name={userName} imageUrl={conversation.user_avatar_image_url} size="small" />}
        name={userName}
        secondary={conversation.user_email && <small>{conversation.user_email}</small>}
        copy={
          userId && (
            <IconButton
              size="2xs"
              variant="icon"
              title={userCopyLabel}
              aria-label={userCopyLabel}
              icon={{ category: "outlined", type: copied ? "check" : "content_copy" }}
              onClick={() => void copy(userId)}
            />
          )
        }
      />
      {copyFailed && <small role="alert">{t("copyFailed")}</small>}
      <div className={styles.inspectorTeam}>
        <IdentityRow
          avatar={<UserAvatar name={teamName} imageUrl={teamPicture} size="small" />}
          name={teamName}
          secondary={
            <TraceIdentifier
              label={t("teamId")}
              value={conversation.team_id}
              truncate
              visiblePrefixLength={isPersonal ? "personal-".length + 4 : undefined}
            />
          }
        />
      </div>
      {description || agentKind || agentId ? (
        <details className={styles.inspectorAgent}>
          <summary>
            {agentRow}
            <Icon category="outlined" type="expand_more" />
          </summary>
          <div className={styles.inspectorAgentFacts}>
            {description && description !== role && description !== agentName && <p>{description}</p>}
            {agentKind && <em>{engine ? `${agentKind} (${engine})` : agentKind}</em>}
            {agentId && <TraceIdentifier label={t("agentInstanceId")} value={agentId} truncate />}
          </div>
        </details>
      ) : (
        agentRow
      )}
    </section>
  );
}
