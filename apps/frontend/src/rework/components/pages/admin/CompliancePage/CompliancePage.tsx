// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import Checkbox from "@shared/atoms/Checkbox/Checkbox";
import TextInput from "@shared/atoms/TextInput/TextInput";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import Select from "@shared/molecules/Select/Select";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { handlePlatformAccessResponse } from "../../../../../common/platformAccess";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import type { ExportComplianceInventoryApiArg } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadFile, filenameFromDisposition } from "../../../../../utils/downloadUtils";
import styles from "./CompliancePage.module.css";

type UsagePeriod = 12 | 1 | "custom";
type ExportError = "busy" | "invalidRange" | "tooLarge" | "error";
const EXPORT_ERRORS: Partial<Record<number, ExportError>> = {
  413: "tooLarge",
  422: "invalidRange",
  429: "busy",
};

export default function CompliancePage() {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance" });
  const { agentsNicknameSingular, agentsNicknamePlural } = useFrontendProperties();
  const [period, setPeriod] = useState<UsagePeriod>(12);
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [untilNow, setUntilNow] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<ExportError>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
  const endDate = untilNow ? today : until;
  const invalidRange = since > today || endDate > today || Boolean(endDate && since > endDate);
  const canExport = period !== "custom" || Boolean(since && endDate && !invalidRange);
  const visibleError = period === "custom" && invalidRange ? "invalidRange" : error;

  async function exportInventory() {
    if (pending.current || !canExport) return;
    const controller = new AbortController();
    pending.current = controller;
    setExporting(true);
    setError(undefined);
    try {
      const bounds = {
        since,
        until: untilNow ? "now" : until,
      } satisfies Pick<ExportComplianceInventoryApiArg, "since" | "until">;
      const query = new URLSearchParams({
        lang: i18n.resolvedLanguage?.startsWith("en") ? "en" : "fr",
        agents_nickname_singular: agentsNicknameSingular,
        agents_nickname_plural: agentsNicknamePlural,
        ...(period === "custom" ? bounds : { months: String(period) }),
      });
      await KeyCloakService.ensureFreshToken(30);
      const response = await fetch(`/control-plane/v1/admin/compliance/export?${query}`, {
        headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      await handlePlatformAccessResponse(response);
      if (!response.ok) {
        setError(EXPORT_ERRORS[response.status] ?? "error");
        return;
      }
      const archive = await response.blob();
      if (!controller.signal.aborted) {
        downloadFile(archive, filenameFromDisposition(response.headers.get("Content-Disposition")) ?? "compliance.zip");
      }
    } catch {
      if (!controller.signal.aborted) setError("error");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return (
    <section className={styles.page} data-tour={TOUR_ANCHORS.compliancePage} aria-label={t("title")}>
      <PageHeader title={t("title")} subtitle={t("subtitle", { agentsNicknamePlural })} />
      <div className={styles.controls}>
        <Select<UsagePeriod>
          size="medium"
          compact
          label={t("period")}
          value={period}
          onChange={(value) => {
            setPeriod(value);
            setError(undefined);
          }}
          disabled={exporting}
          options={[
            { value: 12, key: "year", label: t("year") },
            { value: 1, key: "month", label: t("month") },
            { value: "custom", key: "custom", label: t("custom") },
          ]}
        />
        {period === "custom" && (
          <>
            <div className={styles.dateField}>
              <TextInput
                type="date"
                compact
                size="medium"
                label={t("since")}
                value={since}
                max={endDate || today}
                disabled={exporting}
                onChange={(event) => {
                  setSince(event.target.value);
                  setError(undefined);
                }}
              />
            </div>
            {!untilNow && (
              <div className={styles.dateField}>
                <TextInput
                  type="date"
                  compact
                  size="medium"
                  label={t("until")}
                  value={until}
                  min={since || undefined}
                  max={today}
                  disabled={exporting}
                  onChange={(event) => {
                    setUntil(event.target.value);
                    setError(undefined);
                  }}
                />
              </div>
            )}
            <Checkbox
              className={styles.untilNow}
              label={t("untilNow")}
              checked={untilNow}
              disabled={exporting}
              onChange={(event) => {
                setUntilNow(event.target.checked);
                setError(undefined);
              }}
            />
          </>
        )}
        <Button
          type="button"
          color="primary"
          variant="filled"
          size="medium"
          icon={{ category: "outlined", type: "download" }}
          disabled={exporting || !canExport}
          aria-busy={exporting}
          data-tour={TOUR_ANCHORS.complianceDownload}
          onClick={() => void exportInventory()}
        >
          {t(exporting ? "preparing" : "export")}
        </Button>
      </div>
      {visibleError && (
        <p role="alert" className={styles.error}>
          {t(visibleError)}
        </p>
      )}
    </section>
  );
}
