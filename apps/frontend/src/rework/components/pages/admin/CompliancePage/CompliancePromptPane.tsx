// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import { PromptEditor } from "@shared/molecules/PromptEditor/PromptEditor";
import {
  useGetComplianceAnalysisPromptQuery,
  useUpdateComplianceAnalysisPromptMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./CompliancePage.module.css";

export default function CompliancePromptPane() {
  const { t } = useTranslation(undefined, { keyPrefix: "rework.admin.compliance.prompt" });
  const { data, isLoading, isError, refetch } = useGetComplianceAnalysisPromptQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const [save, { isLoading: saving }] = useUpdateComplianceAnalysisPromptMutation();
  const [draft, setDraft] = useState<{ text: string; version: string }>();
  const [feedback, setFeedback] = useState<"saved" | "conflict" | "failed">();

  if (isLoading) return <p role="status">{t("loading")}</p>;
  if (isError || !data)
    return (
      <p role="alert" className={styles.error}>
        {t("loadError")}
      </p>
    );

  const text = draft?.text ?? data.text;
  const conflict = feedback === "conflict" || (draft !== undefined && draft.version !== data.version);
  async function saveDraft() {
    if (!draft || conflict || saving) return;
    setFeedback(undefined);
    try {
      await save({ updateCompliancePrompt: { ...draft, text: draft.text.trim() } }).unwrap();
      await refetch().unwrap();
      setDraft(undefined);
      setFeedback("saved");
    } catch (error) {
      setFeedback(
        error && typeof error === "object" && "status" in error && error.status === 409 ? "conflict" : "failed",
      );
    }
  }

  return (
    <section className={styles.analysisPanel}>
      <h2>{t("title")}</h2>
      <p>{t("description")}</p>
      <p className={styles.reportMetadata}>{t("version", { version: data.version.slice(0, 12) })}</p>
      <PromptEditor
        label={t("label")}
        value={text}
        disabled={saving}
        onChange={(value) => {
          setFeedback(undefined);
          setDraft({ text: value, version: draft?.version ?? data.version });
        }}
      />
      <div className={styles.controls}>
        <Button
          type="button"
          color="primary"
          variant="filled"
          size="medium"
          disabled={
            !draft || conflict || saving || !text.trim() || text.trim() === data.text || text.trim().length > 12000
          }
          onClick={() => void saveDraft()}
        >
          {t(saving ? "saving" : "save")}
        </Button>
        {conflict && (
          <Button
            type="button"
            color="secondary"
            variant="outlined"
            size="medium"
            onClick={() => {
              setDraft(undefined);
              setFeedback(undefined);
              void refetch();
            }}
          >
            {t("reload")}
          </Button>
        )}
      </div>
      {(conflict || feedback === "failed") && (
        <p role="alert" className={styles.error}>
          {t(conflict ? "conflict" : "failed")}
        </p>
      )}
      {feedback === "saved" && <p role="status">{t("saved")}</p>}
    </section>
  );
}
