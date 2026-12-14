// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Conversation attachments: ordinary documents of the conversation's space, reachable
//! only by the conversation owner and only through these routes.

use crate::{
    api::AppState, documents::http::no_store, error::AppResult, extract::ApiPath,
    onboarding::AdmittedUser, processing::models::Summary,
};
use axum::{Json, extract::State, http::StatusCode, response::Response};
use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// One live attachment of the caller's conversation.
#[derive(Serialize, sqlx::FromRow, ToSchema)]
pub struct Attachment {
    pub document_id: Uuid,
    pub exchange_id: Option<Uuid>,
    pub position: Option<i32>,
    /// NFC-normalized filename, unique within the conversation.
    pub name: String,
    /// MIME type reported by the client; metadata, not verified.
    pub mime: String,
    pub size: i64,
    pub created_at: DateTime<Utc>,
    /// Documentary eligibility at read time, independent of capability enablement or a running turn.
    pub ready: bool,
    /// Latest processing attempt.
    #[sqlx(skip)]
    #[schema(required = true)]
    pub processing: Option<Summary>,
}

pub(super) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list_attachments))
        .routes(routes!(delete_attachment))
        .routes(routes!(download_attachment))
        .route_layer(axum::middleware::from_fn(no_store))
}

/// The live attachments of the caller's conversation, oldest first, with their latest processing.
#[utoipa::path(get, path = "/spaces/{space_id}/sessions/{session_id}/attachments",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path)),
    responses((status = 200, body = [Attachment]),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody)))]
async fn list_attachments(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, session_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<Vec<Attachment>>> {
    super::require_owner(&s.pool, &user.uid, space_id, session_id).await?;
    let mut attachments: Vec<Attachment> = sqlx::query_as(
        "select d.id as document_id,d.exchange_id,array_position(m.file_ids,d.id) as position,d.name, d.mime, d.size, d.created_at,
         (g.id is not null and d.retrievable and not d.retrievable_pending) as ready
         from document_current d left join composer_submission m on m.id=d.exchange_id left join generation g on g.id = d.published_generation
         where d.session_id = $1 and d.space_id = $2 and d.purpose = 'source' and d.deletion_id is null
         order by m.accepted_at,position,d.id",
    )
    .bind(session_id)
    .bind(space_id)
    .fetch_all(&s.pool)
    .await?;
    let ids: Vec<Uuid> = attachments.iter().map(|a| a.document_id).collect();
    let mut summaries = crate::processing::store::summaries(&s.pool, &ids).await?;
    for attachment in &mut attachments {
        attachment.processing = summaries.remove(&attachment.document_id);
    }
    Ok(Json(attachments))
}

/// Delete one attachment of the caller's conversation, as `DELETE /documents/{id}` does.
#[utoipa::path(delete, path = "/spaces/{space_id}/sessions/{session_id}/attachments/{document_id}",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path), ("document_id" = Uuid, Path)),
    responses((status = 202, body = crate::lifecycle::Receipt), (status = 200, body = crate::lifecycle::Receipt),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, description = "`processing_active` while the attachment is processing", body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody)))]
async fn delete_attachment(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, session_id, document_id)): ApiPath<(Uuid, Uuid, Uuid)>,
) -> AppResult<(StatusCode, Json<crate::lifecycle::Receipt>)> {
    let receipt = s
        .lifecycle
        .accept_document(
            &s.pool,
            &user.uid,
            document_id,
            Some((space_id, session_id)),
            false,
        )
        .await?;
    Ok((
        if receipt.status == crate::lifecycle::Status::Completed {
            StatusCode::OK
        } else {
            StatusCode::ACCEPTED
        },
        Json(receipt),
    ))
}

/// Download an original through its owning conversation, including after preparation failure.
#[utoipa::path(get, path = "/spaces/{space_id}/sessions/{session_id}/attachments/{document_id}/content",
    params(("space_id" = Uuid, Path), ("session_id" = Uuid, Path), ("document_id" = Uuid, Path)),
    responses((status = 200, body = String, content_type = "application/octet-stream"),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)))]
async fn download_attachment(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, session_id, document_id)): ApiPath<(Uuid, Uuid, Uuid)>,
) -> AppResult<Response> {
    super::require_owner(&s.pool, &user.uid, space_id, session_id).await?;
    let belongs: bool = sqlx::query_scalar(
        "select exists(select 1 from document_current where id=$1 and space_id=$2 and session_id=$3 and purpose='source' and deletion_id is null)",
    )
    .bind(document_id)
    .bind(space_id)
    .bind(session_id)
    .fetch_one(&s.pool)
    .await?;
    if !belongs {
        return Err(crate::error::AppError::NotFound);
    }
    let document = crate::db::pipeline_document(&s.pool, document_id).await?;
    s.content
        .as_ref()
        .ok_or_else(crate::documents::unavailable)?
        .stream_original(document)
        .await
}
