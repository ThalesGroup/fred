// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { Navigate, useParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { accessRefreshOptions, useRefetchOnWindowFocus } from "@core/hooks/crossSessionRefresh";
import SearchInput from "@shared/molecules/SearchInput/SearchInput";
import { ConfirmationDialog } from "@shared/molecules/ConfirmationDialog/ConfirmationDialog";
import { KeyCloakService } from "../../../../security/KeycloakService";
import Button from "@shared/atoms/Button/Button";
import IconButton from "@shared/atoms/IconButton/IconButton";
import IconButtonMenu from "@shared/molecules/IconButtonMenu/IconButtonMenu";
import Icon from "@shared/atoms/Icon/Icon";
import { Tooltip } from "@shared/atoms/Tooltip/Tooltip";
import { RoleChips } from "@shared/molecules/TeamRoleChips/TeamRoleChips";
import PageHeader from "@shared/molecules/PageHeader/PageHeader";
import DataTable from "@shared/molecules/DataTable/LocalizedDataTable";
import { useConversationTraceAccess } from "@core/hooks/useConversationTraceAccess";
import { useSpaceAccess } from "@core/hooks/useSpaceAccess";
import { normalizeApiError } from "@core/errors/normalizeApiError";
import {
  useMySpacesQuery,
  useSpaceMembersQuery,
  useGrantMutation,
  useRevokeMutation,
  useRemoveSpaceMemberMutation,
} from "../../../../slices/controlPlane/controlPlaneApiEnhancements";
import type { RemovalBlocked, Role, SpaceMember } from "../../../../slices/controlPlane/controlPlaneOpenApi";
import AddSpaceMembersDialog from "./AddSpaceMembersDialog";
import { memberLabel, SPACE_ROLES } from "./SpaceMemberPicker";
import styles from "./TeamSettingsPage.module.scss";
import TeamInviteLinkDialog from "@shared/organisms/TeamSettingsPanel/TeamSettingsMembers/TeamInviteLinkDialog/TeamInviteLinkDialog";
import TeamSettingsParameters from "@shared/organisms/TeamSettingsPanel/TeamSettingsParameters/TeamSettingsParameters";
import SpaceContextSettings from "@shared/organisms/SpaceContextSettings/SpaceContextSettings";
import TeamActivity from "./TeamActivity";
import { SpaceOffers } from "./SpaceOffers";
import { SpaceModels } from "./SpaceModels";
import { ProjectProcessSettings } from "./ProjectProcessSettings";
import TeamKnowledgeBasesPage from "../TeamKnowledgeBasesPage/TeamKnowledgeBasesPage";

const userLabel = ({ user }: SpaceMember) => memberLabel(user);
// Named by platform and organization governance, never by the organization's owners.
const GOVERNANCE_ROLES: Role[] = ["organization_admin", "organization_observer"];

/** Space settings; members are managed through the control plane's grants and removal. */
export default function TeamSettingsPage() {
  const { teamId, section } = useParams();
  if (!teamId) return null;
  if (section === "parameters") return <TeamSettingsParameters key={teamId} spaceId={teamId} />;
  if (section === "context") return <SpaceContextSettings key={teamId} spaceId={teamId} />;
  if (section === "knowledge-bases") return <TeamKnowledgeBasesPage key={teamId} />;
  if (section === "models") return <SpaceModelSettings key={teamId} spaceId={teamId} />;

  if (section === "activity") return <TeamActivity key={teamId} spaceId={teamId} />;
  if (section === "offers") return <SpaceOffers key={teamId} spaceId={teamId} />;
  if (section === "process") return <ProjectProcessSettings key={teamId} spaceId={teamId} />;
  if (section !== "members") return <Navigate to={`/team/${teamId}/settings/members`} replace />;
  return <TeamMembers key={teamId} spaceId={teamId} />;
}

export function OrganizationObserversPage() {
  const { organizationId } = useConversationTraceAccess();
  return <TeamMembers key={organizationId} spaceId={organizationId} observers />;
}

function SpaceModelSettings({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const memberships = useMySpacesQuery();
  const space = memberships.currentData?.find((item) => item.id === spaceId);
  // SpaceModels owns access checks; unmounting it during revalidation would
  // restart its check on every mount and keep the page loading indefinitely.
  if (!memberships.isError && (space?.kind === "organization" || space?.kind === "team" || space?.kind === "project")) {
    return <SpaceModels spaceId={spaceId} organization={space.kind === "organization"} />;
  }
  return (
    <div className={styles.teamSettingsPage} data-shell-scroll="none">
      <PageHeader title={t("rework.spaceModels.title")} />
      {memberships.isError ? (
        <p role="alert">{t("rework.manager.unavailable")}</p>
      ) : !memberships.currentData ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <p role="alert">{t("rework.spaceMembers.forbidden")}</p>
      )}
    </div>
  );
}

