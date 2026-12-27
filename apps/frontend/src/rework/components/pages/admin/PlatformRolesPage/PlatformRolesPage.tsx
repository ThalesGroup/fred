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

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Autocomplete from "@shared/molecules/Autocomplete/Autocomplete.tsx";
import Button from "@shared/atoms/Button/Button.tsx";
import Chip from "@shared/atoms/Chip/Chip.tsx";
import DataTable, { DataTableColumn } from "@shared/molecules/DataTable/LocalizedDataTable.tsx";
import PageHeader from "@shared/molecules/PageHeader/PageHeader.tsx";
import Separator from "@shared/atoms/Separator/Separator.tsx";
import { useToast } from "@shared/molecules/Toast/ToastProvider";
import { useApiErrorToast } from "@core/hooks/useApiErrorToast.ts";
import { useMutationAction } from "@core/hooks/useMutationAction.ts";
import { userDisplayName } from "../../../../core/utils/userDisplayName";
import {
  useGrantPlatformRoleMutation,
  useSearchOrganizationCandidatesQuery,
  useListPlatformRolesQuery,
  useRevokePlatformRoleMutation,
} from "../../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { PlatformRole, UserSummary } from "../../../../../slices/controlPlane/controlPlaneOpenApi";
import { KeyCloakService } from "../../../../../security/KeycloakService";
import styles from "./PlatformRolesPage.module.css";

const displayName = (user: UserSummary) => userDisplayName(user.id, user);

type PlatformRoleHolder = { userId: string; roles: PlatformRole[] };

/** Form state belongs to this identity, including in-flight grants and selected accounts. */
export default function PlatformRolesPage() {
  return <PlatformRoles key={KeyCloakService.GetSessionIdentity()} />;
}

