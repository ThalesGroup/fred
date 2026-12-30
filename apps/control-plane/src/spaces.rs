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

//! Content writes share the transaction-scoped organization advisory lock; governance
//! takes it exclusively. Authorization is checked under that lock and retained through
//! commit, ordering content with revocation without serializing independent writers.
//! Governance also protects cross-row placement and direct-role invariants.

use std::{collections::HashSet, time::Duration};

use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    authorization, bootstrap, db,
    domain::{self, Folder, Permission, Role, Space, SpaceKind, SpaceRow},
    error::{AppError, AppResult},
    roles::PlatformPermission,
    roles::SpacePermission,
};

struct RoleGrant<'a> {
    user: &'a str,
    role: Role,
    space: Uuid,
}
/// Deletes first, then writes; the role writer adds and audits the implied membership.
async fn write_grants(
    conn: &mut PgConnection,
    caller: Option<&str>,
    writes: &[RoleGrant<'_>],
    deletes: &[RoleGrant<'_>],
) -> AppResult<()> {
    for (grants, enabled) in [(deletes, false), (writes, true)] {
        for grant in grants {
            authorization::write_role(
                &mut *conn,
                caller,
                grant.user,
                grant.role,
                grant.space,
                enabled,
            )
            .await?;
        }
    }
    Ok(())
}

const PARENT_REQUIRED: &str = "the user must first be a member of the parent space";
const SIBLING_NAME: &str = "a space with this name already exists here";
const INVALID_SUBJECT: &str =
    "the subject must contain 1..255 characters without whitespace, ':' or '#'";
const UNKNOWN_SUBJECT: &str = "the subject is not a known identity of the user directory";
const ADMIN_ON_ORGANIZATIONS: &str = "only an organization has admins";
const PERSONAL_FIXED: &str = "a personal space has a fixed single member";
const CHILDREN_FIRST: &str = "remove dependent child roles first";
const ADMIN_NOT_FOUND: &str = "organization admin account was not found";
const OWNER_NOT_FOUND: &str = "organization owner account was not found";
pub const MEMBERSHIP_REMOVAL_REQUIRED: &str = "membership_removal_required";

/// The space row only: retirement is reported after authorization, never before.
pub async fn load(pool: &PgPool, id: Uuid) -> AppResult<Space> {
    Ok(db::space(pool, id).await?.into())
}

pub async fn require_context<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    user: &str,
    target: Uuid,
) -> AppResult<()> {
    if authorization::in_organization(ex, user, target).await? {
        Ok(())
    } else {
        Err(AppError::Forbidden)
    }
}

/// Search scope: the space and its ancestors, organization first, never descendants;
/// each requires a direct reading role. A personal scope is itself; `levels` only narrows it.
pub async fn scope(
    pool: &PgPool,
    user: &str,
    space_id: Uuid,
    levels: Option<&[SpaceKind]>,
) -> AppResult<Vec<Uuid>> {
    let mut tx = pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, user, space_id, Permission::Read).await?;
    let result = authorization::readable_path(&mut *tx, user, &space.path, levels).await?;
    tx.commit().await?;
    Ok(result)
}

pub struct Membership {
    pub space: Space,
    /// Roles held directly on this space.
    pub roles: Vec<Role>,
    /// A project following a business process: its overview shows it and is its landing page.
    pub has_process: bool,
}

/// Display active spaces with direct roles; access checks remain separate.
pub async fn memberships(pool: &PgPool, user: &str) -> AppResult<Vec<Membership>> {
    let listed = authorization::memberships(pool, user).await?;
    let ids: Vec<Uuid> = listed.iter().map(|(row, _)| row.id).collect();
    let with_process: HashSet<Uuid> =
        sqlx::query_scalar("select space_id from process_instance where space_id = any($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect();
    let mut out: Vec<Membership> = listed
        .into_iter()
        .map(|(row, roles)| Membership {
            has_process: with_process.contains(&row.id),
            space: row.into(),
            roles,
        })
        .collect();
    out.sort_by(|a, b| a.space.path.cmp(&b.space.path));
    Ok(out)
}

/// Committed children only: a rolled-back creation leaves links to an id SQL never had.
async fn children(tx: &mut Transaction<'_, Postgres>, parent: Uuid) -> AppResult<Vec<SpaceRow>> {
    let ids: Vec<Uuid> = sqlx::query_scalar("select id from space where parent_id=$1")
        .bind(parent)
        .fetch_all(&mut **tx)
        .await?;
    Ok(db::spaces(&mut **tx, &ids).await?)
}

/// Subjects holding a role in a space resting on membership here: children, pending
/// child deletions, and for an organization the personal spaces it manages, so a
/// member leaves only after their personal space.
async fn dependent_holders(
    conn: &mut PgConnection,
    space: Uuid,
    subjects: &[String],
) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(concat!(
        "select distinct g.subject from space_role_grant g join space s on s.id = g.space_id ",
        "where g.subject = any($2) and (s.parent_id = $1 ",
        "or (s.kind = 'personal' and s.organization_id = $1) ",
        "or exists (select 1 from deletion d where d.target_id = s.id and ",
        space_target!(),
        " and d.status <> 'completed' and d.target_parent_id = $1))"
    ))
    .bind(space)
    .bind(subjects)
    .fetch_all(conn)
    .await?)
}

