// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use axum::{extract::Multipart, http::StatusCode};
use chrono::Utc;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use super::{
    Storage, conflict, dependency_error, invalid,
    models::{
        Destination, FileMetadata, UploadKind, UploadQuery, UploadReceipt, UploadRow, UploadStatus,
    },
    names, unavailable,
};
use crate::{
    auth::CurrentUser,
    db,
    domain::{Permission, Space},
    error::{AppError, AppResult},
    onboarding,
};

pub(crate) struct Spool {
    pub file: tokio::fs::File,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub digest: [u8; 32],
}
impl Spool {
    pub(crate) fn metadata(&self) -> FileMetadata {
        FileMetadata {
            name: self.name.clone(),
            mime: self.mime.clone(),
            size: self.size,
            sha256: self.sha256(),
        }
    }

    pub fn sha256(&self) -> String {
        self.digest.iter().map(|b| format!("{b:02x}")).collect()
    }
}

pub(crate) struct SourceUpload<'a> {
    pub actor: &'a str,
    pub key: Uuid,
    pub destination: Destination,
    pub file: &'a FileMetadata,
    pub profile: Option<crate::processing::models::Profile>,
    pub retry_of: Option<Uuid>,
    pub target: Option<Uuid>,
    pub source: Option<(Uuid, &'a str, &'a str)>,
    /// Identifies a copy request whose stored name may differ from the requested one.
    pub fingerprint: Option<&'a str>,
    pub kind: UploadKind,
    pub provenance: Option<&'a super::copies::Provenance>,
    /// How long a version keeps the content it replaces retrievable.
    pub keep_replaced: Option<std::time::Duration>,
}

fn stalled() -> AppError {
    AppError::problem(
        StatusCode::REQUEST_TIMEOUT,
        "upload_timeout",
        "The file transfer stalled",
    )
}
pub(crate) fn exceeded() -> AppError {
    AppError::problem(
        StatusCode::REQUEST_TIMEOUT,
        "upload_timeout",
        "The file transfer exceeded its deadline",
    )
}
fn too_large() -> AppError {
    AppError::problem(
        StatusCode::PAYLOAD_TOO_LARGE,
        "file_too_large",
        "The file exceeds the configured limit",
    )
}
fn malformed(error: axum::extract::multipart::MultipartError) -> AppError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        too_large()
    } else {
        AppError::problem(
            StatusCode::BAD_REQUEST,
            "invalid_multipart",
            "Invalid multipart upload",
        )
    }
}

/// A known request key answers with its stored result, or says why it cannot yet.
pub(crate) fn replayed(status: UploadStatus) -> AppResult<()> {
    match status {
        UploadStatus::Stored => Ok(()),
        UploadStatus::Pending => Err(in_progress()),
        UploadStatus::Failed => Err(conflict(
            "upload_failed",
            "This attempt failed; start an explicit retry",
        )),
    }
}
/// Marks the failed attempt `previous` replaced by its retry, whose key is `successor`.
/// Only one retry wins; the database runs local and organization reservation accounting.
pub(crate) async fn supersede(
    tx: &mut Transaction<'_, Postgres>,
    previous: Uuid,
    successor: Uuid,
) -> AppResult<()> {
    let superseded = sqlx::query(
        "update document_upload set successor_key=$2, acknowledged_at=clock_timestamp()
         where id=$1 and status='failed' and successor_key is null",
    )
    .bind(previous)
    .bind(successor)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    if superseded != 1 {
        return Err(conflict(
            "retry_superseded",
            "A retry already exists; consult the original receipt",
        ));
    }
    Ok(())
}

/// The code a failed transfer or publication leaves on its upload receipt.
pub(super) fn failure_code(error: &AppError) -> &'static str {
    match error {
        AppError::Forbidden | AppError::Denied(_) => "access_changed",
        AppError::Problem { code, .. } => code,
        _ => "upload_interrupted",
    }
}

pub(crate) fn in_progress() -> AppError {
    conflict(
        "upload_in_progress",
        "The original request is still being resolved",
    )
}

