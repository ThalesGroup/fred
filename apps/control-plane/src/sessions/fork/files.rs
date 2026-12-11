// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Exact conversation copies reuse the document journal; terminal mappings are data.
use super::*;
use crate::documents::{
    self, SourceUpload, Storage,
    conversation::{OutputAttempt, OutputWrite},
    models::{Destination, FileMetadata, UploadRow},
};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ForkFileRequest {
    pub attempt_id: Uuid,
    pub source_document_id: Uuid,
    pub source_content_id: Uuid,
}

#[derive(Serialize, ToSchema, sqlx::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum ForkFileStatus {
    Copied,
    Unavailable,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct ForkFile {
    pub source_document_id: Uuid,
    pub source_content_id: Uuid,
    /// `copied` or `unavailable`; storage failures remain retryable HTTP errors.
    pub status: ForkFileStatus,
    pub target_document_id: Option<Uuid>,
    pub target_content_id: Option<Uuid>,
    pub target_path: Option<String>,
    pub source_primary_content_id: Option<Uuid>,
    pub target_primary_content_id: Option<Uuid>,
    pub target_primary_document_id: Option<Uuid>,
    pub unavailable_code: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Source {
    object_key: String,
    purpose: String,
    source_content_id: Option<Uuid>,
    #[sqlx(flatten)]
    file: FileMetadata,
}

enum Upload {
    Source(Box<UploadRow>),
    Output(Box<OutputAttempt>),
}
impl Upload {
    fn id(&self) -> Uuid {
        match self {
            Self::Source(row) => row.id,
            Self::Output(row) => row.id,
        }
    }
    fn key(&self) -> &str {
        match self {
            Self::Source(row) => &row.object_key,
            Self::Output(row) => &row.object_key,
        }
    }
}

async fn transaction(
    storage: &Storage,
    work: &ForkWork,
) -> AppResult<Transaction<'static, Postgres>> {
    let mut tx = spaces::storage_transaction(&storage.pool, work.space_id, true).await?;
    // Same lock order as confirmation/deletion; never hold it through object-store I/O.
    lock(&mut tx, work.session_id).await?;
    let active: bool = sqlx::query_scalar("select exists(select 1 from session_metadata m where m.session_id=$1 and m.fork_attempt_id=$2 and m.user_id=$3 and m.space_id=$4 and m.runtime_id=$5 and m.fork_source_session_id=$6)")
        .bind(work.session_id).bind(work.attempt_id).bind(&work.subject_id).bind(work.space_id)
        .bind(&work.runtime_id).bind(work.source_session_id).fetch_one(&mut *tx).await?;
    if !active {
        return Err(stale());
    }
    Ok(tx)
}

async fn pending(tx: &mut Transaction<'_, Postgres>, work: &ForkWork) -> AppResult<()> {
    let active: bool = sqlx::query_scalar("select exists(select 1 from session_metadata m join session_fork_delivery d on d.session_id=m.session_id where m.session_id=$1 and m.fork_state='pending' and d.deadline_at>clock_timestamp())")
        .bind(work.session_id).fetch_one(&mut **tx).await?;
    if !active {
        return Err(stale());
    }
    Ok(())
}

async fn receipt(
    tx: &mut Transaction<'_, Postgres>,
    work: &ForkWork,
    body: &ForkFileRequest,
) -> AppResult<Option<ForkFile>> {
    Ok(sqlx::query_as("select f.source_document_id,f.source_content_id,case when f.unavailable_code is null then 'copied' else 'unavailable' end status,f.target_document_id,f.target_content_id,f.target_path,f.source_primary_content_id,f.target_primary_content_id,p.target_document_id target_primary_document_id,f.unavailable_code from session_fork_file f left join session_fork_file p on p.target_session_id=f.target_session_id and p.source_document_id=f.source_document_id and p.source_content_id=f.source_primary_content_id where f.target_session_id=$1 and f.source_document_id=$2 and f.source_content_id=$3 and (f.target_document_id is not null or f.unavailable_code is not null)")
        .bind(work.session_id).bind(body.source_document_id).bind(body.source_content_id).fetch_optional(&mut **tx).await?)
}

