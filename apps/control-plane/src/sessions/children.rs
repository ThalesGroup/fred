// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Conversations a runtime opens for a delegated call (#3799): one child per call,
//! owned by the caller conversation's person, never listed in the sidebar.

use axum::{
    Json,
    extract::{NestedPath, State},
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{association_conflict, details, owned, validate_title};
use crate::{
    agent_instances,
    api::AppState,
    authorization::{Delegation, RuntimeCaller},
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding, spaces,
};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateChildSessionRequest {
    /// Runtime-chosen identifier, derived from the parent exchange and tool call so a
    /// retried call returns the same conversation.
    pub session_id: Uuid,
    /// Caller exchange that made the call.
    #[schema(min_length = 1, max_length = 256)]
    pub parent_exchange_id: String,
    /// Callee agent instance of this space or of one of its ancestors (a project's
    /// team); the child conversation stays in this space and records the callee's.
    pub agent_instance_id: Uuid,
    /// Set at creation: a child conversation never claims a generated title.
    #[schema(min_length = 1, max_length = 500)]
    pub title: String,
}

/// Delegated calls one parent exchange may open; mirrors the runtime's
/// `MAX_CALLS_PER_TURN` (libs/fred-runtime/fred_runtime/app/agent_delegation.py).
const MAX_CALLS_PER_EXCHANGE: i64 = 3;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new().routes(utoipa_axum::routes!(create_child_session))
}

fn plain_identifier(value: &str) -> bool {
    (1..=256).contains(&value.chars().count())
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

/// A trusted runtime opens the callee conversation of one delegated call for the
/// person of the caller run. The parent must be that person's live, top-level
/// conversation in this space with the asserted caller agent. The callee belongs to
/// this space or an ancestor the person reads, never a child or sibling space, and
/// passes the same checks as a conversation the person opens in its own space.
/// Identical retries return 200; a retired child is never recreated (404). One parent
/// exchange opens at most three children.
#[utoipa::path(post, path = "/spaces/{space_id}/sessions/{session_id}/children",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path, description = "Caller conversation"),
        ("person" = String, Query), ("run" = String, Query),
        ("agent" = String, Query, description = "Caller agent instance UUID")),
    request_body = CreateChildSessionRequest,
    responses((status = 201, body = super::SessionDetails), (status = 200, body = super::SessionDetails),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, description = "`delegation_depth_exceeded`, `call_limit_reached` (the parent exchange already opened three children) or an identifier bound to another call", body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody))) ]
