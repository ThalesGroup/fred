// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

// Giving a project that has none a process: one of its teams' published processes, its
// roles given to members, or, through the same dialog, a process of the project's own,
// written in the overview's editor.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeApiError } from "@core/errors/normalizeApiError.ts";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import type { ProjectProcess } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import {
  useProcessAssociateMutation,
  useProcessAvailableQuery,
  useSpaceMembersQuery,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import { AssociateProcessDialog, type AssociateProcessInput } from "./AssociateProcessDialog";
import { toAvailableOption, toRoleHolders } from "./processApi";

/** The dialog opens once the published processes are loaded; a failed load closes it with an error. */
export function ProcessAssociation({
  spaceId,
  confirmDisabled,
  onClose,
  onAssociated,
  onCreateOwn,
}: {
  spaceId: string;
  confirmDisabled: boolean;
  onClose: () => void;
  onAssociated: (created: ProjectProcess) => void;
  /** The person chose to write the project's own process. */
  onCreateOwn: () => void;
}) {
  const { t } = useTranslation();
  const { notifyApiError } = useApiErrorToast();
  const available = useProcessAvailableQuery({ spaceId }, { refetchOnMountOrArgChange: true });
  const members = useSpaceMembersQuery({ id: spaceId });
  const [associate, association] = useProcessAssociateMutation();
  const [error, setError] = useState<string>();
  const retry = t("rework.processes.errors.retry");
  const roleHolders = useMemo(() => toRoleHolders(members.currentData?.items ?? []), [members.currentData]);

  useEffect(() => {
    if (!available.isError) return;
    onClose();
    notifyApiError(available.error, { summary: t("rework.processes.errors.available"), fallbackDetail: retry });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available.isError]);

  const submit = async (input: AssociateProcessInput) => {
    if (confirmDisabled || association.isLoading) return;
    setError(undefined);
    try {
      const created = await associate({
        spaceId,
        associateProcessRequest: {
          source: { definition_id: input.definition_id, version: input.version },
          role_assignments: input.role_assignments,
          create_agents: input.create_agents,
        },
      }).unwrap();
      onAssociated(created);
    } catch (failure) {
      setError(normalizeApiError(failure).detail || retry);
    }
  };

  if (!available.currentData) return null;
  return (
    <AssociateProcessDialog
      open
      options={available.currentData.map(toAvailableOption)}
      members={roleHolders}
      confirmDisabled={confirmDisabled}
      busy={association.isLoading}
      error={error}
      onCancel={onClose}
      onAssociate={(input) => void submit(input)}
      onCreateOwn={onCreateOwn}
    />
  );
}
