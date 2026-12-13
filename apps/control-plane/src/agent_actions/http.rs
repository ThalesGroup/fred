// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The person's card: read a proposal, accept or refuse it, with their own token only.

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, header},
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

use super::{AgentActionView, execute};
use crate::{
    api::AppState, authorization::HumanActor, error::AppResult, extract::ApiPath,
    onboarding::AdmittedUser,
};

/// A proposal of an agent in one of the caller's conversations.
#[utoipa::path(get, path = "/agent-actions/{id}", params(("id" = Uuid, Path)),
    responses((status = 200, body = AgentActionView),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, description = "A workload token: only the person decides", body = crate::error::ErrorBody),
        (status = 404, description = "Unknown, or another person's", body = crate::error::ErrorBody)))]
async fn agent_action(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<AgentActionView>> {
    Ok(Json(execute::view(&s, HumanActor::new(&user)?, id).await?))
}

/// Carries out the proposal with the caller's current rights. A refusal of the
/// operation itself (rights lost, quota, a name...) is the answered `failed` status with
/// its `failure`, which accepting again retries until the proposal expires. Replaying a
/// done acceptance answers it again.
#[utoipa::path(post, path = "/agent-actions/{id}/acceptance", params(("id" = Uuid, Path)),
    responses((status = 200, body = AgentActionView),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, description = "A workload token: only the person decides", body = crate::error::ErrorBody),
        (status = 404, description = "Unknown, or another person's", body = crate::error::ErrorBody),
        (status = 409, description = "`agent_action_expired`, `agent_action_closed` (refused or abandoned), `agent_action_in_progress`, or `conversation_deleted`", body = crate::error::ErrorBody),
        (status = 429, description = "`transfer_capacity`: retry later", body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)))]
async fn accept_agent_action(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
) -> AppResult<Json<AgentActionView>> {
    let person = HumanActor::new(&user)?;
    let bearer = headers.get(header::AUTHORIZATION);
    Ok(Json(
        Box::pin(execute::accept(&s, person, id, bearer)).await?,
    ))
}

/// Closes the proposal without carrying it out; refusing a closed one changes nothing.
#[utoipa::path(post, path = "/agent-actions/{id}/refusal", params(("id" = Uuid, Path)),
    responses((status = 200, body = AgentActionView),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, description = "A workload token: only the person decides", body = crate::error::ErrorBody),
        (status = 404, description = "Unknown, or another person's", body = crate::error::ErrorBody),
        (status = 409, description = "`agent_action_done` or `agent_action_in_progress`", body = crate::error::ErrorBody)))]
async fn refuse_agent_action(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<AgentActionView>> {
    Ok(Json(
        execute::refuse(&s, HumanActor::new(&user)?, id).await?,
    ))
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(agent_action))
        .routes(routes!(accept_agent_action))
        .routes(routes!(refuse_agent_action))
        .route_layer(axum::middleware::from_fn(crate::documents::http::no_store))
}