async fn unavailable(
    tx: &mut Transaction<'_, Postgres>,
    work: &ForkWork,
    body: &ForkFileRequest,
) -> AppResult<ForkFile> {
    sqlx::query("update session_fork_file set unavailable_code='source_unavailable' where target_session_id=$1 and source_document_id=$2 and source_content_id=$3")
        .bind(work.session_id).bind(body.source_document_id).bind(body.source_content_id).execute(&mut **tx).await?;
    receipt(tx, work, body)
        .await?
        .ok_or_else(documents::unavailable)
}

/// Select by immutable content ID, never by document.current_content_id.
async fn source(
    tx: &mut Transaction<'_, Postgres>,
    work: &ForkWork,
    body: &ForkFileRequest,
) -> AppResult<Option<Source>> {
    let owner: Option<(Uuid, Uuid, String, String)> = sqlx::query_as("select m.session_id,m.space_id,m.user_id,m.runtime_id from document d join session_metadata m on m.session_id=d.session_id where d.id=$1 and d.deletion_id is null and m.deletion_id is null")
        .bind(body.source_document_id).fetch_optional(&mut **tx).await?;
    if let Some((session, space, person, runtime)) = owner {
        if session != work.source_session_id
            || space != work.space_id
            || person != work.subject_id
            || runtime != work.runtime_id
        {
            return Err(AppError::Forbidden);
        }
    } else {
        return Ok(None);
    }
    Ok(sqlx::query_as("select c.object_key,d.purpose,c.source_content_id,d.name,c.mime,c.size,c.sha256 from document d join document_content c on c.document_id=d.id where d.id=$1 and c.id=$2 and d.purpose in ('source','output') and c.published_at is not null and c.cleaned_at is null")
        .bind(body.source_document_id).bind(body.source_content_id).fetch_optional(&mut **tx).await?)
}

#[utoipa::path(operation_id="copy_session_fork_file",post,path="/session-forks/{session_id}/files",params(("session_id"=Uuid,Path)),request_body=ForkFileRequest,
    responses((status=200,body=ForkFile),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=408,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=413,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=429,body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody)))]
