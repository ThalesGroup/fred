// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import Button from "@shared/atoms/Button/Button";
import { useBpWorkspaceQuery, type WorkspaceView } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { WorkspaceStateView } from "./WorkspaceStateView";
import styles from "./BusinessProcessesPage.module.css";

export function WorkspaceProjection({ spaceId, view }: { spaceId: string; view: WorkspaceView }) {
  const { t } = useTranslation();
  const workspace = useBpWorkspaceQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  useRefetchOnWindowFocus(workspace.refetch, workspace.isUninitialized);
  return (
    <section className={styles.section} aria-label={t(`rework.workspace.views.${view}`)}>
      <p>{t("rework.workspace.projectionHelp")}</p>
      <div className={styles.row}>
        <Link className={styles.link} to={`/team/${spaceId}/processes`}>
          {t("rework.workspace.openRegister")}
        </Link>
        <Button
          color="primary"
          variant="text"
          size="small"
          disabled={workspace.isFetching}
          onClick={() => void workspace.refetch()}
        >
          {t("rework.businessProcess.reload")}
        </Button>
      </div>
      {workspace.isError ? (
        <p role="alert">{t("rework.workspace.projectionError")}</p>
      ) : workspace.isFetching ? (
        <p role="status">{t("common.loading")}</p>
      ) : workspace.currentData ? (
        <>
          <p>{t("rework.workspace.snapshot", { revision: workspace.currentData.revision })}</p>
          <WorkspaceStateView spaceId={spaceId} detail={workspace.currentData} view={view} />
        </>
      ) : (
        <p>{t("rework.workspace.noWorkspace")}</p>
      )}
    </section>
  );
}
