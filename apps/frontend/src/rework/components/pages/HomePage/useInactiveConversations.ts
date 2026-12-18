// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken } from "@reduxjs/toolkit/query";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { useDeleteConversations } from "@core/hooks/useDeleteConversation";
import { KeyCloakService } from "../../../../security/KeycloakService";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import { useInactiveSessionsQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { InactiveSessionCursor } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import type { CleanupGroup } from "./CleanupDialog/CleanupDialog";

/** Organization-scoped stale conversations, one bounded page at a time, removed by ordinary deletion. */
export function useInactiveConversations(cursor?: InactiveSessionCursor) {
  const { t } = useTranslation();
  const context = useWorkingOrganization();
  const organizationId = context.loading || context.error ? undefined : context.organizationId;
  const identity = KeyCloakService.GetSessionIdentity();
  const scope = JSON.stringify([organizationId, identity]);
  const visit = useRef(scope);
  visit.current = scope;
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ deleted: number; failed: number }>();
  const inactive = useInactiveSessionsQuery(
    organizationId
      ? sessionQueryArgs({
          organizationId,
          limit: 100,
          beforeUpdatedAt: cursor?.updated_at,
          beforeSessionId: cursor?.session_id,
        })
      : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  const deleteConfirmed = useDeleteConversations();
  const items = useMemo(
    () => (!organizationId || inactive.isError ? [] : (inactive.currentData?.items ?? [])),
    [organizationId, inactive.isError, inactive.currentData],
  );
  const groups = useMemo(() => {
    const bySpace = new Map<string, CleanupGroup>();
    for (const item of items) {
      const space = context.memberships.currentData?.find((s) => s.id === item.space_id);
      const group = bySpace.get(item.space_id) ?? {
        key: item.space_id,
        label: space?.kind === "personal" ? t("rework.home.topTeams.personalSpace") : (space?.name ?? item.space_id),
        items: [],
      };
      group.items.push({
        id: item.session_id,
        title: item.title || t("rework.home.responsible.untitled"),
        meta: item.agent_display_name ?? undefined,
      });
      bySpace.set(item.space_id, group);
    }
    return [...bySpace.values()];
  }, [items, context.memberships.currentData, t]);
  /** Deletes the given conversations of this page; false when the visit changed meanwhile. */
  const remove = async (ids: string[]) => {
    if (busy) return false;
    setBusy(true);
    const result = await deleteConfirmed(
      items
        .filter((item) => ids.includes(item.session_id))
        .map((item) => ({
          spaceId: item.space_id,
          sessionId: item.session_id,
          agentInstanceId: item.agent_instance_id,
        })),
      () => visit.current === scope,
    );
    if (visit.current !== scope) return false;
    setOutcome({ deleted: result.deleted.length, failed: result.failed.length });
    setBusy(false);
    void inactive.refetch();
    return true;
  };
  const state =
    context.error || inactive.isError
      ? "error"
      : !organizationId && !context.loading
        ? "organizationRequired"
        : inactive.isFetching || context.loading
          ? "loading"
          : undefined;
  return { organizationId, inactive, items, groups, busy, outcome, remove, state };
}
