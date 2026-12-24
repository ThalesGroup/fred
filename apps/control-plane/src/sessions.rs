// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Private product metadata. Provenance is immutable; runtime storage is not read
//! or synchronized here, and deleting an instance never deletes this index.
//! A deleted session is retired at once and absent from every read below.

mod attachments;
mod children;
pub(crate) mod fork;
mod inactive;
mod search;
pub(crate) mod title;
pub(crate) mod usage;

pub(crate) use usage::{ModelUsage, UsageProvenance, UsageReport, persist_usage};

use axum::{
    Json,
    extract::{NestedPath, State},
    http::{StatusCode, header},
    response::IntoResponse,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agent_instances::{self, AgentInstance},
    api::AppState,
    authorization,
    domain::{Permission, Space},
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::{self, AdmittedUser},
    spaces,
};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateSessionRequest {
    /// Frontend-generated identifier, retained verbatim.
    pub session_id: Uuid,
    pub agent_instance_id: Uuid,
    pub agent_configuration_revision: i64,
    #[schema(max_length = 500)]
    pub title: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateSessionRequest {
    /// Omitted/null keeps the current title; an empty string explicitly clears it.
    #[schema(max_length = 500)]
    pub title: Option<String>,
    /// Last observed activity. Monotonic, capped at server time; omission keeps activity.
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct SessionRecord {
    session_id: Uuid,
    space_id: Uuid,
    agent_instance_id: Uuid,
    agent_configuration_revision: i64,
    current_agent_configuration_revision: Option<i64>,
    template_id: Uuid,
    runtime_id: String,
    agent_display_name: String,
    title: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    agent_deleted: bool,
    agent_disabled: bool,
    parent_session_id: Option<Uuid>,
    agent_space_id: Uuid,
    fork_source_session_id: Option<Uuid>,
    fork_source_exchange_id: Option<String>,
    fork_state: Option<fork::ForkState>,
    fork_error: Option<String>,
    fork_warnings: Vec<String>,
}

#[derive(Serialize, ToSchema)]
pub struct SessionDetails {
    pub session_id: Uuid,
    pub space_id: Uuid,
    pub agent_instance_id: Uuid,
    pub agent_configuration_revision: i64,
    pub template_id: Uuid,
    pub runtime_id: String,
    /// Current name, or the registration snapshot after instance removal.
    pub agent_display_name: String,
    #[schema(required = true)]
    pub title: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub agent_deleted: bool,
    pub agent_disabled: bool,
    pub agent_configuration_changed: bool,
    /// Public history destination, independent of instance/template execution state.
    /// Null if this runtime has no enabled, platform-approved public route.
    #[schema(required = true)]
    pub messages_url: Option<String>,
    /// Caller conversation of a delegated call; null for a conversation the person started.
    #[schema(required = true)]
    pub parent_session_id: Option<Uuid>,
    /// Space owning the agent: this conversation's space or an ancestor's (a project's
    /// team). The agent always runs in the conversation's space.
    pub agent_space_id: Uuid,
    /// Preparation is visible, but only a ready fork permits conversation use.
    #[schema(required = true)]
    pub fork: Option<fork::ForkDetails>,
}

const SELECT: &str = "select s.session_id, s.user_id, s.space_id, s.agent_instance_id,
    s.agent_configuration_revision, a.configuration_revision as current_agent_configuration_revision,
    s.template_id, s.runtime_id, coalesce(a.display_name, s.agent_display_name) as agent_display_name,
    s.title, s.created_at, s.updated_at, a.agent_instance_id is null as agent_deleted,
    coalesce(not a.enabled, false) as agent_disabled, s.parent_session_id, s.agent_space_id, s.fork_source_session_id,
    s.fork_source_exchange_id, s.fork_state, s.fork_error, s.fork_warnings
    from session_metadata s left join agent_instance a
    on a.agent_instance_id = s.agent_instance_id and a.space_id = s.agent_space_id
    where s.space_id = $1 and s.user_id = $2 and ($3::uuid is null or s.session_id = $3)
      and s.deletion_id is null and ($4 or s.parent_session_id is null)
      and ($4 or a.platform_role is null)
    order by s.updated_at desc, s.session_id";

fn validate_title(title: Option<&str>) -> AppResult<()> {
    if title.is_some_and(|title| title.chars().count() > 500) {
        return Err(AppError::Unprocessable(
            "Session title must contain at most 500 characters.".into(),
        ));
    }
    Ok(())
}

pub(crate) async fn owned<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
    user_id: &str,
    session_id: Uuid,
) -> AppResult<SessionRecord> {
    // A delegated child conversation stays readable and admissible by its owner.
    sqlx::query_as(SELECT)
        .bind(space_id)
        .bind(user_id)
        .bind(session_id)
        .bind(true)
        .fetch_optional(ex)
        .await?
        .ok_or(AppError::NotFound)
}

/// The caller's live conversation in a space they can read; write access is not required.
pub(crate) async fn require_owner(
    pool: &PgPool,
    actor: &str,
    space_id: Uuid,
    session_id: Uuid,
) -> AppResult<Space> {
    let space = authorization::authorize(pool, actor, space_id, Permission::Read).await?;
    fork::require_ready(&owned(pool, space_id, actor, session_id).await?)?;
    Ok(space)
}

/// The same rule under the organization lock, holding the session row: an attachment
/// mutation serializes with the conversation's deletion, which locks that row too.
pub(crate) async fn lock_owner(
    pool: &PgPool,
    actor: &str,
    space_id: Uuid,
    session_id: Uuid,
) -> AppResult<Transaction<'static, Postgres>> {
    let (mut tx, _) = spaces::authorized_mutation(pool, actor, space_id, Permission::Read).await?;
    sqlx::query_scalar::<_, Uuid>(
        "select session_id from session_metadata where session_id = $1 and space_id = $2
         and user_id = $3 and deletion_id is null for update",
    )
    .bind(session_id)
    .bind(space_id)
    .bind(actor)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    fork::require_ready(&owned(&mut *tx, space_id, actor, session_id).await?)?;
    Ok(tx)
}