pub(crate) fn token_current(user: &CurrentUser) -> AppResult<()> {
    if user
        .valid_until
        .is_some_and(|deadline| Utc::now().timestamp_millis() as f64 / 1000.0 >= deadline)
    {
        return Err(AppError::problem(
            StatusCode::UNAUTHORIZED,
            "token_expired",
            "The authentication token expired during upload",
        ));
    }
    Ok(())
}

impl Storage {
    /// Server-produced bytes reuse the private spool and checksum used by multipart uploads.
    pub(crate) async fn spool_bytes(
        &self,
        filename: &str,
        mime: &str,
        bytes: &[u8],
    ) -> AppResult<Spool> {
        if bytes.len() as u64 > self.config.limits.file_bytes || bytes.len() > 32 * 1024 * 1024 {
            return Err(invalid("Configuration file exceeds the upload limit"));
        }
        let name = names::canonical(filename)?;
        let mut file = self.spool_file().await?;
        file.write_all(bytes).await.map_err(|_| unavailable())?;
        file.flush().await.map_err(|_| unavailable())?;
        Ok(Spool {
            file,
            name,
            mime: mime.to_owned(),
            size: bytes.len() as i64,
            digest: Sha256::digest(bytes).into(),
        })
    }

    /// Uploads retain a pod-local permit through verification/publication, not a SQL lock.
    pub async fn upload(
        &self,
        user: &CurrentUser,
        destination: Destination,
        key: Uuid,
        choices: UploadQuery,
        multipart: Multipart,
        processing: Option<&crate::processing::Processing>,
    ) -> AppResult<(bool, UploadReceipt)> {
        let profile = choices.profile;
        if !self.config.uploads_enabled {
            return Err(unavailable());
        }
        if profile.is_some() && processing.is_none_or(|p| !p.config.enabled) {
            return Err(crate::processing::unavailable());
        }
        let _permit = self.uploads.clone().try_acquire_owned().map_err(|_| {
            AppError::problem(
                StatusCode::TOO_MANY_REQUESTS,
                "transfer_capacity",
                "All document transfer slots are busy",
            )
        })?;
        let space = match destination {
            Destination::Folder(id) => {
                let folder = db::folder(&self.pool, id).await?;
                crate::authorization::authorize(
                    &self.pool,
                    &user.uid,
                    folder.space_id,
                    Permission::Write,
                )
                .await
            }
            Destination::Conversation {
                space_id,
                session_id,
            } => crate::sessions::require_owner(&self.pool, &user.uid, space_id, session_id).await,
        }
        .map_err(dependency_error)?;
        if profile.is_some() {
            Box::pin(
                processing
                    .ok_or_else(crate::processing::unavailable)?
                    .derived
                    .validate_bucket(),
            )
            .await
            .map_err(|_| crate::processing::unavailable())?;
        }
        let spool = tokio::time::timeout(self.deadline(), self.spool(multipart))
            .await
            .map_err(|_| exceeded())??;
        let reserved = self
            .reserve(user, &space, destination, key, &spool, choices)
            .await;
        // A concurrent key/name conflict rolls back before replaying the winning reservation.
        let (fresh, row) = if reserved.is_err()
            && sqlx::query_scalar::<_, bool>(
                "select exists(select 1 from document_upload where actor=$1 and request_key=$2)",
            )
            .bind(&user.uid)
            .bind(key)
            .fetch_one(&self.pool)
            .await?
        {
            self.reserve(user, &space, destination, key, &spool, choices)
                .await?
        } else {
            reserved?
        };
        if !fresh {
            return Ok((false, row.receipt));
        }
        // Boxed: inline, this future overflows a 2 MiB test-thread stack in debug builds.
        let outcome = Box::pin(async {
            self.transfer_upload(row.id, &row.object_key, spool).await?;
            self.publish(&user.uid, user, destination, &row, processing)
                .await
        })
        .await;
        match outcome {
            Ok(receipt) => Ok((true, receipt)),
            Err(error) => {
                if self.fail(row.id, failure_code(&error)).await.is_err() {
                    tracing::warn!(operation_id=%row.id, outcome="uncertain", "upload outcome awaits reconciliation");
                }
                Err(error)
            }
        }
    }

