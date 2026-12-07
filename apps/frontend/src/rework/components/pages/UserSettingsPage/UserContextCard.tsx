// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import { countUnicodeCodePoints } from "@core/utils/chatInput";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import TextArea from "@shared/atoms/TextArea/TextArea";
import {
  useGetMyContextQuery,
  usePutMyContextMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./UserSettingsPage.module.scss";

/** Mirrors the Control Plane limit, counted in Unicode characters. */
export const USER_CONTEXT_MAX_LENGTH = 1500;

/** What the person tells every agent about themselves; private to them. */
export default function UserContextCard() {
  const { t } = useTranslation();
  const context = useGetMyContextQuery(undefined, { refetchOnMountOrArgChange: true });
  useRefetchOnWindowFocus(context.refetch, false);
  const [save, saving] = usePutMyContextMutation();
  // A background refresh updates a pristine field, never the person's draft.
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const stored = context.currentData?.text ?? "";
  const text = draft ?? stored;
  const count = countUnicodeCodePoints(text.trim());
  const tooLong = count > USER_CONTEXT_MAX_LENGTH;
  const busy = saving.isLoading || context.isFetching || context.isError || !context.currentData;

  const handleSave = async () => {
    if (busy || tooLong) return;
    setError(false);
    setSaved(false);
    try {
      await save({ setUserContext: { text: text.trim() } }).unwrap();
      setDraft(undefined);
      setSaved(true);
    } catch {
      setError(true);
    }
  };

  return (
    <section className={styles.userSettingsCard} aria-labelledby="user-context-title">
      <h2 id="user-context-title" className={styles.userSettingsCardTitle}>
        {t("rework.userContext.title")}
      </h2>
      {context.isError ? (
        <span role="alert">{t("rework.userContext.unavailable")}</span>
      ) : !context.currentData ? (
        <span role="status">{t("common.loading")}</span>
      ) : (
        <TextArea
          label={t("rework.userContext.label")}
          hideLabel
          placeholder={t("rework.userContext.placeholder")}
          description={t("rework.userContext.visibility")}
          explanation={t("chatbot.characterCounter", { used: count, limit: USER_CONTEXT_MAX_LENGTH })}
          value={text}
          rows={6}
          disabled={busy}
          error={tooLong ? t("rework.spaceContext.tooLong", { max: USER_CONTEXT_MAX_LENGTH }) : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setSaved(false);
            setError(false);
          }}
        />
      )}
      {error && <span role="alert">{t("rework.spaceContext.saveError")}</span>}
      {saved && <span role="status">{t("rework.spaceContext.saved")}</span>}
      <div className={styles.userSettingsActions}>
        <Button
          color="primary"
          variant="text"
          size="small"
          disabled={busy || draft === undefined}
          onClick={() => {
            setDraft(undefined);
            setError(false);
          }}
        >
          {t("common.cancel")}
        </Button>
        <Button
          color="primary"
          variant="filled"
          size="small"
          disabled={busy || tooLong || draft === undefined || text.trim() === stored}
          onClick={() => void handleSave()}
        >
          {t("common.save")}
        </Button>
      </div>
    </section>
  );
}