/// Called inside the existing resolver request, before runtime can pin or load
/// its local checkpoint association. No per-LLM-call or cross-store lookup.
/// The conversation belongs to `space`, where the agent runs; its agent is `instance`,
/// owned by that space or by an ancestor the caller already checked (`callable_instance`).
pub(crate) async fn require_association(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    session_id: &str,
    space_id: Uuid,
    instance: &AgentInstance,
) -> AppResult<()> {
    let session_id = Uuid::parse_str(session_id)
        .map_err(|_| AppError::Unprocessable("Invalid session identifier.".into()))?;
    let record = owned(&mut *conn, space_id, subject, session_id).await?;
    fork::require_ready(&record)?;
    if record.agent_space_id != instance.space_id {
        return Err(association_conflict());
    }
    if record.agent_instance_id != instance.agent_instance_id
        || record.template_id != instance.template_id
        || record.runtime_id != instance.source_runtime_id
    {
        return Err(association_conflict());
    }
    agent_instances::require_revision(
        record.agent_configuration_revision,
        instance.configuration_revision,
    )?;
    Ok(())
}

fn association_conflict() -> AppError {
    AppError::problem(
        StatusCode::CONFLICT,
        "session_association_mismatch",
        "The session is already associated with another agent instance or runtime.",
    )
}

