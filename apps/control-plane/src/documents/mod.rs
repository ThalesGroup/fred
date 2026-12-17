// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Original storage and upload recovery, with optional atomic processing intent.
/// The document an upload's receipt names: the new document once stored, or the document
/// a version targets, whatever its status, so a failed version is retried on it.
macro_rules! receipt_document {
    () => {
        "case when status = 'stored' or expected_content_id is not null
            then target_document_id end as document_id"
    };
}

/// An upload's receipt, read with the document it names.
macro_rules! receipt {
    () => {
        concat!("select *, ", receipt_document!(), " from document_upload")
    };
}

pub mod activity;
mod cleanup;
pub mod config;
pub mod conversation;
pub(crate) mod copies;
pub(crate) mod exports;
pub mod http;
pub(crate) mod mcp;
pub mod models;
pub mod moves;
pub(crate) mod names;
pub mod object_store;
pub mod powerpoint;
mod reads;
pub mod rename;
mod upload;
mod versions;
pub(crate) use upload::{SourceUpload, Spool, exceeded, in_progress, replayed, token_current};

use crate::{
    domain::Permission,
    domain::{Space, SpaceKind},
    error::{AppError, AppResult},
};
use anyhow::{Context, Result, ensure};
use axum::http::StatusCode;
use config::ContentConfig;
use object_store::ObjectStore;
use sqlx::{PgPool, Postgres, Transaction};
use std::{sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use uuid::Uuid;

/// Drive mutations require a space writer; attachments require their live conversation's owner.
pub(crate) async fn authorized_mutation(
    pool: &PgPool,
    actor: &str,
    space_id: Uuid,
    session_id: Option<Uuid>,
) -> AppResult<Transaction<'static, Postgres>> {
    match session_id {
        Some(session) => crate::sessions::lock_owner(pool, actor, space_id, session).await,
        None => crate::spaces::authorized_mutation(pool, actor, space_id, Permission::Write)
            .await
            .map(|(tx, _)| tx),
    }
}

pub struct Storage {
    pub(crate) pool: PgPool,
    pub(crate) terms: Option<String>,
    pub config: ContentConfig,
    pub objects: ObjectStore,
    pub(crate) prefix: String,
    pub(crate) uploads: Arc<Semaphore>,
    pub(crate) downloads: Arc<Semaphore>,
    pub(crate) temp: tempfile::TempDir,
    _temp_lock: std::fs::File,
}

