// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Space roster reads and person removal; mutations remain owned by `spaces`.
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

use crate::{
    api::{AppState, organization_directory},
    authorization,
    domain::{Role, SpaceKind},
    error::{AppError, AppResult, ErrorBody},
    extract::{ApiPath, ApiQuery},
    onboarding::AdmittedUser,
    roles::SpacePermission,
    spaces::RemovalBlocked,
    users::{Directory, UserSummary},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    after: Option<String>,
    search: Option<String>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(deny_unknown_fields)]
#[into_params(parameter_in = Query)]
struct RecentQuery {
    /// How many members, 1 to 20; 5 by default.
    limit: Option<i64>,
}

/// Which members a roster read selects.
#[derive(Clone, Copy)]
enum Selection<'a> {
    /// In subject order, after the cursor.
    After(Option<&'a str>),
    /// The latest to join, most recent first.
    Recent(i64),
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct SpaceMember {
    pub user: UserSummary,
    /// Roles on the managed space, also for candidates from its parent.
    pub roles: Vec<Role>,
    /// Why the caller cannot remove this person now, absent when they can; advisory,
    /// removal enforces it. Not computed for candidates.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removal_blocked: Option<RemovalBlocked>,
    /// When the person joined the managed space; absent for a candidate who has not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub joined_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct SpaceMembers {
    pub items: Vec<SpaceMember>,
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(space_members))
        .routes(routes!(space_member_candidates))
        .routes(routes!(recent_space_members))
        .routes(routes!(remove_space_member))
}

/// Ends a person's membership with all their roles on the space. Leaving a team or
/// project is self-service; otherwise the caller needs authority over each removed
/// role. 409 while the person holds roles in dependent spaces or is the last owner/admin.
#[utoipa::path(delete, path="/spaces/{id}/members/{user}", params(("id"=Uuid, Path), ("user"=String, Path)),
 responses((status=204), (status=401, body=ErrorBody), (status=403, body=ErrorBody), (status=404, body=ErrorBody), (status=409, body=ErrorBody), (status=503, body=ErrorBody)))]
