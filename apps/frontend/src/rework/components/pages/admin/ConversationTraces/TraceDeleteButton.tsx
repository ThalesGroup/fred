// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDispatch } from "react-redux";
import Button from "@shared/atoms/Button/Button";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { enhancedControlPlaneApi } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import {
  useDeleteConversationTracesMutation,
  useFlushConversationTraceCapturesMutation,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ConversationTraces.module.css";
import { TRACE_TRANSLATION_PREFIX } from "./traceControls";

type DeleteProps = {
  onDeleted: () => void;
  disabled?: boolean;
} & (
  | { mode: "flush" }
  | { mode: "selected"; sessionIds: string[]; single?: boolean; onPartiallyDeleted?: (ids: string[]) => void }
);

export function TraceDeleteButton(props: DeleteProps) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { organizationId } = useConversationTraceAccess();
  const dispatch = useDispatch();
  const [target, setTarget] = useState<string[] | null>(null);
  const [error, setError] = useState(false);
  const [remove] = useDeleteConversationTracesMutation();
  const [flush] = useFlushConversationTraceCapturesMutation();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const isFlush = props.mode === "flush";
  const ids = props.mode === "selected" ? props.sessionIds : [];
  const label = t(isFlush ? "flushCaptures" : props.single ? "deleteDiagnostics" : "deleteSelected");

  function close() {
    if (!busy) setTarget(null);
  }

  async function confirm() {
    if (target === null || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    let start = 0;
    try {
      if (isFlush) {
        await flush({ organizationId }).unwrap();
      } else {
        for (; start < target.length; start += 100) {
          await remove({
            organizationId,
            deleteConversationTracesRequest: { session_ids: target.slice(start, start + 100) },
          }).unwrap();
        }
      }
    } catch {
      setError(true);
      if (props.mode === "selected") {
        setTarget(target.slice(start));
        if (start > 0) props.onPartiallyDeleted?.(target.slice(0, start));
      }
      return;
    } finally {
      if (start > 0) {
        dispatch(
          enhancedControlPlaneApi.util.invalidateTags([
            "ConversationTraceCatalog",
            ...target.slice(0, start).map((id) => ({ type: "ConversationTraceConsent" as const, id })),
          ]),
        );
      }
      pending.current = false;
      setBusy(false);
    }
    setTarget(null);
    props.onDeleted();
  }

  return (
    <>
      <Button
        type="button"
        color="error"
        size="small"
        variant="outlined"
        icon={{ category: "outlined", type: "delete" }}
        disabled={props.disabled || (!isFlush && ids.length === 0)}
        onClick={() => {
          setError(false);
          setTarget(ids);
        }}
      >
        {isFlush || props.single ? label : t("deleteShort")}
      </Button>
      <ConfirmationDialog
        open={target !== null}
        title={t(isFlush ? "flushTitle" : "deleteTitle")}
        message={
          isFlush
            ? t("flushHelp")
            : t(target?.length === 1 ? "deleteOneHelp" : "deleteSelectedHelp", {
                id: target?.[0],
                count: target?.length ?? 0,
              })
        }
        details={
          error ? (
            <p role="alert" className={styles.error}>
              {t(isFlush ? "flushError" : "deleteError")}
            </p>
          ) : undefined
        }
        confirmLabel={label}
        cancelLabel={t("cancel")}
        criticalAction
        confirmDisabled={busy}
        dismissible={!busy}
        onConfirm={() => void confirm()}
        onCancel={close}
      />
    </>
  );
}
