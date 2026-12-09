// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{
    access::{self, Query},
    workspace_store, *,
};
use crate::{
    api::AppState,
    authorization::RuntimeCaller,
    domain::Permission,
    error::AppResult,
    extract::{ApiJson, ApiPath, ApiQuery},
};
use axum::{Json, extract::State};
use utoipa_axum::{router::OpenApiRouter, routes};

pub(super) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(bp_workspace_definitions))
        .routes(routes!(bp_validate_workspace))
        .routes(routes!(bp_preview_workspace))
        .routes(routes!(bp_workspace))
        .routes(routes!(bp_apply_workspace))
        .routes(routes!(bp_update_workspace))
        .routes(routes!(bp_reset_workspace))
        .routes(routes!(bp_record_workspace_decision))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/workspace/definitions",operation_id="bp_workspace_definitions",
    params(("space_id"=Uuid,Path)),
    responses((status=200,body=Vec<PublishedWorkspace>),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_workspace_definitions(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<Vec<PublishedWorkspace>>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = workspace_store::definitions(&mut a).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/workspace/validate",operation_id="bp_validate_workspace",
    params(("space_id"=Uuid,Path)),
    request_body=WorkspaceDefinitionInput,
    responses((status=200,body=ValidationResult),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_validate_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<WorkspaceDefinitionInput>,
) -> AppResult<Json<ValidationResult>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = workspace_store::preview(&mut a, &input.definition)
        .await?
        .validation;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/workspace/preview",operation_id="bp_preview_workspace",
    params(("space_id"=Uuid,Path)),
    request_body=WorkspaceDefinitionInput,
    responses((status=200,body=WorkspacePreview),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_preview_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<WorkspaceDefinitionInput>,
) -> AppResult<Json<WorkspacePreview>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = workspace_store::preview(&mut a, &input.definition).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/workspace",operation_id="bp_workspace",
    params(("space_id"=Uuid,Path)),
    responses((status=200,body=Option<WorkspaceDetail>),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<Option<WorkspaceDetail>>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = workspace_store::detail(&mut a, false).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/workspace",operation_id="bp_apply_workspace",
    params(("space_id"=Uuid,Path)),
    request_body=ApplyWorkspace,
    responses((status=200,body=WorkspaceDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_apply_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<ApplyWorkspace>,
) -> AppResult<Json<WorkspaceDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, true).await?;
    let result = workspace_store::apply(&mut a, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(put,path="/spaces/{space_id}/business-process/workspace",operation_id="bp_update_workspace",
    params(("space_id"=Uuid,Path)),
    request_body=UpdateWorkspace,
    responses((status=200,body=WorkspaceDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_update_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<UpdateWorkspace>,
) -> AppResult<Json<WorkspaceDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, false).await?;
    let result = workspace_store::update(&mut a, input, false).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/workspace/decisions",operation_id="bp_record_workspace_decision",
    params(("space_id"=Uuid,Path)),
    request_body=RecordWorkspaceDecision,
    responses((status=200,body=WorkspaceDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_record_workspace_decision(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<RecordWorkspaceDecision>,
) -> AppResult<Json<WorkspaceDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, true).await?;
    let result = workspace_store::decide(&mut a, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(delete,path="/spaces/{space_id}/business-process/workspace",operation_id="bp_reset_workspace",
    params(("space_id"=Uuid,Path)), request_body=ResetWorkspace,
    responses((status=204),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_reset_workspace(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<ResetWorkspace>,
) -> AppResult<axum::http::StatusCode> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, true).await?;
    workspace_store::reset(&mut a, input).await?;
    a.tx.commit().await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}
