// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{Storage, models::*, unavailable};
use crate::{
    api::AppState,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery, idempotency_key},
    onboarding::AdmittedUser,
};
use axum::{
    Json,
    extract::{DefaultBodyLimit, Multipart, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use std::sync::Arc;
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt},
    routes,
};
use uuid::Uuid;

fn storage(state: &AppState) -> AppResult<&Arc<Storage>> {
    state.content.as_ref().ok_or_else(unavailable)
}
/// Multipart body: exactly one `file` part.
#[allow(dead_code)]
#[derive(utoipa::ToSchema)]
pub(crate) struct FileUpload {
    /// The file; its multipart filename becomes the document name.
    #[schema(value_type=String,format=Binary)]
    file: Vec<u8>,
}

/// Store one file as an immutable original; with `profile`, also request its processing atomically.
/// `Location` names the receipt; replaying a stored `Idempotency-Key` answers 200 with the same receipt.
#[utoipa::path(post,path="/folders/{id}/documents",params(("id"=Uuid,Path,description="Destination folder"),("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe"),("retry_of"=Option<Uuid>,Query,description="Request key of a failed upload of the same file to the same folder"),("profile"=Option<crate::processing::models::Profile>,Query,description="Processing profile; omit to store only")),request_body(content=FileUpload,content_type="multipart/form-data"),responses(
(status=201,description="Stored",body=UploadReceipt),
(status=200,description="Replay of a stored request key; the receipt is its last attempt's",body=UploadReceipt),
(status=400,description="`invalid_multipart`: not one multipart `file` part",body=crate::error::ErrorBody),
(status=401,description="Missing token, or `token_expired` during the transfer",body=crate::error::ErrorBody),
(status=403,body=crate::error::ErrorBody),
(status=404,body=crate::error::ErrorBody),
(status=408,description="`upload_timeout`: the transfer stalled or exceeded its deadline",body=crate::error::ErrorBody),
(status=409,description="`name_conflict`, `idempotency_conflict`, `upload_failed` (retry with `retry_of`), `invalid_retry`, `upload_expired`, `retry_superseded` (`Location` names the original receipt), or `upload_in_progress` (`Location` and `Retry-After`)",body=crate::error::ErrorBody),
(status=413,description="`file_too_large`: above `max_file_bytes`",body=crate::error::ErrorBody),
(status=422,description="`quota_exceeded`, or an invalid request key, filename or media type",body=crate::error::ErrorBody),
(status=429,description="`transfer_capacity`: all transfer slots are busy; honour `Retry-After`",body=crate::error::ErrorBody),
(status=503,description="`storage_unavailable`, or `processing_unavailable` when a profile is requested",body=crate::error::ErrorBody)
))]
async fn upload(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<UploadQuery>,
    headers: HeaderMap,
    multipart: Result<Multipart, axum::extract::multipart::MultipartRejection>,
) -> AppResult<Response> {
    // Relative to folders/{id}/documents, preserving either mounted API prefix.
    upload_response(
        &s,
        person.token(),
        Destination::Folder(id),
        query,
        &headers,
        multipart,
        "../../",
    )
    .await
}

/// The upload protocol shared by every destination; `to_root` climbs from the route to the API root.
pub(crate) async fn upload_response(
    s: &AppState,
    user: &crate::auth::CurrentUser,
    destination: Destination,
    query: UploadQuery,
    headers: &HeaderMap,
    multipart: Result<Multipart, axum::extract::multipart::MultipartRejection>,
    to_root: &str,
) -> AppResult<Response> {
    let key = idempotency_key(headers)?;
    let outcome = storage(s)?
        .upload(
            user,
            destination,
            key,
            query,
            multipart.map_err(|_| {
                AppError::problem(
                    StatusCode::BAD_REQUEST,
                    "invalid_multipart",
                    "Expected multipart/form-data with one file",
                )
            })?,
            s.processing.as_deref(),
        )
        .await;
    let (mut response, receipt_key) = match outcome {
        Ok((fresh, receipt)) => (stored(s, fresh, receipt).await?, key),
        Err(
            error @ AppError::Problem {
                code: "upload_in_progress",
                ..
            },
        ) => (error.into_response(), key),
        Err(
            error @ AppError::Problem {
                code: "retry_superseded",
                ..
            },
        ) => (error.into_response(), query.retry_of.unwrap_or(key)),
        Err(error) => return Err(error),
    };
    response.headers_mut().insert(
        header::LOCATION,
        format!("{to_root}document-uploads/{receipt_key}")
            .parse()
            .map_err(|_| unavailable())?,
    );
    Ok(response)
}

