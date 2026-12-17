// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import TimeRangeSelector from "@shared/molecules/TimeRangeSelector/TimeRangeSelector";
import {
  calendarDate,
  resolveDatePreset,
  type TimePresetKey,
} from "@shared/molecules/TimeRangeSelector/timeRange.types";
import { handlePlatformAccessResponse } from "../../../../../common/platformAccess";
import { useFrontendProperties } from "../../../../../hooks/useFrontendProperties";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import type { ExportComplianceInventoryApiArg } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { downloadFile, filenameFromDisposition } from "../../../../../utils/downloadUtils";
import styles from "./CompliancePage.module.css";

const REPORT_TIME_ZONE = "Europe/Paris";
const EXPORT_PRESETS: TimePresetKey[] = ["last12CompletedMonths", "lastCompletedMonth"];
const CLOSED_MONTHS: Partial<Record<TimePresetKey, string>> = { last12CompletedMonths: "12", lastCompletedMonth: "1" };

type ExportError = "busy" | "invalidRange" | "tooLarge" | "error";
const EXPORT_ERRORS: Partial<Record<number, ExportError>> = {
  413: "tooLarge",
  422: "invalidRange",
  429: "busy",
};

export default function CompliancePage() {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance" });
  const { agentsNicknameSingular, agentsNicknamePlural } = useFrontendProperties();
  const [period, setPeriod] = useState(() =>
    resolveDatePreset("last12CompletedMonths", calendarDate(new Date(), REPORT_TIME_ZONE)),
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<ExportError>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function exportInventory() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setExporting(true);
    setError(undefined);
    try {
      await KeyCloakService.ensureFreshToken(30);
      const currentMonth = period.presetKey === "thisMonth" && !period.offset;
      const range = currentMonth ? resolveDatePreset("thisMonth", calendarDate(new Date(), REPORT_TIME_ZONE)) : period;
      const months = period.presetKey && !period.offset ? CLOSED_MONTHS[period.presetKey] : undefined;
      const bounds = { since: range.since, until: range.until } satisfies Pick<
        ExportComplianceInventoryApiArg,
        "since" | "until"
      >;
      const query = new URLSearchParams({
        lang: i18n.resolvedLanguage?.startsWith("en") ? "en" : "fr",
        agents_nickname_singular: agentsNicknameSingular,
        agents_nickname_plural: agentsNicknamePlural,
        ...(months ? { months } : bounds),
      });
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
    <section className={styles.page} aria-label={t("title")}>
      <PageHeader title={t("title")} subtitle={t("subtitle", { agentsNicknamePlural })} />
      <div className={styles.controls}>
        <TimeRangeSelector
          value={period}
          onChange={(range) => {
            setPeriod(range);
            setError(undefined);
          }}
          presetKeys={EXPORT_PRESETS}
          calendarTimeZone={REPORT_TIME_ZONE}
          ariaLabel={t("period")}
          dropdownAlign="start"
          disabled={exporting}
        />
        <Button
          type="button"
          color="primary"
          variant="filled"
          size="medium"
          icon={{ category: "outlined", type: "download" }}
          disabled={exporting}
          aria-busy={exporting}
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
