// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useLayoutEffect, useRef, type PropsWithChildren } from "react";
import { KeyCloakService } from "../../../security/KeycloakService";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useWorkingOrganization } from "@core/hooks/useWorkingOrganization";
import { isSelectableWorkspace } from "@core/utils/resourceScope";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { Spinner } from "@shared/atoms/Spinner/Spinner";

/** Source read access never opens a workspace through a URL or browser history. */
export default function WorkspaceGuard({ children }: PropsWithChildren) {
  const { teamId } = useParams();
  const location = useLocation();
  const { t } = useTranslation();
  const { memberships, organizationId } = useWorkingOrganization();
  const space = memberships.currentData?.find((item) =>
    teamId === "personal" ? item.kind === "personal" && item.organization_id === organizationId : item.id === teamId,
  );
  const selectable = !!space && isSelectableWorkspace(space);
  const admissionKey = `${KeyCloakService.GetSessionIdentity()}:${teamId}`;
  const admitted = useRef<string | undefined>(undefined);
  const status = memberships.error && "status" in memberships.error ? memberships.error.status : undefined;
  const transient =
    status === "FETCH_ERROR" || status === "TIMEOUT_ERROR" || (typeof status === "number" && status >= 500);
  // Remember only the mounted navigation identity, never a copy of memberships or roles.
  const mounted = admitted.current === admissionKey;
  const resume = transient && selectable && mounted;
  const retain = selectable && mounted && (memberships.isError ? transient : memberships.isFetching);
  useLayoutEffect(() => {
    if (!memberships.isError && !memberships.isFetching && selectable) admitted.current = admissionKey;
    else if (!retain) admitted.current = undefined;
  }, [admissionKey, memberships.isError, memberships.isFetching, selectable, retain]);
  if (!teamId) return children;
  if (memberships.isError && !resume) return <ServiceNotice title={t("rework.manager.unavailable")} />;
  if (!memberships.currentData || (memberships.isFetching && !mounted)) return <Spinner size={20} />;
  if (!space || !isSelectableWorkspace(space)) return <Navigate to="/home" replace />;
  if (teamId === "personal")
    return (
      <Navigate
        to={`${location.pathname.replace("/team/personal", `/team/${space.id}`)}${location.search}${location.hash}`}
        replace
      />
    );
  return children;
}
