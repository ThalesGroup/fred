// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { temporaryFailure, useAccessInterrupted } from "./accessInterruption";
import { skipToken } from "@reduxjs/toolkit/query";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { SpacePermission } from "../../../slices/controlPlane/controlPlaneOpenApi";
import { useMySpacesQuery, useSpaceAccessQuery } from "../../../slices/controlPlane/controlPlaneApiEnhancements";

/**
 * One person's right on a space, rechecked each time their memberships refresh.
 * `offered` keeps the last answer so the UI never blinks; only a current
 * `allowed` decision may drive an action. `visible` keeps an already
 * authorized view mounted through a recheck. The server still decides.
 */
export function useSpaceAccess(spaceId: string | undefined, permission: SpacePermission) {
  const context = useMySpacesQuery();
  const blocked = useAccessInterrupted();
  // Prefer the server decision from the same snapshot as the memberships.
  // A published source can be outside that list and still needs its own probe.
  const permissions = context.currentData?.find((space) => space.id === spaceId)?.permissions;
  const grouped = permissions !== undefined;
  const query = useSpaceAccessQuery(
    spaceId && !grouped && !context.isLoading ? { space_id: spaceId, permission } : skipToken,
  );
  const check = useMemo(() => ({ askedAt: Date.now() }), [spaceId, permission, grouped]);
  const contextReady = !blocked && !context.isFetching && !context.isError;
  const { isFetching, isUninitialized, refetch } = query;
  const probeReady = !isFetching && !isUninitialized;
  const outdated = !grouped && (query.startedTimeStamp ?? 0) < Math.max(check.askedAt, context.fulfilledTimeStamp ?? 0);
  useEffect(() => {
    if (contextReady && probeReady && outdated) void refetch();
  }, [contextReady, probeReady, outdated, refetch]);

  const settled = contextReady && (grouped || (probeReady && !outdated));
  const granted = grouped ? permissions.includes(permission) : !query.isError && query.currentData?.allowed === true;
  const allowed = settled && granted;

  // Only a view already confirmed for this scope may survive a temporary failure.
  const confirmed = useRef<typeof check | undefined>(undefined);
  const retained = confirmed.current === check;
  const offered = granted && (!context.isError || (retained && temporaryFailure(context.error)));
  const visible = allowed || (retained && offered && (grouped || !isUninitialized));
  useLayoutEffect(() => {
    confirmed.current = visible ? check : undefined;
  }, [check, visible]);
  return {
    offered,
    visible,
    allowed,
    settled,
    error: context.error ?? (query.isError ? query.error : undefined),
    refetch: grouped || isUninitialized || context.isError ? context.refetch : refetch,
  };
}
