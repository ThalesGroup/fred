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

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import TextInput from "@shared/atoms/TextInput/TextInput.tsx";
import { Dialog } from "@shared/molecules/Dialog/Dialog";

interface RenameModalProps {
  open: boolean;
  onClose: () => void;
  initialName: string;
  onSubmit: (name: string) => Promise<void>;
  /** A file extension (e.g. ".pdf") that must not change: only the part of
   *  `initialName` before it is editable; it is shown as a fixed suffix and
   *  re-appended on submit. Omit for renames with no fixed extension
   *  (folders, tags). The server refuses an extension change, since the
   *  extension selects how a document is processed. */
  lockedSuffix?: string;
}

/**
 * Single-field dialog for corpus folder and document renames. The caller
 * supplies the initial name and the matching submit handler.
 */
export default function RenameModal({ open, onClose, initialName, onSubmit, lockedSuffix }: RenameModalProps) {
  const { t } = useTranslation();
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const initialBase =
    lockedSuffix && initialName.endsWith(lockedSuffix) ? initialName.slice(0, -lockedSuffix.length) : initialName;
  const [name, setName] = useState(initialBase);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) setName(initialBase);
    // initialBase is derived from initialName/lockedSuffix every render —
    // depending on open/initialName/lockedSuffix (not initialBase itself)
    // avoids re-running this effect on every render for no reason.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialName, lockedSuffix]);

  const trimmed = name.trim();
  const unchanged = trimmed === initialBase.trim();

  const submit = async () => {
    if (!trimmed || unchanged || pending.current) return;
    pending.current = true;
    setIsSaving(true);
    try {
      await onSubmit(trimmed + (lockedSuffix ?? ""));
      if (mounted.current) onClose();
    } catch {
      // Every onSubmit caller already shows its own, specific error toast
      // before rethrowing. Keep the dialog open so the person can retry with
      // the toast's detail in view.
    } finally {
      pending.current = false;
      if (mounted.current) setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={t("rework.resources.renameModal.title")}
      confirmLabel={t("rework.resources.renameModal.save")}
      confirmDisabled={!trimmed || unchanged}
      busy={isSaving}
      maxWidth={440}
      onConfirm={() => void submit()}
      onCancel={onClose}
    >
      <TextInput
        label={t("rework.resources.renameModal.nameLabel")}
        value={name}
        suffix={lockedSuffix}
        onChange={(e) => setName(e.target.value)}
      />
    </Dialog>
  );
}
