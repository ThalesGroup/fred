// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";
import { useOrganizationSupervisionAccess } from "@core/hooks/useOrganizationSupervisionAccess";
import Button from "@shared/atoms/Button/Button";
import TextInput from "@shared/atoms/TextInput/TextInput";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { TOUR_ANCHORS } from "../../../features/onboarding/tourAnchors";
import { sessionQueryArgs } from "../../../../slices/controlPlane/controlPlaneApi";
import { enhancedControlPlaneApi as api } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import choices from "./PersonalRetentionPage.module.scss";
import styles from "./UiSettingsPage/HomeSettingsSection.module.scss";

export default function PersonalRetentionPage() {
  const { t } = useTranslation();
  const access = useOrganizationSupervisionAccess();
  const id = access.organizationId;
  const settings = api.usePersonalRetentionQuery(sessionQueryArgs({ organizationId: id ?? "" }), {
    skip: !id || !access.visible,
    refetchOnMountOrArgChange: true,
  });
  if (!access.visible || !id) return access.loading ? null : <Navigate to="/unauthorized" replace />;
  if (settings.isError) return <p role="alert">{t("rework.retention.error")}</p>;
  if (!settings.currentData) return <p role="status">{t("common.loading")}</p>;
  return (
    <div>
      <PageHeader title={t("rework.retention.title")} subtitle={access.organization?.name} />
      <RetentionEditor
        key={id + ":" + settings.currentData.days}
        organizationId={id}
        days={settings.currentData.days}
        canWrite={access.allowed}
      />
    </div>
  );
}

const options = [30, 90, 180, "custom", 0] as const;
type Option = (typeof options)[number];

function RetentionEditor({
  organizationId,
  days,
  canWrite,
}: {
  organizationId: string;
  days: number;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const { showSuccess, showError } = useToast();
  const [save, saving] = api.useSetPersonalRetentionMutation();
  const [choice, setChoice] = useState<Option>(options.find((value) => value === days) ?? "custom");
  const [draft, setDraft] = useState(String(days || 90));
  const next = choice === "custom" ? Number(draft) : choice;
  const invalid = choice === "custom" && (!Number.isInteger(next) || next < 7 || next > 365);
  const disabled = !canWrite || saving.isLoading;
  async function persist() {
    try {
      await save({ organizationId, personalRetention: { days: next } }).unwrap();
      showSuccess({ summary: t("rework.retention.saved") });
    } catch {
      showError({ summary: t("rework.retention.error") });
    }
  }
  return (
    <section className={styles.section}>
      <div className={styles.header}>
        <h2 className={styles.title} id="retention-period">
          {t("rework.retention.period")}
        </h2>
        <p className={styles.hint}>{t("rework.retention.scope")}</p>
      </div>
      <div
        className={choices.options}
        role="radiogroup"
        aria-labelledby="retention-period"
        data-tour={TOUR_ANCHORS.personalRetention}
      >
        {options.map((value) => (
          <label key={value}>
            <input
              type="radio"
              name="retention"
              value={value}
              checked={choice === value}
              disabled={disabled}
              onChange={() => setChoice(value)}
            />
            {value === "custom"
              ? t("rework.retention.custom")
              : value === 0
                ? t("rework.retention.unlimited")
                : t("rework.retention.preset", { days: value })}
          </label>
        ))}
      </div>
      {choice === "custom" && (
        <TextInput
          type="number"
          label={t("rework.retention.days")}
          min={7}
          max={365}
          step={1}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          error={invalid ? t("rework.retention.invalidDays") : undefined}
        />
      )}
      <p className={styles.hint} data-tour={TOUR_ANCHORS.retentionNotice}>
        {t(choice === 0 ? "rework.retention.keep" : "rework.retention.notice")}
      </p>
      <div className={styles.actions}>
        <Button
          color="primary"
          variant="filled"
          size="small"
          disabled={disabled || invalid || next === days}
          onClick={() => void persist()}
        >
          {t("rework.retention.save")}
        </Button>
      </div>
    </section>
  );
}
