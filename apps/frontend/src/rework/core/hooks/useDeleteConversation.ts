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

import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { KeyCloakService } from "../../../security/KeycloakService";
import { useDeleteSessionMutation } from "../../../slices/controlPlane/controlPlaneApiEnhancements";
import { useConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialogProvider";
import { clearToolApprovalGrants } from "@core/utils/toolApprovalGrants";
import { abortTurn } from "./backgroundTurns";
import { useApiErrorToast } from "./useApiErrorToast";

/** The sidebar and /clear share one confirmed, ordinary session deletion. */
export function useDeleteConversation(spaceId: string | undefined) {
  const location = useLocation();
  const { t } = useTranslation();
  const { showConfirmationDialog } = useConfirmationDialog();
  const { notifyApiError } = useApiErrorToast();
  const [deleteSession] = useDeleteSessionMutation();
  const identity = KeyCloakService.GetSessionIdentity();
  const scope = JSON.stringify([spaceId, identity, location.key, location.pathname, location.search]);
  const visit = useRef({ scope });
  if (visit.current.scope !== scope) visit.current = { scope };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return (sessionId: string, agentInstanceId: string, name: string, onDeleted: () => void) => {
    if (!spaceId) return;
    const origin = visit.current;
    const userId = KeyCloakService.GetUserId();
    const current = () =>
      mounted.current && visit.current === origin && identity === KeyCloakService.GetSessionIdentity();
    let started = false;
    showConfirmationDialog({
      criticalAction: true,
      title: t("rework.sidebar.chatList.deleteDialog.title"),
      message: t("rework.sidebar.chatList.deleteDialog.message", { name }),
      confirmButtonLabel: t("rework.sidebar.chatList.deleteDialog.confirm"),
      cancelButtonLabel: t("rework.sidebar.chatList.deleteDialog.cancel"),
      onConfirm: async () => {
        if (started || !current()) return;
        started = true;
        abortTurn(sessionId);
        try {
          await deleteSession({ spaceId, sessionId }).unwrap();
        } catch (error) {
          if (current())
            notifyApiError(error, {
              summary: t("rework.sidebar.chatList.deleteDialog.title"),
              fallbackDetail: t("rework.sidebar.chatList.deleteDialog.error"),
            });
          return;
        }
        clearToolApprovalGrants({ userId, agentInstanceId, sessionId });
        if (current()) onDeleted();
      },
    });
  };
}
