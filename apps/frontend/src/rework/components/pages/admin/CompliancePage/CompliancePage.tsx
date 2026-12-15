// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import Select from "@shared/molecules/Select/Select";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { handlePlatformAccessResponse } from "../../../../../common/platformAccess";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import type { ExportComplianceInventoryApiArg } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadFile, filenameFromDisposition } from "../../../../../utils/downloadUtils";
import styles from "./CompliancePage.module.css";

export default function CompliancePage() {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance" });
  const { agentsNicknameSingular, agentsNicknamePlural } = useFrontendProperties();
  const [months, setMonths] = useState(12);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<"busy" | "error">();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function exportInventory() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setExporting(true);
    setError(undefined);
    try {
      const args = {
        months,
        lang: i18n.resolvedLanguage?.startsWith("en") ? "en" : "fr",
        agentsNicknameSingular,
        agentsNicknamePlural,
      } satisfies Required<ExportComplianceInventoryApiArg>;
      const query = new URLSearchParams({
        months: String(args.months),
        lang: args.lang,
        agents_nickname_singular: args.agentsNicknameSingular,
        agents_nickname_plural: args.agentsNicknamePlural,
      });
      await KeyCloakService.ensureFreshToken(30);
      const response = await fetch(`/control-plane/v1/admin/compliance/export?${query}`, {
        headers: { Authorization: `Bearer ${KeyCloakService.GetToken() ?? ""}` },
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      await handlePlatformAccessResponse(response);
      if (!response.ok) {
        setError(response.status === 429 ? "busy" : "error");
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
        <Select
          size="medium"
          compact
          label={t("period")}
          value={months}
          onChange={setMonths}
          disabled={exporting}
          options={[
            { value: 12, key: "year", label: t("year") },
            { value: 1, key: "month", label: t("month") },
          ]}
        />
        <Button
          type="button"
          color="primary"
          variant="filled"
          size="medium"
          icon={{ category: "outlined", type: "download" }}
          disabled={exporting}
          aria-busy={exporting}
          data-tour={TOUR_ANCHORS.complianceDownload}
          onClick={() => void exportInventory()}
        >
          {t(exporting ? "preparing" : "export")}
        </Button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {t(error)}
        </p>
      )}
    </section>
  );
}
