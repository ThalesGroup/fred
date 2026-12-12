// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The team's processes (E1). "Nouveau processus" creates an empty draft and
// opens the editor on it (E2).

import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import {
  useProcessCreateMutation,
  useProcessListQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ProcessList } from "./ProcessList";
import styles from "./ProcessPages.module.css";

export default function TeamProcessesPage() {
  const { teamId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { notifyApiError } = useApiErrorToast();
  const access = useSpaceAccess(teamId, "write");
  const list = useProcessListQuery({ spaceId: teamId }, { skip: !teamId, refetchOnMountOrArgChange: true });
  const [create, creation] = useProcessCreateMutation();

  const createProcess = async () => {
    try {
      const created = await create({ spaceId: teamId, createProcessRequest: {} }).unwrap();
      navigate(`/team/${teamId}/processes/${created.id}`);
    } catch (error) {
      notifyApiError(error, {
        summary: t("rework.processes.errors.create"),
        fallbackDetail: t("rework.processes.errors.retry"),
      });
    }
  };
  const open = (id: string) => navigate(`/team/${teamId}/processes/${id}`);
  const processes = list.currentData ?? [];

  return (
    <div className={`${styles.page} ${styles.listPage}`}>
      <PageHeader
        title={t("rework.processes.list.title")}
        subtitle={t("rework.processes.list.subtitle")}
        actions={
          access.offered && (
            <Button
              color="primary"
              variant="filled"
              size="small"
              icon={{ category: "outlined", type: "add" }}
              disabled={!access.allowed || creation.isLoading}
              onClick={() => void createProcess()}
            >
              {t("rework.processes.list.create")}
            </Button>
          )
        }
      />
      {list.isLoading ? (
        <div className={styles.loading}>
          <Spinner />
        </div>
      ) : list.isError ? (
        <PageEmptyState
          icon="error"
          message={t("rework.processes.errors.load")}
          action={{ label: t("rework.processes.errors.reload"), icon: "refresh", onClick: () => void list.refetch() }}
        />
      ) : processes.length === 0 ? (
        <PageEmptyState
          icon="account_tree"
          message={t("rework.processes.list.empty")}
          description={t("rework.processes.list.emptyHelp")}
          action={
            access.offered
              ? {
                  label: t("rework.processes.list.create"),
                  onClick: () => void createProcess(),
                  disabled: !access.allowed || creation.isLoading,
                }
              : undefined
          }
        />
      ) : (
        <ProcessList processes={processes} onOpen={open} />
      )}
    </div>
  );
}