impl Storage {
    /// Initialize the namespace before serving; a fresh database never adopts old keys.
    pub async fn start(
        pool: &PgPool,
        terms: Option<String>,
        config: ContentConfig,
        access: String,
        secret: String,
    ) -> Result<Arc<Self>> {
        config.validate()?;
        let objects = ObjectStore::new(&config, access, secret)?;
        objects.validate_bucket().await?;
        sqlx::query("insert into document_storage(singleton,namespace,endpoint,bucket,prefix) values (true,$1,$2,$3,$4) on conflict do nothing")
            .bind(Uuid::new_v4()).bind(&config.endpoint).bind(&config.bucket).bind(&config.prefix).execute(pool).await?;
        sqlx::query("insert into document_storage_inventory default values on conflict do nothing")
            .execute(pool)
            .await?;
        let (namespace, endpoint, bucket, prefix): (Uuid, String, String, String) = sqlx::query_as(
            "select namespace,endpoint,bucket,prefix from document_storage where singleton",
        )
        .fetch_one(pool)
        .await?;
        ensure!(
            endpoint == config.endpoint && bucket == config.bucket && prefix == config.prefix,
            "content storage configuration does not match the database namespace"
        );
        let temp_root = std::path::Path::new(&config.temp_dir).join("private");
        let (temp, lock) = tokio::task::spawn_blocking(move || -> Result<_> {
            use std::os::unix::fs::PermissionsExt;
            std::fs::create_dir_all(&temp_root)?;
            ensure!(
                !std::fs::symlink_metadata(&temp_root)?
                    .file_type()
                    .is_symlink(),
                "content temp directory cannot be a symlink"
            );
            std::fs::set_permissions(&temp_root, std::fs::Permissions::from_mode(0o700))?;
            let setup = std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(std::path::Path::new(&temp_root).join("startup.lock"))?;
            setup.lock()?;
            for entry in std::fs::read_dir(&temp_root)? {
                let entry = entry?;
                if !entry.file_name().to_string_lossy().starts_with("replica-")
                    || !entry.file_type()?.is_dir()
                {
                    continue;
                }
                match std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(entry.path().join("lease"))
                {
                    Ok(file) if file.try_lock().is_ok() => std::fs::remove_dir_all(entry.path())?,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        std::fs::remove_dir_all(entry.path())?
                    }
                    Err(error) => return Err(error.into()),
                    _ => {}
                }
            }
            let dir = tempfile::Builder::new()
                .prefix("replica-")
                .tempdir_in(&temp_root)?;
            let lock = std::fs::File::create(dir.path().join("lease"))?;
            lock.lock()?;
            Ok((dir, lock))
        })
        .await
        .context("content spool initialization failed")??;
        Ok(Arc::new(Self {
            pool: pool.clone(),
            terms,
            prefix: if prefix.is_empty() {
                prefix
            } else {
                format!("{prefix}/")
            },
            uploads: Arc::new(Semaphore::new(config.limits.uploads as usize)),
            downloads: Arc::new(Semaphore::new(config.limits.downloads as usize)),
            config,
            objects: objects.with_original_owner(namespace),
            temp,
            _temp_lock: lock,
        }))
    }

    pub(crate) async fn require_cleanup_capacity<'e>(
        &self,
        ex: impl sqlx::PgExecutor<'e>,
    ) -> AppResult<()> {
        let backlog: i64 = sqlx::query_scalar("select coalesce((select sum(size) from document_content where cleaned_at is null and cleanup_after<=clock_timestamp()),0)::bigint + coalesce((select sum(size) from document_upload where status='failed' and cleaned_at is null),0)::bigint + coalesce((select sum(size) from powerpoint_file where status='retired' and cleaned_at is null),0)::bigint + coalesce((select sum(size) from avatar where status<>'active'),0)::bigint + coalesce((select orphan_bytes from document_storage_inventory where singleton),0)").fetch_one(ex).await?;
        if backlog >= self.config.limits.cleanup_backlog_bytes {
            return Err(unavailable());
        }
        Ok(())
    }

    /// Provision counters in the same order as every delta: organization, then local.
    pub(crate) async fn ensure_budgets(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        space: &Space,
    ) -> AppResult<()> {
        let (owner, limit) = self.quota(space)?;
        for (id, scope, limit) in [
            (
                space.organization,
                "organization_total",
                self.config
                    .limits
                    .organization_total_bytes
                    .unwrap_or(i64::MAX),
            ),
            (owner, "local", limit),
        ] {
            sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,$2,$3,0,0) on conflict(space_id,scope) do nothing")
                .bind(id).bind(scope).bind(limit).execute(&mut **tx).await?;
        }
        Ok(())
    }

    pub(crate) fn quota(&self, space: &Space) -> AppResult<(Uuid, i64)> {
        Ok(match space.kind {
            SpaceKind::Personal => (space.id, self.config.limits.personal_bytes),
            SpaceKind::Organization => (space.id, self.config.limits.organization_bytes),
            SpaceKind::Team => (space.id, self.config.limits.team_bytes),
            SpaceKind::Project => (
                space.parent_id.ok_or_else(unavailable)?,
                self.config.limits.team_bytes,
            ),
        })
    }

    pub(crate) fn idle(&self) -> Duration {
        Duration::from_secs(self.config.limits.idle_seconds)
    }
    pub(crate) fn deadline(&self) -> Duration {
        Duration::from_secs(self.config.limits.transfer_seconds)
    }

    pub(crate) fn original_id(&self, key: &str) -> Option<Uuid> {
        let mut parts = key.strip_prefix(&self.prefix)?.split('/');
        let id = Uuid::parse_str(parts.next()?).ok()?;
        if parts.next()? != "input" || parts.next()?.is_empty() || parts.next().is_some() {
            return None;
        }
        Some(id)
    }
}

