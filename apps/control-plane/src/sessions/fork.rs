// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A fork remains a private conversation. Only a complete worker acknowledgement
//! makes it usable; Temporal delivery never owns its readiness or provenance.

pub(crate) mod dispatch;
mod files;
pub(crate) use files::processing_writer;

use super::{SessionDetails, SessionRecord, association_conflict, owned};
use crate::{
    agent_instances, agents,
    api::AppState,
    authorization::{self, RuntimeCaller},
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::{self, AdmittedUser},
    spaces,
};
use axum::{
    Json,
    extract::{NestedPath, State},
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum ForkState {
    Pending,
    Ready,
    Failed,
}

#[derive(Serialize, ToSchema)]
pub struct ForkDetails {
    pub source_session_id: Uuid,
    pub source_exchange_id: String,
    pub state: ForkState,
    #[schema(required = true)]
    pub error: Option<String>,
    pub warnings: Vec<String>,
}

pub(super) fn details(row: &SessionRecord) -> Option<ForkDetails> {
    Some(ForkDetails {
        source_session_id: row.fork_source_session_id?,
        source_exchange_id: row.fork_source_exchange_id.clone()?,
        state: row.fork_state?,
        error: row.fork_error.clone(),
        warnings: row.fork_warnings.clone(),
    })
}

pub(super) fn require_ready(row: &SessionRecord) -> AppResult<()> {
    if row
        .fork_state
        .is_some_and(|state| state != ForkState::Ready)
    {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "session_fork_not_ready",
            "Conversation preparation has not completed.",
        ));
    }
    Ok(())
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ForkSessionRequest {
    pub session_id: Uuid,
    #[schema(min_length = 1, max_length = 256)]
    pub source_exchange_id: String,
}

fn matches_request(row: &SessionRecord, source: Uuid, body: &ForkSessionRequest) -> AppResult<()> {
    if row.fork_source_session_id != Some(source)
        || row.fork_source_exchange_id.as_deref() != Some(&body.source_exchange_id)
    {
        return Err(association_conflict());
    }
    Ok(())
}

async fn existing(
    pool: &PgPool,
    space: Uuid,
    actor: &str,
    id: Uuid,
) -> AppResult<Option<SessionRecord>> {
    let exists: bool =
        sqlx::query_scalar("select exists(select 1 from session_metadata where session_id=$1)")
            .bind(id)
            .fetch_one(pool)
            .await?;
    if exists {
        Ok(Some(owned(pool, space, actor, id).await?))
    } else {
        let retired: bool = sqlx::query_scalar(
            "select exists(select 1 from deletion where target_kind='session' and target_id=$1)",
        )
        .bind(id)
        .fetch_one(pool)
        .await?;
        if retired {
            return Err(AppError::NotFound);
        }
        Ok(None)
    }
}

