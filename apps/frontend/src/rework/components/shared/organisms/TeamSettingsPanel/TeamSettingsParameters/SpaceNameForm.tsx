// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { MAX_TEAM_NAME_LENGTH } from "@core/utils/teamFields";
import Button from "@shared/atoms/Button/Button";
import TextInput from "@shared/atoms/TextInput/TextInput";
import { Dialog } from "@shared/molecules/Dialog/Dialog";

/** The same rename form in space settings and in the project list dialog. */
export default function SpaceNameForm({
  name,
  project,
  busy,
  allowed,
  onSave,
  onClose,
}: {
  name: string;
  project: boolean;
  busy: boolean;
  allowed: boolean;
  onSave: (name: string) => Promise<unknown>;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const label = (key: string) =>
    t(project ? `rework.projectParameters.name.${key}` : `rework.teamSettings.parameters.name.${key}`);
  const value = draft ?? name;
  const trimmed = value.trim();
  const disabled = busy || !allowed || !trimmed || trimmed === name || [...trimmed].length > MAX_TEAM_NAME_LENGTH;
  const rename = async () => {
    if (disabled) return;
    setError(undefined);
    try {
      await onSave(trimmed);
      setDraft(undefined);
      onClose?.();
    } catch (failure) {
      setError(label(normalizeApiError(failure).status === 409 ? "alreadyTaken" : "saveError"));
    }
  };
  const input = (
    <TextInput
      label={label("label")}
      explanation={label("support")}
      value={value}
      disabled={busy}
      error={error}
      onChange={(event) => {
        setDraft(event.target.value);
        setError(undefined);
      }}
    />
  );
  return onClose ? (
    <Dialog
      open
      title={label("save")}
      maxWidth={480}
      confirmLabel={t("common.save")}
      confirmDisabled={disabled}
      busy={busy}
      dismissible={false}
      onCancel={onClose}
      onConfirm={() => void rename()}
    >
      {input}
    </Dialog>
  ) : (
    <>
      {input}
      <Button color="primary" variant="filled" size="small" disabled={disabled} onClick={() => void rename()}>
        {label("save")}
      </Button>
    </>
  );
}
