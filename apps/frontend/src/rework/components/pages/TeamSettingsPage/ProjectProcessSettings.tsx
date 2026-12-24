// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// A project's process, in its settings: the process it follows, with the way to its
// overview, or, for whoever can give it one, the association a project made without a
// process gets later. Detaching or changing a process is not offered.

import { useState } from "react";
import type { ThunkDispatch, UnknownAction } from "@reduxjs/toolkit";
import { useDispatch } from "react-redux";
import { Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import type { ProjectProcess } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  enhancedControlPlaneApi,
  useMySpacesQuery,
  useProcessGetProjectQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ProcessAssociation } from "../ProcessPages/ProcessAssociation";
import { CREATE_OWN_PROCESS, errorStatus } from "../ProcessPages/processApi";
import { parseProcessYaml } from "../ProcessPages/processYaml";
import styles from "./TeamSettingsPage.module.scss";

export function ProjectProcessSettings({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useDispatch<ThunkDispatch<unknown, unknown, UnknownAction>>();
  const { showSuccess } = useToast();
  // Who can associate a process: the overview's own check.
  const access = useSpaceAccess(spaceId, "write");
  const spaces = useMySpacesQuery();
  const kind = spaces.currentData?.find((space) => space.id === spaceId)?.kind;
  const query = useProcessGetProjectQuery(
    { spaceId },
    { skip: !access.offered || kind !== "project", refetchOnMountOrArgChange: true },
  );
  const [associating, setAssociating] = useState(false);
  const overview = `/team/${spaceId}/overview`;

  if (spaces.currentData && kind !== "project") return <Navigate to={`/team/${spaceId}/settings/members`} replace />;

  const associated = (created: ProjectProcess) => {
    dispatch(enhancedControlPlaneApi.util.upsertQueryData("processGetProject", { spaceId }, created));
    setAssociating(false);
    showSuccess({ summary: t("rework.processes.associate.done") });
    navigate(overview);
  };

  const failed = query.isError && !query.isFetching;
  const none = failed && errorStatus(query.error) === 404;
  const name = query.currentData ? parseProcessYaml(query.currentData.applied_yaml).definition?.name : undefined;

  const renderBody = () => {
    if (access.error || (failed && !none)) return <span role="alert">{t("rework.manager.unavailable")}</span>;
    if ((!access.settled && !access.visible) || !spaces.currentData)
      return <span role="status">{t("common.loading")}</span>;
    if (!access.offered) return <span role="alert">{t("rework.spaceMembers.forbidden")}</span>;
    if (query.currentData)
      return (
        <div className={styles.processCard}>
          <span className={styles.processName}>{name ?? t("rework.processes.project.process")}</span>
          <span className={styles.processHint}>{t("rework.processes.settings.follows")}</span>
          <Button
            color="primary"
            variant="outlined"
            size="small"
            icon={{ category: "outlined", type: "dashboard_2" }}
            onClick={() => navigate(overview)}
          >
            {t("rework.processes.settings.openOverview")}
          </Button>
        </div>
      );
    if (!none) return <span role="status">{t("common.loading")}</span>;
    return (
      <div className={styles.processCard}>
        <span className={styles.processHint}>{t("rework.processes.project.noProcess")}</span>
        <Button
          color="primary"
          variant="filled"
          size="small"
          icon={{ category: "outlined", type: "account_tree" }}
          // The dialog opens once the published processes are loaded.
          disabled={!access.allowed || associating}
          onClick={() => setAssociating(true)}
        >
          {t("rework.processes.associate.title")}
        </Button>
      </div>
    );
  };

  return (
    <div className={`${styles.teamSettingsPage} ${styles.processPage}`} data-shell-scroll="none">
      <PageHeader title={t("rework.processes.settings.title")} />
      {renderBody()}
      {associating && (
        <ProcessAssociation
          confirmDisabled={!access.allowed}
          spaceId={spaceId}
          onClose={() => setAssociating(false)}
          onAssociated={associated}
          onCreateOwn={() => navigate(overview, { state: CREATE_OWN_PROCESS })}
        />
      )}
    </div>
  );
}
