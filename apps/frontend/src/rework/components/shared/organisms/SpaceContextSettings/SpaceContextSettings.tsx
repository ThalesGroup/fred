// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@shared/atoms/Button/Button";
import TextArea from "@shared/atoms/TextArea/TextArea";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import ServiceNotice from "@shared/molecules/ServiceNotice/ServiceNotice";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { countUnicodeCodePoints } from "@core/utils/chatInput";
import {
  useGetSpaceContextQuery,
  useMySpacesQuery,
  usePutSpaceContextMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import styles from "./SpaceContextSettings.module.scss";

/** Mirrors the Control Plane limit, counted in Unicode characters. */
export const SPACE_CONTEXT_MAX_LENGTH = 3000;

/**
 * The business context of a space, given to every agent there. An organization,
 * team or project Owner edits it; a personal space's only person, an Editor, edits theirs.
 */
export default function SpaceContextSettings({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const spaces = useMySpacesQuery();
  const kind = spaces.currentData?.find((item) => item.id === spaceId)?.kind;
  const personal = kind === "personal";
  const access = useSpaceAccess(spaceId, personal ? "write" : "manage");
  const context = useGetSpaceContextQuery({ spaceId }, { skip: !access.offered, refetchOnMountOrArgChange: true });
  const [save, saving] = usePutSpaceContextMutation();
  // Background refreshes update a pristine field, never the Owner's draft.
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const stored = context.currentData?.text ?? "";
  const text = draft ?? stored;
  const characterCount = countUnicodeCodePoints(text.trim());
  const tooLong = characterCount > SPACE_CONTEXT_MAX_LENGTH;
  const busy = saving.isLoading || context.isFetching;

  const handleSave = async () => {
    if (!access.allowed || busy || tooLong) return;
    setError(false);
    setSaved(false);
    try {
      await save({ spaceId, setSpaceContext: { text: text.trim() } }).unwrap();
      setDraft(undefined);
      setSaved(true);
    } catch {
      setError(true);
    }
  };

  if (context.isError || access.error) return <ServiceNotice title={t("rework.manager.unavailable")} />;
  if (!access.settled && !access.offered) return <span role="status">{t("common.loading")}</span>;
  if (!access.offered || kind === undefined) return <ServiceNotice title={t("rework.spaceMembers.forbidden")} />;
  return (
    <div className={styles.page}>
      <PageHeader title={t("rework.spaceContext.title")} />
      <div className={styles.body}>
        <section className={styles.section}>
          {!context.currentData ? (
            <span role="status">{t("common.loading")}</span>
          ) : (
            <div className={styles.field}>
              <TextArea
                label={t(`rework.spaceContext.label.${kind}`)}
                placeholder={t("rework.spaceContext.placeholder")}
                description={t(personal ? "rework.spaceContext.visibilityPersonal" : "rework.spaceContext.visibility")}
                explanation={t("chatbot.characterCounter", { used: characterCount, limit: SPACE_CONTEXT_MAX_LENGTH })}
                value={text}
                disabled={busy || !access.allowed}
                error={tooLong ? t("rework.spaceContext.tooLong", { max: SPACE_CONTEXT_MAX_LENGTH }) : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setSaved(false);
                  setError(false);
                }}
              />
            </div>
          )}
          {error && <span role="alert">{t("rework.spaceContext.saveError")}</span>}
          {saved && <span role="status">{t("rework.spaceContext.saved")}</span>}
          <div className={styles.actions}>
            {/* Back to the saved text, whatever was typed since. */}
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
              disabled={busy || !access.allowed || tooLong || draft === undefined || text.trim() === stored}
              onClick={() => void handleSave()}
            >
              {t("common.save")}
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