fn details(state: &AppState, record: SessionRecord, base: &str) -> SessionDetails {
    let base = if record.runtime_id == fred_rust_agent::DEFINITION.provider {
        Some(base)
    } else {
        crate::agent_instances::preparation::public_base(&state.agent_catalog, &record.runtime_id)
    };
    let messages_url =
        base.map(|base| format!("{base}/agents/sessions/{}/messages", record.session_id));
    let fork = fork::details(&record);
    SessionDetails {
        fork,
        session_id: record.session_id,
        space_id: record.space_id,
        agent_instance_id: record.agent_instance_id,
        agent_configuration_revision: record.agent_configuration_revision,
        agent_configuration_changed: record
            .current_agent_configuration_revision
            .is_some_and(|revision| revision != record.agent_configuration_revision),
        template_id: record.template_id,
        runtime_id: record.runtime_id,
        agent_display_name: record.agent_display_name,
        title: record.title,
        created_at: record.created_at,
        updated_at: record.updated_at,
        agent_deleted: record.agent_deleted,
        agent_disabled: record.agent_disabled,
        messages_url,
        parent_session_id: record.parent_session_id,
        agent_space_id: record.agent_space_id,
    }
}

pub fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(create_session))
        .routes(utoipa_axum::routes!(list_sessions))
        .routes(utoipa_axum::routes!(inactive::inactive_sessions))
        .routes(utoipa_axum::routes!(search::search_sessions))
        .routes(utoipa_axum::routes!(get_session))
        .routes(utoipa_axum::routes!(update_session))
        .routes(utoipa_axum::routes!(delete_session))
        .merge(attachments::routes())
        .merge(children::routes())
        .merge(fork::routes())
        .merge(title::routes())
        .merge(usage::routes())
        .merge(crate::prompts::usage::routes())
}

#[utoipa::path(post, path = "/spaces/{space_id}/sessions",
    params(("space_id" = Uuid, Path)), request_body = CreateSessionRequest,
    responses((status = 201, body = SessionDetails), (status = 200, body = SessionDetails),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody))) ]
async fn create_session(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<CreateSessionRequest>,
) -> AppResult<impl IntoResponse> {
    validate_title(body.title.as_deref())?;
    let (mut tx, space) = spaces::authorized_mutation(
        &s.pool,
        &user.uid,
        space_id,
        crate::roles::SpacePermission::SelectWorkspace,
    )
    .await?;
    onboarding::require_accepted(&mut *tx, s.onboarding.gcu_version.as_deref(), &user.uid).await?;
    let existing: bool =
        sqlx::query_scalar("select exists(select 1 from session_metadata where session_id = $1)")
            .bind(body.session_id)
            .fetch_one(&mut *tx)
            .await?;
    let mut status = StatusCode::OK;
    if !existing {
        let retired: bool = sqlx::query_scalar(
            "select exists(select 1 from deletion where target_kind='session' and target_id=$1)",
        )
        .bind(body.session_id)
        .fetch_one(&mut *tx)
        .await?;
        if retired {
            return Err(AppError::NotFound);
        }
        // An agent of this space or of a readable ancestor (a project's team): the
        // conversation stays here and the agent runs here. The share lock keeps the
        // checked source through commit against a concurrent agent deletion.
        let (_, instance) =
            agent_instances::callable_instance(&mut tx, &user.uid, &space, body.agent_instance_id)
                .await?;
        agent_instances::require_revision(
            body.agent_configuration_revision,
            instance.configuration_revision,
        )?;
        agent_instances::require_executable(&s, &space, &instance)?;

        let inserted = sqlx::query("insert into session_metadata
            (session_id, user_id, space_id, agent_instance_id, template_id, runtime_id, agent_display_name, title, agent_configuration_revision, title_pending)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true) on conflict (session_id) do nothing")
            .bind(body.session_id).bind(&user.uid).bind(space_id).bind(instance.agent_instance_id)
            .bind(instance.template_id).bind(&instance.source_runtime_id).bind(&instance.display_name)
            .bind(&body.title).bind(instance.configuration_revision).execute(&mut *tx).await?;
        if inserted.rows_affected() == 1 {
            status = StatusCode::CREATED;
        }
    }
    // A retry returns the original row, including its title/activity. It cannot
    // seize another owner's ID, move a session or revive a deleted one.
    let record = owned(&mut *tx, space_id, &user.uid, body.session_id).await?;
    if record.fork_state.is_some() {
        return Err(association_conflict());
    }
    if record.agent_instance_id != body.agent_instance_id {
        return Err(association_conflict());
    }
    agent_instances::require_revision(
        body.agent_configuration_revision,
        record.agent_configuration_revision,
    )?;
    if let Some(current) = record.current_agent_configuration_revision {
        agent_instances::require_revision(record.agent_configuration_revision, current)?;
    }
    tx.commit().await?;
    Ok((
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(details(
            &s,
            record,
            nesting.as_ref().map_or("", |path| path.as_str()),
        )),
    ))
}