function PlatformRoles() {
  const { t } = useTranslation();
  const actor = KeyCloakService.GetSessionIdentity();
  const { showSuccess } = useToast();
  const { notifyApiError } = useApiErrorToast();
  const { runMutationAction } = useMutationAction();

  const [selectedUsers, setSelectedUsers] = useState<UserSummary[]>([]);
  const [userQuery, setUserQuery] = useState("");
  // Local, not the mutation's `isLoading`: a grant fires one call per selected user.
  const [isGranting, setIsGranting] = useState(false);
  const [relation, setRelation] = useState<PlatformRole>("platform_observer");

  const rolesQuery = useListPlatformRolesQuery(undefined, { refetchOnMountOrArgChange: 60 });
  const query = userQuery.trim();
  const candidates = useSearchOrganizationCandidatesQuery({ query }, { skip: query.length < 2 });
  const [grantRole] = useGrantPlatformRoleMutation();
  const [revokeRole, { isLoading: isRevoking }] = useRevokePlatformRoleMutation();
  const locked = isGranting || isRevoking || rolesQuery.isFetching || rolesQuery.isError || !rolesQuery.currentData;
  const holders = useMemo(() => {
    const grouped = new Map<string, PlatformRoleHolder>();
    for (const grant of rolesQuery.currentData ?? []) {
      const holder = grouped.get(grant.user_id) ?? { userId: grant.user_id, roles: [] };
      holder.roles.push(grant.role);
      grouped.set(grant.user_id, holder);
    }
    return [...grouped.values()];
  }, [rolesQuery.currentData]);

  const handleRevoke = async (holder: PlatformRoleHolder, revoked: PlatformRole) => {
    if (locked || actor !== KeyCloakService.GetSessionIdentity()) return;
    await runMutationAction({
      action: () => revokeRole({ user: holder.userId, role: revoked }).unwrap(),
      onSuccess: () =>
        actor === KeyCloakService.GetSessionIdentity() &&
        showSuccess({
          summary: t("rework.platformRoles.revoke.successSummary", {
            role: t(`rework.platformRoles.roles.${revoked}`),
            user: holder.userId,
          }),
        }),
      onError: (error) =>
        actor === KeyCloakService.GetSessionIdentity() &&
        notifyApiError(error, {
          summary: t("rework.platformRoles.revoke.errors.summary"),
          fallbackDetail: t("rework.platformRoles.revoke.errors.fallbackDetail"),
          forbiddenDetail: t("rework.platformRoles.revoke.errors.forbiddenDetail"),
          conflictDetail: t("rework.platformRoles.revoke.errors.conflictDetail"),
        }),
    });
  };

  // No useMemo: DataTable is not memoized, so caching the (2-element) column
  // array buys nothing and would force stale-closure deps management.
  const columns: DataTableColumn<PlatformRoleHolder>[] = [
    {
      label: t("rework.platformRoles.holders.table.user"),
      size: "2fr",
      cellRenderer: (holder) => holder.userId,
    },
    {
      label: t("rework.platformRoles.holders.table.roles"),
      // Wider than the user column: role labels are long, and a holder of
      // several delegated roles should not wrap after every chip.
      size: "3fr",
      cellRenderer: (holder) => (
        <div className={styles.rolesCell}>
          {holder.roles.map((held) => (
            <Chip
              key={held}
              label={t(`rework.platformRoles.roles.${held}`)}
              onRemove={!locked ? () => handleRevoke(holder, held) : undefined}
              removeAriaLabel={t("rework.platformRoles.revoke.ariaLabel", {
                role: t(`rework.platformRoles.roles.${held}`),
                user: holder.userId,
              })}
            />
          ))}
        </div>
      ),
    },
  ];

  const suggestions =
    !candidates.isFetching && !candidates.isError && query.length >= 2
      ? (candidates.currentData ?? []).filter((user) => !selectedUsers.some((selected) => selected.id === user.id))
      : [];
  const canSubmit = selectedUsers.length > 0 && !locked;

  const handleGrant = async () => {
    if (!canSubmit || actor !== KeyCloakService.GetSessionIdentity()) return;
    const users = selectedUsers;
    setIsGranting(true);
    // One call per user, settled together: a failed grant must not hide the others.
    const results = await Promise.allSettled(
      users.map((user) => grantRole({ user: user.id, role: relation }).unwrap()),
    );
    if (actor !== KeyCloakService.GetSessionIdentity()) return;
    setIsGranting(false);

    const granted = users.filter((_, index) => results[index].status === "fulfilled");
    const failed = users.filter((_, index) => results[index].status === "rejected");
    if (granted.length > 0) {
      showSuccess({
        summary: t("rework.platformRoles.grant.successSummary", {
          role: t(`rework.platformRoles.roles.${relation}`),
          count: granted.length,
          user: displayName(granted[0]),
        }),
      });
    }
    const firstFailure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (firstFailure) {
      notifyApiError(firstFailure.reason, {
        summary: t("rework.platformRoles.grant.errors.summary", { users: failed.map(displayName).join(", ") }),
        fallbackDetail: t("rework.platformRoles.grant.errors.fallbackDetail"),
        forbiddenDetail: t("rework.platformRoles.grant.errors.forbiddenDetail"),
      });
    }
    // Users whose grant failed stay selected, so a retry targets exactly them.
    setSelectedUsers(failed);
  };

  const relationOptions: PlatformRole[] = ["feature_manager", "prompt_editor", "platform_observer", "platform_admin"];

  const holdersContent = () => {
    if (rolesQuery.isLoading) return <p className={styles.emptyMessage}>{t("rework.platformRoles.holders.loading")}</p>;
    if (rolesQuery.isError)
      return (
        <>
          <p className={styles.errorMessage} role="alert">
            {t("rework.platformRoles.holders.error")}
          </p>
          <Button color="primary" size="medium" variant="outlined" onClick={() => void rolesQuery.refetch()}>
            {t("rework.provisioning.retryAuthority")}
          </Button>
        </>
      );
    if (holders.length > 0) return <DataTable columns={columns} data={holders} />;
    return <p className={styles.emptyMessage}>{t("rework.platformRoles.holders.empty")}</p>;
  };

  return (
    <div className={styles.platformRolesPage} data-shell-scroll="contained">
      <PageHeader title={t("rework.platformRoles.title")} subtitle={t("rework.platformRoles.subtitle")} />
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>{t("rework.platformRoles.holders.title")}</h2>
        {holdersContent()}
      </section>
      <Separator />
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>{t("rework.platformRoles.grant.title")}</h2>
        <div className={styles.grantField}>
          <span className={styles.grantLabel}>{t("rework.platformRoles.grant.userLabel")} *</span>
          <Autocomplete<UserSummary>
            textInput={{
              placeholder: t("rework.platformRoles.grant.userPlaceholder"),
              icon: { category: "outlined", type: "search" },
              disabled: locked,
            }}
            onFieldValueChange={setUserQuery}
            options={suggestions.map((user) => ({
              label: user.username ? `${displayName(user)} (${user.username})` : displayName(user),
              value: user,
              key: user.id,
            }))}
            onSelect={(user) => setSelectedUsers((previous) => [...previous, user])}
          />
          {candidates.isError && <p role="alert">{t("rework.manager.unavailable")}</p>}
          {selectedUsers.length > 0 && (
            <ul className={styles.selectedUsers}>
              {selectedUsers.map((user) => (
                <li key={user.id}>
                  <Chip
                    label={displayName(user)}
                    onRemove={
                      locked
                        ? undefined
                        : () => setSelectedUsers((previous) => previous.filter((picked) => picked.id !== user.id))
                    }
                    removeAriaLabel={t("rework.platformRoles.grant.removeUser", { user: displayName(user) })}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className={styles.grantField}>
          <span className={styles.grantLabel}>{t("rework.platformRoles.grant.roleLabel")} *</span>
          <div className={styles.relationChoices}>
            {relationOptions.map((option) => (
              <Button
                key={option}
                color="primary"
                variant={relation === option ? "filled" : "outlined"}
                size="small"
                disabled={locked}
                onClick={() => setRelation(option)}
              >
                {t(`rework.platformRoles.roles.${option}`)}
              </Button>
            ))}
          </div>
          {/* Role names alone don't say what a role unlocks — the picked one
              spells out its surface before the grant is submitted. */}
          <p className={styles.roleDescription}>{t(`rework.platformRoles.roleDescriptions.${relation}`)}</p>
        </div>
        <div className={styles.actions}>
          <Button color="primary" variant="filled" size="medium" disabled={!canSubmit} onClick={handleGrant}>
            {t("rework.platformRoles.grant.submit")}
          </Button>
        </div>
      </section>
    </div>
  );
}