/// Copy a document, or a conversation's draft, into this folder as a new document; the
/// source stays where it is. A name already taken gets a number, `name (2).ext`: the
/// receipt holds the final name. The copy is stored, counted and, with `profile`,
/// processed like an upload. Replaying the key of a failed copy retries it. A copy made
/// here never records an agent: only an agent action the person accepts does.
#[utoipa::path(post,path="/folders/{id}/documents/copies",params(("id"=Uuid,Path,description="Destination folder"),("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe")),request_body=DocumentCopy,responses(
(status=201,description="Copied",body=UploadReceipt),
(status=200,description="Replay of a stored request key; the receipt is its last attempt's",body=UploadReceipt),
(status=401,body=crate::error::ErrorBody),
(status=403,description="No Write on the destination, or no Read on the source",body=crate::error::ErrorBody),
(status=404,description="Unknown folder or source, or a source of another organization",body=crate::error::ErrorBody),
(status=408,description="`upload_timeout`",body=crate::error::ErrorBody),
(status=409,description="`idempotency_conflict`, `upload_in_progress`, `upload_expired`, `knowledge_base_managed`, `content_changed` when a draft no longer matches its digest, or `name_conflict` when every numbered name is taken",body=crate::error::ErrorBody),
(status=413,description="`file_too_large`",body=crate::error::ErrorBody),
(status=422,description="`quota_exceeded`, `extension_changed`, or an invalid name or source",body=crate::error::ErrorBody),
(status=429,description="`transfer_capacity`: honour `Retry-After`",body=crate::error::ErrorBody),
(status=503,description="`storage_unavailable`, or `processing_unavailable` when a profile is requested",body=crate::error::ErrorBody)
))]
async fn copy_document(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<DocumentCopy>,
) -> AppResult<Response> {
    let key = idempotency_key(&headers)?;
    let (fresh, receipt) = Box::pin(storage(&s)?.copy_to_folder(
        &person,
        key,
        id,
        &request,
        copy_services(&s, &headers),
        None,
    ))
    .await?;
    // Relative to folders/{id}/documents/copies, preserving either mounted API prefix.
    let location = format!("../../../document-uploads/{}", receipt.request_key);
    located(stored(&s, fresh, receipt).await?, &location)
}

/// What a copy or a version reaches beyond storage, with the caller's own bearer.
fn copy_services<'a>(s: &'a AppState, headers: &'a HeaderMap) -> super::copies::CopyServices<'a> {
    super::copies::CopyServices {
        processing: s.processing.as_deref(),
        platform: &s.agent_catalog,
        bearer: headers.get(header::AUTHORIZATION),
        lifecycle: &s.lifecycle,
    }
}

/// A stored receipt with the processing of its bytes: 201 when this request stored it,
/// 200 for a replay.
async fn stored(s: &AppState, fresh: bool, mut receipt: UploadReceipt) -> AppResult<Response> {
    if let Some(content) = receipt.content_id {
        receipt.processing = crate::processing::store::content_summaries(&s.pool, &[content])
            .await?
            .remove(&content);
    }
    let status = if fresh {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(receipt)).into_response())
}

/// `response` with the `Location` of its receipt.
fn located(mut response: Response, location: &str) -> AppResult<Response> {
    response.headers_mut().insert(
        header::LOCATION,
        location.parse().map_err(|_| unavailable())?,
    );
    Ok(response)
}

