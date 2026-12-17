// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{Processing, models::*, store};
use crate::{
    api::AppState,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery, idempotency_key},
    onboarding::AdmittedUser,
};
use axum::{
    Json,
    extract::{FromRequestParts, State},
    http::{HeaderMap, header, request::Parts},
    response::Response,
};
use std::sync::Arc;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub(crate) fn service(s: &AppState) -> AppResult<&Arc<Processing>> {
    s.processing.as_ref().ok_or_else(super::unavailable)
}
pub struct Worker;
impl FromRequestParts<AppState> for Worker {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, s: &AppState) -> AppResult<Self> {
        let processing = service(s)?;
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "));
        let user = processing.auth.authenticate(token).await.map_err(|_| {
            AppError::problem(
                axum::http::StatusCode::UNAUTHORIZED,
                "worker_unauthorized",
                "Invalid processing worker identity",
            )
        })?;
        if !user.service_account
            || user.client_id.as_deref() != Some(&processing.config.worker.client_id)
            || user
                .token_issuer
                .as_deref()
                .map(|s| s.trim_end_matches('/'))
                != Some(processing.config.worker.issuer.trim_end_matches('/'))
            || !user
                .token_audiences
                .contains(&processing.config.worker.audience)
        {
            return Err(AppError::Forbidden);
        }
        Ok(Self)
    }
}
/// Process a stored document for the first time, or retry its failed attempt.
/// A document has at most one active or succeeded attempt; replaying `Idempotency-Key` returns it.
#[utoipa::path(post,path="/documents/{id}/processing",params(("id"=Uuid,Path,description="Stored document"),("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe")),request_body=Start,responses((status=200,body=Summary),(status=409,description="`processing_exists` (active or succeeded attempt), `retry_required` (set `retry_of`), `invalid_retry`, `retry_superseded` or `idempotency_conflict`",body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,description="`processing_unavailable`",body=crate::error::ErrorBody),(status=429,description="`processing_capacity`: too many pending attempts; honour `Retry-After`",body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn start(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<Start>,
) -> AppResult<Json<Summary>> {
    Ok(Json(
        service(&s)?
            .start(
                person.uid(),
                idempotency_key(&headers).map_err(|_| invalid())?,
                id,
                input,
            )
            .await?,
    ))
}
#[derive(Default, serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct History {
    /// Cursor: `id` of the last attempt read.
    #[param(nullable)]
    pub before: Option<Uuid>,
}
/// The document's processing attempts, newest first, 50 per page.
#[utoipa::path(get,path="/documents/{id}/processing",params(("id"=Uuid,Path),History),responses((status=200,body=Vec<Summary>),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn history(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<History>,
) -> AppResult<Json<Vec<Summary>>> {
    Ok(Json(service(&s)?.history(&user.uid, id, q.before).await?))
}
#[utoipa::path(get,path="/document-processing/{id}/work",params(("id"=Uuid,Path)),responses((status=200,body=Work),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn work(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<Work>> {
    let p = service(&s)?;
    Ok(Json(store::row(&p.pool, id).await?.work(p.installation)))
}
#[utoipa::path(post,path="/document-processing/{id}/claim",params(("id"=Uuid,Path)),request_body=Claim,responses((status=200,body=Descriptor),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=429,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn claim(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<Claim>,
) -> AppResult<Json<Descriptor>> {
    if id != input.work.processing_id {
        return Err(invalid());
    }
    Ok(Json(service(&s)?.claim(input).await?))
}
#[utoipa::path(post,path="/document-processing/{id}/commit",params(("id"=Uuid,Path)),request_body=Commit,responses((status=200,body=Summary),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn commit(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<Commit>,
) -> AppResult<Json<Summary>> {
    if id != input.work.processing_id {
        return Err(invalid());
    }
    Ok(Json(service(&s)?.commit(input).await?))
}
#[utoipa::path(post,path="/document-processing/{id}/abandon",params(("id"=Uuid,Path)),request_body=Failure,responses((status=200,body=Summary),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn abandon(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<Failure>,
) -> AppResult<Json<Summary>> {
    if id != input.work.processing_id {
        return Err(invalid());
    }
    Ok(Json(service(&s)?.abandon(input).await?))
}
#[derive(serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct OriginalQuery {
    pub generation: Uuid,
}
#[utoipa::path(get,path="/document-processing/{id}/original",params(("id"=Uuid,Path),OriginalQuery),responses((status=200,body=String,content_type="application/octet-stream"),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn original(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<OriginalQuery>,
) -> AppResult<Response> {
    let p = service(&s)?;
    let r = store::row(&p.pool, id).await?;
    if r.summary.status.terminal()
        || store::latest(&p.pool, id).await?.is_none_or(|g| {
            g.id != q.generation || g.expires_at <= chrono::Utc::now() || g.committed_at.is_some()
        })
    {
        return Err(super::conflict("stale_generation"));
    }
    p.authorize_actor(&r).await?;
    p.originals
        .stream_file(
            r.summary.document_id,
            &r.object_key,
            &r.name,
            r.size,
            &r.original_sha256,
        )
        .await
}
#[utoipa::path(get,path="/documents/{id}/preview",params(("id"=Uuid,Path),super::preview::PreviewQuery),responses((status=200,content((super::preview::MetadataPreview = "application/json"),(String = "text/plain"))),(status=206,body=String,content_type="text/plain"),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=416,body=crate::error::ErrorBody)))]
async fn preview(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<super::preview::PreviewQuery>,
    headers: HeaderMap,
) -> AppResult<Response> {
    super::preview::preview(&s, &user.uid, id, query, headers).await
}
#[utoipa::path(post,path="/document-processing/{id}/vectors",params(("id"=Uuid,Path)),request_body=super::cleanup::VectorPlan,responses((status=200),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn vectors(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<super::cleanup::VectorPlan>,
) -> AppResult<()> {
    if id != input.work.processing_id {
        return Err(invalid());
    }
    service(&s)?.plan_vectors(input).await
}
#[utoipa::path(post,path="/document-processing/{id}/writes",params(("id"=Uuid,Path)),request_body=super::cleanup::WriteReceipt,responses((status=200),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn writes(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<super::cleanup::WriteReceipt>,
) -> AppResult<()> {
    if id != input.work.processing_id {
        return Err(invalid());
    }
    service(&s)?.record_write(input).await
}
#[utoipa::path(get,path="/document-processing/cleanup",responses((status=200,body=Vec<super::cleanup::Cleanup>),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn cleanup(
    State(s): State<AppState>,
    Worker: Worker,
) -> AppResult<Json<Vec<super::cleanup::Cleanup>>> {
    Ok(Json(service(&s)?.cleanup_candidates().await?))
}
#[utoipa::path(post,path="/document-processing/cleanup",request_body=super::cleanup::Cleaned,responses((status=200),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn cleaned(
    State(s): State<AppState>,
    Worker: Worker,
    ApiJson(input): ApiJson<super::cleanup::Cleaned>,
) -> AppResult<()> {
    service(&s)?.cleaned(input).await
}
#[utoipa::path(put,path="/documents/{id}/retrievable",params(("id"=Uuid,Path)),request_body=super::retrievable::SetRetrievable,responses((status=200,body=crate::domain::Document),(status=400,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn set_retrievable(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<super::retrievable::SetRetrievable>,
) -> AppResult<Json<crate::domain::Document>> {
    Ok(Json(
        service(&s)?
            .set_retrievable(person.uid(), id, input)
            .await?,
    ))
}
#[derive(serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct RetrievalQuery {
    operation_id: Uuid,
}
#[utoipa::path(get,path="/document-processing/retrievable/{id}",params(("id"=Uuid,Path),RetrievalQuery),responses((status=200,body=super::retrievable::RetrievalWork),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn retrieval_work(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<RetrievalQuery>,
) -> AppResult<Json<super::retrievable::RetrievalWork>> {
    Ok(Json(service(&s)?.retrieval_work(id, q.operation_id).await?))
}
#[utoipa::path(post,path="/document-processing/retrievable/{id}",params(("id"=Uuid,Path)),request_body=super::retrievable::RetrievalConfirmation,responses((status=200),(status=400,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn confirm_retrievable(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<super::retrievable::RetrievalConfirmation>,
) -> AppResult<()> {
    service(&s)?.confirm_retrievable(id, input).await
}
#[utoipa::path(post,path="/document-processing/retrievable/{id}/abandon",params(("id"=Uuid,Path)),request_body=super::retrievable::RetrievalAbandon,responses((status=200),(status=400,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn abandon_retrieval(
    State(s): State<AppState>,
    Worker: Worker,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<super::retrievable::RetrievalAbandon>,
) -> AppResult<()> {
    service(&s)?.abandon_retrieval(id, input).await
}
pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .merge(super::reindex::routes())
        .routes(routes!(set_retrievable))
        .routes(routes!(retrieval_work, confirm_retrievable))
        .routes(routes!(abandon_retrieval))
        .routes(routes!(vectors))
        .routes(routes!(writes))
        .routes(routes!(cleanup, cleaned))
        .routes(routes!(start, history))
        .routes(routes!(work))
        .routes(routes!(claim))
        .routes(routes!(commit))
        .routes(routes!(abandon))
        .routes(routes!(original))
        .routes(routes!(preview))
}
