// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import NavigationMenuItem from "@shared/molecules/NavigationMenu/NavigationMenuItem/NavigationMenuItem";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useBpWorkspaceQuery } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { WorkspaceRegister, WorkspaceAssistantAction } from "./WorkspaceRegister";

/** A project has no empty organization page: only saved data is rendered. */
export function WorkspacePanel({ spaceId, projectName }: { spaceId: string; projectName?: string }) {
  const { t } = useTranslation();
  const workspace = useBpWorkspaceQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  useRefetchOnWindowFocus(workspace.refetch, workspace.isUninitialized);
  if (workspace.isError) return <p role="alert">{t("rework.businessProcess.loadError")}</p>;
  if (workspace.isLoading || workspace.currentData === undefined) return <p role="status">{t("common.loading")}</p>;
  if (!workspace.currentData) return <Navigate to={`/team/${spaceId}/agents`} replace />;
  return (
    <WorkspaceRegister
      key={workspace.currentData.instance_id}
      spaceId={spaceId}
      projectName={projectName}
      refreshing={workspace.isFetching}
      detail={workspace.currentData}
      onReload={() => void workspace.refetch()}
    />
  );
}

/** Lives with the project identity, separate from its content building blocks. */
export function ProjectOrganization({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const workspace = useBpWorkspaceQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const access = useSpaceAccess(spaceId, "write");
  if (workspace.isError || workspace.currentData === undefined) return null;
  if (workspace.currentData)
    return (
      <NavigationMenuItem
        type="link"
        label={t("rework.workspace.title")}
        icon={{ category: "outlined", type: "fact_check" }}
        linkProps={{ to: `/team/${spaceId}/processes` }}
      />
    );
  return access.allowed ? <WorkspaceAssistantAction spaceId={spaceId} author /> : null;
}
