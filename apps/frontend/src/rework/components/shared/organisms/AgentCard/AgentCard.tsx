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

import Button from "@shared/atoms/Button/Button.tsx";
import InheritedResourceBadge from "@shared/molecules/InheritedResourceBadge/InheritedResourceBadge";
import type { ResourceOrigin } from "@shared/utils/spaceOrigin";
import Icon from "@shared/atoms/Icon/Icon.tsx";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu.tsx";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip.tsx";
import { resolveAgentIcon } from "@shared/utils/agentIcon.ts";
import { userDisplayName } from "@core/utils/userDisplayName.ts";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { OptionModel } from "@models/Option.model.ts";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties.ts";
import {
  ManagedAgentInstanceSummary,
  UserSummary,
} from "../../../../../slices/legacyControlPlane/legacyControlPlaneOpenApi.ts";
import styles from "./AgentCard.module.scss";

type MoreMenuAction = "edit" | "toggle" | "duplicate" | "copyTo" | "propose" | "removeFromProject" | "delete";

export interface AgentCardProps {
  instance: Pick<
    ManagedAgentInstanceSummary,
    | "agent_instance_id"
    | "display_name"
    | "role"
    | "description"
    | "status"
    | "created_by"
    | "updated_by"
    | "created_at"
    | "updated_at"
    | "suspension_reason"
    | "catalog_warnings"
  > & {
    logical_name?: string;
    preparation_state?: string;
    preparation_error?: string | null;
    /** Null while nobody reviewed the agent's Engagement: it cannot be enabled. */
    usage_validated_at?: string | null;
  };
  templateDisplayName?: string;
  runtimeId?: string;
  /** Needed to build the managed-chat route for the Chat button: the space the chat runs in. */
  teamId?: string;
  inheritedFrom?: ResourceOrigin;
  sourceAction?: React.ReactNode;
  canManageAgents: boolean;
  offline?: boolean;
  unavailableActionsReason?: string;
  chatAvailable?: boolean;
  managementBusy?: boolean;
  /** Resolved audit users for `created_by`/`updated_by`, batched once for the
   *  whole list by the caller rather than one query per card. */
  auditUserById?: Map<string, UserSummary>;
  onEdit: () => void;
  onToggleEnabled: () => void;
  onDuplicate: () => void;
  onCopyTo: () => void;
  onDelete: () => void;
  onPropose?: () => void;
  /** A team agent added to a project: takes it out of the project, never deletes it. */
  onRemoveFromProject?: () => void;
}

