// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{
    access::{self, Query},
    store, *,
};
use crate::{
    api::AppState,
    authorization::RuntimeCaller,
    domain::Permission,
    error::AppResult,
    extract::{ApiJson, ApiPath, ApiQuery},
};
use axum::{
    Json,
    extract::{DefaultBodyLimit, State},
};
use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(bp_methods))
        .routes(routes!(bp_examples))
        .routes(routes!(bp_validate))
        .routes(routes!(bp_preview))
        .routes(routes!(bp_cases))
        .routes(routes!(bp_create_case))
        .routes(routes!(bp_case))
        .routes(routes!(bp_update_review))
        .routes(routes!(bp_start_review))
        .routes(routes!(bp_submit_review))
        .routes(routes!(bp_decide_review))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .route_layer(axum::middleware::from_fn(crate::documents::http::no_store))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/methods",operation_id="bp_methods",
    params(("space_id"=Uuid,Path)),
    responses((status=200,body=[MethodSource]),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_methods(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<Vec<MethodSource>>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = store::methods(&mut a).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/examples",operation_id="bp_examples",
    params(("space_id"=Uuid,Path)),
    responses((status=200,body=[MethodDefinition]),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_examples(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<Vec<MethodDefinition>>> {
    let a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = example_methods();
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/validate",operation_id="bp_validate",
    params(("space_id"=Uuid,Path)),
    request_body=ValidateMethod,
    responses((status=200,body=ValidationResult),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_validate(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<ValidateMethod>,
) -> AppResult<Json<ValidationResult>> {
    let a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = validate_method(&input.method);
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/preview",operation_id="bp_preview",
    params(("space_id"=Uuid,Path)),
    request_body=PreviewRequest,
    responses((status=200,body=PreviewResult),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_preview(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<PreviewRequest>,
) -> AppResult<Json<PreviewResult>> {
    let a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = preview(&input);
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/cases",operation_id="bp_cases",
    params(("space_id"=Uuid,Path),("limit"=Option<i64>,Query)),
    responses((status=200,body=[CaseSummary]),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_cases(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<Vec<CaseSummary>>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = store::cases(&mut a, q.limit.unwrap_or(100)).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/cases",operation_id="bp_create_case",
    params(("space_id"=Uuid,Path)),
    request_body=CreateCase,
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_create_case(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<CreateCase>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, false).await?;
    let result = store::create(&mut a, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{space_id}/business-process/cases/{case_id}",operation_id="bp_case",
    params(("space_id"=Uuid,Path),("case_id"=Uuid,Path)),
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_case(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, case_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, false).await?;
    let result = store::detail(&mut a, case_id, false).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(put,path="/spaces/{space_id}/business-process/cases/{case_id}/reviews/{review_id}",operation_id="bp_update_review",
    params(("space_id"=Uuid,Path),("case_id"=Uuid,Path),("review_id"=Uuid,Path)),
    request_body=UpdateReview,
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_update_review(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, case_id, review_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<UpdateReview>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, false).await?;
    let result = store::update(&mut a, case_id, review_id, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/cases/{case_id}/reviews",operation_id="bp_start_review",
    params(("space_id"=Uuid,Path),("case_id"=Uuid,Path)),
    request_body=StartReview,
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_start_review(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, case_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<StartReview>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, false).await?;
    let result = store::start(&mut a, case_id, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/cases/{case_id}/reviews/{review_id}/submit",operation_id="bp_submit_review",
    params(("space_id"=Uuid,Path),("case_id"=Uuid,Path),("review_id"=Uuid,Path)),
    request_body=SubmitReview,
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_submit_review(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, case_id, review_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<SubmitReview>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Write, true).await?;
    let result = store::submit(&mut a, case_id, review_id, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(post,path="/spaces/{space_id}/business-process/cases/{case_id}/reviews/{review_id}/decide",operation_id="bp_decide_review",
    params(("space_id"=Uuid,Path),("case_id"=Uuid,Path),("review_id"=Uuid,Path)),
    request_body=DecideReview,
    responses((status=200,body=CaseDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn bp_decide_review(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, case_id, review_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(input): ApiJson<DecideReview>,
) -> AppResult<Json<CaseDetail>> {
    let mut a = access::open(&s, &caller, &q, space_id, Permission::Read, true).await?;
    let result = store::decide(&mut a, case_id, review_id, input).await?;
    a.tx.commit().await?;
    Ok(Json(result))
}
