// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { Navigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./BusinessProcessesPage.module.css";
import { WorkspacePanel } from "./WorkspacePanel";

export default function BusinessProcessesPage() {
  const { teamId = "" } = useParams();
  const memberships = useMySpacesQuery();
  const spaces = memberships.currentData;
  const space = spaces?.find((item) => item.id === teamId);
  const { t } = useTranslation();
  if (memberships.isError) return <p role="alert">{t("rework.businessProcess.loadError")}</p>;
  if (!spaces) return <p role="status">{t("common.loading")}</p>;
  if (space?.kind === "team") return <Navigate to={`/team/${teamId}/projects`} replace />;
  if (space?.kind !== "project") return <p role="alert">{t("rework.businessProcess.projectRequired")}</p>;
  return (
    <div className={styles.page} data-shell-scroll="none">
      <PageHeader title={space.name} />
      <WorkspacePanel key={teamId} spaceId={teamId} />
    </div>
  );
}
