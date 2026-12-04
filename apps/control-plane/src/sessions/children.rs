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
    authorization::{self, Delegation, RuntimeCaller},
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
    /// Callee agent instance of the same space.
    pub agent_instance_id: Uuid,
    /// Set at creation: a child conversation never claims a generated title.
    #[schema(min_length = 1, max_length = 500)]
    pub title: String,
}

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
/// conversation in this space with the asserted caller agent; the callee passes the
/// same checks as a conversation the person opens. Identical retries return 200.
#[utoipa::path(post, path = "/spaces/{space_id}/sessions/{session_id}/children",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path, description = "Caller conversation"),
        ("person" = String, Query), ("run" = String, Query),
        ("agent" = String, Query, description = "Caller agent instance UUID")),
    request_body = CreateChildSessionRequest,
    responses((status = 201, body = super::SessionDetails), (status = 200, body = super::SessionDetails),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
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

    // A retry of the same call matches its own row; any other row is a conflict.
    let existing: Option<bool> = sqlx::query_scalar(
        "select user_id = $2 and space_id = $3 and agent_instance_id = $4
            and parent_session_id is not distinct from $5
            and parent_exchange_id is not distinct from $6
         from session_metadata where session_id = $1",
    )
    .bind(body.session_id)
    .bind(&person)
    .bind(space_id)
    .bind(body.agent_instance_id)
    .bind(parent_id)
    .bind(&body.parent_exchange_id)
    .fetch_optional(&mut *tx)
    .await?;
    let status = match existing {
        Some(true) => StatusCode::OK,
        Some(false) => return Err(association_conflict()),
        None => {
            // Agent deletion is a concurrent content mutation: keep the checked source until commit.
            let instance = sqlx::query_scalar::<_, Uuid>(
                "select agent_instance_id from agent_instance
                 where space_id = $1 and agent_instance_id = $2 for share",
            )
            .bind(space_id)
            .bind(body.agent_instance_id)
            .fetch_optional(&mut *tx)
            .await?;
            if instance.is_none() {
                return Err(AppError::NotFound);
            }
            let instance =
                agent_instances::get_for_space(&mut *tx, space_id, body.agent_instance_id)
                    .await?
                    .ok_or(AppError::NotFound)?;
            if !authorization::can_use_agent(&mut *tx, instance.template_id, &space).await? {
                return Err(AppError::NotFound);
            }
            agent_instances::require_executable(&s, &space, &instance)?;
            sqlx::query(
                "insert into session_metadata
                 (session_id, user_id, space_id, agent_instance_id, template_id, runtime_id,
                  agent_display_name, title, agent_configuration_revision,
                  parent_session_id, parent_exchange_id)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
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
            .execute(&mut *tx)
            .await?;
            StatusCode::CREATED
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
