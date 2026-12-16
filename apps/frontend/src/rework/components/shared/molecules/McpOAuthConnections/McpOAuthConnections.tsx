// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Fragment, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import { MCP_OAUTH_COMPLETION_CHANNEL, MCP_OAUTH_COMPLETION_HASH } from "src/common/mcpOAuthCompletion";
import {
  enhancedControlPlaneApi,
  useListMcpOauthConnectionsQuery,
  useStartMcpOauthConnectionMutation,
  useDisconnectMcpOauthConnectionMutation,
} from "src/slices/controlPlane/controlPlaneApiEnhancements";
import type { McpOAuthConnection } from "src/slices/controlPlane/controlPlaneOpenApi";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { ComposerActionsMenu } from "@shared/molecules/ComposerActionsMenu/ComposerActionsMenu";
import MenuPopover from "@shared/molecules/MenuPopover/MenuPopover";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import styles from "./McpOAuthConnections.module.css";

/** The admin connects their own account before discovery; chat narrows to the selected assistant. */
export function McpOAuthConnections({
  spaceId,
  agentInstanceId,
  connectionId,
  disabled,
}: {
  spaceId: string;
  agentInstanceId?: string;
  connectionId?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { showError } = useToast();
  const dispatch = useDispatch();
  const scope = { spaceId, agentInstanceId };
  const { currentData, isFetching, isError, refetch } = useListMcpOauthConnectionsQuery(scope, {
    refetchOnMountOrArgChange: true,
  });
  const [start, starting] = useStartMcpOauthConnectionMutation();
  const [disconnect, disconnecting] = useDisconnectMcpOauthConnectionMutation();
  const inFlight = useRef(false);
  const pending = disabled || isFetching || starting.isLoading || disconnecting.isLoading;

  useEffect(() => {
    const channel = new BroadcastChannel(MCP_OAUTH_COMPLETION_CHANNEL);
    channel.onmessage = () => dispatch(enhancedControlPlaneApi.util.invalidateTags(["McpOAuthConnections"]));
    return () => channel.close();
  }, [dispatch]);

  async function change(connection: McpOAuthConnection, reconnect = false) {
    if (pending || inFlight.current) return;
    inFlight.current = true;
    const request = { ...scope, connectionId: connection.connection_id };
    let popup: Window | null = null;
    try {
      if (connection.connected && !reconnect) {
        await disconnect(request).unwrap();
        return;
      }
      // Open synchronously from the click; the issuer must never retain the opener.
      popup = window.open("about:blank", "_blank", "popup,width=520,height=720");
      if (!popup) {
        showError({ summary: t("chatbot.mcpOAuth.popupBlocked") });
        return;
      }
      popup.opener = null;
      const { pathname, search } = window.location;
      const reply = await start({
        ...request,
        mcpOAuthStart: { return_path: pathname + search + MCP_OAUTH_COMPLETION_HASH },
      }).unwrap();
      if (!popup.closed) popup.location.replace(reply.authorization_url);
    } catch {
      popup?.close();
      showError({ summary: t("chatbot.mcpOAuth.error") });
    } finally {
      inFlight.current = false;
    }
  }

  function row(connection: McpOAuthConnection) {
    const action = t(`chatbot.mcpOAuth.${connection.connected ? "disconnect" : "connect"}`);
    const label = t("chatbot.mcpOAuth.action", { action, name: connection.display_name });
    return (
      <div key={connection.connection_id} className={styles.connection}>
        <div className={styles.identity}>
          <span className={styles.name}>{connection.display_name}</span>
          <span>{t(`chatbot.mcpOAuth.${connection.flow === "id_jag" ? "enterprise" : "personal"}`)}</span>
          <StatusBadge
            label={t(`chatbot.mcpOAuth.${connection.connected ? "connected" : "connectionRequired"}`)}
            tone={connection.connected ? "success" : "neutral"}
          />
        </div>
        <div className={styles.actions}>
          {connection.connected && (
            <Tooltip text={t("chatbot.mcpOAuth.reconnect")}>
              <IconButton
                size="small"
                icon={{ category: "outlined", type: "refresh" }}
                color="on-surface-retreat"
                variant="icon"
                disabled={pending}
                aria-label={t("chatbot.mcpOAuth.action", {
                  action: t("chatbot.mcpOAuth.reconnect"),
                  name: connection.display_name,
                })}
                onClick={() => void change(connection, true)}
              />
            </Tooltip>
          )}
          <Tooltip text={label}>
            <IconButton
              size="small"
              icon={{ category: "outlined", type: connection.connected ? "logout" : "login" }}
              color={connection.connected ? "on-surface-retreat" : "primary"}
              variant={connection.connected ? "icon" : "tonal"}
              disabled={pending}
              aria-label={label}
              onClick={() => void change(connection)}
            />
          </Tooltip>
        </div>
      </div>
    );
  }

  const connections = (isError ? [] : (currentData ?? [])).filter(
    (connection) => !connectionId || connection.connection_id === connectionId,
  );
  const content = (
    <Fragment key="connections">
      {isError && <p role="alert">{t("chatbot.mcpOAuth.error")}</p>}
      {isFetching && <p role="status">{t("common.loading")}</p>}
      {connections.map(row)}
      {isError && (
        <Button color="primary" size="small" variant="text" onClick={() => void refetch()}>
          {t("common.retry")}
        </Button>
      )}
    </Fragment>
  );
  if (connectionId) return content;
  if (!connections.length && !isError) return null;
  return (
    <ComposerActionsMenu
      icon={{ category: "outlined", type: "extension" }}
      openAriaLabel={t("chatbot.mcpOAuth.title")}
      dialogAriaLabel={t("chatbot.mcpOAuth.title")}
      disabled={disabled}
      onOpen={() => void refetch()}
    >
      <MenuPopover
        role="group"
        headerTitle={t("chatbot.mcpOAuth.title")}
        className={styles.menu}
        groups={[[content]]}
      />
    </ComposerActionsMenu>
  );
}
