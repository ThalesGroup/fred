// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use crate::{
    api::AppState,
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::AdmittedUser,
};
use axum::{Json, extract::State, http::StatusCode};
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(deny_unknown_fields)]
struct Scope {
    /// Omit for platform notices only.
    organization_id: Option<Uuid>,
    after: Option<Uuid>,
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(active_notices, create_notice))
        .routes(routes!(manage_notices))
        .routes(routes!(update_notice, delete_notice))
        .routes(routes!(acknowledge_notice))
}

#[utoipa::path(get,path="/notices",params(Scope),responses((status=200,body=NoticePage),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn active_notices(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiQuery(q): ApiQuery<Scope>,
) -> AppResult<impl axum::response::IntoResponse> {
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(list(&s.pool, &user.uid, q.organization_id, q.after, true).await?),
    ))
}

#[utoipa::path(get,path="/notices/manage",params(Scope),responses((status=200,body=NoticePage),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn manage_notices(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiQuery(q): ApiQuery<Scope>,
) -> AppResult<impl axum::response::IntoResponse> {
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(list(&s.pool, &user.uid, q.organization_id, q.after, false).await?),
    ))
}

#[utoipa::path(post,path="/notices",params(Scope),request_body=NoticeWrite,responses((status=201,body=Notice),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn create_notice(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiQuery(q): ApiQuery<Scope>,
    ApiJson(body): ApiJson<NoticeWrite>,
) -> AppResult<(StatusCode, Json<Notice>)> {
    Ok((
        StatusCode::CREATED,
        Json(create(&s.pool, &user.uid, q.organization_id, body).await?),
    ))
}

#[utoipa::path(put,path="/notices/{id}",params(("id"=Uuid,Path)),request_body=NoticeWrite,responses((status=200,body=Notice),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn update_notice(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<NoticeWrite>,
) -> AppResult<Json<Notice>> {
    Ok(Json(update(&s.pool, &user.uid, id, body).await?))
}

#[utoipa::path(delete,path="/notices/{id}",params(("id"=Uuid,Path)),responses((status=204),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn delete_notice(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<StatusCode> {
    delete(&s.pool, &user.uid, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(put,path="/notices/{id}/acknowledgement",params(("id"=Uuid,Path)),responses((status=204),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn acknowledge_notice(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<StatusCode> {
    acknowledge(&s.pool, &user.uid, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