#[utoipa::path(operation_id="create_session_fork",post, path="/spaces/{space_id}/sessions/{session_id}/forks",
    params(("space_id"=Uuid,Path),("session_id"=Uuid,Path,description="Source conversation")),
    request_body=ForkSessionRequest,
    responses((status=202,body=SessionDetails),(status=200,body=SessionDetails),
        (status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),
        (status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),
        (status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn create(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath((space_id, source)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<ForkSessionRequest>,
) -> AppResult<impl IntoResponse> {
    if source == body.session_id
        || !(1..=256).contains(&body.source_exchange_id.chars().count())
        || body.source_exchange_id.trim() != body.source_exchange_id
        || body.source_exchange_id.chars().any(char::is_control)
    {
        return Err(AppError::Unprocessable("Invalid fork source.".into()));
    }
    let space = authorization::authorize(
        &s.pool,
        &user.uid,
        space_id,
        crate::roles::SpacePermission::SelectWorkspace,
    )
    .await?;
    let previous = existing(&s.pool, space_id, &user.uid, body.session_id).await?;
    let initial = if let Some(row) = previous {
        matches_request(&row, source, &body)?;
        if row.fork_state != Some(ForkState::Failed) {
            return Ok(reply(&s, row, &nesting));
        }
        row
    } else {
        let row = owned(&s.pool, space_id, &user.uid, source).await?;
        require_ready(&row)?;
        row
    };
    // Discovery is bounded and happens before any SQL lock. Admission rechecks the
    // immutable association and current instance under the organization lock below.
    let (template, _) = agents::enrollable_template(
        &s.pool,
        &s.agent_catalog,
        space.organization,
        initial.template_id,
    )
    .await?;
    if !template.supports_conversation_fork
        || !s
            .agent_catalog
            .capability_preparation
            .workers
            .contains_key(&initial.runtime_id)
    {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "conversation_fork_unsupported",
            "This agent runtime does not support complete conversation preparation.",
        ));
    }
    let storage: bool =
        sqlx::query_scalar("select exists(select 1 from document_storage where singleton)")
            .fetch_one(&s.pool)
            .await?;
    if !storage {
        return Err(AppError::Unavailable(
            "Conversation preparation storage is unavailable.".into(),
        ));
    }
    let (mut tx, space) = spaces::authorized_mutation(
        &s.pool,
        &user.uid,
        space_id,
        crate::roles::SpacePermission::SelectWorkspace,
    )
    .await?;
    onboarding::require_accepted(&mut *tx, s.onboarding.gcu_version.as_deref(), &user.uid).await?;
    let exists: bool =
        sqlx::query_scalar("select exists(select 1 from session_metadata where session_id=$1)")
            .bind(body.session_id)
            .fetch_one(&mut *tx)
            .await?;
    if !exists {
        let retired: bool = sqlx::query_scalar(
            "select exists(select 1 from deletion where target_kind='session' and target_id=$1)",
        )
        .bind(body.session_id)
        .fetch_one(&mut *tx)
        .await?;
        if retired {
            return Err(AppError::NotFound);
        }
    }
    let current = if exists {
        lock(&mut tx, body.session_id).await?;
        let row = owned(&mut *tx, space_id, &user.uid, body.session_id).await?;
        matches_request(&row, source, &body)?;
        if row.fork_state != Some(ForkState::Failed) {
            tx.commit().await?;
            return Ok(reply(&s, row, &nesting));
        }
        row
    } else {
        lock(&mut tx, source).await?;
        let row = owned(&mut *tx, space_id, &user.uid, source).await?;
        require_ready(&row)?;
        row
    };
    let (_, instance) =
        agent_instances::callable_instance(&mut tx, &user.uid, &space, current.agent_instance_id)
            .await?;
    agent_instances::require_executable(&s, &space, &instance)?;
    if instance.template_id != template.template_id
        || instance.source_runtime_id != template.source_runtime_id
    {
        return Err(association_conflict());
    }
    let attempt = Uuid::new_v4();
    if exists {
        // Retry keeps the pinned association; changed configuration needs a new fork.
        agent_instances::require_revision(
            current.agent_configuration_revision,
            instance.configuration_revision,
        )?;
        files::retry_processing(&s, &mut tx, body.session_id, &user.uid).await?;
        sqlx::query("update session_metadata set fork_state='pending',fork_attempt_id=$2,fork_error=null,fork_warnings='{}' where session_id=$1")
            .bind(body.session_id).bind(attempt).execute(&mut *tx).await?;
    } else {
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,title,agent_configuration_revision,fork_source_session_id,fork_source_exchange_id,fork_state,fork_attempt_id)
            values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12) on conflict(session_id) do nothing")
            .bind(body.session_id).bind(&user.uid).bind(space_id).bind(instance.agent_instance_id)
            .bind(instance.template_id).bind(&instance.source_runtime_id).bind(&instance.display_name)
            .bind(current.title).bind(instance.configuration_revision).bind(source).bind(&body.source_exchange_id)
            .bind(attempt).execute(&mut *tx).await?;
        let row = owned(&mut *tx, space_id, &user.uid, body.session_id).await?;
        matches_request(&row, source, &body)?;
    }
    sqlx::query("insert into session_fork_delivery(session_id) values($1) on conflict(session_id) do update set deadline_at=clock_timestamp()+interval '2 hours',due_at=clock_timestamp(),dispatch_owner=null,dispatch_until=null,delivered_at=null,run_id=null")
        .bind(body.session_id).execute(&mut *tx).await?;
    let row = owned(&mut *tx, space_id, &user.uid, body.session_id).await?;
    tx.commit().await?;
    Ok(reply(&s, row, &nesting))
}