function formatShortDate(dateStr: string | null | undefined): string | undefined {
  if (!dateStr) return undefined;
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return undefined;
  const datePart = date.toLocaleDateString();
  // Fixed 24h "HH:MM" (zero-padded), independent of locale — toLocaleTimeString's
  // padding/12h-vs-24h choice varies by browser and locale.
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${datePart} - ${hours}:${minutes}`;
}

export default function AgentCard({
  instance,
  templateDisplayName,
  runtimeId,
  teamId,
  inheritedFrom,
  sourceAction,
  canManageAgents,
  offline = false,
  unavailableActionsReason,
  chatAvailable = false,
  managementBusy = false,
  auditUserById,
  onEdit,
  onToggleEnabled,
  onDuplicate,
  onCopyTo,
  onDelete,
  onPropose,
  onRemoveFromProject,
}: AgentCardProps) {
  const { agentIconName } = useFrontendProperties();
  const { t } = useTranslation();
  // A suspended instance (#1975, RFC §3.9) is a platform-forced broken state
  // distinct from the editor's enable toggle: it never counts as enabled (no
  // chat affordance) and its enable toggle is LOCKED — the fix is in settings.
  const isSuspended = !!instance.suspension_reason;
  const preparing = instance.preparation_state === "pending";
  const preparationFailed = instance.preparation_state === "failed";
  const isEnabled = !offline && !isSuspended && !preparing && !preparationFailed && instance.status === "enabled";
  // Absent on lists that do not carry the review: only an explicit null locks enabling.
  const awaitingReview = instance.usage_validated_at === null;
  const enableLocked = awaitingReview && instance.status !== "enabled";
  const toggleLabel = isSuspended
    ? t("rework.agentCard.suspendedToggleLocked")
    : instance.status === "enabled"
      ? t("rework.agentCard.deactivate")
      : t("rework.agentCard.activate");
  // Best-effort keyword guess from the agent's own identity, falling back to
  // the site's configured default icon when nothing matches (#2076 follow-up).
  const iconName = resolveAgentIcon(instance, agentIconName);

  const createdByName = instance.created_by
    ? userDisplayName(instance.created_by, auditUserById?.get(instance.created_by))
    : undefined;
  const updatedByName = instance.updated_by
    ? userDisplayName(instance.updated_by, auditUserById?.get(instance.updated_by))
    : undefined;
  const createdAt = formatShortDate(instance.created_at);
  const updatedAt = formatShortDate(instance.updated_at);

  const infoTooltipContent = (
    <div className={styles.infoTooltip}>
      {runtimeId && (
        <div className={styles.infoRow}>
          <span className={styles.infoLabel}>{t("rework.agentCard.tooltip.origin")}</span>
          <span className={styles.infoValue}>{runtimeId}</span>
        </div>
      )}
      {templateDisplayName && (
        <div className={styles.infoRow}>
          <span className={styles.infoLabel}>{t("rework.agentCard.tooltip.template")}</span>
          <span className={styles.infoValue}>{templateDisplayName}</span>
        </div>
      )}
      {createdByName && (
        <div className={styles.infoRow}>
          <span className={styles.infoLabel}>{t("rework.agentCard.tooltip.created")}</span>
          <span className={styles.infoValueStacked}>
            <span>{createdByName}</span>
            {createdAt && <span className={styles.infoValueDate}>{createdAt}</span>}
          </span>
        </div>
      )}
      {updatedByName && (
        <div className={styles.infoRow}>
          <span className={styles.infoLabel}>{t("rework.agentCard.tooltip.updated")}</span>
          <span className={styles.infoValueStacked}>
            <span>{updatedByName}</span>
            {updatedAt && <span className={styles.infoValueDate}>{updatedAt}</span>}
          </span>
        </div>
      )}
    </div>
  );

  const chatButton = (
    <Button
      color="primary"
      variant="outlined"
      size="medium"
      icon={{ category: "outlined", type: "reviews" }}
      className={styles.chatButton}
      disabled={!isEnabled || (!!unavailableActionsReason && !chatAvailable)}
      title={chatAvailable ? undefined : unavailableActionsReason}
    >
      {t("rework.agentCard.chat")}
    </Button>
  );

  const handleMoreMenuSelect = (action: MoreMenuAction) => {
    if (managementBusy || (unavailableActionsReason && ["duplicate", "copyTo", "publish"].includes(action))) return;
    if (action === "edit") onEdit();
    else if (action === "toggle") {
      if (isSuspended || enableLocked) return;
      onToggleEnabled();
    } else if (action === "duplicate") onDuplicate();
    else if (action === "copyTo") onCopyTo();
    else if (action === "propose") onPropose?.();
    else if (action === "removeFromProject") onRemoveFromProject?.();
    else if (action === "delete") onDelete();
  };

  // A team admin who is not an editor still gets the menu, with Remove only.
  const menuOptions: OptionModel<MoreMenuAction>[] = [];
  if (canManageAgents) {
    menuOptions.push(
      {
        key: "edit",
        disabled: managementBusy,
        value: "edit",
        label: t("rework.agentCard.edit"),
        icon: { category: "outlined", type: "edit" },
      },
      {
        key: "toggle",
        value: "toggle",
        label: toggleLabel,
        icon: { category: "outlined", type: instance.status === "enabled" ? "visibility_off" : "visibility" },
        disabled: isSuspended || managementBusy || enableLocked,
        tooltip: enableLocked ? t("rework.agentCard.engagementPendingToggle") : undefined,
      },
      {
        key: "duplicate",
        disabled: !!unavailableActionsReason,
        tooltip: unavailableActionsReason,
        value: "duplicate",
        label: t("rework.agentCard.duplicate"),
        icon: { category: "outlined", type: "content_copy" },
      },
      {
        key: "copyTo",
        disabled: !!unavailableActionsReason,
        tooltip: unavailableActionsReason,
        value: "copyTo",
        label: t("rework.agentCard.copyTo"),
        icon: { category: "outlined", type: "drive_file_move" },
      },
    );
  }
  if (onPropose) {
    menuOptions.push({
      key: "propose",
      value: "propose",
      label: t("rework.localMarketplace.propose"),
      icon: { category: "outlined", type: "storefront" },
      disabled: managementBusy,
    });
  }
  if (onRemoveFromProject) {
    menuOptions.push({
      key: "removeFromProject",
      value: "removeFromProject",
      label: t("rework.agentCard.removeFromProject"),
      icon: { category: "outlined", type: "remove_circle" },
      disabled: managementBusy,
    });
  }
  if (canManageAgents) {
    menuOptions.push({
      key: "delete",
      disabled: managementBusy,
      value: "delete",
      label: t("rework.agentCard.delete"),
      icon: { category: "outlined", type: "delete" },
      destructive: true,
    });
  }

  return (
    <div className={styles.agentCard} data-enabled={isEnabled}>
      <div className={styles.agentInfo}>
        <div className={styles.agentPresentation}>
          <div className={styles.agentIcon}>
            <Icon category={"outlined"} type={iconName} />
          </div>
          <div className={styles.agentIdentity}>
            <div className={styles.agentName} title={instance.display_name}>
              {instance.display_name}
            </div>
            <div className={styles.agentRole} title={instance.role}>
              {instance.role}
            </div>
          </div>
          {menuOptions.length > 0 && (
            <div className={styles.moreMenu}>
              <IconButtonMenu<MoreMenuAction>
                iconButton={{
                  color: "on-surface-retreat",
                  variant: "icon",
                  size: "medium",
                  iconSize: "small",
                  icon: { category: "outlined", type: "more_vert" },
                  "aria-label": t("rework.agentCard.moreMenu"),
                }}
                options={menuOptions}
                onSelect={handleMoreMenuSelect}
              />
            </div>
          )}
        </div>
        <div className={styles.agentDescription} title={instance.description || undefined}>
          {instance.description || t("rework.agentCard.noDescription")}
        </div>
      </div>

      {!isSuspended && instance.catalog_warnings && instance.catalog_warnings.length > 0 && (
        <div className={styles.catalogWarning}>{t("rework.agentCard.catalogWarning")}</div>
      )}

      <div className={styles.footer}>
        {preparing && <div className={styles.suspensionWarning}>{t("capability.ppt_builder.preparing")}</div>}
        {preparationFailed && (
          <div className={styles.suspensionWarning}>
            {instance.preparation_error || t("capability.ppt_builder.form.failed")}
          </div>
        )}
        {isSuspended && <div className={styles.suspensionWarning}>{t("rework.agentCard.suspended")}</div>}
        {awaitingReview && !preparing && !preparationFailed && !isSuspended && (
          <div className={styles.suspensionWarning}>{t("rework.agentCard.engagementPending")}</div>
        )}
        {sourceAction}
        <div className={styles.actions}>
          <div className={styles.meta}>
            <Tooltip content={infoTooltipContent}>
              <span className={styles.infoIcon} tabIndex={0}>
                <Icon category="outlined" type="info" accessibleName={t("rework.agentCard.tooltip.label")} />
              </span>
            </Tooltip>
            <InheritedResourceBadge source={inheritedFrom} />
          </div>
          {isEnabled && teamId && (!unavailableActionsReason || chatAvailable) ? (
            <Link to={`/team/${teamId}/managed-chat/${instance.agent_instance_id}`} className={styles.chatLink}>
              {chatButton}
            </Link>
          ) : (
            chatButton
          )}
        </div>
      </div>
    </div>
  );
}