/// Holders of the roles a non-personal space must retain.
async fn retained_holders(conn: &mut PgConnection, space: Uuid) -> AppResult<Vec<(Role, i64)>> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "select role, count(*) from space_role_grant where space_id=$1 and role = any($2) group by role",
    )
    .bind(space)
    .bind([Role::Owner.as_str(), Role::OrganizationAdmin.as_str()])
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(role, count)| Role::parse(&role).map(|role| (role, count)))
        .collect())
}

/// Why the caller cannot remove a person now. The member list reports it in advance;
/// removal enforces the same rules with its own errors.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RemovalBlocked {
    /// The caller lacks authority over one of the person's roles here.
    Forbidden,
    /// The person is the space's last owner, or its last organization admin.
    LastOwner,
    /// The person still holds roles in spaces resting on this membership.
    ChildRoles,
}

/// Leaving a team or project is self-service; other removals need role authority.
fn self_service(caller: &str, target: &str, space: &Space) -> bool {
    caller == target && matches!(space.kind, SpaceKind::Team | SpaceKind::Project)
}

/// The retention rules on removing `removed` from a person holding `in_child` roles below.
fn retention(
    space: &Space,
    removed: &[Role],
    holders: &[(Role, i64)],
    in_child: bool,
) -> Option<(RemovalBlocked, Role)> {
    if space.kind != SpaceKind::Personal {
        for role in removed {
            let others = holders
                .iter()
                .find(|(held, _)| held == role)
                .is_some_and(|(_, count)| *count > 1);
            if matches!(role, Role::Owner | Role::OrganizationAdmin) && !others {
                return Some((RemovalBlocked::LastOwner, *role));
            }
        }
    }
    // Roles elsewhere rest on this membership; other roles here protect nothing.
    (in_child && removed.contains(&Role::Member))
        .then_some((RemovalBlocked::ChildRoles, Role::Member))
}

/// One bounded evaluation for a roster page: authority once per distinct role, then
/// dependent roles and retained holders in one query each.
pub(crate) async fn removal_blockers(
    conn: &mut PgConnection,
    caller: &str,
    space: &Space,
    members: &[(String, Vec<Role>)],
) -> AppResult<Vec<Option<RemovalBlocked>>> {
    let mut authority = Vec::new();
    for role in
        std::iter::once(Role::Member).chain(members.iter().flat_map(|(_, r)| r.iter().copied()))
    {
        if !authority.iter().any(|(held, _)| *held == role) {
            let allowed = match may_change(&mut *conn, caller, space, role, false).await {
                Ok(()) => true,
                Err(AppError::Forbidden | AppError::NotFound | AppError::Conflict(_)) => false,
                Err(error) => return Err(error),
            };
            authority.push((role, allowed));
        }
    }
    let subjects: Vec<String> = members.iter().map(|(subject, _)| subject.clone()).collect();
    let in_child = dependent_holders(&mut *conn, space.id, &subjects).await?;
    let holders = retained_holders(&mut *conn, space.id).await?;
    Ok(members
        .iter()
        .map(|(subject, roles)| {
            let authorized = self_service(caller, subject, space)
                || std::iter::once(&Role::Member)
                    .chain(roles)
                    .all(|role| authority.iter().any(|(r, ok)| r == role && *ok));
            if !authorized {
                return Some(RemovalBlocked::Forbidden);
            }
            retention(space, roles, &holders, in_child.contains(subject)).map(|(why, _)| why)
        })
        .collect())
}

/// A role below the root requires direct membership of the parent (I4).
async fn is_member(conn: &mut PgConnection, user: &str, parent: Uuid) -> AppResult<bool> {
    Ok(authorization::direct_roles_on(conn, user, parent)
        .await?
        .contains(&Role::Member))
}

/// Admins of an organization are named by platform admins, its owners by its admins or
/// direct owners, observers by organization admins, other roles by direct owners.
async fn may_change(
    conn: &mut PgConnection,
    caller: &str,
    space: &Space,
    role: Role,
    granting: bool,
) -> AppResult<()> {
    let facts = authorization::load_facts(&mut *conn, caller, space.id).await?;
    if role == Role::OrganizationAdmin && space.kind != SpaceKind::Personal {
        facts.require_active()?;
        if space.kind != SpaceKind::Organization {
            return Err(AppError::Conflict(ADMIN_ON_ORGANIZATIONS.into()));
        }
        return authorization::require_platform(conn, caller, PlatformPermission::ManagePlatform)
            .await;
    }
    if role == Role::OrganizationObserver {
        if space.kind != SpaceKind::Organization {
            return Err(AppError::Conflict(
                "organization observer requires an organization".into(),
            ));
        }
        return authorization::decide(&facts, SpacePermission::AdministerOrganization);
    }
    let decision = authorization::decide(&facts, SpacePermission::Manage);
    if space.kind == SpaceKind::Personal && granting {
        return match decision {
            Ok(()) | Err(AppError::Forbidden) => Err(AppError::Conflict(PERSONAL_FIXED.into())),
            Err(error) => Err(error),
        };
    }
    match decision {
        Err(AppError::Forbidden) if space.kind == SpaceKind::Personal => {
            authorization::authorize_organization(
                conn,
                caller,
                space.organization,
                Permission::Manage,
            )
            .await?;
            Ok(())
        }
        Err(AppError::Forbidden)
            if role == Role::Owner && space.kind == SpaceKind::Organization =>
        {
            authorization::decide(&facts, SpacePermission::AdministerOrganization)
        }
        decision => decision,
    }
}