/// Advisory check before uploading: names already taken in the folder and the current quota.
/// The upload decides; a name free here can still conflict when the file arrives.
#[utoipa::path(post,path="/folders/{id}/documents/preflight",params(("id"=Uuid,Path,description="Destination folder")),request_body=Preflight,responses((status=400,body=crate::error::ErrorBody),(status=200,body=PreflightResult),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=413,description="`file_too_large`: a file is above `max_file_bytes`",body=crate::error::ErrorBody),(status=422,description="Not 1..200 files, or an invalid filename",body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn preflight(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(input): ApiJson<Preflight>,
) -> AppResult<Json<PreflightResult>> {
    let mut result = storage(&s)?.preflight(&user.uid, id, input).await?;
    result.storage.processing_enabled = s.processing.as_ref().is_some_and(|p| p.config.enabled);
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{id}/entries",params(("id"=Uuid,Path),("parent_id"=Option<Uuid>,Query),("search"=Option<String>,Query,description="Literal case-insensitive substring; at most 255 characters."),("search_all_documents"=Option<bool>,Query,description="Search source documents across the space; requires a nonempty search and no parent_id. Defaults to false."),("order"=Option<EntryOrder>,Query),("offset"=Option<i64>,Query),("limit"=Option<i64>,Query)),responses((status=200,body=Directory),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn entries(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<EntryQuery>,
) -> AppResult<Json<Directory>> {
    let mut directory = Storage::directory(&s.pool, &user.uid, id, query).await?;
    directory.processing_enabled = s.processing.as_ref().is_some_and(|p| p.config.enabled);
    let subjects = directory
        .items
        .iter()
        .filter_map(|entry| match entry {
            Entry::Document(document) => Some(document.created_by.clone()),
            Entry::Folder(_) => None,
        })
        .collect();
    // Display data, read after the SQL transaction: an unavailable directory omits names.
    let names = async {
        crate::api::organization_directory(&s)?
            .display_names(subjects)
            .await
    };
    directory.uploaders = names.await.unwrap_or_else(|_| {
        tracing::warn!("Uploader names unavailable");
        Default::default()
    });
    Ok(Json(directory))
}

#[utoipa::path(get,path="/spaces/{id}/storage",params(("id"=Uuid,Path)),responses((status=200,body=StorageSummary),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn summary(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<StorageSummary>> {
    let mut result = storage(&s)?.summary(&user.uid, id).await?;
    result.processing_enabled = s.processing.as_ref().is_some_and(|p| p.config.enabled);
    Ok(Json(result))
}

/// The caller's upload receipts in the space, newest first, each with its latest processing attempt.
/// Superseded receipts are omitted, and an agent action's failed attempts, which its card retries;
/// acknowledged ones too, unless their document is still processing.
#[utoipa::path(get,path="/spaces/{id}/document-uploads",params(("id"=Uuid,Path),("before"=Option<chrono::DateTime<chrono::Utc>>,Query,description="Cursor: `created_at` of the last receipt read; requires `before_key`"),("before_key"=Option<Uuid>,Query,description="Cursor: `request_key` of the last receipt read"),("limit"=Option<i64>,Query,description="1..200, default 50")),responses((status=200,body=Vec<UploadReceipt>),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn receipts(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<ReceiptQuery>,
) -> AppResult<Json<Vec<UploadReceipt>>> {
    Ok(Json(storage(&s)?.receipts(&user.uid, id, query).await?))
}

/// One of the caller's upload receipts, with its latest processing attempt; poll it to follow an upload.
#[utoipa::path(get,path="/document-uploads/{id}",params(("id"=Uuid,Path,description="The upload's `Idempotency-Key`")),responses((status=200,body=UploadReceipt),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn receipt(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<UploadReceipt>> {
    Ok(Json(storage(&s)?.receipt(&user.uid, id).await?))
}

/// Dismiss a terminal receipt from the caller's list; repeating it is harmless.
/// The receipt stays readable by key, so replaying its upload remains safe.
#[utoipa::path(put,path="/document-uploads/{id}/acknowledgment",params(("id"=Uuid,Path,description="The upload's `Idempotency-Key`")),responses((status=204),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,description="`upload_in_progress` while pending, `processing_active` while its document is processing",body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn acknowledge(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<StatusCode> {
    storage(&s)?.acknowledge(&user.uid, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Originals are attachments; no conversion or ingestion is triggered by this route.
/// Marketplace originals follow their exact package audience; pending proposals require an editor.
#[utoipa::path(get,path="/documents/{id}/content",params(("id"=Uuid,Path)),responses((status=200,body=String,content_type="application/octet-stream"),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=429,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn content(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Response> {
    storage(&s)?.content(&user.uid, id).await
}