#[utoipa::path(get, path = "/spaces/{space_id}/sessions", params(("space_id" = Uuid, Path)),
    responses((status = 200, body = [SessionDetails]),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn list_sessions(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<impl IntoResponse> {
    authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    // The sidebar lists top-level conversations; delegated children open from their tool row.
    let records: Vec<SessionRecord> = sqlx::query_as(SELECT)
        .bind(space_id)
        .bind(&user.uid)
        .bind(None::<Uuid>)
        .bind(false)
        .fetch_all(&s.pool)
        .await?;
    let records: Vec<_> = records
        .into_iter()
        .map(|record| {
            details(
                &s,
                record,
                nesting.as_ref().map_or("", |path| path.as_str()),
            )
        })
        .collect();
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(records)))
}

#[utoipa::path(get, path = "/spaces/{space_id}/sessions/{session_id}",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path)),
    responses((status = 200, body = SessionDetails),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn get_session(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath((space_id, session_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<impl IntoResponse> {
    authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    let record = owned(&s.pool, space_id, &user.uid, session_id).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(details(
            &s,
            record,
            nesting.as_ref().map_or("", |path| path.as_str()),
        )),
    ))
}

#[utoipa::path(patch, path = "/spaces/{space_id}/sessions/{session_id}",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path)), request_body = UpdateSessionRequest,
    responses((status = 200, body = SessionDetails), (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn update_session(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath((space_id, session_id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<UpdateSessionRequest>,
) -> AppResult<impl IntoResponse> {
    validate_title(body.title.as_deref())?;
    let (mut tx, _) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Read).await?;
    onboarding::require_accepted(&mut *tx, s.onboarding.gcu_version.as_deref(), &user.uid).await?;

    sqlx::query(
        "update session_metadata set title = coalesce($4, title),
        title_pending = title_pending and $4::text is null,
        title_attempt = case when $4::text is null then title_attempt else null end,
        updated_at = greatest(updated_at, least(coalesce($5, updated_at), clock_timestamp()))
        where space_id = $1 and user_id = $2 and session_id = $3 and deletion_id is null",
    )
    .bind(space_id)
    .bind(&user.uid)
    .bind(session_id)
    .bind(&body.title)
    .bind(body.updated_at)
    .execute(&mut *tx)
    .await?;
    let record = owned(&mut *tx, space_id, &user.uid, session_id).await?;
    tx.commit().await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(details(
            &s,
            record,
            nesting.as_ref().map_or("", |path| path.as_str()),
        )),
    ))
}

#[utoipa::path(delete, path = "/spaces/{space_id}/sessions/{session_id}",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path), crate::lifecycle::DeleteQuery),
    responses((status = 202, body = crate::lifecycle::Receipt), (status = 200, body = crate::lifecycle::Receipt),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn delete_session(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, session_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<crate::lifecycle::DeleteQuery>,
) -> AppResult<impl IntoResponse> {
    let receipt = s
        .lifecycle
        .accept_session(&s.pool, &user.uid, space_id, session_id, query.immediate)
        .await?;
    Ok(crate::lifecycle::deletion_response(&s.lifecycle.config, receipt, query.immediate).await)
}