/// Role mutations serialize with import and organization creation across organizations.
/// Lock order is always platform, then organization.
async fn lock_for(pool: &PgPool, space: &Space) -> AppResult<Transaction<'static, Postgres>> {
    let mut tx = bootstrap::locked(pool).await?;
    lock_organization(&mut tx, space).await?;
    Ok(tx)
}

/// Locks the organization `space` belongs to, until the transaction ends.
pub(crate) async fn lock_organization(
    tx: &mut Transaction<'_, Postgres>,
    space: &Space,
) -> AppResult<()> {
    lock_organization_id(tx, space.organization)
        .await
        .map_err(Into::into)
}

/// The durable cleanup journal retains the organization ID after retirement.
pub(crate) async fn lock_organization_id(
    tx: &mut Transaction<'_, Postgres>,
    organization: Uuid,
) -> sqlx::Result<()> {
    let org = organization.as_bytes();
    let key = i64::from_be_bytes(org[..8].try_into().expect("a uuid has 16 bytes"));
    sqlx::query("select pg_advisory_xact_lock($1)")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Placement and initial roles commit together or roll back together.
async fn persist(
    mut tx: Transaction<'_, Postgres>,
    space: &Space,
    grants: &[RoleGrant<'_>],
    caller: Option<&str>,
) -> AppResult<()> {
    db::insert_space(&mut tx, space).await?;
    persist_grants(tx, grants, caller).await
}

/// Writes and audits the initial roles of a space already inserted, then commits.
async fn persist_grants(
    mut tx: Transaction<'_, Postgres>,
    grants: &[RoleGrant<'_>],
    caller: Option<&str>,
) -> AppResult<()> {
    write_grants(&mut tx, caller, grants, &[]).await?;
    tx.commit().await?;
    Ok(())
}

fn validate_space_name(name: &str) -> AppResult<String> {
    domain::space_name(name).ok_or_else(|| {
        AppError::Unprocessable(
            "space name must contain 1..180 characters, be nonblank and contain no control characters".into(),
        )
    })
}

/// Team and project descriptions are trimmed and hold 20..500 characters.
fn validate_description(description: &str) -> AppResult<String> {
    let description = description.trim();
    if !(20..=500).contains(&description.chars().count()) {
        return Err(AppError::Unprocessable(
            "description must contain 20..500 characters".into(),
        ));
    }
    Ok(description.to_owned())
}

/// The subject of an existing account, looked up by exact username.
async fn resolve_account(
    directory: &crate::users::Directory<'_>,
    username: &str,
    missing: &str,
) -> AppResult<String> {
    Ok(directory
        .find_username(username)
        .await?
        .ok_or_else(|| AppError::Unprocessable(missing.into()))?
        .id)
}

/// An active or retired organization row; any other space id does not exist here.
pub async fn load_organization<'e>(ex: impl sqlx::PgExecutor<'e>, id: Uuid) -> AppResult<Space> {
    let space = Space::from(db::space(ex, id).await?);
    if space.kind != SpaceKind::Organization {
        return Err(AppError::NotFound);
    }
    Ok(space)
}

/// An organization and the subjects directly holding its governance roles.
pub struct OrganizationGovernance {
    pub organization: Space,
    pub admins: Vec<String>,
    pub owners: Vec<String>,
}

/// Resolve admin additions before taking the lock. A removed account may
/// no longer exist in the directory, so removals use stored subjects.
async fn resolve_admins(
    directory: &crate::users::Directory<'_>,
    usernames: &[String],
) -> AppResult<Vec<String>> {
    let mut ids = Vec::new();
    for username in usernames {
        crate::users::validate_username(username)?;
        let id = resolve_account(directory, username, ADMIN_NOT_FOUND).await?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

/// Requested changes to a managed organization; absent fields stay unchanged.
#[derive(Default)]
pub struct OrganizationChange<'a> {
    pub name: Option<&'a str>,
    pub admin_username: Option<&'a str>,
    pub add_admin_usernames: &'a [String],
    pub remove_admin_ids: &'a [String],
    pub owner_username: Option<&'a str>,
}

/// Each selected person becomes a member through the role.
pub async fn create_managed_organization(
    pool: &PgPool,
    directory: &crate::users::Directory<'_>,
    caller: &str,
    name: &str,
    admin_username: &str,
    additional_admin_usernames: &[String],
    owner_username: &str,
) -> AppResult<Space> {
    authorization::require_platform(pool, caller, PlatformPermission::ManagePlatform).await?;
    let name = &validate_space_name(name)?;
    for username in [admin_username, owner_username] {
        crate::users::validate_username(username)?;
    }
    // Resolve before taking the global mutation lock. No directory write is performed.
    let admin = resolve_account(directory, admin_username, ADMIN_NOT_FOUND).await?;
    let owner = if owner_username == admin_username {
        admin.clone()
    } else {
        resolve_account(directory, owner_username, OWNER_NOT_FOUND).await?
    };
    let mut admins = resolve_admins(directory, additional_admin_usernames).await?;
    if !admins.contains(&admin) {
        admins.push(admin);
    }
    let id = Uuid::new_v4();
    let org = Space::from(SpaceRow {
        id,
        kind: SpaceKind::Organization,
        name: name.to_string(),
        description: None,
        personal_owner: None,
        parent_id: None,
        organization_id: id,
    });
    let mut grants: Vec<_> = admins
        .iter()
        .map(|user| RoleGrant {
            user,
            role: Role::OrganizationAdmin,
            space: id,
        })
        .collect();
    grants.push(RoleGrant {
        user: &owner,
        role: Role::Owner,
        space: id,
    });
    let mut tx = bootstrap::locked(pool).await?;
    // Retired names remain reserved until their normal deletion completes.
    if db::organization_named(&mut *tx, name).await?.is_some() {
        return Err(AppError::Conflict(SIBLING_NAME.into()));
    }
    authorization::require_platform(&mut *tx, caller, PlatformPermission::ManagePlatform).await?;
    persist(tx, &org, &grants, Some(caller)).await?;
    Ok(org)
}

/// Apply explicit admin changes to the locked roster, preserving concurrent
/// additions. Rename and governance changes commit together.
pub async fn update_managed_organization(
    pool: &PgPool,
    directory: &crate::users::Directory<'_>,
    caller: &str,
    id: Uuid,
    change: OrganizationChange<'_>,
) -> AppResult<OrganizationGovernance> {
    authorization::require_platform(pool, caller, PlatformPermission::ManagePlatform).await?;
    let name = change.name.map(validate_space_name).transpose()?;
    let edit_admins = !change.add_admin_usernames.is_empty() || !change.remove_admin_ids.is_empty();
    if edit_admins && change.admin_username.is_some() {
        return Err(AppError::Unprocessable(
            "choose a replacement or explicit admin changes".into(),
        ));
    }
    if !edit_admins
        && name.is_none()
        && change.admin_username.is_none()
        && change.owner_username.is_none()
    {
        return Err(AppError::Unprocessable(
            "no organization change requested".into(),
        ));
    }
    for username in [change.admin_username, change.owner_username]
        .into_iter()
        .flatten()
    {
        crate::users::validate_username(username)?;
    }
    let additions = resolve_admins(directory, change.add_admin_usernames).await?;
    let admin = match change.admin_username {
        Some(username) => Some(resolve_account(directory, username, ADMIN_NOT_FOUND).await?),
        None => None,
    };
    let owner = match change.owner_username {
        Some(username) if change.admin_username == Some(username) => admin.clone(),
        Some(username) => Some(resolve_account(directory, username, OWNER_NOT_FOUND).await?),
        None => None,
    };
    let mut tx = lock_for(pool, &load_organization(pool, id).await?).await?;
    authorization::require_platform(&mut *tx, caller, PlatformPermission::ManagePlatform).await?;
    // Re-read under the lock: a concurrent rename may have committed meanwhile.
    let mut organization: Space = db::space(&mut *tx, id).await?.into();
    crate::lifecycle::store::require_active(&mut *tx, id).await?;
    if let Some(name) = &name
        && db::organization_named(&mut *tx, name)
            .await?
            .is_some_and(|other| other.id != id)
    {
        return Err(AppError::Conflict(SIBLING_NAME.into()));
    }
    // Both rosters are read under the lock, so the response describes what is committed.
    let admins = authorization::space_holders(&mut *tx, id, Role::OrganizationAdmin).await?;
    let owners = authorization::space_holders(&mut *tx, id, Role::Owner).await?;
    if admin.is_some() && admins.len() > 1 {
        return Err(AppError::Conflict(
            "select individual administrators to remove".into(),
        ));
    }
    let mut next_admins = admin.map_or_else(|| admins.clone(), |id| vec![id]);
    next_admins.retain(|id| !change.remove_admin_ids.contains(id));
    for id in additions {
        if change.remove_admin_ids.contains(&id) {
            return Err(AppError::Unprocessable("conflicting admin changes".into()));
        }
        if !next_admins.contains(&id) {
            next_admins.push(id);
        }
    }
    if edit_admins && next_admins.is_empty() {
        return Err(AppError::Conflict(
            "organization requires an administrator".into(),
        ));
    }
    let next_owners = owner.map_or_else(|| owners.clone(), |id| vec![id]);
    let (mut writes, mut deletes) = (Vec::new(), Vec::new());
    for (role, current, next) in [
        (Role::OrganizationAdmin, &admins, &next_admins),
        (Role::Owner, &owners, &next_owners),
    ] {
        writes.extend(
            next.iter()
                .filter(|id| !current.contains(id))
                .map(|user| RoleGrant {
                    user,
                    role,
                    space: id,
                }),
        );
        deletes.extend(
            current
                .iter()
                .filter(|id| !next.contains(id))
                .map(|user| RoleGrant {
                    user,
                    role,
                    space: id,
                }),
        );
    }
    if let Some(name) = name {
        sqlx::query("update space set name = $1 where id = $2")
            .bind(&name)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        organization.name = name;
    }
    // An outgoing admin or owner keeps their membership; only the replaced role goes.
    write_grants(&mut tx, Some(caller), &writes, &deletes).await?;
    tx.commit().await?;
    Ok(OrganizationGovernance {
        organization,
        admins: next_admins,
        owners: next_owners,
    })
}

/// A person named at creation with the roles they receive on the new space.
pub struct InitialMember {
    pub user: String,
    pub roles: Vec<Role>,
}

/// Parameters a team or project may receive at creation; absent values keep the defaults.
#[derive(Default)]
pub struct SpaceSetup<'a> {
    pub description: Option<&'a str>,
    pub visibility: Option<crate::team_discovery::TeamVisibility>,
    pub joining_mode: Option<crate::team_discovery::TeamJoiningMode>,
    /// Configured conversation retention, bounded by the catalog's organization ceiling.
    pub conversation_retention: Option<(i64, &'a crate::lifecycle::policy::Catalog)>,
}

/// The direct parent owner creates a team or project with a single initial owner.
pub async fn create_space(
    pool: &PgPool,
    caller: &str,
    kind: SpaceKind,
    parent_id: Uuid,
    name: String,
    owner: &str,
) -> AppResult<Space> {
    let owner = [InitialMember {
        user: owner.to_owned(),
        roles: vec![Role::Owner],
    }];
    create_space_with(
        pool,
        caller,
        kind,
        parent_id,
        name,
        &owner,
        SpaceSetup::default(),
    )
    .await
}

/// The direct parent owner creates a team or project and names its initial members,
/// at least one owner among them; the caller gets nothing unless listed. Each member
/// needs membership of the parent. Placement, parameters and roles commit together.
pub async fn create_space_with(
    pool: &PgPool,
    caller: &str,
    kind: SpaceKind,
    parent_id: Uuid,
    name: String,
    members: &[InitialMember],
    setup: SpaceSetup<'_>,
) -> AppResult<Space> {
    let name = validate_space_name(&name)?;
    let description = setup.description.map(validate_description).transpose()?;
    validate_initial_members(members)?;
    let parent = load(pool, parent_id).await?;
    domain::check_parent(kind, Some(&parent))?;
    let (mut tx, parent) = governance_mutation(pool, caller, parent.id, Permission::Manage).await?;
    for member in members {
        if !is_member(&mut tx, &member.user, parent.id).await? {
            return Err(AppError::Conflict(PARENT_REQUIRED.into()));
        }
        require_context(&mut *tx, &member.user, parent.organization).await?;
    }
    if let Some((seconds, catalog)) = setup.conversation_retention {
        crate::lifecycle::conversation_retention::check_configured(
            catalog,
            parent.organization,
            seconds,
        )?;
    }
    if crate::lifecycle::store::reserved(&mut *tx, parent.id, &name).await?
        || children(&mut tx, parent.id)
            .await?
            .iter()
            .any(|c| c.name == name)
    {
        return Err(AppError::Conflict(SIBLING_NAME.into()));
    }
    let id = Uuid::new_v4();
    let space = Space::from(SpaceRow {
        id,
        kind,
        name,
        description,
        personal_owner: None,
        parent_id: Some(parent.id),
        organization_id: parent.organization,
    });
    db::insert_space(&mut tx, &space).await?;
    sqlx::query("update space set visibility=coalesce($2,visibility), joining_mode=coalesce($3,joining_mode), conversation_retention_seconds=$4 where id=$1")
        .bind(id)
        .bind(setup.visibility)
        .bind(setup.joining_mode)
        .bind(setup.conversation_retention.map(|(seconds, _)| seconds))
        .execute(&mut *tx)
        .await?;
    let grants: Vec<RoleGrant<'_>> = members
        .iter()
        .flat_map(|member| {
            member.roles.iter().map(|&role| RoleGrant {
                user: &member.user,
                role,
                space: id,
            })
        })
        .collect();
    persist_grants(tx, &grants, Some(caller)).await?;
    Ok(space)
}

/// Distinct valid subjects holding space roles only, at least one of them owner.
fn validate_initial_members(members: &[InitialMember]) -> AppResult<()> {
    let mut seen = std::collections::HashSet::new();
    for member in members {
        if !domain::valid_subject(&member.user) {
            return Err(AppError::Unprocessable(INVALID_SUBJECT.into()));
        }
        if !seen.insert(member.user.as_str()) {
            return Err(AppError::Unprocessable("each member is listed once".into()));
        }
        if member.roles.is_empty()
            || member.roles.iter().any(|role| {
                !matches!(
                    role,
                    Role::Owner | Role::Editor | Role::Analyst | Role::Member
                )
            })
        {
            return Err(AppError::Unprocessable(
                "each member receives owner, editor, analyst or member roles".into(),
            ));
        }
    }
    if !members.iter().any(|m| m.roles.contains(&Role::Owner)) {
        return Err(AppError::Unprocessable(
            "at least one member must be owner".into(),
        ));
    }
    Ok(())
}

/// Team and project metadata share creation's name validation and organization
/// governance lock. Concurrent renames, creation, retirement and revocation are
/// ordered with the write.
pub async fn update_space_parameters(
    pool: &PgPool,
    caller: &str,
    id: Uuid,
    name: Option<&str>,
    description: Option<&str>,
    visibility: Option<crate::team_discovery::TeamVisibility>,
    joining_mode: Option<crate::team_discovery::TeamJoiningMode>,
) -> AppResult<Space> {
    let (mut tx, mut space) = governance_mutation(pool, caller, id, Permission::Manage).await?;
    if !matches!(space.kind, SpaceKind::Team | SpaceKind::Project) {
        return Err(AppError::NotFound);
    }
    if name.is_none() && description.is_none() && visibility.is_none() && joining_mode.is_none() {
        return Err(AppError::BadRequest("no space parameters supplied".into()));
    }
    if let Some(name) = name {
        let name = validate_space_name(name)?;
        if name != space.name {
            let parent = space.parent_id.ok_or(AppError::NotFound)?;
            if crate::lifecycle::store::reserved(&mut *tx, parent, &name).await?
                || children(&mut tx, parent)
                    .await?
                    .iter()
                    .any(|other| other.id != id && other.name == name)
            {
                return Err(AppError::Conflict(SIBLING_NAME.into()));
            }
            space.name = name;
        }
    }
    if let Some(description) = description {
        space.description = Some(validate_description(description)?);
    }
    sqlx::query("update space set name=$2, description=$3, visibility=coalesce($4,visibility), joining_mode=coalesce($5,joining_mode) where id=$1")
        .bind(id)
        .bind(&space.name)
        .bind(&space.description)
        .bind(visibility)
        .bind(joining_mode)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(space)
}

pub async fn create_personal_space(
    pool: &PgPool,
    caller: &str,
    organization_id: Uuid,
) -> AppResult<(Space, bool)> {
    let (mut tx, org) = governance_mutation(
        pool,
        caller,
        MutationTarget::Organization(organization_id),
        SpacePermission::CreatePersonalSpace,
    )
    .await?;
    if let Some(row) = db::personal_space(&mut *tx, org.id, caller).await? {
        let space = authorization::authorize(&mut *tx, caller, row.id, Permission::Read).await?;
        return Ok((space, false));
    }
    let id = Uuid::new_v4();
    let space = Space::from(SpaceRow {
        id,
        kind: SpaceKind::Personal,
        name: caller.to_string(),
        description: None,
        personal_owner: Some(caller.to_string()),
        parent_id: None,
        organization_id: org.id,
    });
    // Editor implies the membership of the personal space.
    let grants = [RoleGrant {
        user: caller,
        role: Role::Editor,
        space: id,
    }];
    persist(tx, &space, &grants, Some(caller)).await?;
    Ok((space, true))
}

/// The target must be a known identity of the configured directory, checked after
/// authorization so that an unauthorized caller cannot probe which subjects exist.
pub async fn grant(
    pool: &PgPool,
    directory: &crate::users::Directory<'_>,
    caller: &str,
    space_id: Uuid,
    role: Role,
    target: &str,
) -> AppResult<()> {
    if !domain::valid_subject(target) {
        return Err(AppError::Unprocessable(INVALID_SUBJECT.into()));
    }
    let space = load(pool, space_id).await?;
    // Authorize discovery, then release the connection before waiting on the directory.
    {
        let mut conn = pool.acquire().await?;
        may_change(&mut conn, caller, &space, role, true).await?;
    }
    if !directory.exists(target).await? {
        return Err(AppError::Unprocessable(UNKNOWN_SUBJECT.into()));
    }
    let mut tx = lock_for(pool, &space).await?;
    may_change(&mut tx, caller, &space, role, true).await?;
    if let Some(parent) = space.parent_id
        && !is_member(&mut tx, target, parent).await?
    {
        return Err(AppError::Conflict(PARENT_REQUIRED.into()));
    }
    authorization::write_role(&mut tx, Some(caller), target, role, space.id, true).await?;
    tx.commit().await?;
    Ok(())
}

/// Revoke access without deleting space-owned resources or their publications.
/// A personal space is managed from its organization: its owner's roles can be removed
/// there, never added, so an organization can always let a member go.
pub async fn revoke(
    pool: &PgPool,
    caller: &str,
    space_id: Uuid,
    role: Role,
    target: &str,
) -> AppResult<()> {
    let space = load(pool, space_id).await?;
    let mut tx = lock_for(pool, &space).await?;
    may_change(&mut tx, caller, &space, role, false).await?;
    remove_roles(&mut tx, caller, &space, target, Some(role)).await?;
    tx.commit().await?;
    Ok(())
}

/// Removing a person ends their membership with all their roles, all-or-nothing.
/// It uses the same governance lock and protections as individual role revocation:
/// the caller needs the authority to revoke each removed role, so an organization
/// owner cannot drop an admin this way. Leaving a team or project is self-service.
pub async fn remove_member(
    pool: &PgPool,
    caller: &str,
    space_id: Uuid,
    target: &str,
) -> AppResult<()> {
    let space = load(pool, space_id).await?;
    let mut tx = lock_for(pool, &space).await?;
    if self_service(caller, target, &space) {
        let facts = authorization::load_facts(&mut *tx, caller, space_id).await?;
        facts.require_active()?;
        require_context(&mut *tx, caller, space.organization).await?;
    } else {
        // Membership first, so an unauthorized caller learns nothing about other roles.
        may_change(&mut tx, caller, &space, Role::Member, false).await?;
        for role in authorization::direct_roles_on(&mut *tx, target, space_id).await? {
            if role != Role::Member {
                may_change(&mut tx, caller, &space, role, false).await?;
            }
        }
    }
    remove_roles(&mut tx, caller, &space, target, None).await?;
    tx.commit().await?;
    Ok(())
}

async fn remove_roles(
    tx: &mut Transaction<'_, Postgres>,
    caller: &str,
    space: &Space,
    target: &str,
    only: Option<Role>,
) -> AppResult<()> {
    let held_here = authorization::direct_roles_on(&mut **tx, target, space.id).await?;
    let removed: Vec<Role> = held_here
        .iter()
        .copied()
        .filter(|r| only.is_none_or(|only| only == *r))
        .collect();
    // Membership is the person's presence: it leaves with all their roles, never alone.
    if only == Some(Role::Member) && held_here.iter().any(|role| *role != Role::Member) {
        return Err(AppError::problem(
            axum::http::StatusCode::CONFLICT,
            MEMBERSHIP_REMOVAL_REQUIRED,
            "remove the person from the space to end their membership",
        ));
    }
    let in_child = !dependent_holders(tx, space.id, &[target.to_owned()])
        .await?
        .is_empty();
    // Check the complete change before writing any role, including when Owner is first.
    let holders = retained_holders(tx, space.id).await?;
    match retention(space, &removed, &holders, in_child) {
        Some((RemovalBlocked::ChildRoles, _)) => {
            return Err(AppError::Conflict(CHILDREN_FIRST.into()));
        }
        Some((_, role)) => {
            return Err(AppError::Conflict(format!(
                "a non-personal space must retain an {}",
                if role == Role::Owner {
                    "owner"
                } else {
                    "admin"
                }
            )));
        }
        None => {}
    }
    for role in removed {
        authorization::write_role(tx, Some(caller), target, role, space.id, false).await?;
    }
    Ok(())
}

/// Organization routes reject another space kind before deciding access.
pub enum MutationTarget {
    Space(Uuid),
    Organization(Uuid),
}

impl From<Uuid> for MutationTarget {
    fn from(id: Uuid) -> Self {
        Self::Space(id)
    }
}

/// Acquire the bounded shared content guard, then decide against current facts.
pub async fn authorized_mutation(
    pool: &PgPool,
    caller: &str,
    target: impl Into<MutationTarget>,
    permission: impl Into<SpacePermission>,
) -> AppResult<(Transaction<'static, Postgres>, Space)> {
    let target = target.into();
    let tx = storage_transaction(pool, target.id(), true).await?;
    authorize_mutation(tx, caller, target, permission.into()).await
}

/// Governance queues exclusively behind content already admitted.
pub async fn governance_mutation(
    pool: &PgPool,
    caller: &str,
    target: impl Into<MutationTarget>,
    permission: impl Into<SpacePermission>,
) -> AppResult<(Transaction<'static, Postgres>, Space)> {
    let target = target.into();
    let space = load(pool, target.id()).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '15s'")
        .execute(&mut *tx)
        .await?;
    // Rare governance holds a connection while queued, so new shared writers cannot starve it.
    lock_organization_id(&mut tx, space.organization).await?;
    authorize_mutation(tx, caller, target, permission.into()).await
}

impl MutationTarget {
    fn id(&self) -> Uuid {
        match *self {
            Self::Space(id) | Self::Organization(id) => id,
        }
    }
}

async fn authorize_mutation(
    mut tx: Transaction<'static, Postgres>,
    caller: &str,
    target: MutationTarget,
    permission: SpacePermission,
) -> AppResult<(Transaction<'static, Postgres>, Space)> {
    let space = match target {
        MutationTarget::Space(id) => {
            authorization::authorize(&mut *tx, caller, id, permission).await?
        }
        MutationTarget::Organization(id) => {
            authorization::authorize_organization(&mut *tx, caller, id, permission).await?
        }
    };
    Ok((tx, space))
}

/// Shared organization guard for file writes; exclusive governance still fences retirement.
pub(crate) async fn storage_transaction(
    pool: &PgPool,
    space_id: Uuid,
    shared: bool,
) -> AppResult<Transaction<'static, Postgres>> {
    let space = load(pool, space_id).await?;
    let mut tx = tokio::time::timeout(Duration::from_secs(5), async {
        let key = i64::from_be_bytes(space.organization.as_bytes()[..8].try_into().unwrap());
        loop {
            let mut tx = pool.begin().await?;
            let acquired: bool = sqlx::query_scalar(if shared {
                "select pg_try_advisory_xact_lock_shared($1)"
            } else {
                "select pg_try_advisory_xact_lock($1)"
            })
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
            if acquired {
                return Ok::<_, sqlx::Error>(tx);
            }
            // Finish rollback before sleeping so contenders return their connection.
            tx.rollback().await?;
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .map_err(|_| AppError::Unavailable("database temporarily busy".into()))??;
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '15s'")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

pub(crate) fn folder_name(name: &str) -> AppResult<String> {
    domain::canonical_name(name, 255)
        .filter(|name| !name.contains(['/', '\\']))
        .ok_or_else(|| {
            AppError::Unprocessable(
                "folder name must contain 1..255 characters without slashes or control characters"
                    .into(),
            )
        })
}

/// Work joined to a person's write in the write's own transaction (arc42 §3.7): an
/// accepted agent action records its attempt there, once the write is made and before
/// commit, so the card and the person's own request run the same entry point under the
/// same lock. The person's own request joins nothing: `()`.
#[expect(
    async_fn_in_trait,
    reason = "only this crate implements it, for entry points whose callers see the concrete futures"
)]
pub trait Join<T> {
    /// What the work reports once the write is committed.
    type Joined: Joined;
    /// Runs once the transaction holds its lock and authorization, before the write; an
    /// error writes nothing.
    async fn begin(&mut self, tx: &mut PgConnection) -> AppResult<()>;
    /// Runs after the write; an error rolls the write back.
    async fn written(self, tx: &mut PgConnection, written: &T) -> AppResult<Self::Joined>;
}

/// Joined work once its write is committed, and only then: it logs its own audit, and
/// names the agent whose proposal the write carried out, which the write's audit names.
pub trait Joined {
    fn committed(self) -> Option<Uuid>;
}

impl<T> Join<T> for () {
    type Joined = ();
    async fn begin(&mut self, _: &mut PgConnection) -> AppResult<()> {
        Ok(())
    }
    async fn written(self, _: &mut PgConnection, _: &T) -> AppResult<()> {
        Ok(())
    }
}

impl Joined for () {
    fn committed(self) -> Option<Uuid> {
        None
    }
}

/// Creates folder `name` under `parent_id` of `space_id`, or at its top level, for
/// `caller`, who needs Write on the space, with `join`.
pub async fn create_folder(
    pool: &PgPool,
    caller: &str,
    space_id: Uuid,
    parent_id: Option<Uuid>,
    name: String,
    mut join: impl Join<Folder>,
) -> AppResult<Folder> {
    let (mut tx, _) = authorized_mutation(pool, caller, space_id, Permission::Write).await?;
    join.begin(&mut tx).await?;
    let folder = create_folder_in_transaction(&mut tx, space_id, parent_id, name).await?;
    let joined = join.written(&mut tx, &folder).await?;
    tx.commit().await?;
    joined.committed();
    Ok(folder)
}

/// A folder `levels` deep can still hold a subfolder: at most 15 levels are allowed.
pub(crate) fn require_subfolder_room(levels: usize) -> AppResult<()> {
    if levels >= 15 {
        return Err(AppError::Unprocessable(
            "at most 15 folder levels are allowed".into(),
        ));
    }
    Ok(())
}

/// Shared owner primitive; the caller holds the authorized space mutation transaction.
pub(crate) async fn create_folder_in_transaction(
    conn: &mut sqlx::PgConnection,
    space_id: Uuid,
    parent_id: Option<Uuid>,
    name: String,
) -> AppResult<Folder> {
    let name = folder_name(&name)?;
    let parent = match parent_id {
        Some(id) => Some(db::folder(&mut *conn, id).await?),
        None => None,
    };
    if parent.as_ref().is_some_and(|p| p.space_id != space_id) {
        return Err(AppError::BadRequest(
            "the parent folder belongs to another space".into(),
        ));
    }
    if let Some(id) = parent_id {
        crate::knowledge_bases::documents::require_manual_folder(&mut *conn, id).await?;
    }
    if let Some(parent) = &parent {
        require_subfolder_room(parent.path.split('/').filter(|s| !s.is_empty()).count())?;
    }
    if db::folder_named(&mut *conn, space_id, parent_id, &name)
        .await?
        .is_some()
    {
        return Err(crate::documents::conflict(
            "name_conflict",
            "A folder with this name already exists here",
        ));
    }
    let id = Uuid::new_v4();
    let folder = Folder {
        id,
        space_id,
        parent_id,
        name: name.to_owned(),
        path: domain::folder_path(parent.as_ref(), id),
        created_at: chrono::Utc::now(),
    };
    let folder = db::insert_folder(&mut *conn, &folder).await?;
    Ok(folder)
}

/// Renames a live folder for `caller`, who needs Write on its space, with `join`; a folder
/// that already has the name is left as it is.
pub async fn rename_folder(
    pool: &PgPool,
    caller: &str,
    id: Uuid,
    name: &str,
    mut join: impl Join<()>,
) -> AppResult<()> {
    let space_id = db::folder(pool, id).await?.space_id;
    let (mut tx, _) = governance_mutation(pool, caller, space_id, Permission::Write).await?;
    join.begin(&mut tx).await?;
    rename_folder_in(&mut tx, space_id, id, name).await?;
    let joined = join.written(&mut tx, &()).await?;
    tx.commit().await?;
    joined.committed();
    Ok(())
}

/// Renames live folder `id` of `space_id`, in the caller's authorized transaction under
/// the exclusive organization lock; false when it already had the name. Refuses a folder a
/// knowledge base manages and a name another folder of the same parent has.
pub(crate) async fn rename_folder_in(
    conn: &mut PgConnection,
    space_id: Uuid,
    id: Uuid,
    name: &str,
) -> AppResult<bool> {
    let name = folder_name(name)?;
    let folder = db::folder(&mut *conn, id).await?;
    if folder.space_id != space_id {
        return Err(AppError::NotFound);
    }
    crate::knowledge_bases::documents::require_manual_folder(&mut *conn, id).await?;
    if folder.name == name {
        return Ok(false);
    }
    if db::folder_named(&mut *conn, space_id, folder.parent_id, &name)
        .await?
        .is_some()
    {
        return Err(crate::documents::conflict(
            "name_conflict",
            "A folder with this name already exists here",
        ));
    }
    db::rename_folder(&mut *conn, id, &name).await?;
    Ok(true)
}