    /// Shared journal acknowledgement and read-back verification, always outside SQL transactions.
    pub(crate) async fn transfer_upload(&self, id: Uuid, key: &str, spool: Spool) -> AppResult<()> {
        let (certain, result) = self
            .objects
            .put_file(key, spool.file, spool.size, &spool.digest)
            .await;
        if certain {
            // The database runs local and organization reservation accounting.
            sqlx::query("update document_upload set put_pending=false where id=$1")
                .bind(id)
                .execute(&self.pool)
                .await?;
        }
        result.map_err(|_| unavailable())?;
        self.objects
            .verify(key, spool.size, &spool.digest)
            .await
            .map_err(|_| unavailable())
    }

    /// An anonymous spool has no durable pathname, including before reservation.
    /// Its inode is released on close or process loss; other replicas need no reaper.
    async fn spool_file(&self) -> AppResult<tokio::fs::File> {
        let path = self.temp.path().to_owned();
        let file = tokio::task::spawn_blocking(move || tempfile::tempfile_in(path))
            .await
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?;
        Ok(tokio::fs::File::from_std(file))
    }

    /// Stored bytes are copied, never trusted: a length or digest mismatch fails the copy.
    pub(crate) async fn spool_object(
        &self,
        key: &str,
        name: String,
        mime: String,
        size: i64,
        sha256: &str,
    ) -> AppResult<Spool> {
        if size as u64 > self.config.limits.file_bytes {
            return Err(too_large());
        }
        let mut file = self.spool_file().await?;
        let digest = self
            .objects
            .read_to(key, size, &mut file)
            .await
            .map_err(|error| {
                if error.is::<super::object_store::MissingObject>() {
                    AppError::problem(
                        StatusCode::NOT_FOUND,
                        "source_object_missing",
                        "The source object is missing",
                    )
                } else {
                    unavailable()
                }
            })?;
        file.flush().await.map_err(|_| unavailable())?;
        let spool = Spool {
            file,
            name,
            mime,
            size,
            digest,
        };
        if spool.sha256() != sha256 {
            return Err(unavailable());
        }
        Ok(spool)
    }

    pub(crate) async fn spool(&self, mut multipart: Multipart) -> AppResult<Spool> {
        let mut file = self.spool_file().await?;
        let mut field = tokio::time::timeout(self.idle(), multipart.next_field())
            .await
            .map_err(|_| stalled())?
            .map_err(malformed)?
            .ok_or_else(|| invalid("Exactly one file field is required"))?;
        if field.name() != Some("file") {
            return Err(invalid("Exactly one file field is required"));
        }
        let name = names::canonical(
            field
                .file_name()
                .ok_or_else(|| invalid("A filename is required"))?,
        )?;
        let mime = field
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_owned();
        if mime.len() > 127 || !mime.is_ascii() || mime.chars().any(char::is_control) {
            return Err(invalid("Invalid file media type"));
        }
        let mut size = 0_i64;
        let mut hash = Sha256::new();
        while let Some(chunk) = tokio::time::timeout(self.idle(), field.chunk())
            .await
            .map_err(|_| stalled())?
            .map_err(malformed)?
        {
            size += chunk.len() as i64;
            if size as u64 > self.config.limits.file_bytes {
                return Err(too_large());
            }
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(|_| unavailable())?;
        }
        drop(field);
        if tokio::time::timeout(self.idle(), multipart.next_field())
            .await
            .map_err(|_| stalled())?
            .map_err(malformed)?
            .is_some()
        {
            return Err(invalid("Exactly one file field is required"));
        }
        file.flush().await.map_err(|_| unavailable())?;
        Ok(Spool {
            file,
            name,
            mime,
            size,
            digest: hash.finalize().into(),
        })
    }