pub(crate) fn unavailable() -> AppError {
    AppError::problem(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_unavailable",
        "Document storage is temporarily unavailable",
    )
}
pub(crate) fn conflict(
    code: &'static str,
    detail: impl Into<std::borrow::Cow<'static, str>>,
) -> AppError {
    AppError::problem(StatusCode::CONFLICT, code, detail)
}
/// A change to a space's documents or folders, audited once its transaction committed:
/// the same event whether the person made it or accepted an agent's card.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Change {
    DocumentRenamed { document: Uuid },
    DocumentMoved { document: Uuid, folder: Uuid },
    FolderMoved { folder: Uuid, parent: Option<Uuid> },
    DocumentDeleted { document: Uuid, operation: Uuid },
    FolderDeleted { folder: Uuid, operation: Uuid },
}

impl Change {
    /// Logs the committed change by `actor` in `space`, with the agent whose action they
    /// accepted, if any.
    pub(crate) fn audit(self, space: Uuid, actor: &str, agent: Option<Uuid>) {
        macro_rules! audit {
            ($event:literal, $message:literal, $($fields:tt)*) => {
                tracing::info!(target: "fred.security.audit", audit_event = $event,
                    space_id = %space, actor_uid = actor, agent_instance_id = ?agent,
                    outcome = "succeeded", $($fields)*, $message)
            };
        }
        match self {
            Self::DocumentRenamed { document } => {
                audit!("document.renamed", "Document renamed", document_id = %document)
            }
            Self::DocumentMoved { document, folder } => audit!("document.moved",
                "Document moved", document_id = %document, folder_id = %folder),
            Self::FolderMoved { folder, parent } => audit!("folder.moved", "Folder moved",
                folder_id = %folder, parent_id = ?parent),
            Self::DocumentDeleted {
                document,
                operation,
            } => audit!("deletion.accepted",
                "Document deletion accepted", target_kind = "document",
                operation_id = %operation, document_id = %document),
            Self::FolderDeleted { folder, operation } => audit!("deletion.accepted",
                "Folder deletion accepted", target_kind = "folder", operation_id = %operation,
                folder_id = %folder),
        }
    }
}

/// Live drive document `id` of `space`, row-locked for a change of its name or place:
/// its folder, its name, and whether work in flight carries them
/// (`document_placement_busy`). One a knowledge base manages is refused; one in no folder
/// is not a drive document.
pub(crate) async fn drive_document(
    tx: &mut sqlx::PgConnection,
    space: Uuid,
    id: Uuid,
) -> AppResult<(Uuid, String, bool)> {
    let document = sqlx::query_as(
        "select folder_id, name, document_placement_busy(id) from document where id=$1
         and space_id=$2 and deletion_id is null and session_id is null and purpose='source'
         and folder_id is not null and current_content_id is not null for update",
    )
    .bind(id)
    .bind(space)
    .fetch_one(&mut *tx)
    .await?;
    crate::knowledge_bases::documents::require_manual_document(&mut *tx, id).await?;
    Ok(document)
}

/// Whether work in flight carries document `id`'s current content (`document_busy`).
pub(crate) async fn busy<'e>(ex: impl sqlx::PgExecutor<'e>, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar("select document_busy($1)")
        .bind(id)
        .fetch_one(ex)
        .await?)
}
/// Locks document `id` before a change of its content moves bytes between its storage
/// budgets. Content changes lock in one order: the document's processing in flight, the
/// document, then the budgets, which the accounting triggers update. A version's
/// reservation, its storage and a publication so never wait for each other in a cycle.
pub(crate) async fn lock_content(db: &mut sqlx::PgConnection, id: Uuid) -> AppResult<()> {
    sqlx::query("select 1 from document where id = $1 for update")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}
pub(crate) fn invalid(detail: &'static str) -> AppError {
    AppError::problem(StatusCode::UNPROCESSABLE_ENTITY, "invalid_fields", detail)
}

pub(crate) fn dependency_error(error: AppError) -> AppError {
    match error {
        AppError::Internal(_) => unavailable(),
        other => other,
    }
}