async fn remove_space_member(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((id, target)): ApiPath<(Uuid, String)>,
) -> AppResult<StatusCode> {
    crate::spaces::remove_member(&s.pool, &user.uid, id, &target).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Search the scoped roster, not the global directory's first results. Pages may
/// be sparse; the cursor always permits continuing beyond this bounded scan.
async fn search(
    pool: &PgPool,
    directory: &Directory<'_>,
    caller: &str,
    id: Uuid,
    page: &Page,
    candidates: bool,
) -> AppResult<SpaceMembers> {
    let query = page
        .search
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    if query.chars().count() > 180 {
        return Err(AppError::Unprocessable("search is too long".into()));
    }
    let space = authorize_roster(&mut *pool.acquire().await?, caller, id, candidates).await?;
    if candidates && space.kind == SpaceKind::Organization {
        let users = directory.search(&query).await?;
        authorize_roster(&mut *pool.acquire().await?, caller, id, candidates).await?;
        let subjects: Vec<_> = users.iter().map(|u| u.id.clone()).collect();
        let roles: Vec<(String, String, DateTime<Utc>)> = sqlx::query_as(
            "select subject,role,granted_at from space_role_grant where space_id=$1 and subject=any($2)",
        )
        .bind(id)
        .bind(&subjects)
        .fetch_all(pool)
        .await?;
        return Ok(SpaceMembers {
            items: users
                .into_iter()
                .map(|user| {
                    let own_roles = roles
                        .iter()
                        .filter(|(subject, _, _)| subject == &user.id)
                        .filter_map(|(_, r, _)| Role::parse(r))
                        .collect();
                    SpaceMember {
                        joined_at: joined(&roles, &user.id),
                        user,
                        roles: own_roles,
                        removal_blocked: None,
                    }
                })
                .collect(),
            next_cursor: None,
        });
    }
    let mut after = page.after.clone();
    let mut items = Vec::new();
    // A maximum of 200 scoped profiles per request; no SQL held over directory I/O.
    for _ in 0..4 {
        let mut result = list(pool, directory, caller, id, after.as_deref(), candidates).await?;
        result.items.retain(|member| {
            let u = &member.user;
            [
                &u.id,
                u.username.as_deref().unwrap_or_default(),
                u.first_name.as_deref().unwrap_or_default(),
                u.last_name.as_deref().unwrap_or_default(),
                u.email.as_deref().unwrap_or_default(),
                &u.display_name().unwrap_or_default(),
            ]
            .iter()
            .any(|field| field.to_lowercase().contains(&query))
        });
        items.extend(result.items);
        after = result.next_cursor;
        if query.is_empty() || !items.is_empty() || after.is_none() {
            break;
        }
    }
    Ok(SpaceMembers {
        items,
        next_cursor: after,
    })
}

/// The time of the person's `member` grant, which every other role implies.
fn joined(rows: &[(String, String, DateTime<Utc>)], subject: &str) -> Option<DateTime<Utc>> {
    rows.iter()
        .find(|(s, role, _)| s == subject && role == Role::Member.as_str())
        .map(|(_, _, at)| *at)
}

async fn authorize_roster(
    ex: &mut sqlx::PgConnection,
    caller: &str,
    id: Uuid,
    candidates: bool,
) -> AppResult<crate::domain::Space> {
    let facts = authorization::load_facts(&mut *ex, caller, id).await?;
    // Its owners manage an organization's community; its admins name owners and observers.
    if facts.space.kind == SpaceKind::Organization {
        match authorization::decide(&facts, SpacePermission::Manage) {
            Err(AppError::Forbidden) => {
                authorization::decide(&facts, SpacePermission::AdministerOrganization)?
            }
            result => result?,
        }
        return Ok(facts.space.into());
    }
    match authorization::decide(&facts, SpacePermission::Manage) {
        Err(AppError::Forbidden) if !candidates => {
            authorization::decide(&facts, SpacePermission::Read)?
        }
        result => result?,
    }
    Ok(facts.space.into())
}

/// One snapshot for grants and eligibility. Release SQL before consulting the
/// identity directory, then recheck authority before returning its display data.
pub async fn list(
    pool: &PgPool,
    directory: &Directory<'_>,
    caller: &str,
    id: Uuid,
    after: Option<&str>,
    candidates: bool,
) -> AppResult<SpaceMembers> {
    roster(
        pool,
        directory,
        caller,
        id,
        Selection::After(after),
        candidates,
    )
    .await
}

/// The `limit` latest members to join the space, most recent first.
pub async fn recent(
    pool: &PgPool,
    directory: &Directory<'_>,
    caller: &str,
    id: Uuid,
    limit: i64,
) -> AppResult<SpaceMembers> {
    if !(1..=20).contains(&limit) {
        return Err(AppError::Unprocessable("limit must be 1 to 20".into()));
    }
    roster(pool, directory, caller, id, Selection::Recent(limit), false).await
}

async fn roster(
    pool: &PgPool,
    directory: &Directory<'_>,
    caller: &str,
    id: Uuid,
    selection: Selection<'_>,
    candidates: bool,
) -> AppResult<SpaceMembers> {
    let after = match selection {
        Selection::After(after) => after,
        Selection::Recent(_) => None,
    };
    if after.is_some_and(|value| !crate::domain::valid_subject(value)) {
        return Err(AppError::Unprocessable("invalid membership cursor".into()));
    }
    let mut tx = pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorize_roster(&mut tx, caller, id, candidates).await?;
    if !matches!(
        space.kind,
        SpaceKind::Organization | SpaceKind::Team | SpaceKind::Project
    ) {
        return Err(AppError::Unprocessable("team or project required".into()));
    }
    let mut subjects: Vec<String> = if let Selection::Recent(limit) = selection {
        // Every role implies `member`: its grant time is when the person joined.
        sqlx::query_scalar("select subject from space_role_grant where space_id=$1 and role=$2 order by granted_at desc, subject limit $3")
            .bind(id).bind(Role::Member.as_str()).bind(limit).fetch_all(&mut *tx).await?
    } else if candidates {
        sqlx::query_scalar("select distinct subject from space_role_grant where space_id=$1 and role=any($2) and ($3::text is null or subject>$3) order by subject limit 51")
            .bind(space.parent_id)
            .bind(authorization::roles_granting(SpacePermission::Read))
            .bind(after).fetch_all(&mut *tx).await?
    } else {
        sqlx::query_scalar("select distinct subject from space_role_grant where space_id=$1 and ($2::text is null or subject>$2) order by subject limit 51")
            .bind(id).bind(after).fetch_all(&mut *tx).await?
    };
    let more = matches!(selection, Selection::After(_)) && subjects.len() > 50;
    subjects.truncate(50);
    let next_cursor = more.then(|| subjects.last().cloned()).flatten();
    let rows: Vec<(String, String, DateTime<Utc>)> = sqlx::query_as(
        "select subject, role, granted_at from space_role_grant where space_id=$1 and subject=any($2) order by subject, role"
    ).bind(id).bind(&subjects).fetch_all(&mut *tx).await?;
    let roles_of = |subject: &str| -> Vec<Role> {
        rows.iter()
            .filter(|(s, _, _)| s == subject)
            .filter_map(|(_, role, _)| Role::parse(role))
            .collect()
    };
    let blockers = if candidates {
        Vec::new()
    } else {
        let members: Vec<(String, Vec<Role>)> =
            subjects.iter().map(|s| (s.clone(), roles_of(s))).collect();
        let blocked = crate::spaces::removal_blockers(&mut tx, caller, &space, &members).await?;
        subjects.iter().cloned().zip(blocked).collect()
    };
    tx.commit().await?;
    let users = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        directory.summaries(&subjects),
    )
    .await
    .map_err(|_| AppError::Unavailable("identity directory timeout".into()))??;
    authorize_roster(&mut *pool.acquire().await?, caller, id, candidates).await?;
    let mut items: Vec<SpaceMember> = users
        .into_iter()
        .map(|user| SpaceMember {
            roles: roles_of(&user.id),
            joined_at: joined(&rows, &user.id),
            removal_blocked: blockers
                .iter()
                .find(|(subject, _)| *subject == user.id)
                .and_then(|(_, blocked)| *blocked),
            user,
        })
        .collect();
    if let Selection::Recent(_) = selection {
        items.sort_by(|a, b| {
            b.joined_at
                .cmp(&a.joined_at)
                .then(a.user.id.cmp(&b.user.id))
        });
    }
    Ok(SpaceMembers { items, next_cursor })
}