#[utoipa::path(delete,path="/documents/{id}",params(("id"=Uuid,Path),crate::lifecycle::DeleteQuery),responses((status=202,body=crate::lifecycle::Receipt),(status=200,body=crate::lifecycle::Receipt),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=429,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn delete_document(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<crate::lifecycle::DeleteQuery>,
) -> AppResult<(StatusCode, Json<crate::lifecycle::Receipt>)> {
    let receipt = s
        .lifecycle
        .accept_document(&s.pool, person.uid(), id, None, query.immediate, ())
        .await?;
    Ok(crate::lifecycle::deletion_response(&s.lifecycle.config, receipt, query.immediate).await)
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct DocumentRename {
    /// The new filename, with the same extension; a name equal to the current one changes nothing.
    name: String,
}

/// Change a drive document's name. Its identity, folder, contents and links stay.
#[utoipa::path(patch,path="/documents/{id}",params(("id"=Uuid,Path)),request_body=DocumentRename,responses(
(status=204,description="Renamed, or already named so"),
(status=401,body=crate::error::ErrorBody),
(status=403,body=crate::error::ErrorBody),
(status=404,body=crate::error::ErrorBody),
(status=409,description="`name_conflict`: another document of the folder, or a pending upload, has this name; `processing_active`: processing or a replacement is under way; `knowledge_base_managed`",body=crate::error::ErrorBody),
(status=422,description="`extension_changed`, or an invalid filename",body=crate::error::ErrorBody),
(status=503,body=crate::error::ErrorBody)
))]
async fn rename_document(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(req): ApiJson<DocumentRename>,
) -> AppResult<StatusCode> {
    super::rename::rename(&s.pool, person.uid(), id, &req.name, ()).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct DocumentFolder {
    /// A folder of the document's space; its current folder changes nothing.
    folder_id: Uuid,
}

/// Move a drive document into another folder of its space. Its identity, name, contents
/// and links stay. A document in search leaves it until its index follows, a moment later.
#[utoipa::path(put,path="/documents/{id}/folder",params(("id"=Uuid,Path)),request_body=DocumentFolder,responses(
(status=204,description="Moved, or already there"),
(status=401,body=crate::error::ErrorBody),
(status=403,body=crate::error::ErrorBody),
(status=404,description="Unknown document or folder",body=crate::error::ErrorBody),
(status=409,description="`name_conflict`: a document of that folder, or a pending upload, has this name; `processing_active`: processing or a search inclusion change is under way; `knowledge_base_managed`; `corpus_reindex_running`",body=crate::error::ErrorBody),
(status=422,description="`other_space`: the folder is in another space",body=crate::error::ErrorBody),
(status=503,body=crate::error::ErrorBody)
))]
async fn move_document(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(req): ApiJson<DocumentFolder>,
) -> AppResult<StatusCode> {
    super::moves::move_document(&s.pool, person.uid(), id, req.folder_id, ()).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Add an uploaded file as a new version of a drive document. The document keeps its
/// identity, name and links; the file needs its extension. A document never processed
/// takes the version at once. Any other takes it when the version's processing publishes
/// it, with the profile of its current index, or else of its latest processing, failed or
/// still in flight; a run in flight is superseded. The version replaced stays retrievable
/// for the space's retention period.
#[utoipa::path(post,path="/documents/{id}/versions",params(("id"=Uuid,Path),("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe")),request_body(content=FileUpload,content_type="multipart/form-data"),responses(
(status=201,description="Stored",body=UploadReceipt),
(status=200,description="Replay of a stored request key",body=UploadReceipt),
(status=400,description="`invalid_multipart`",body=crate::error::ErrorBody),
(status=401,body=crate::error::ErrorBody),
(status=403,body=crate::error::ErrorBody),
(status=404,body=crate::error::ErrorBody),
(status=408,description="`upload_timeout`",body=crate::error::ErrorBody),
(status=409,description="`version_pending`: another version is being stored; `retrieval_pending`: a search inclusion change is under way; `knowledge_base_managed`, `content_changed`, `idempotency_conflict`, `upload_in_progress` or `upload_expired`. Processing in flight is superseded, not refused",body=crate::error::ErrorBody),
(status=413,description="`file_too_large`",body=crate::error::ErrorBody),
(status=422,description="`quota_exceeded`, `extension_changed`, or an invalid filename",body=crate::error::ErrorBody),
(status=429,description="`transfer_capacity`: honour `Retry-After`",body=crate::error::ErrorBody),
(status=503,description="`storage_unavailable` or `processing_unavailable`",body=crate::error::ErrorBody)
))]
async fn add_version(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
    multipart: Result<Multipart, axum::extract::multipart::MultipartRejection>,
) -> AppResult<Response> {
    let key = idempotency_key(&headers)?;
    let multipart = multipart.map_err(|_| {
        AppError::problem(
            StatusCode::BAD_REQUEST,
            "invalid_multipart",
            "Expected multipart/form-data with one file",
        )
    })?;
    let (fresh, receipt) = Box::pin(storage(&s)?.add_version_file(
        &person,
        key,
        id,
        multipart,
        copy_services(&s, &headers),
    ))
    .await?;
    let location = format!("../../document-uploads/{}", receipt.request_key);
    located(stored(&s, fresh, receipt).await?, &location)
}

