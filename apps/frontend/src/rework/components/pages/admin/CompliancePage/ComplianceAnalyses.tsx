// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import {
  controlPlaneApi,
  type ComplianceAnalysisKind,
  type ComplianceAdminContact,
  useGetComplianceAnalysisQuery,
  useStartComplianceAnalysisMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./CompliancePage.module.css";

const AI_ACT_SOURCE = "https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A02024R1689-20260727";

function Contacts({ contacts }: { contacts: ComplianceAdminContact[] }) {
  const { t } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance.analysis" });
  const known = contacts.filter((contact) => contact.name || contact.email);
  if (!known.length) return t("noContact");
  return (
    <ul className={styles.contacts}>
      {known.map(({ name, email }, index) => (
        <li key={`${name ?? ""}/${email ?? ""}/${index}`}>
          {name && <span>{name}</span>}
          {email && <a href={`mailto:${encodeURIComponent(email)}`}>{email}</a>}
        </li>
      ))}
    </ul>
  );
}

function AnalysisPanel({ kind }: { kind: ComplianceAnalysisKind }) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance.analysis" });
  const { agentsNicknameSingular, agentsNicknamePlural } = useFrontendProperties();
  const args = { kind };
  const cached = controlPlaneApi.endpoints.getComplianceAnalysis.useQueryState(args);
  const { data, isLoading, isError, refetch } = useGetComplianceAnalysisQuery(args, {
    pollingInterval: cached.data?.status === "running" ? 4000 : 0,
    refetchOnMountOrArgChange: true,
  });
  const [start, { isLoading: starting }] = useStartComplianceAnalysisMutation();
  const [startError, setStartError] = useState(false);
  const running = starting || data?.status === "running";
  const report = data?.report;

  async function run() {
    setStartError(false);
    try {
      const language = i18n.resolvedLanguage?.startsWith("fr") ? "fr" : "en";
      await start({ kind, bodyStartComplianceAnalysis: { language } }).unwrap();
      await refetch().unwrap();
    } catch {
      setStartError(true);
    }
  }

  return (
    <section className={styles.analysisPanel} aria-labelledby={`compliance-${kind}`}>
      <div className={styles.panelHeading}>
        <div>
          <h2 id={`compliance-${kind}`}>{t(`${kind}.title`)}</h2>
          <p>{t(`${kind}.description`, { agentsNicknamePlural })}</p>
          {kind === "ai_act" && (
            <a href={AI_ACT_SOURCE} target="_blank" rel="noreferrer">
              {t("ai_act.source")}
            </a>
          )}
        </div>
        <Button
          type="button"
          color="primary"
          variant="filled"
          size="medium"
          disabled={running || isLoading || isError || data?.status === "unavailable"}
          onClick={() => void run()}
        >
          {t(running ? "running" : "run")}
        </Button>
      </div>
      {running && <p role="status">{t("runningDetail")}</p>}
      {(startError || data?.status === "failed") && (
        <p role="alert" className={styles.error}>
          {t("failed")}
        </p>
      )}
      {data?.status === "unavailable" && <p role="status">{t("unavailable")}</p>}
      {isError && (
        <div className={styles.panelHeading}>
          <p role="alert" className={styles.error}>
            {t("loadError")}
          </p>
          <Button type="button" color="secondary" variant="outlined" size="small" onClick={() => void refetch()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {isLoading && <p role="status">{t("loading")}</p>}
      {report ? (
        <>
          <p className={styles.reportMetadata}>
            {t("report", {
              date: new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
                new Date(report.generated_at),
              ),
              count: report.findings.length,
              total: report.total_agents,
              agentsNicknamePlural,
              version: report.prompt_version.slice(0, 12),
            })}
            {report.models.length > 0 && ` · ${report.models.join(", ")}`}
          </p>
          {report.findings.length ? (
            <div className={styles.reportTable}>
              <table aria-label={t(`${kind}.title`)}>
                <thead>
                  <tr>
                    <th scope="col">{agentsNicknameSingular}</th>
                    <th scope="col">{t("team")}</th>
                    <th scope="col">{t("admins")}</th>
                    <th scope="col">{t("status")}</th>
                    <th scope="col">{t("reason")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.findings.map((row, index) => (
                    <tr key={`${row.team_id}/${row.agent_name}/${index}`}>
                      <th scope="row">{row.agent_name}</th>
                      <td>{row.team_name}</td>
                      <td>
                        <Contacts contacts={data?.contacts?.[row.team_id] ?? []} />
                      </td>
                      <td>{t(`finding.${row.status}`)}</td>
                      <td>
                        {row.reason}
                        {row.legal_basis && <small className={styles.legalBasis}>{row.legal_basis}</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>{t("noFindings")}</p>
          )}
        </>
      ) : (
        !isLoading && !isError && !running && <p>{t("noReport")}</p>
      )}
    </section>
  );
}

export default function ComplianceAnalyses() {
  return (
    <div className={styles.analysisLayout}>
      <AnalysisPanel kind="alignment" />
      <AnalysisPanel kind="ai_act" />
    </div>
  );
}