pub(super) async fn copy(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<ForkFileRequest>,
) -> AppResult<Json<ForkFile>> {
    let work = work(&s.pool, id).await?;
    crate::capability_preparation::worker(&s, &caller, &work.runtime_id)?;
    if work.attempt_id != body.attempt_id {
        return Err(stale());
    }
    let storage = s.content.as_deref().ok_or_else(documents::unavailable)?;
    let mut tx = transaction(storage, &work).await?;
    if let Some(result) = receipt(&mut tx, &work, &body).await? {
        return Ok(Json(result));
    }
    pending(&mut tx, &work).await?;
    if !storage.config.uploads_enabled {
        return Err(documents::unavailable());
    }
    let _permit = storage.uploads.clone().try_acquire_owned().map_err(|_| {
        AppError::problem(
            StatusCode::TOO_MANY_REQUESTS,
            "transfer_capacity",
            "All document transfer slots are busy",
        )
    })?;
    sqlx::query("insert into session_fork_file(target_session_id,source_document_id,source_content_id) values($1,$2,$3) on conflict do nothing")
        .bind(id).bind(body.source_document_id).bind(body.source_content_id).execute(&mut *tx).await?;
    let previous: Option<(Uuid, String, bool)> = sqlx::query_as("select u.id,u.status,u.put_pending from session_fork_file f join document_upload u on u.id=f.upload_id where f.target_session_id=$1 and f.source_document_id=$2 and f.source_content_id=$3")
        .bind(id).bind(body.source_document_id).bind(body.source_content_id).fetch_optional(&mut *tx).await?;
    if previous
        .as_ref()
        .is_some_and(|(_, status, uncertain)| status != "failed" || *uncertain)
    {
        return Err(documents::in_progress());
    }
    let Some(mut source) = source(&mut tx, &work, &body).await? else {
        let result = unavailable(&mut tx, &work, &body).await?;
        tx.commit().await?;
        return Ok(Json(result));
    };
    let mut parent = format!(
        "fork/{}/{}",
        body.source_document_id, body.source_content_id
    );
    let mut preview = None;
    if let Some(primary) = source.source_content_id {
        let copied: Option<(Uuid, String, String)> = sqlx::query_as("select f.target_content_id,d.parent_path,d.name from session_fork_file f join document d on d.id=f.target_document_id where f.target_session_id=$1 and f.source_document_id=$2 and f.source_content_id=$3 and d.deletion_id is null")
            .bind(id).bind(body.source_document_id).bind(primary).fetch_optional(&mut *tx).await?;
        let Some((content, path, name)) = copied else {
            // Legacy preview cards carry the preview ID only. Resolve its immutable
            // parent, copy that exact version first, then attach the hidden preview.
            tx.commit().await?;
            drop(_permit);
            let primary = Box::pin(copy(
                State(s.clone()),
                RuntimeCaller(caller.clone()),
                ApiPath(id),
                ApiJson(ForkFileRequest {
                    attempt_id: body.attempt_id,
                    source_document_id: body.source_document_id,
                    source_content_id: primary,
                }),
            ))
            .await?
            .0;
            if primary.status == ForkFileStatus::Unavailable {
                let mut tx = transaction(storage, &work).await?;
                pending(&mut tx, &work).await?;
                let result = unavailable(&mut tx, &work, &body).await?;
                tx.commit().await?;
                return Ok(Json(result));
            }
            return Box::pin(copy(
                State(s),
                RuntimeCaller(caller),
                ApiPath(id),
                ApiJson(body),
            ))
            .await;
        };
        preview = Some(content);
        parent = path;
        source.file.name = name;
    }
    if source.purpose == "source" {
        // Suffix exact identities only on collision; transcript names remain unchanged.
        let collision: bool = sqlx::query_scalar("select exists(select 1 from document where session_id=$1 and purpose='source' and name=$2 and deletion_id is null) or exists(select 1 from document_upload where session_id=$1 and purpose='source' and name=$2 and status='pending')")
            .bind(id).bind(&source.file.name).fetch_one(&mut *tx).await?;
        if collision {
            source.file.name = attachment_name(
                &source.file.name,
                body.source_document_id,
                body.source_content_id,
            );
        }
    }
    let profile = (source.purpose == "source").then_some(crate::processing::models::Profile::Fast);
    if profile.is_some() && s.processing.as_ref().is_none_or(|p| !p.config.enabled) {
        return Err(crate::processing::unavailable());
    }
    let key = Uuid::new_v4();
    let upload = if source.purpose == "source" && preview.is_none() {
        let space = crate::db::space(&mut *tx, work.space_id).await?.into();
        Upload::Source(Box::new(
            storage
                .reserve_source(
                    &mut tx,
                    &space,
                    SourceUpload {
                        actor: &work.subject_id,
                        key,
                        destination: Destination::Conversation {
                            space_id: work.space_id,
                            session_id: id,
                        },
                        file: &source.file,
                        profile,
                        retry_of: previous.as_ref().map(|p| p.0),
                        target: None,
                        source: None,
                    },
                )
                .await?,
        ))
    } else {
        Upload::Output(Box::new(
            storage
                .reserve_output_tx(
                    &mut tx,
                    &OutputWrite {
                        person: &work.subject_id,
                        space: work.space_id,
                        session: id,
                        parent: &parent,
                        name: &source.file.name,
                        expected_content_id: None,
                        source_content_id: preview,
                    },
                    key,
                    &source.file,
                )
                .await?,
        ))
    };
    if let Some((prior, _, _)) = previous {
        sqlx::query("update document_upload set retry_of=$2 where id=$1 and retry_of is null")
            .bind(upload.id())
            .bind(prior)
            .execute(&mut *tx)
            .await?;
        sqlx::query("update document_upload set successor_key=$2,acknowledged_at=clock_timestamp() where id=$1").bind(prior).bind(key).execute(&mut *tx).await?;
    }
    sqlx::query("update session_fork_file set upload_id=$4,source_primary_content_id=$5,target_primary_content_id=$6 where target_session_id=$1 and source_document_id=$2 and source_content_id=$3")
        .bind(id).bind(body.source_document_id).bind(body.source_content_id).bind(upload.id()).bind(source.source_content_id).bind(preview).execute(&mut *tx).await?;
    tx.commit().await?;
    let outcome = Box::pin(async {
        let spool = tokio::time::timeout(storage.deadline(), storage.spool_object(&source.object_key, source.file.name.clone(), source.file.mime.clone(), source.file.size, &source.file.sha256)).await.map_err(|_| documents::exceeded());
        let spool = match spool.and_then(|result| result) {
            Ok(spool) => spool,
            Err(error) => {
                // No PUT has started, so this reservation has no uncertain write.
                sqlx::query("update document_upload set put_pending=false where id=$1").bind(upload.id()).execute(&s.pool).await?;
                return Err(error);
            }
        };
        storage.transfer_upload(upload.id(), upload.key(), spool).await?;
        documents::token_current(&caller)?;
        let mut tx = transaction(storage, &work).await?;
        pending(&mut tx, &work).await?;
        let (document, content, path) = match &upload {
            Upload::Source(row) => {
                storage.store_upload(&mut tx, row).await?;
                if let Some(profile) = profile {
                    s.processing.as_deref().ok_or_else(crate::processing::unavailable)?.admit(&mut tx, &work.subject_id, key, row.id, &crate::processing::models::Start { profile, retry_of: None }).await?;
                }
                (row.id, row.id, source.file.name.clone())
            }
            Upload::Output(row) => {
                let result = storage.publish_output_tx(&mut tx, preview, row).await?;
                (result.document_id, result.content_id, format!("{parent}/{}", source.file.name))
            }
        };
        let published = sqlx::query("update session_fork_file set target_document_id=$4,target_content_id=$5,target_path=$6 where target_session_id=$1 and source_document_id=$2 and source_content_id=$3 and upload_id=$7 and target_document_id is null and unavailable_code is null")
            .bind(id).bind(body.source_document_id).bind(body.source_content_id).bind(document).bind(content).bind(path).bind(upload.id()).execute(&mut *tx).await?.rows_affected();
        if published != 1 { return Err(stale()); }
        let result = receipt(&mut tx, &work, &body).await?.ok_or_else(documents::unavailable)?;
        tx.commit().await?;
        Ok(result)
    }).await;
    if outcome.is_err() {
        storage.fail(upload.id(), "fork_copy_interrupted").await?;
    }
    if matches!(
        outcome,
        Err(AppError::Problem {
            code: "source_object_missing",
            ..
        })
    ) {
        let mut tx = transaction(storage, &work).await?;
        let result = unavailable(&mut tx, &work, &body).await?;
        tx.commit().await?;
        return Ok(Json(result));
    }
    outcome.map(Json)
}