    /// A folder needs write access to its space; a conversation, only its live ownership,
    /// also through a workload acting for them. Only the person's own routes write into a
    /// folder (`HumanActor`). `actor` is the person; `token` the authenticated caller.
    pub(super) async fn writer(
        &self,
        actor: &str,
        token: &CurrentUser,
        destination: Destination,
        space: Uuid,
    ) -> AppResult<Transaction<'static, Postgres>> {
        token_current(token)?;
        let mut tx = super::authorized_mutation(&self.pool, actor, space, destination.columns().1)
            .await
            .map_err(super::dependency_error)?;
        onboarding::require_accepted(&mut *tx, self.terms.as_deref(), actor).await?;
        token_current(token)?;
        Ok(tx)
    }

    async fn reserve(
        &self,
        user: &CurrentUser,
        space: &Space,
        destination: Destination,
        key: Uuid,
        file: &Spool,
        choices: UploadQuery,
    ) -> AppResult<(bool, UploadRow)> {
        let UploadQuery { retry_of, profile } = choices;
        let mut tx = self.writer(&user.uid, user, destination, space.id).await?;
        if let Destination::Folder(id) = destination
            && db::folder(&mut *tx, id).await?.space_id != space.id
        {
            return Err(AppError::NotFound);
        }
        if let Destination::Folder(id) = destination {
            crate::knowledge_bases::documents::require_manual_folder(&mut *tx, id).await?;
        }
        let (folder_id, session_id) = destination.columns();
        let placed = |r: &UploadReceipt| {
            r.space_id == space.id && r.folder_id == folder_id && r.session_id == session_id
        };
        let digest = file.sha256();
        let existing: Option<UploadRow> =
            sqlx::query_as(concat!(receipt!(), " where actor=$1 and request_key=$2"))
                .bind(&user.uid)
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(row) = existing {
            if !placed(&row.receipt)
                || row.receipt.name != file.name
                || row.receipt.size != file.size
                || row.receipt.sha256 != digest
                || row.receipt.processing_profile != profile
            {
                return Err(conflict(
                    "idempotency_conflict",
                    "This request key identifies different content or a different destination",
                ));
            }
            replayed(row.receipt.status)?;
            return Ok((false, row));
        }
        let predecessor: Option<UploadRow> = if let Some(retry) = retry_of {
            let previous: UploadRow = sqlx::query_as(concat!(
                receipt!(),
                " where actor=$1 and request_key=$2 for update"
            ))
            .bind(&user.uid)
            .bind(retry)
            .fetch_one(&mut *tx)
            .await?;
            if previous.receipt.status != UploadStatus::Failed
                || !placed(&previous.receipt)
                || previous.receipt.name != file.name
                || previous.receipt.sha256 != digest
                || previous.receipt.size != file.size
                || previous.receipt.processing_profile != profile
            {
                return Err(conflict(
                    "invalid_retry",
                    "The retry must match a failed upload and its original destination",
                ));
            }
            if previous.receipt.successor_key.is_some() {
                return Err(conflict(
                    "retry_superseded",
                    "A retry already exists; consult the original receipt",
                ));
            }
            Some(previous)
        } else {
            None
        };
        names::require_free(&mut tx, space.id, destination, &file.name, None).await?;
        let row = self
            .reserve_source(
                &mut tx,
                space,
                SourceUpload {
                    actor: &user.uid,
                    key,
                    destination,
                    file: &file.metadata(),
                    profile,
                    retry_of: predecessor.as_ref().map(|p| p.id),
                    target: None,
                    source: None,
                    fingerprint: None,
                    kind: UploadKind::Upload,
                    provenance: None,
                    keep_replaced: None,
                },
            )
            .await?;
        let id = row.id;
        if let Some(previous) = predecessor {
            supersede(&mut tx, previous.id, key).await?;
        }
        tx.commit().await?;
        tracing::info!(operation_id=%id, space_id=%space.id, actor_uid=%user.uid, bytes=file.size, outcome="reserved", "document upload");
        Ok((true, row))
    }

    /// Shared quota reservation and durable PUT journal for every source producer.
    pub(crate) async fn reserve_source(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        space: &Space,
        upload: SourceUpload<'_>,
    ) -> AppResult<UploadRow> {
        let SourceUpload {
            actor,
            key,
            destination,
            file,
            profile,
            retry_of,
            target,
            source,
            fingerprint,
            kind,
            provenance,
            keep_replaced,
        } = upload;
        let (folder_id, session_id) = destination.columns();
        if let Some(session) = session_id {
            // The existing session lock serializes admissions. Stored receipts are represented
            // by their document; only pending uploads add a separate reservation.
            let (files, bytes): (i64, i64) = sqlx::query_as(
                "select count(*), coalesce(sum(size), 0)::bigint from (
                    select size from document_current where purpose='source' and space_id=$1 and session_id=$2 and deletion_id is null
                    union all
                    select size from document_upload where purpose='source' and space_id=$1 and folder_id is null and session_id=$2 and status='pending'
                ) as occupied",
            )
            .bind(space.id)
            .bind(session)
            .fetch_one(&mut **tx)
            .await?;
            if files >= i64::from(self.config.limits.conversation_files) {
                return Err(AppError::problem(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "conversation_files_exceeded",
                    "The conversation file limit is exhausted",
                ));
            }
            if file.size > self.config.limits.conversation_bytes.saturating_sub(bytes) {
                return Err(AppError::problem(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "conversation_bytes_exceeded",
                    "The conversation source byte limit is exhausted",
                ));
            }
        }
        let (owner, _) = self.quota(space)?;
        self.ensure_budgets(tx, space).await?;
        self.require_cleanup_capacity(&mut **tx).await?;
        let (expected, previous_size) = match target {
            Some(document) => {
                let (content, size): (Uuid, i64) = sqlx::query_as("select d.current_content_id,c.size from document d join document_content c on c.id=d.current_content_id where d.id=$1 and d.deletion_id is null and d.space_id=$2 and d.folder_id is not distinct from $3 and d.session_id is not distinct from $4 for update of d")
                    .bind(document).bind(space.id).bind(folder_id).bind(session_id).fetch_one(&mut **tx).await?;
                (Some(content), size)
            }
            None => (None, 0),
        };
        let id = Uuid::new_v4();
        let object_key = format!("{}{id}/input/{}", self.prefix, file.name);
        if object_key.len() > 1024 {
            return Err(invalid(
                "The encoded document path exceeds the object-store key limit",
            ));
        }
        let row: UploadRow = sqlx::query_as("insert into document_upload (id,request_key,actor,organization_id,space_id,folder_id,session_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,retry_of,processing_profile,put_pending,reserved_bytes,target_document_id,expected_content_id,kb_run_id,source_key,source_version,request_fingerprint,origin_session_id,agent_instance_id,agent_name,keep_replaced,kind) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',clock_timestamp()+make_interval(secs=>$14),$15,$16,true,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,make_interval(secs=>$27),$28) returning *, null::uuid as document_id")
            .bind(id).bind(key).bind(actor).bind(space.organization).bind(space.id).bind(folder_id).bind(session_id).bind(owner)
            .bind(&file.name).bind(&file.mime).bind(file.size).bind(&file.sha256).bind(object_key)
            .bind(self.config.limits.lease_seconds() as f64).bind(retry_of).bind(profile)
            .bind((file.size-previous_size).max(0)).bind(target).bind(expected)
            .bind(source.map(|s| s.0)).bind(source.map(|s| s.1)).bind(source.map(|s| s.2))
            .bind(fingerprint).bind(provenance.map(|p| p.session))
            .bind(provenance.map(|p| p.agent_instance_id)).bind(provenance.map(|p| &p.agent_name))
            .bind(keep_replaced.map(|keep| keep.as_secs_f64())).bind(kind)
            .fetch_one(&mut **tx).await?;
        // The pending-name index now excludes other reservations. Recheck with a
        // fresh snapshot: a competing reservation may have become a document
        // since the name was chosen. Roll back before transferring any bytes.
        if target.is_none() {
            names::require_free(tx, space.id, destination, &file.name, Some(row.id)).await?;
        }
        Ok(row)
    }

    pub(super) async fn publish(
        &self,
        actor: &str,
        token: &CurrentUser,
        destination: Destination,
        upload: &UploadRow,
        processing: Option<&crate::processing::Processing>,
    ) -> AppResult<UploadReceipt> {
        let mut tx = self
            .writer(actor, token, destination, upload.receipt.space_id)
            .await?;
        let row: UploadRow = sqlx::query_as(concat!(receipt!(), " where id=$1 for update"))
            .bind(upload.id)
            .fetch_one(&mut *tx)
            .await?;
        if row.receipt.status != UploadStatus::Pending || row.expires_at <= Utc::now() {
            return Err(conflict(
                "upload_expired",
                "This upload can no longer be published",
            ));
        }
        if let Destination::Folder(id) = destination {
            db::folder(&mut *tx, id).await?;
        }
        let receipt = self.store_upload(&mut tx, &row).await?;
        if row.receipt.processing_profile.is_some() {
            processing
                .ok_or_else(crate::processing::unavailable)?
                .admit_upload(&mut tx, &row, None)
                .await?;
        }
        token_current(token)?;
        tx.commit().await?;
        tracing::info!(target:"fred.security.audit", audit_event="document.stored", operation_id=%row.id, actor_uid=%actor, space_id=%row.receipt.space_id, outcome="succeeded", "Document original stored");
        Ok(receipt)
    }

    /// Publish verified original bytes. A replacement is a version: stored only, it
    /// becomes current at once if what it replaces still is; processed, it stays a
    /// candidate until its processing publishes it.
    pub(crate) async fn store_upload(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        row: &UploadRow,
    ) -> AppResult<UploadReceipt> {
        if row.receipt.status != UploadStatus::Pending || row.expires_at <= Utc::now() {
            return Err(conflict(
                "upload_expired",
                "This upload can no longer be published",
            ));
        }
        let document = row.target_document_id.unwrap_or(row.id);
        if let Some(replaced) = row.target_document_id {
            super::lock_content(tx, replaced).await?;
        }
        let stored_version =
            row.expected_content_id.is_some() && row.receipt.processing_profile.is_none();
        // A stored version's growth is used, not reserved, once it is current below.
        let mut receipt: UploadReceipt = sqlx::query_as("update document_upload set status='stored',completed_at=clock_timestamp(),reserved_bytes=case when $3 then 0 else reserved_bytes end where id=$1 and status='pending' and not put_pending and expires_at>clock_timestamp() returning *, $2::uuid as document_id")
            .bind(row.id).bind(document).bind(stored_version).fetch_one(&mut **tx).await?;
        if row.target_document_id.is_none() {
            sqlx::query("insert into document (id,space_id,folder_id,session_id,name,created_by,quota_owner) values ($1,$2,$3,$4,$5,$6,$7)")
                .bind(document).bind(row.receipt.space_id).bind(row.receipt.folder_id).bind(row.receipt.session_id).bind(&row.receipt.name).bind(&row.actor).bind(row.quota_owner).execute(&mut **tx).await?;
        }
        sqlx::query("insert into document_content (id,document_id,kind,mime,size,sha256,object_key,published_at) values ($1,$2,'primary',$3,$4,$5,$6,clock_timestamp())")
            .bind(row.id).bind(document).bind(&row.receipt.mime).bind(row.receipt.size).bind(&row.receipt.sha256).bind(&row.object_key).execute(&mut **tx).await?;
        if row.expected_content_id.is_none() {
            sqlx::query("update document set current_content_id=$2 where id=$1")
                .bind(document)
                .bind(row.id)
                .execute(&mut **tx)
                .await?;
        }
        sqlx::query("update document_upload set target_document_id=$2,content_id=$1 where id=$1")
            .bind(row.id)
            .bind(document)
            .execute(&mut **tx)
            .await?;
        receipt.content_id = Some(row.id);
        if stored_version {
            // The database keeps the replaced version for the upload's `keep_replaced`.
            let replaced = sqlx::query("update document set current_content_id=$2,updated_at=now() where id=$1 and current_content_id=$3 and published_generation is null and deletion_id is null")
                .bind(document).bind(row.id).bind(row.expected_content_id)
                .execute(&mut **tx).await?.rows_affected();
            if replaced != 1 {
                return Err(super::exports::content_changed());
            }
        }
        Ok(receipt)
    }

    pub(crate) async fn fail(&self, id: Uuid, code: &str) -> AppResult<()> {
        // The database runs local and organization reservation accounting.
        sqlx::query("update document_upload set status='failed',error_code=$2,completed_at=clock_timestamp() where id=$1 and status='pending'")
            .bind(id).bind(code).execute(&self.pool).await?;
        Ok(())
    }
}
