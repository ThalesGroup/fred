// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { MCP_OAUTH_COMPLETION_CHANNEL, MCP_OAUTH_COMPLETION_HASH } from "src/common/mcpOAuthCompletion";
import Icon from "@shared/atoms/Icon/Icon";
import IconButton from "@shared/atoms/IconButton/IconButton";
import { IndicatorDot } from "@shared/atoms/IndicatorDot/IndicatorDot";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { ComposerActionsMenu } from "@shared/molecules/ComposerActionsMenu/ComposerActionsMenu";
import MenuPopover from "@shared/molecules/MenuPopover/MenuPopover";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { useCapabilityRouted } from "@rework/features/capabilities/useCapabilityRouted";
import { mcpOAuthRuntimeKey } from "../../../../slices/runtime/runtimeApi";
import {
  runtimeApi,
  useDisconnectMcpOauthConnectionMutation,
  useListMcpOauthConnectionsQuery,
  useStartMcpOauthConnectionMutation,
  type McpoAuthConnection,
} from "../../../../slices/runtime/runtimeOpenApi";
import styles from "./ManagedChatPage.module.scss";

const connectionsTag = "McpOAuthConnections";
const oauthRuntimeApi = runtimeApi.enhanceEndpoints({
  addTagTypes: [connectionsTag],
  endpoints: { listMcpOauthConnections: { providesTags: [connectionsTag] } },
});

interface McpOAuthMenuProps {
  connections: readonly McpoAuthConnection[];
  disabled?: boolean;
  pending?: boolean;
  onOpen: () => void;
  onConnection: (connection: McpoAuthConnection) => void;
}

export function McpOAuthMenu({ connections, disabled, pending, onOpen, onConnection }: McpOAuthMenuProps) {
  const { t } = useTranslation();
  const interactive = connections.filter((connection) => connection.flow === "authorization_code");
  const enterprise = connections.filter((connection) => connection.flow === "id_jag");
  const enterpriseConnection = enterprise[0];
  const title = t("chatbot.mcpOAuth.title");

  if (!connections.length) return null;

  function row(connection: McpoAuthConnection, name: string, servers?: string) {
    const isEnterprise = connection.flow === "id_jag";
    const action = t(connection.connected ? "chatbot.mcpOAuth.disconnect" : "chatbot.mcpOAuth.connect");
    const actionLabel = t("chatbot.mcpOAuth.action", { action, name });
    const connectedLabel = isEnterprise ? "chatbot.mcpOAuth.enterpriseConnected" : "chatbot.mcpOAuth.connected";
    const status = t(connection.connected ? connectedLabel : "chatbot.mcpOAuth.connectionRequired");

    return (
      <div key={connection.server_id} className={styles.mcpOAuthConnection}>
        <span className={styles.mcpOAuthGlyph}>
          <Icon type={isEnterprise ? "shield" : "cloud"} />
        </span>
        <div className={styles.mcpOAuthIdentity}>
          <div className={styles.mcpOAuthService}>{name}</div>
          {servers && <div className={styles.mcpOAuthServers}>{servers}</div>}
          <span className={styles.mcpOAuthStatus} data-connected={connection.connected}>
            <span aria-hidden="true">
              <IndicatorDot status={connection.connected ? "active" : "idle"} />
            </span>
            {status}
          </span>
        </div>
        <Tooltip text={actionLabel} dismissOnClick>
          <IconButton
            size="small"
            icon={{ type: connection.connected ? "logout" : "login" }}
            color={connection.connected ? "on-surface-retreat" : "primary"}
            variant={connection.connected ? "icon" : "tonal"}
            disabled={pending}
            aria-label={actionLabel}
            onClick={() => onConnection(connection)}
          />
        </Tooltip>
      </div>
    );
  }

  return (
    <ComposerActionsMenu
      icon={{ category: "outlined", type: "extension" }}
      openAriaLabel={title}
      dialogAriaLabel={title}
      tourAnchor={TOUR_ANCHORS.chatMcpOAuth}
      disabled={disabled}
      onOpen={onOpen}
    >
      <MenuPopover
        role="group"
        headerTitle={title}
        className={styles.mcpOAuthMenu}
        groups={[
          interactive.map((connection) => row(connection, t(connection.name))),
          [
            enterpriseConnection &&
              row(
                enterpriseConnection,
                t("chatbot.mcpOAuth.enterprise"),
                enterprise.map((entry) => t(entry.name)).join(", "),
              ),
          ],
        ]}
      />
    </ComposerActionsMenu>
  );
}

export function McpOAuthConnections({
  teamId,
  agentInstanceId,
  disabled,
}: {
  teamId: string;
  agentInstanceId: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const dispatch = useDispatch();
  const routed = useCapabilityRouted(mcpOAuthRuntimeKey(teamId, agentInstanceId));
  const instance = { teamId, agentInstanceId };
  const { currentData, isFetching, refetch } = useListMcpOauthConnectionsQuery(instance, { skip: !routed });
  const [start, starting] = useStartMcpOauthConnectionMutation();
  const [disconnect, disconnecting] = useDisconnectMcpOauthConnectionMutation();

  useEffect(() => {
    if (!routed) return;
    const channel = new BroadcastChannel(MCP_OAUTH_COMPLETION_CHANNEL);
    channel.onmessage = () => {
      dispatch(oauthRuntimeApi.util.invalidateTags([connectionsTag]));
    };
    return () => channel.close();
  }, [dispatch, routed]);

  async function change(connection: McpoAuthConnection) {
    const request = { ...instance, serverId: connection.server_id };
    let popup: Window | null = null;
    try {
      if (connection.connected) {
        await disconnect(request).unwrap();
        await refetch().unwrap();
        return;
      }

      // Open during the click and detach the chat before navigating to the issuer.
      popup = window.open("about:blank", "_blank", "popup,width=520,height=720");
      if (!popup) {
        showError({ summary: t("chatbot.mcpOAuth.popupBlocked") });
        return;
      }
      popup.opener = null;
      const { pathname, search } = window.location;
      const reply = await start({
        ...request,
        mcpoAuthStart: { return_path: pathname + search + MCP_OAUTH_COMPLETION_HASH },
      }).unwrap();
      if (!popup.closed) popup.location.replace(reply.authorization_url);
    } catch {
      popup?.close();
      showError({ summary: t("chatbot.mcpOAuth.error") });
    }
  }

  return (
    <McpOAuthMenu
      connections={currentData ?? []}
      disabled={disabled}
      pending={isFetching || starting.isLoading || disconnecting.isLoading}
      onOpen={() => void refetch()}
      onConnection={(connection) => void change(connection)}
    />
  );
}