fn reply(
    s: &AppState,
    row: SessionRecord,
    nesting: &Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
) -> (
    StatusCode,
    [(axum::http::HeaderName, &'static str); 1],
    Json<SessionDetails>,
) {
    let status = if row.fork_state == Some(ForkState::Pending) {
        StatusCode::ACCEPTED
    } else {
        StatusCode::OK
    };
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(super::details(
            s,
            row,
            nesting.as_ref().map_or("", |p| p.as_str()),
        )),
    )
}

async fn lock(tx: &mut Transaction<'_, Postgres>, session: Uuid) -> AppResult<()> {
    sqlx::query_scalar::<_, Uuid>("select session_id from session_metadata where session_id=$1 and deletion_id is null for update")
        .bind(session).fetch_optional(&mut **tx).await?.ok_or(AppError::NotFound)?;
    Ok(())
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct ForkDelegation {
    pub session_id: Uuid,
    pub parent_exchange_id: String,
    pub agent_instance_id: Uuid,
    pub template_id: Uuid,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct ForkWork {
    pub session_id: Uuid,
    pub attempt_id: Uuid,
    pub source_session_id: Uuid,
    pub source_exchange_id: String,
    pub subject_id: String,
    pub space_id: Uuid,
    pub agent_instance_id: Uuid,
    pub template_id: Uuid,
    pub runtime_id: String,
    pub agent_configuration_revision: i64,
    pub state: ForkState,
    pub installation_id: Uuid,
    #[sqlx(skip)]
    pub delegations: Vec<ForkDelegation>,
    /// Derived only for the worker response; copying files needs identity alone.
    #[sqlx(skip)]
    #[serde(flatten)]
    pub(crate) files: files::Readiness,
}

async fn work(pool: &PgPool, id: Uuid) -> AppResult<ForkWork> {
    sqlx::query_as("select m.session_id,m.fork_attempt_id attempt_id,m.fork_source_session_id source_session_id,
        m.fork_source_exchange_id source_exchange_id,m.user_id subject_id,m.space_id,m.agent_instance_id,
        m.template_id,m.runtime_id,m.agent_configuration_revision,m.fork_state state,d.namespace installation_id
        from session_metadata m join space s on s.id=m.space_id join space o on o.id=s.organization_id
        cross join document_storage d where m.session_id=$1 and m.fork_state is not null
        and m.deletion_id is null and s.deletion_id is null and o.deletion_id is null and d.singleton")
        .bind(id).fetch_optional(pool).await?.ok_or(AppError::NotFound)
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ForkConfirmation {
    pub attempt_id: Uuid,
    /// Null attests the COMPLETE preparation, not just a runtime checkpoint copy.
    pub error: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    attempt_id: Uuid,
    #[serde(default)]
    include_delegations: bool,
}

#[utoipa::path(operation_id="session_fork_context",get,path="/session-forks/{session_id}/work",params(("session_id"=Uuid,Path),("attempt_id"=Uuid,Query),("include_delegations"=Option<bool>,Query)),
    responses((status=200,body=ForkWork),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn context(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(attempt): ApiQuery<Attempt>,
) -> AppResult<Json<ForkWork>> {
    let mut row = work(&s.pool, id).await?;
    crate::capability_preparation::worker(&s, &caller, &row.runtime_id)?;
    if row.attempt_id != attempt.attempt_id {
        return Err(stale());
    }
    if attempt.include_delegations {
        row.delegations = sqlx::query_as("select session_id,parent_exchange_id,agent_instance_id,template_id from session_metadata where parent_session_id=$1 and user_id=$2 and space_id=$3 and runtime_id=$4 and deletion_id is null order by session_id limit 1001")
            .bind(row.source_session_id).bind(&row.subject_id).bind(row.space_id).bind(&row.runtime_id)
            .fetch_all(&s.pool).await?;
        if row.delegations.len() > 1000 {
            return Err(AppError::Unprocessable(
                "Too many delegated conversations to copy.".into(),
            ));
        }
    }
    row.files = files::readiness(&s.pool, id).await?;
    Ok(Json(row))
}

fn stale() -> AppError {
    AppError::Conflict("Fork attempt is no longer applicable.".into())
}

#[utoipa::path(operation_id="confirm_session_fork",post,path="/session-forks/{session_id}/confirm",params(("session_id"=Uuid,Path)),request_body=ForkConfirmation,
    responses((status=204),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn complete(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<ForkConfirmation>,
) -> AppResult<StatusCode> {
    let row = work(&s.pool, id).await?;
    crate::capability_preparation::worker(&s, &caller, &row.runtime_id)?;
    confirm(&s.pool, id, input).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn confirm(pool: &PgPool, id: Uuid, input: ForkConfirmation) -> AppResult<()> {
    if input
        .error
        .as_ref()
        .is_some_and(|s| s.is_empty() || s.len() > 256)
        || input.warnings.len() > 20
        || input.warnings.iter().any(|s| s.is_empty() || s.len() > 256)
    {
        return Err(AppError::Unprocessable("Invalid fork result.".into()));
    }
    let organization: Uuid = sqlx::query_scalar("select s.organization_id from session_metadata m join space s on s.id=m.space_id where m.session_id=$1")
        .bind(id).fetch_optional(pool).await?.ok_or(AppError::NotFound)?;
    let mut tx = pool.begin().await?;
    spaces::lock_organization_id(&mut tx, organization).await?;
    lock(&mut tx, id).await?;
    let active: bool = sqlx::query_scalar("select exists(select 1 from session_metadata m join space s on s.id=m.space_id join space o on o.id=s.organization_id where m.session_id=$1 and s.deletion_id is null and o.deletion_id is null)")
        .bind(id).fetch_one(&mut *tx).await?;
    if !active {
        return Err(AppError::NotFound);
    }
    let (attempt, state, error, warnings): (Uuid,ForkState,Option<String>,Vec<String>) = sqlx::query_as("select fork_attempt_id,fork_state,fork_error,fork_warnings from session_metadata where session_id=$1")
        .bind(id).fetch_one(&mut *tx).await?;
    if attempt != input.attempt_id {
        return Err(stale());
    }
    if state != ForkState::Pending {
        if error == input.error && warnings == input.warnings {
            return Ok(());
        }
        return Err(stale());
    }
    if input.error.is_none() {
        let timely: bool = sqlx::query_scalar("select exists(select 1 from session_fork_delivery where session_id=$1 and deadline_at>clock_timestamp())")
            .bind(id).fetch_one(&mut *tx).await?;
        if !timely {
            return Err(stale());
        }
        if !files::readiness(&mut *tx, id).await?.files_ready {
            return Err(AppError::problem(
                StatusCode::CONFLICT,
                "session_fork_files_not_ready",
                "Conversation files have not completed preparation.",
            ));
        }
    }
    sqlx::query("update session_metadata set fork_state=$2,fork_error=$3,fork_warnings=$4 where session_id=$1")
        .bind(id).bind(if input.error.is_some() { "failed" } else { "ready" })
        .bind(input.error).bind(input.warnings).execute(&mut *tx).await?;
    sqlx::query("delete from session_fork_delivery where session_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(create))
        .routes(utoipa_axum::routes!(context))
        .routes(utoipa_axum::routes!(files::copy))
        .routes(utoipa_axum::routes!(complete))
}