fn attachment_name(name: &str, document: Uuid, content: Uuid) -> String {
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
    let suffix = format!("-{document}-{content}");
    let extension: String = extension.chars().take(32).collect();
    let stem: String = stem
        .chars()
        .take(255 - suffix.len() - extension.chars().count() - 1)
        .collect();
    format!(
        "{stem}{suffix}{}{}",
        if extension.is_empty() { "" } else { "." },
        extension
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_collision_names_are_bounded_and_keep_versions_distinct() {
        let document = Uuid::from_u128(1);
        let content = Uuid::from_u128(2);
        let name = format!("{}.pdf", "é".repeat(251));
        let copied = attachment_name(&name, document, content);
        assert_eq!(copied.chars().count(), 255);
        assert!(copied.ends_with(".pdf"));
        assert_ne!(copied, attachment_name(&name, document, Uuid::from_u128(3)));
    }

    #[test]
    fn requests_require_exact_content_and_forbid_extra_authority() {
        let request =
            serde_json::json!({"attempt_id":Uuid::new_v4(),"source_document_id":Uuid::new_v4()});
        assert!(serde_json::from_value::<ForkFileRequest>(request.clone()).is_err());
        let mut complete = request;
        complete["source_content_id"] = serde_json::json!(Uuid::new_v4());
        assert!(serde_json::from_value::<ForkFileRequest>(complete.clone()).is_ok());
        complete["space_id"] = serde_json::json!(Uuid::new_v4());
        assert!(serde_json::from_value::<ForkFileRequest>(complete).is_err());
    }
}