async fn create_child_session(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
    ApiPath((space_id, parent_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(delegation): ApiQuery<Delegation>,
    ApiJson(body): ApiJson<CreateChildSessionRequest>,
) -> AppResult<impl IntoResponse> {
    if delegation.person.is_none() || !s.auth.accepts_runtime_delegation(&caller) {
        return Err(AppError::Forbidden);
    }
    let person = delegation.subject(&s, &caller)?.to_owned();
    if body.title.trim().is_empty() {
        return Err(AppError::Unprocessable(
            "A child conversation needs a title.".into(),
        ));
    }
    validate_title(Some(&body.title))?;
    if !plain_identifier(&body.parent_exchange_id) {
        return Err(AppError::Unprocessable("Invalid parent exchange.".into()));
    }
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &person, space_id, Permission::Read).await?;
    agent_instances::require_instance_space(space.kind)?;
    onboarding::require_accepted(&mut *tx, s.onboarding.gcu_version.as_deref(), &person).await?;
    // Same lock as conversation deletion: a parent being deleted gains no child.
    let parent: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "select agent_instance_id, parent_session_id from session_metadata
         where session_id = $1 and space_id = $2 and user_id = $3 and deletion_id is null
         for share",
    )
    .bind(parent_id)
    .bind(space_id)
    .bind(&person)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((caller_agent, grandparent)) = parent else {
        return Err(AppError::NotFound);
    };
    super::fork::require_ready(&owned(&mut *tx, space_id, &person, parent_id).await?)?;
    if grandparent.is_some() {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "delegation_depth_exceeded",
            "A delegated conversation cannot delegate again.",
        ));
    }
    if delegation
        .agent
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        != Some(caller_agent)
    {
        return Err(AppError::problem(
            StatusCode::FORBIDDEN,
            "delegation_target_mismatch",
            "The delegation does not name the caller conversation's agent.",
        ));
    }
    if body.agent_instance_id == caller_agent {
        return Err(AppError::Unprocessable(
            "An agent cannot delegate to itself.".into(),
        ));
    }

    // Serialize the calls of one parent exchange: the limit and identical retries
    // are decided on a stable view of its children.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!(
            "session_children:{parent_id}:{}",
            body.parent_exchange_id
        ))
        .execute(&mut *tx)
        .await?;
    let status = match same_call(&mut tx, &body, &person, space_id, parent_id).await? {
        Some(true) => StatusCode::OK,
        Some(false) => return Err(association_conflict()),
        None => {
            // A retired child is not recreated under its identifier.
            let retired: bool = sqlx::query_scalar(
                "select exists(select 1 from deletion where target_kind='session' and target_id=$1)",
            )
            .bind(body.session_id)
            .fetch_one(&mut *tx)
            .await?;
            if retired {
                return Err(AppError::NotFound);
            }
            let calls: i64 = sqlx::query_scalar(
                "select count(*) from session_metadata
                 where parent_session_id = $1 and parent_exchange_id = $2",
            )
            .bind(parent_id)
            .bind(&body.parent_exchange_id)
            .fetch_one(&mut *tx)
            .await?;
            if calls >= MAX_CALLS_PER_EXCHANGE {
                return Err(AppError::problem(
                    StatusCode::CONFLICT,
                    "call_limit_reached",
                    "This message already made the maximum number of delegated calls.",
                ));
            }
            // The callee belongs to this space or an ancestor (#3799) and runs here.
            let (agent_space, instance) = agent_instances::callable_instance(
                &mut tx,
                &person,
                &space,
                body.agent_instance_id,
            )
            .await?;
            agent_instances::require_executable(&s, &agent_space, &instance)?;
            let inserted = sqlx::query(
                "insert into session_metadata
                 (session_id, user_id, space_id, agent_instance_id, template_id, runtime_id,
                  agent_display_name, title, agent_configuration_revision,
                  parent_session_id, parent_exchange_id, agent_space_id)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                 on conflict (session_id) do nothing",
            )
            .bind(body.session_id)
            .bind(&person)
            .bind(space_id)
            .bind(instance.agent_instance_id)
            .bind(instance.template_id)
            .bind(&instance.source_runtime_id)
            .bind(&instance.display_name)
            .bind(body.title.trim())
            .bind(instance.configuration_revision)
            .bind(parent_id)
            .bind(&body.parent_exchange_id)
            .bind(agent_space.id)
            .execute(&mut *tx)
            .await?;
            if inserted.rows_affected() == 1 {
                StatusCode::CREATED
            } else if same_call(&mut tx, &body, &person, space_id, parent_id).await? == Some(true) {
                StatusCode::OK
            } else {
                return Err(association_conflict());
            }
        }
    };
    let record = owned(&mut *tx, space_id, &person, body.session_id).await?;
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

/// Whether `session_id` already records this call: `None` if absent, `Some(false)`
/// if it belongs to another person, space, callee or parent exchange.
async fn same_call(
    tx: &mut sqlx::PgConnection,
    body: &CreateChildSessionRequest,
    person: &str,
    space_id: Uuid,
    parent_id: Uuid,
) -> AppResult<Option<bool>> {
    Ok(sqlx::query_scalar(
        "select user_id = $2 and space_id = $3 and agent_instance_id = $4
            and parent_session_id is not distinct from $5
            and parent_exchange_id is not distinct from $6
         from session_metadata where session_id = $1",
    )
    .bind(body.session_id)
    .bind(person)
    .bind(space_id)
    .bind(body.agent_instance_id)
    .bind(parent_id)
    .bind(&body.parent_exchange_id)
    .fetch_optional(tx)
    .await?)
}