/// Add a new version of a drive document from another document, one of its own kept
/// versions (a restore), or a conversation's draft; then as an uploaded version.
#[utoipa::path(post,path="/documents/{id}/versions/copies",params(("id"=Uuid,Path),("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe")),request_body=NewVersion,responses(
(status=201,description="Stored",body=UploadReceipt),
(status=200,description="Replay of a stored request key",body=UploadReceipt),
(status=401,body=crate::error::ErrorBody),
(status=403,description="No Write on the document, or no Read on the source",body=crate::error::ErrorBody),
(status=404,description="Unknown document, source or version",body=crate::error::ErrorBody),
(status=408,description="`upload_timeout`",body=crate::error::ErrorBody),
(status=409,description="`version_pending`, `retrieval_pending`, `knowledge_base_managed`, `content_changed`, `idempotency_conflict`, `upload_in_progress` or `upload_expired`. Processing in flight is superseded, not refused",body=crate::error::ErrorBody),
(status=413,description="`file_too_large`",body=crate::error::ErrorBody),
(status=422,description="`quota_exceeded`, `extension_changed`, or an invalid source",body=crate::error::ErrorBody),
(status=429,description="`transfer_capacity`: honour `Retry-After`",body=crate::error::ErrorBody),
(status=503,description="`storage_unavailable` or `processing_unavailable`",body=crate::error::ErrorBody)
))]
async fn copy_version(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(source): ApiJson<NewVersion>,
) -> AppResult<Response> {
    let key = idempotency_key(&headers)?;
    let (fresh, receipt) = Box::pin(storage(&s)?.add_version(
        &person,
        key,
        id,
        &source,
        copy_services(&s, &headers),
        None,
    ))
    .await?;
    let location = format!("../../../document-uploads/{}", receipt.request_key);
    located(stored(&s, fresh, receipt).await?, &location)
}

/// A drive document's versions, newest first: its current one, and the previous ones
/// kept until `kept_until`.
#[utoipa::path(get,path="/documents/{id}/versions",params(("id"=Uuid,Path)),responses((status=200,body=Vec<DocumentVersion>),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn versions(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<DocumentVersion>>> {
    let mut versions = storage(&s)?.versions(&user.uid, id).await?;
    let subjects = versions.iter().map(|v| v.added_by.clone()).collect();
    // Display data, read after the SQL reads: an unavailable directory omits names.
    let names = async {
        crate::api::organization_directory(&s)?
            .display_names(subjects)
            .await
    };
    let names = names.await.unwrap_or_else(|_| {
        tracing::warn!("Uploader names unavailable");
        Default::default()
    });
    for version in &mut versions {
        version.added_by_name = names.get(&version.added_by).cloned();
    }
    Ok(Json(versions))
}

/// The bytes of one of a drive document's kept versions.
#[utoipa::path(get,path="/documents/{id}/versions/{version_id}/content",params(("id"=Uuid,Path),("version_id"=Uuid,Path)),responses((status=200,body=String,content_type="application/octet-stream"),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,description="Unknown document, or a version no longer kept",body=crate::error::ErrorBody),(status=429,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
async fn version_content(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((id, version)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Response> {
    storage(&s)?.version_content(&user.uid, id, version).await
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(upload).layer(DefaultBodyLimit::max(
            super::config::MAX_FILE_BYTES as usize + 64 * 1024,
        )))
        .routes(routes!(copy_document))
        .routes(routes!(preflight))
        .routes(routes!(entries))
        .routes(routes!(summary))
        .routes(routes!(receipts))
        .routes(routes!(receipt))
        .routes(routes!(acknowledge))
        .routes(routes!(content))
        .routes(routes!(delete_document, rename_document))
        .routes(routes!(move_document))
        .routes(routes!(add_version, versions).layer(DefaultBodyLimit::max(
            super::config::MAX_FILE_BYTES as usize + 64 * 1024,
        )))
        .routes(routes!(copy_version))
        .routes(routes!(version_content))
        .route_layer(axum::middleware::from_fn(no_store))
}

pub(crate) async fn no_store(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-store"),
    );
    response
}