function TeamMembers({ spaceId, observers = false }: { spaceId: string; observers?: boolean }) {
  const { t } = useTranslation();
  const memberships = useMySpacesQuery();
  const space = memberships.currentData?.find((item) => item.id === spaceId);
  // An organization's roster is its owners' to manage, not every member's to read.
  const organization = !observers && space?.kind === "organization";
  const access = useSpaceAccess(spaceId, observers ? "administer_organization" : "manage");
  // Every role holder is a member: whoever manages the space also reads it.
  const read = useSpaceAccess(spaceId, observers ? "administer_organization" : organization ? "manage" : "read");
  const canRead = read.visible;
  const navigate = useNavigate();
  const self = KeyCloakService.GetUserId();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [removingMember, setRemovingMember] = useState<{ id: string; name: string }>();
  const [remove, removal] = useRemoveSpaceMemberMutation();
  const [adding, setAdding] = useState(false);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const after = cursors[cursors.length - 1];
  // Keep the roster subscribed while permissions refresh. Changes in another
  // session still reach it on focus and on the regular polling interval.
  const skipRoster = !canRead || (!observers && !space);
  const query = useSpaceMembersQuery(
    { id: spaceId, after, search: search || undefined },
    { ...accessRefreshOptions(skipRoster), refetchOnMountOrArgChange: true },
  );
  useRefetchOnWindowFocus(query.refetch, skipRoster);
  const [grant] = useGrantMutation();
  const [revoke] = useRevokeMutation();
  const [error, setError] = useState<string>();
  const [pendingRoles, setPendingRoles] = useState<ReadonlySet<string>>(new Set());
  const [reconciling, setReconciling] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!query.isFetching) setReconciling((previous) => (previous.size ? new Set() : previous));
  }, [query.isFetching]);
  const busy = removal.isLoading || pendingRoles.has(self ?? "") || !read.allowed;
  const rowBusy = (id: string) => busy || pendingRoles.has(id) || (query.isFetching && reconciling.has(id));
  const page = canRead && !query.isError ? query.currentData : undefined;
  const changeRole = async (member: SpaceMember, role: Role, checked: boolean) => {
    if (!access.allowed || rowBusy(member.user.id)) return;
    setPendingRoles((previous) => new Set(previous).add(member.user.id));
    setError(undefined);
    try {
      const args = { id: spaceId, user: member.user.id, role };
      await (checked ? grant(args) : revoke(args)).unwrap();
    } catch (failure) {
      reportError(failure);
    } finally {
      setReconciling((previous) => new Set(previous).add(member.user.id));
      setPendingRoles((previous) => {
        const next = new Set(previous);
        next.delete(member.user.id);
        return next;
      });
    }
  };
  // The removal dialog stays open on a refusal and explains it instead.
  const [refusal, setRefusal] = useState<string>();
  const refusalReason = (failure: unknown) => {
    const { status, detail, code } = normalizeApiError(failure);
    return code === "membership_removal_required"
      ? "membershipRemovalRequired"
      : detail === "remove dependent child roles first"
        ? organization
          ? "dependentTeams"
          : "dependentProjects"
        : detail?.startsWith("a non-personal space must retain")
          ? "lastOwner"
          : status === 409
            ? "conflict"
            : status === 403
              ? "forbidden"
              : "failed";
  };
  const reportError = (failure: unknown) => setError(refusalReason(failure));
  const blockedReason = (blocked?: RemovalBlocked | null) =>
    blocked === "child_roles"
      ? organization
        ? "dependentTeams"
        : "dependentProjects"
      : blocked === "last_owner"
        ? "lastOwner"
        : blocked === "forbidden"
          ? "forbidden"
          : undefined;
  // A removal the roster already knows to be refused opens on its reason; the
  // confirmation keeps explaining a refusal that happens meanwhile.
  const openRemoval = (id: string, name: string) => {
    setRemovingMember({ id, name });
    setRefusal(blockedReason(page?.items.find((member) => member.user.id === id)?.removal_blocked));
  };
  const closeRemoval = () => {
    setRemovingMember(undefined);
    setRefusal(undefined);
  };
  const confirmRemoval = async () => {
    if (!removingMember || busy || !canRead || (removingMember.id !== self && !access.allowed)) return;
    setError(undefined);
    try {
      await remove({ id: spaceId, user: removingMember.id }).unwrap();
      closeRemoval();
      if (removingMember.id === self) navigate("/home", { replace: true });
    } catch (failure) {
      setRefusal(refusalReason(failure));
    }
  };
  const leaving = removingMember?.id === self;
  return (
    <div className={`${styles.teamSettingsPage} ${styles.membersPage}`} data-shell-scroll="none">
      <PageHeader
        title={t(observers ? "rework.admin.conversationTraces.observers" : "rework.spaceMembers.title")}
        titleAction={
          <>
            {/* Not a button: a plain icon whose explanation shows on hover or focus. */}
            <Tooltip
              content={t(
                access.offered || access.allowed ? "rework.spaceMembers.separation" : "rework.spaceMembers.readOnly",
              )}
              asChild
            >
              <span className={styles.titleInfo} tabIndex={0}>
                <Icon category="outlined" type="info" />
              </span>
            </Tooltip>
            {canRead && (
              <IconButtonMenu<"refresh" | "leave">
                iconButton={{
                  variant: "icon",
                  size: "small",
                  icon: { category: "outlined", type: "more_vert" },
                  "aria-label": t("rework.teamSettings.members.moreActions"),
                }}
                options={[
                  {
                    key: "refresh",
                    value: "refresh",
                    label: t("rework.spaceMembers.refresh"),
                    icon: { category: "outlined", type: "refresh" },
                    disabled: busy,
                  },
                  ...(!observers && !organization && space && self
                    ? [
                        {
                          key: "leave",
                          value: "leave" as const,
                          label: t("rework.teamSettings.navigation.leaveTeam"),
                          icon: { category: "outlined", type: "logout" } as const,
                          destructive: true,
                          disabled: busy,
                        },
                      ]
                    : []),
                ]}
                onSelect={(action) => {
                  if (action === "refresh") void query.refetch();
                  else if (space && self) openRemoval(self, space.name);
                }}
              />
            )}
          </>
        }
        actions={
          canRead && (
            <>
              <form
                className={styles.membersSearch}
                onSubmit={(event) => {
                  event.preventDefault();
                  setSearch(searchDraft.trim());
                  setCursors([undefined]);
                }}
              >
                <SearchInput
                  value={searchDraft}
                  onChange={setSearchDraft}
                  placeholder={t("rework.teamSettings.members.search.placeholder")}
                  ariaLabel={t("rework.teamSettings.members.search.ariaLabel")}
                  clearAriaLabel={t("rework.teamSettings.members.search.clearAriaLabel")}
                  size="xs"
                />
              </form>
              {access.visible && space?.kind === "team" && (
                <Button
                  color="primary"
                  variant="outlined"
                  size="small"
                  disabled={!access.allowed}
                  onClick={() => setInviteOpen(true)}
                >
                  {t("rework.teamSettings.members.inviteLink.title")}
                </Button>
              )}
              {access.visible && (observers || (space && space.kind !== "personal")) && (
                <Button
                  color="primary"
                  variant="filled"
                  size="small"
                  disabled={busy || !access.allowed}
                  onClick={() => {
                    setError(undefined);
                    setAdding(true);
                  }}
                >
                  {t("rework.teamSettings.members.addMembersDialog.buttonLabel")}
                </Button>
              )}
            </>
          )
        }
      />
      {inviteOpen && access.visible && (
        <TeamInviteLinkDialog teamId={spaceId} disabled={!access.allowed} onClose={() => setInviteOpen(false)} />
      )}
      {adding && access.visible && (observers || (space && space.kind !== "personal")) && (
        <AddSpaceMembersDialog
          disabled={!access.allowed}
          spaceId={spaceId}
          kind={observers ? "observers" : (space!.kind as "team" | "project" | "organization")}
          onClose={() => setAdding(false)}
        />
      )}
      {refusal ? (
        <ConfirmationDialog
          open={!!removingMember}
          title={t(leaving ? "rework.spaceMembers.leaveImpossible" : "rework.spaceMembers.removeImpossible", {
            name: removingMember?.name,
          })}
          message={t(`rework.spaceMembers.${refusal}`)}
          showCancel={false}
          confirmLabel={t("common.close")}
          onConfirm={closeRemoval}
          onCancel={closeRemoval}
        />
      ) : (
        <ConfirmationDialog
          open={!!removingMember}
          criticalAction
          title={t(leaving ? "rework.teamSettings.leaveTeam.title" : "rework.spaceMembers.remove")}
          message={t(
            leaving
              ? "rework.spaceMembers.leaveConfirm"
              : organization
                ? "rework.spaceMembers.removeOrganizationMember"
                : "rework.spaceMembers.removeConfirm",
            {
              name: removingMember?.name,
            },
          )}
          confirmLabel={t("rework.spaceMembers.remove")}
          cancelLabel={t("common.cancel")}
          confirmDisabled={busy || !canRead || (!leaving && !access.allowed)}
          dismissible={!busy}
          onConfirm={() => void confirmRemoval()}
          onCancel={() => {
            if (!busy) closeRemoval();
          }}
        />
      )}
      {/* Role changes report here; a refused removal is explained in its dialog. */}
      {error && <span role="alert">{t(`rework.spaceMembers.${error}`)}</span>}
      {!canRead && read.error ? (
        <span role="alert">{t("rework.manager.unavailable")}</span>
      ) : !canRead && !read.settled ? (
        <span role="status">{t("common.loading")}</span>
      ) : !canRead ? (
        <span role="alert">{t("rework.spaceMembers.forbidden")}</span>
      ) : (
        <>
          {search && <span>{t("rework.spaceMembers.searchPages")}</span>}
          {query.isError ? (
            <span role="alert">{t("rework.manager.unavailable")}</span>
          ) : !page ? (
            <span role="status">{t("common.loading")}</span>
          ) : (
            <div className={styles.membersTable}>
              <DataTable
                size="medium"
                data={page.items}
                rowKey={(member) => member.user.id}
                columns={[
                  {
                    label: t("rework.teamSettings.members.table.identifiant"),
                    size: "minmax(0, 1.3fr)",
                    cellRenderer: (member) => member.user.username ?? member.user.id,
                  },
                  {
                    label: t("rework.teamSettings.members.table.firstName"),
                    size: "minmax(0, 1fr)",
                    cellRenderer: (member) => member.user.first_name ?? "",
                  },
                  {
                    label: t("rework.teamSettings.members.table.lastName"),
                    size: "minmax(0, 1fr)",
                    cellRenderer: (member) => member.user.last_name ?? "",
                  },
                  {
                    label: t("rework.manager.roleLabel"),
                    size: "minmax(9rem, 2fr)",
                    cellRenderer: (member) => (
                      <RoleChips
                        size="small"
                        options={[
                          ...(observers ? (["organization_observer"] as Role[]) : SPACE_ROLES).map((role) => ({
                            key: role,
                            label: t(`rework.manager.roles.${role}`),
                            held: member.roles.includes(role),
                            disabled: rowBusy(member.user.id) || !access.allowed,
                            ariaLabel: `${userLabel(member)}: ${t(`rework.manager.roles.${role}`)}`,
                            onToggle: () => void changeRole(member, role, !member.roles.includes(role)),
                          })),
                          // Shown for who holds them, never changed from this roster.
                          ...(organization ? GOVERNANCE_ROLES.filter((role) => member.roles.includes(role)) : []).map(
                            (role) => ({
                              key: role,
                              label: t(`rework.manager.roles.${role}`),
                              held: true,
                              disabled: true,
                              ariaLabel: `${userLabel(member)}: ${t(`rework.manager.roles.${role}`)}`,
                              onToggle: () => undefined,
                            }),
                          ),
                        ]}
                      />
                    ),
                  },
                  ...(!observers && access.visible
                    ? [
                        {
                          label: "",
                          size: "3rem",
                          cellRenderer: (member: SpaceMember) => (
                            <IconButton
                              color="error"
                              variant="icon"
                              icon={{ category: "outlined", type: "delete" }}
                              aria-label={`${t("rework.spaceMembers.remove")}: ${userLabel(member)}`}
                              title={t("rework.spaceMembers.remove")}
                              size="small"
                              disabled={rowBusy(member.user.id) || !access.allowed}
                              onClick={() => openRemoval(member.user.id, userLabel(member))}
                            />
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          )}
          {page?.items.length === 0 && <span>{t("rework.spaceMembers.empty")}</span>}
          <div className={styles.membersPagination}>
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={busy || !page || cursors.length < 2}
              onClick={() => setCursors((values) => values.slice(0, -1))}
            >
              {t("dataTable.pagination.prev")}
            </Button>
            <Button
              color="primary"
              variant="outlined"
              size="small"
              disabled={busy || !page?.next_cursor}
              onClick={() => {
                if (page?.next_cursor) setCursors((values) => [...values, page.next_cursor!]);
              }}
            >
              {t("dataTable.pagination.next")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
