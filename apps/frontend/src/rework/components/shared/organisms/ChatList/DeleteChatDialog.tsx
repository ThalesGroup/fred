// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { abortTurn } from "@core/hooks/backgroundTurns";
import { clearToolApprovalGrants } from "@core/utils/toolApprovalGrants";
import Button from "@shared/atoms/Button/Button";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import { useGetTraceConsentQuery } from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useDeleteTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdDeleteMutation } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import styles from "./ChatList.module.scss";

type DeleteChoice = { option: "everyone" | "keep"; grantId: string };

export function DeleteChatDialog({
  teamId,
  sessionId,
  agentInstanceId,
  label,
  resetConversation = false,
  onClose,
  onDeleted,
}: {
  teamId: string;
  sessionId: string;
  agentInstanceId: string;
  label: string;
  resetConversation?: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "rework.sidebar.chatList.deleteDialog" });
  const optionsName = useId();
  const [selection, setSelection] = useState<DeleteChoice>();
  const [error, setError] = useState<"error" | "consentChanged">();
  const consent = useGetTraceConsentQuery({ teamId, sessionId }, { refetchOnMountOrArgChange: true });
  const [remove, removing] = useDeleteTeamSessionControlPlaneV1TeamsTeamIdSessionsSessionIdDeleteMutation();
  const grant = consent.currentData?.consent;
  const choice =
    resetConversation && grant
      ? { option: "everyone" as const, grantId: grant.grant_id }
      : selection?.grantId === grant?.grant_id
        ? selection
        : undefined;
  const ready = consent.isSuccess && !consent.isFetching && !consent.isError;

  async function confirm() {
    if (!ready || removing.isLoading || (grant && !choice)) return;
    setError(undefined);
    const expectedTraceGrantId = grant?.grant_id ?? "unshared";
    const keepSharedDiagnostics = choice?.option === "keep";
    try {
      await remove({
        teamId,
        sessionId,
        keepSharedDiagnostics,
        expectedTraceGrantId,
      }).unwrap();
    } catch (failure) {
      if (typeof failure === "object" && failure !== null && "status" in failure && failure.status === 409) {
        setError("consentChanged");
        setSelection(undefined);
        void consent.refetch();
      } else {
        setError("error");
      }
      return;
    }
    abortTurn(sessionId);
    clearToolApprovalGrants({ userId: KeyCloakService.GetUserId(), agentInstanceId, sessionId });
    onDeleted();
  }

  return (
    <ConfirmationDialog
      open
      title={t(resetConversation ? "resetTitle" : "title")}
      message={
        ready ? t(resetConversation ? "resetMessage" : grant ? "sharedMessage" : "message", { name: label }) : undefined
      }
      details={
        <>
          {consent.isError ? (
            <>
              <p role="alert">{t("consentError")}</p>
              <Button size="small" variant="text" color="secondary" onClick={() => void consent.refetch()}>
                {t("retry")}
              </Button>
            </>
          ) : !ready ? (
            <p role="status">{t("checkingConsent")}</p>
          ) : grant && resetConversation ? (
            <p>{t("everyoneHelp")}</p>
          ) : grant ? (
            <fieldset className={styles.deleteOptions} disabled={removing.isLoading}>
              <legend>{t("sharedOptions")}</legend>
              {(["everyone", "keep"] as const).map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={optionsName}
                    checked={choice?.option === value}
                    onChange={() => setSelection({ option: value, grantId: grant.grant_id })}
                  />
                  <span>
                    <strong>{t(value)}</strong>
                    <span>{t(value === "keep" ? "keepHelp" : "everyoneHelp", { turn: grant.cutoff.turn_number })}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {error && <p role="alert">{t(error)}</p>}
        </>
      }
      confirmLabel={t(resetConversation ? "resetConfirm" : (choice?.option ?? "confirm"))}
      cancelLabel={t("cancel")}
      criticalAction
      confirmDisabled={!ready || removing.isLoading || Boolean(grant && !choice)}
      dismissible={!removing.isLoading}
      onConfirm={() => void confirm()}
      onCancel={() => {
        if (!removing.isLoading) onClose();
      }}
    />
  );
}
