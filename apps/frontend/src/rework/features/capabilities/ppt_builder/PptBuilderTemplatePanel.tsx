// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Shared by the Advanced widget and the Simple pack options. The slide review
// moves out of the collapsed advanced section when the analysis set slides
// aside itself. Nothing here is mandatory.

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadErrorBoundary } from "@shared/molecules/LoadErrorBoundary/LoadErrorBoundary";
import { Link } from "react-router-dom";
import Button from "@shared/atoms/Button/Button";
import Chip from "@shared/atoms/Chip/Chip.tsx";
import Icon from "@shared/atoms/Icon/Icon";
import { Spinner } from "@shared/atoms/Spinner/Spinner.tsx";
import { helpLangFor } from "@rework/features/helpCenter/manifest";
import { AdvancedSettingsSection } from "../AdvancedSettingsSection";
import { PptBuilderPlanSettings } from "./PptBuilderPlanSettings";
import { PptBuilderVarietySettings } from "./PptBuilderVarietySettings";
import { PptBuilderVisionSettings } from "./PptBuilderVisionSettings";
import { hasAnalysisExclusions } from "./types";
import { isInProgress, type PptBuilderAnalysis } from "./usePptBuilderAnalysis";
import styles from "./PptBuilderTemplatePanel.module.css";

// The review's react-pdf thumbnails load when the review opens.
const PatternReviewDialog = lazy(async () => ({
  default: (await import("./PatternReviewDialog")).PatternReviewDialog,
}));

interface Props {
  disabled: boolean;
  analysis: PptBuilderAnalysis;
  configValues: Record<string, unknown>;
  onConfigChange: (key: string, value: unknown) => void;
}

export function PptBuilderTemplatePanel({ disabled, analysis, configValues, onConfigChange }: Props) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!disabled && configValues.use_vision === true) onConfigChange("use_vision", false);
  }, [disabled, configValues, onConfigChange]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const { phase, stagedFile, hasPersistedTemplate, effective, summary } = analysis;
  const readOnlyReview = phase === "builtin" || disabled;
  const needsReview = phase !== "builtin" && effective !== null && hasAnalysisExclusions(effective.patterns ?? []);

  // The slide count and the review entry: in the advanced section, or up in
  // the template block while the analysis set slides aside.
  const reviewRow =
    summary && effective ? (
      <div className={styles.summaryRow}>
        <p className={styles.summary}>
          {t(
            phase !== "builtin" ? "capability.ppt_builder.form.summary" : "capability.ppt_builder.form.summaryBuiltin",
            { patterns: summary.patterns, excluded: summary.excluded },
          )}
        </p>
        <Button
          color="on-surface"
          variant="text"
          size="small"
          icon={{ category: "outlined", type: "grid_view" }}
          onClick={() => setReviewOpen(true)}
        >
          {t("capability.ppt_builder.form.review")}
        </Button>
      </div>
    ) : null;

  const handleClear = () => {
    analysis.handleClear();
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleUsePlatformTemplate = () => {
    analysis.handleUsePlatformTemplate();
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className={styles.root}>
      <div className={`${styles.settingCard} ${styles.template}`}>
        <div className={styles.uploadRow}>
          <input
            ref={fileInputRef}
            className={styles.fileInput}
            type="file"
            accept=".pptx"
            disabled={disabled}
            aria-label={t("capability.ppt_builder.form.uploadAria")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) analysis.handlePick(file);
            }}
          />
          <Button
            color="primary"
            variant="outlined"
            size="small"
            disabled={disabled}
            icon={{ category: "outlined", type: "upload" }}
            onClick={() => fileInputRef.current?.click()}
          >
            {hasPersistedTemplate || stagedFile
              ? t("capability.ppt_builder.form.replaceTemplate")
              : t("capability.ppt_builder.form.uploadTemplate")}
          </Button>
          {stagedFile ? (
            <Chip
              label={stagedFile.name}
              leading={<Icon category="outlined" type="slideshow" />}
              onRemove={handleClear}
              removeAriaLabel={t("capability.ppt_builder.form.clearAria")}
            />
          ) : hasPersistedTemplate ? (
            <Chip
              label={t(
                analysis.templateSource === "organization"
                  ? "capability.ppt_builder.form.organizationTemplate"
                  : "capability.ppt_builder.form.currentTemplate",
              )}
              leading={<Icon category="outlined" type="check_circle" />}
            />
          ) : (
            <Chip
              label={t("capability.ppt_builder.form.builtInTemplate")}
              leading={<Icon category="outlined" type="palette" />}
            />
          )}
          {hasPersistedTemplate && analysis.templateSource !== "organization" && (
            <Button
              type="button"
              color="on-surface"
              variant="text"
              size="small"
              disabled={disabled}
              onClick={handleUsePlatformTemplate}
            >
              {t("capability.ppt_builder.form.usePlatformTemplate")}
            </Button>
          )}
        </div>

        <AnalysisStatus analysis={analysis} disabled={disabled} />

        {analysis.droppedOverrides.length > 0 && (
          <p className={styles.summary}>
            {t("capability.ppt_builder.form.droppedOverrides", { count: analysis.droppedOverrides.length })}
          </p>
        )}

        {needsReview && reviewRow}

        <TemplateGuideLink />
      </div>

      <PptBuilderPlanSettings disabled={disabled} configValues={configValues} onConfigChange={onConfigChange} />

      <AdvancedSettingsSection>
        {reviewRow && !needsReview && <div className={styles.settingCard}>{reviewRow}</div>}
        <PptBuilderVisionSettings />
        <PptBuilderVarietySettings disabled={disabled} configValues={configValues} onConfigChange={onConfigChange} />
      </AdvancedSettingsSection>

      {reviewOpen && effective && (
        <LoadErrorBoundary fallback={<p role="alert">{t("capability.ppt_builder.review.loadFailed")}</p>}>
          <Suspense
            fallback={
              <p role="status">
                <Spinner size={16} decorative /> {t("capability.ppt_builder.review.loading")}
              </p>
            }
          >
            <PatternReviewDialog
              open={reviewOpen}
              inventory={effective}
              previewSource={analysis.previewSource}
              readOnly={readOnlyReview}
              onOverride={analysis.updateOverride}
              onClose={() => setReviewOpen(false)}
            />
          </Suspense>
        </LoadErrorBoundary>
      )}
    </div>
  );
}

