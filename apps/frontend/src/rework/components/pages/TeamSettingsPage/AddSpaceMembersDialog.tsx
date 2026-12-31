// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TOUR_ANCHORS } from "@rework/features/onboarding/tourAnchors";
import { Dialog } from "@shared/molecules/Dialog/Dialog";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import { useGrantMutation } from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { Role } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import SpaceMemberPicker, { SPACE_ROLES, type PendingMember } from "./SpaceMemberPicker";
import styles from "./AddSpaceMembersDialog.module.scss";

/** Picks people the server lists as eligible and grants their roles in one explicit step. */
export default function AddSpaceMembersDialog({
  spaceId,
  kind,
  disabled = false,
  onClose,
}: {
  spaceId: string;
  /** Observers are added to their organization with that role only. */
  kind: "team" | "project" | "organization" | "observers";
  disabled?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<PendingMember[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<"conflict" | "forbidden" | "failed">();
  const [grant] = useGrantMutation();
  // Every role implies membership, so a person given no role joins as a plain member.
  const base: Role = kind === "observers" ? "organization_observer" : "member";

  const confirm = async () => {
    if (disabled || submitting || pending.length === 0) return;
    setSubmitting(true);
    setError(undefined);
    let failure: unknown;
    const remaining: PendingMember[] = [];
    let remainingGrants = pending.reduce((total, item) => total + Math.max(1, item.roles.length), 0);
    for (const item of pending) {
      const failed: Role[] = [];
      for (const role of item.roles.length ? item.roles : [base]) {
        try {
          // Local cache hint only. The generated request sends just the three path parameters.
          const args = {
            id: spaceId,
            user: item.user.id,
            role,
            ...(--remainingGrants > 0 ? { deferRoster: true } : {}),
          };
          await grant(args).unwrap();
        } catch (caught) {
          failure ??= caught;
          failed.push(role);
        }
      }
      if (failed.length) remaining.push({ ...item, roles: failed.filter((role) => role !== base) });
    }
    setSubmitting(false);
    // Granting refreshes the roster through the SpaceMembers tag; only what failed stays selected.
    if (!remaining.length) return onClose();
    const { status } = normalizeApiError(failure);
    setPending(remaining);
    setError(status === 409 ? "conflict" : status === 403 ? "forbidden" : "failed");
  };

  return (
    <Dialog
      open
      maxWidth={640}
      tourAnchor={kind === "organization" ? TOUR_ANCHORS.organizationMemberDialog : undefined}
      title={t("rework.teamSettings.members.addMembersDialog.title")}
      confirmLabel={t("rework.teamSettings.members.addMembersDialog.confirm")}
      confirmDisabled={disabled || submitting || pending.length === 0}
      dismissible={!submitting}
      onConfirm={() => void confirm()}
      onCancel={() => {
        if (!submitting) onClose();
      }}
    >
      <div className={styles.body}>
        <SpaceMemberPicker
          spaceId={spaceId}
          source="candidates"
          eligibility={t(`rework.spaceMembers.add.eligibility.${kind}`)}
          roles={kind === "observers" ? [] : SPACE_ROLES}
          pending={pending}
          onPendingChange={setPending}
          disabled={disabled || submitting}
        />
        {error && (
          <span role="alert" className={styles.error}>
            {t(`rework.spaceMembers.${error}`)}
          </span>
        )}
      </div>
    </Dialog>
  );
}
