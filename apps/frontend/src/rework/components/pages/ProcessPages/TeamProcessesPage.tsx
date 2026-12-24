// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// The team's processes (E1). "Nouveau processus" opens an empty editor (E2),
// which creates the draft with its first change. An editor deletes a process
// after a confirmation; the projects using it keep their copy.

import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { BetaBadge } from "@shared/atoms/BetaBadge/BetaBadge";
import { Spinner } from "@shared/atoms/Spinner/Spinner";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import type { ProcessSummary } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useProcessArchiveMutation,
  useProcessListQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { ProcessList } from "./ProcessList";
import { NEW_PROCESS, errorStatus } from "./processApi";
import styles from "./ProcessPages.module.css";

export default function TeamProcessesPage() {
  const { teamId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { notifyApiError } = useApiErrorToast();
  const { showSuccess } = useToast();
  const access = useSpaceAccess(teamId, "write");
  const list = useProcessListQuery({ spaceId: teamId }, { skip: !teamId, refetchOnMountOrArgChange: true });
  const [archive, archiving] = useProcessArchiveMutation();
  const [deleting, setDeleting] = useState<ProcessSummary | null>(null);

  // Nothing is created yet: the editor creates the draft with its first change.
  const createProcess = () => navigate(`/team/${teamId}/processes/${NEW_PROCESS}`);
  const open = (id: string) => navigate(`/team/${teamId}/processes/${id}`);
  const confirmDelete = async () => {
    if (!deleting || !access.allowed || archiving.isLoading) return;
    try {
      await archive({ spaceId: teamId, processId: deleting.id }).unwrap();
      setDeleting(null);
      showSuccess({ summary: t("rework.processes.list.deleted") });
    } catch (error) {
      // Someone deleted it already: done, and the list catches up.
      if (errorStatus(error) === 404) {
        setDeleting(null);
        void list.refetch();
        return;
      }
      notifyApiError(error, {
        summary: t("rework.processes.errors.delete"),
        fallbackDetail: t("rework.processes.errors.retry"),
      });
    }
  };
  const deletingName = deleting?.name || t("rework.processes.editor.untitled");
  const processes = list.currentData ?? [];

  return (
    <div className={`${styles.page} ${styles.listPage}`}>
      <PageHeader
        title={t("rework.processes.list.title")}
        titleAction={<BetaBadge />}
        subtitle={t("rework.processes.list.subtitle")}
        actions={
          access.offered && (
            <Button
              color="primary"
              variant="filled"
              size="small"
              icon={{ category: "outlined", type: "add" }}
              disabled={!access.allowed}
              onClick={createProcess}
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
                  onClick: createProcess,
                  disabled: !access.allowed,
                }
              : undefined
          }
        />
      ) : (
        <ProcessList
          processes={processes}
          onOpen={open}
          onDelete={access.visible ? setDeleting : undefined}
          deleteDisabled={!access.allowed}
        />
      )}
      <ConfirmationDialog
        open={deleting !== null}
        title={t("rework.processes.list.deleteTitle", { name: deletingName })}
        message={t("rework.processes.list.deleteMessage", { count: deleting?.projects_count ?? 0 })}
        confirmLabel={t("rework.processes.list.deleteConfirm")}
        cancelLabel={t("rework.processes.list.deleteCancel")}
        criticalAction
        confirmDisabled={!access.allowed || archiving.isLoading}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