/** Opens the Help Center guide on preparing a template, in its own tab like the Help Center. */
export function TemplateGuideLink() {
  const { t, i18n } = useTranslation();
  return (
    <Link
      className={styles.guideLink}
      to={`/help/${helpLangFor(i18n.language)}/guides/prepare-powerpoint-template`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t("capability.ppt_builder.form.templateGuide")}
    </Link>
  );
}

/** The line under the upload row: what happens to the template next. */
export function AnalysisStatus({ analysis, disabled = false }: { analysis: PptBuilderAnalysis; disabled?: boolean }) {
  const { t } = useTranslation();
  const { phase } = analysis;

  if (phase === "staged") return <p className={styles.status}>{t("capability.ppt_builder.analysis.staged")}</p>;
  if (isInProgress(phase) || (phase === "unknown" && analysis.statusLoading) || analysis.refreshing) {
    return (
      <p className={styles.status} role="status">
        <Spinner size={16} />{" "}
        {t(
          analysis.refreshing
            ? "capability.ppt_builder.analysis.refreshing"
            : "capability.ppt_builder.analysis.inProgress",
        )}
      </p>
    );
  }
  if (phase === "unknown") return <p className={styles.status}>{t("capability.ppt_builder.analysis.unknown")}</p>;
  if (phase === "succeeded" && !analysis.canRerun) return null;
  if (phase === "builtin") return null;

  const message =
    phase === "failed"
      ? t("capability.ppt_builder.analysis.failed")
      : phase === "interrupted"
        ? t("capability.ppt_builder.analysis.interrupted")
        : t("capability.ppt_builder.analysis.outdated");
  return (
    <div className={styles.failure} role={phase === "succeeded" ? undefined : "alert"}>
      <p className={phase === "succeeded" ? styles.status : styles.error}>{message}</p>
      {analysis.error && <p className={styles.error}>{analysis.error}</p>}
      {analysis.retry && (
        <>
          <Button
            color="on-surface"
            variant="outlined"
            size="small"
            disabled={disabled || analysis.retrying}
            icon={{ category: "outlined", type: "refresh" }}
            onClick={() => void analysis.retry?.()}
          >
            {t(
              analysis.retrying ? "capability.ppt_builder.analysis.retrying" : "capability.ppt_builder.analysis.retry",
            )}
          </Button>
          <p className={styles.hint}>{t("capability.ppt_builder.analysis.retrySavedTemplate")}</p>
        </>
      )}
      {analysis.retryFailed && <p className={styles.error}>{t("capability.ppt_builder.analysis.retryFailed")}</p>}
    </div>
  );
}