#[utoipa::path(
    get, path = "/spaces/{id}/members",
    params(("id" = Uuid, Path), ("after" = Option<String>, Query), ("search" = Option<String>, Query)),
    responses((status = 200, body = SpaceMembers), (status = 401, body = ErrorBody),
        (status = 403, body = ErrorBody), (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody), (status = 422, body = ErrorBody), (status = 503, body = ErrorBody))
)]
async fn space_members(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(page): ApiQuery<Page>,
) -> AppResult<Json<SpaceMembers>> {
    Ok(Json(
        search(
            &s.pool,
            &organization_directory(&s)?,
            &user.uid,
            id,
            &page,
            false,
        )
        .await?,
    ))
}

/// The latest members to join the space, most recent first, for every reader
/// of its roster; the full roster stays paged by name.
#[utoipa::path(
    get, path = "/spaces/{id}/recent-members",
    params(("id" = Uuid, Path), RecentQuery),
    responses((status = 200, body = SpaceMembers), (status = 401, body = ErrorBody),
        (status = 403, body = ErrorBody), (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody), (status = 422, body = ErrorBody), (status = 503, body = ErrorBody))
)]
async fn recent_space_members(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<RecentQuery>,
) -> AppResult<Json<SpaceMembers>> {
    Ok(Json(
        recent(
            &s.pool,
            &organization_directory(&s)?,
            &user.uid,
            id,
            query.limit.unwrap_or(5),
        )
        .await?,
    ))
}

#[utoipa::path(
    get, path = "/spaces/{id}/member-candidates",
    params(("id" = Uuid, Path), ("after" = Option<String>, Query), ("search" = Option<String>, Query)),
    responses((status = 200, body = SpaceMembers), (status = 401, body = ErrorBody),
        (status = 403, body = ErrorBody), (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody), (status = 422, body = ErrorBody), (status = 503, body = ErrorBody))
)]
async fn space_member_candidates(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(page): ApiQuery<Page>,
) -> AppResult<Json<SpaceMembers>> {
    Ok(Json(
        search(
            &s.pool,
            &organization_directory(&s)?,
            &user.uid,
            id,
            &page,
            true,
        )
        .await?,
    ))
}
