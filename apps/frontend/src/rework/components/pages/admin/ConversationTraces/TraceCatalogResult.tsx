// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import Button from "@shared/atoms/Button/Button";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import {
  type ConversationTraceSummary,
  type TraceCatalogTurnFailure,
  useListConversationTraceFailuresQuery,
} from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { errorOutcomes, type OutcomeFilter } from "./traceCatalogFilters";
import { TRACE_TRANSLATION_PREFIX, TraceOutcomeBadge } from "./traceControls";
import styles from "./ConversationTraces.module.css";

export function useTraceCatalogFailures() {
  const [sessionId, setSessionId] = useState<string>();
  return { sessionId, open: setSessionId, close: () => setSessionId(undefined) };
}
type FailurePopup = ReturnType<typeof useTraceCatalogFailures>;
function opensDiagnostics(outcome: OutcomeFilter) {
  return outcome === "content_policy_blocked" || outcome === "disconnected" || errorOutcomes.includes(outcome);
}
export function TraceCatalogResult({ row, popup }: { row: ConversationTraceSummary; popup: FailurePopup }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const displayed = row.outcomes?.length ? row.outcomes : [row.chat_stream_end ?? row.failure_category ?? row.outcome];
  return (
    <div className={styles.catalogMetadata}>
      <div className={styles.chips}>
        {displayed.flatMap((outcome) =>
          outcome === "content_policy_blocked" && row.content_policy_http_statuses?.length
            ? row.content_policy_http_statuses.map((status) => (
                <TraceOutcomeBadge key={`${outcome}:${status}`} outcome={outcome} contentPolicyHttpStatus={status} />
              ))
            : [<TraceOutcomeBadge key={outcome} outcome={outcome} />],
        )}
      </div>
      {(row.has_diagnostics || displayed.some(opensDiagnostics)) && (
        <Button
          color="on-surface"
          variant="text"
          size="2xs"
          aria-haspopup="dialog"
          onClick={() => popup.open(row.session_id)}
        >
          {t("failures.title")}
        </Button>
      )}
      {row.availability !== "captured" && row.availability !== "partial" && (
        <small>{t(`evidence.${row.availability}`)}</small>
      )}
    </div>
  );
}
function groupFailures(failures: TraceCatalogTurnFailure[]) {
  const turns = new Map<string, TraceCatalogTurnFailure[]>();
  for (const failure of failures) {
    const turn = turns.get(failure.exchange_id);
    if (turn) turn.push(failure);
    else turns.set(failure.exchange_id, [failure]);
  }
  return [...turns.entries()];
}

export function TraceCatalogFailurePopup({ popup }: { popup: FailurePopup }) {
  const { t } = useTranslation(undefined, { keyPrefix: TRACE_TRANSLATION_PREFIX });
  const { organizationId } = useConversationTraceAccess();
  const failures = useListConversationTraceFailuresQuery(
    { organizationId, sessionId: popup.sessionId ?? "" },
    { skip: !popup.sessionId, refetchOnMountOrArgChange: true },
  );
  const groups = groupFailures(failures.error ? [] : (failures.currentData ?? []));
  return (
    <Dialog
      open={Boolean(popup.sessionId)}
      title={t("failures.title")}
      hideConfirm
      confirmLabel=""
      onConfirm={() => {}}
      onCancel={popup.close}
      cancelLabel={t("failures.close")}
    >
      {failures.error ? (
        <p role="alert">{t("failures.error")}</p>
      ) : failures.isFetching ? (
        <p role="status">{t("loading")}</p>
      ) : !groups.length ? (
        <p>{t("failures.empty")}</p>
      ) : (
        groups.map(([exchangeId, errors]) => (
          <div className={styles.failureTurn} key={exchangeId}>
            <strong>
              {errors[0].turn_number == null
                ? t("failures.unknownTurn")
                : t("turnNumber", { number: errors[0].turn_number })}
            </strong>
            <div>
              {errors.map(({ outcome, http_status }) => (
                <TraceOutcomeBadge key={`${outcome}:${http_status}`} outcome={outcome} httpStatus={http_status} />
              ))}
            </div>
          </div>
        ))
      )}
    </Dialog>
  );
}
