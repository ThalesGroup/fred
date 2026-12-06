// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import StatusBadge from "@shared/atoms/StatusBadge/StatusBadge";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import PageEmptyState from "@shared/molecules/PageEmptyState/PageEmptyState";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { useMySpacesQuery } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useBpCasesQuery, useBpMethodsQuery } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import { CreateProcessCaseDialog, ExampleMethodDialog } from "./ProcessCreationDialogs";
import { ProcessCaseDetail } from "./ProcessCaseDetail";
import styles from "./BusinessProcessesPage.module.css";

export default function BusinessProcessesPage() {
  const { teamId = "", caseId } = useParams();
  const memberships = useMySpacesQuery();
  const spaces = memberships.currentData;
  const space = spaces?.find((item) => item.id === teamId);
  const { t } = useTranslation();
  if (memberships.isError) return <p role="alert">{t("rework.businessProcess.loadError")}</p>;
  if (!spaces) return <p role="status">{t("common.loading")}</p>;
  if (space?.kind !== "project") return <p role="alert">{t("rework.businessProcess.projectRequired")}</p>;
  return caseId ? (
    <ProcessCaseDetail key={`${teamId}:${caseId}`} spaceId={teamId} caseId={caseId} />
  ) : (
    <CaseDirectory key={teamId} spaceId={teamId} />
  );
}

function CaseDirectory({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const spaces = useMySpacesQuery().currentData;
  const project = spaces?.find((item) => item.id === spaceId);
  const team = spaces?.find((item) => item.kind === "team" && project?.path.includes(item.id));
  const cases = useBpCasesQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const methods = useBpMethodsQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const access = useSpaceAccess(spaceId, "write");
  const [dialog, setDialog] = useState<"case" | "example" | null>(null);
  return (
    <div className={styles.page} data-shell-scroll="none">
      <PageHeader
        title={t("rework.businessProcess.title")}
        subtitle={t("rework.businessProcess.subtitle")}
        actions={
          access.offered && (
            <Button
              color="primary"
              variant="filled"
              size="small"
              disabled={!access.allowed || !methods.currentData?.length}
              onClick={() => setDialog("case")}
            >
              {t("rework.businessProcess.createCase")}
            </Button>
          )
        }
      />
      <section className={styles.section}>
        <h2>{t("rework.businessProcess.startTitle")}</h2>
        <p>{t("rework.businessProcess.startHelp")}</p>
        <div className={styles.row}>
          {team && (
            <Link className={styles.link} to={`/team/${team.id}/agents`}>
              {t("rework.businessProcess.openTeamAssistants")}
            </Link>
          )}
          <Link className={styles.link} to={`/team/${spaceId}/agents`}>
            {t("rework.businessProcess.openAssistants")}
          </Link>
          <Button color="primary" variant="text" size="small" onClick={() => setDialog("example")}>
            {t("rework.businessProcess.createExample")}
          </Button>
        </div>
        {methods.isError ? (
          <p role="alert">{t("rework.businessProcess.methodsError")}</p>
        ) : (
          methods.currentData?.length === 0 && <p>{t("rework.businessProcess.noMethods")}</p>
        )}
      </section>
      {cases.isError ? (
        <p role="alert">{t("rework.businessProcess.loadError")}</p>
      ) : !cases.currentData ? (
        <p role="status">{t("common.loading")}</p>
      ) : cases.currentData.length === 0 ? (
        <PageEmptyState icon="fact_check" message={t("rework.businessProcess.empty")} />
      ) : (
        <section className={styles.section}>
          <div className={styles.table}>
            <DataTable
              data={cases.currentData}
              rowKey={(item) => item.id}
              pageSize={20}
              columns={[
                {
                  label: t("rework.businessProcess.caseName"),
                  size: "2fr",
                  cellRenderer: (item) => (
                    <Link className={styles.link} to={`/team/${spaceId}/processes/${item.id}`}>
                      {item.name}
                    </Link>
                  ),
                },
                {
                  label: t("rework.businessProcess.status"),
                  size: "1fr",
                  cellRenderer: (item) => (
                    <StatusBadge
                      tone={item.status === "submitted" ? "info" : "neutral"}
                      label={t(`rework.businessProcess.statuses.${item.status}`)}
                    />
                  ),
                },
                {
                  label: t("rework.businessProcess.updated"),
                  size: "1fr",
                  cellRenderer: (item) => new Date(item.updated_at).toLocaleString(),
                },
              ]}
            />
          </div>
          {cases.currentData.length === 100 && <p>{t("rework.businessProcess.listLimit")}</p>}
        </section>
      )}
      {dialog === "case" && methods.currentData && (
        <CreateProcessCaseDialog
          spaceId={spaceId}
          methods={methods.currentData}
          onClose={() => setDialog(null)}
          onCreated={(id) => navigate(`/team/${spaceId}/processes/${id}`)}
        />
      )}
      {dialog === "example" && (
        <ExampleMethodDialog
          spaceId={spaceId}
          onClose={() => setDialog(null)}
          onCreated={() => {
            setDialog(null);
            void methods.refetch();
          }}
        />
      )}
    </div>
  );
}
