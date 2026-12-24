// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useLayoutEffect, useMemo, useRef, type PropsWithChildren } from "react";
import { KeyCloakService } from "../../../security/KeycloakService";
import { matchPath, Navigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { temporaryFailure } from "../hooks/accessInterruption";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { isSelectableWorkspace } from "@core/utils/resourceScope";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { Spinner } from "@shared/atoms/Spinner/Spinner";

/** Source read access never opens a workspace through a URL or browser history. */
export default function WorkspaceGuard({ children }: PropsWithChildren) {
  const location = useLocation();
  const teamId = matchPath("/team/:teamId/*", location.pathname)?.params.teamId;
  const { t } = useTranslation();
  const { memberships, organizationId } = useWorkingOrganization();
  const space = memberships.currentData?.find((item) =>
    teamId === "personal" ? item.kind === "personal" && item.organization_id === organizationId : item.id === teamId,
  );
  const selectable = !!space && isSelectableWorkspace(space);
  const admissionKey = `${KeyCloakService.GetSessionIdentity()}:${teamId}`;
  // Check once when entering a different workspace, never on tab changes within it.
  const enteredAt = useMemo(() => Date.now(), [admissionKey]);
  const needsRefresh = !!teamId && !!memberships.fulfilledTimeStamp && memberships.fulfilledTimeStamp < enteredAt;
  const { refetch, isFetching, isError } = memberships;
  useEffect(() => {
    if (needsRefresh && !isFetching && !isError) void refetch();
  }, [needsRefresh, isFetching, isError, refetch]);
  const admitted = useRef<string | undefined>(undefined);
  const transient = temporaryFailure(memberships.error);
  // Remember only the mounted navigation identity, never a copy of memberships or roles.
  const mounted = admitted.current === admissionKey;
  const retain = selectable && mounted && (isError ? transient : isFetching);
  useLayoutEffect(() => {
    if (!needsRefresh && !isError && !isFetching && selectable) admitted.current = admissionKey;
    else if (!retain) admitted.current = undefined;
  }, [admissionKey, isError, isFetching, selectable, retain, needsRefresh]);
  if (!teamId) return children;
  if (isError && !retain) return <ServiceNotice title={t("rework.manager.unavailable")} />;
  if (!memberships.currentData || ((needsRefresh || isFetching) && !mounted)) return <Spinner size={20} />;
  if (!selectable) return <Navigate to="/home" replace />;
  if (teamId === "personal")
    return (
      <Navigate
        to={`${location.pathname.replace("/team/personal", `/team/${space.id}`)}${location.search}${location.hash}`}
        replace
      />
    );
  return children;
}
