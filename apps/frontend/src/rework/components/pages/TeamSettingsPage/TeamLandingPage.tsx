// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { Navigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useProjectHasProcess } from "@core/hooks/useProjectHasProcess";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";

export default function TeamLandingPage() {
  const { teamId } = useParams();
  const { t } = useTranslation();
  const content = useSpaceAccess(teamId, "read");
  const spaces = useMySpacesQuery();
  const kind = spaces.currentData?.find((item) => item.id === teamId)?.kind;
  // A project opens its overview only when it follows a process.
  const process = useProjectHasProcess(kind === "project" && content.allowed ? teamId : undefined);
  // The organization's panel is Home: its old landing keeps bookmarks working.
  if (!spaces.isError && spaces.currentData?.some((item) => item.id === teamId && item.kind === "organization"))
    return <Navigate to="/home" replace />;
  if (content.error || (content.allowed && spaces.isError))
    return <span role="alert">{t("rework.manager.unavailable")}</span>;
  if (
    !content.settled ||
    (!spaces.currentData && !spaces.isError) ||
    (kind === "project" && content.allowed && !process.settled)
  )
    return <span role="status">{t("common.loading")}</span>;
  // Teams open their projects, projects their overview (or their agents without a process),
  // personal spaces their agents.
  const destination = kind === "team" ? "projects" : kind === "project" && process.hasProcess ? "overview" : "agents";
  if (content.allowed) return <Navigate to={`/team/${teamId}/${destination}`} replace />;
  return <span role="alert">{t("rework.spaceMembers.forbidden")}</span>;
}
