// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A new version of a drive document: new bytes under the same identity.
//!
//! The document keeps its ID, folder, name and links from processes, conversations and
//! the Wiki. The bytes come like a copy's (`copies`), from an uploaded file, another
//! document, a kept version, or a conversation's draft, and are stored, counted and
//! processed like an upload. A document never processed takes its version at once. Any
//! other keeps its current version, and its search index if it has one, until the
//! version's processing publishes a new index; a failed processing leaves it as it was.
//! The version is processed with its index's profile, or else with that of its latest
//! processing: one that failed, or one in flight, which the version supersedes and whose
//! content never reaches search (`Replaced::profile`). The version replaced stays
//! retrievable for the space's deletion retention period, then its bytes are purged; it
//! counts in no quota meanwhile.

use axum::{extract::Multipart, response::Response};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    Storage,
    copies::{Copy, CopyServices, Prior, Provenance, ResolvedSource, Target, fingerprint},
    dependency_error,
    models::{DocumentVersion, NewVersion, UploadKind, UploadReceipt},
};
use crate::{
    authorization::{self, HumanActor},
    domain::{Permission, Space},
    error::{AppError, AppResult},
    processing::models::Profile,
};

/// A drive document as a new version finds it.
#[derive(sqlx::FromRow)]
pub(super) struct Replaced {
    pub folder_id: Option<Uuid>,
    /// The name the version is stored under.
    pub name: String,
    pub current_content_id: Uuid,
    /// The profile a version is processed with: that of the processing that published
    /// its search index, or else of its latest processing, whatever became of it; none
    /// for a document never processed, whose version is stored only.
    pub profile: Option<Profile>,
    /// Another version on its way (`document_version_pending`).
    version_pending: bool,
    /// An inclusion command not yet confirmed, which a version's publication cannot follow.
    retrievable_pending: bool,
}

/// The live drive document a version replaces, read as `Replaced`.
macro_rules! replaced {
    () => {
        "select d.folder_id, d.name, d.current_content_id, coalesce(p.profile, l.profile) as profile,
            document_version_pending(d.id) as version_pending, d.retrievable_pending
         from document d left join generation g on g.id = d.published_generation
         left join document_processing p on p.id = g.processing_id
         left join lateral (select profile from document_processing where document_id = d.id
            order by created_at desc, id desc limit 1) l on true
         where d.id = $1 and d.deletion_id is null and d.session_id is null
            and d.purpose = 'source' and d.current_content_id is not null"
    };
}

/// Reads the live drive document `id`, row-locked with `lock`.
pub(super) async fn replaced(db: &mut PgConnection, id: Uuid, lock: bool) -> AppResult<Replaced> {
    let sql = if lock {
        concat!(replaced!(), " for update of d")
    } else {
        replaced!()
    };
    sqlx::query_as(sql)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

/// The document a version can replace now, locked in the version's reservation: not
/// managed by a knowledge base, with `base` still current when given, no other version
/// on its way and no inclusion command unconfirmed. Processing in flight does not
/// hold it: the reservation supersedes that run (`supersede`).
pub(super) async fn replaceable(
    db: &mut PgConnection,
    id: Uuid,
    base: Option<Uuid>,
) -> AppResult<Replaced> {
    // The content lock order (`super::lock_content`): the run in flight, then the document.
    sqlx::query(
        "select id from document_processing where document_id = $1
            and status in ('pending', 'running') for update",
    )
    .bind(id)
    .execute(&mut *db)
    .await?;
    let document = replaced(db, id, true).await?;
    crate::knowledge_bases::documents::require_manual_document(&mut *db, id).await?;
    if base.is_some_and(|base| base != document.current_content_id) {
        return Err(super::conflict(
            "content_changed",
            "The document has another current version now",
        ));
    }
    if document.version_pending {
        return Err(crate::processing::conflict("version_pending"));
    }
    if document.retrievable_pending {
        return Err(crate::processing::conflict("retrieval_pending"));
    }
    Ok(document)
}

/// Ends the processing in flight on document `id`, in the reservation of the version
/// that supersedes it, and returns it. Its outcome is final, so it never publishes: its
/// candidate content and outputs are cleaned like a failed run's, and a delivered run's
/// workflow is cancelled by the dispatcher.
pub(super) async fn supersede(tx: &mut PgConnection, id: Uuid) -> AppResult<Option<Uuid>> {
    let superseded = sqlx::query_scalar(
        "update document_processing set status = 'failed', error_code = 'superseded',
            completed_at = clock_timestamp(), revision = revision + 1,
            cancel_due_at = case when first_dispatch_at is not null then clock_timestamp() end
         where document_id = $1 and status in ('pending', 'running') returning id",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if superseded.is_some() {
        // Sent on commit: the dispatcher cancels the workflow without waiting for its poll.
        sqlx::query("select pg_notify($1, '')")
            .bind(crate::processing::dispatch::WAKE_CHANNEL)
            .execute(&mut *tx)
            .await?;
    }
    Ok(superseded)
}

impl Storage {
    /// The document `id` that `person` may add a version to, its space, and where the
    /// version goes, before any byte is read; the reservation checks what may replace it.
    async fn version_target(
        &self,
        person: &HumanActor,
        id: Uuid,
        base: Option<Uuid>,
    ) -> AppResult<(Replaced, Space, Target)> {
        let document = replaced(&mut *self.pool.acquire().await?, id, false).await?;
        let folder = document.folder_id.ok_or(AppError::NotFound)?;
        let space = crate::db::folder(&self.pool, folder).await?.space_id;
        let space = authorization::authorize(&self.pool, person.uid(), space, Permission::Write)
            .await
            .map_err(dependency_error)?;
        let target = Target::Version {
            document: id,
            folder,
            base,
        };
        Ok((document, space, target))
    }

    /// Adds a version of the drive document `id` for `person`, from a document, a kept
    /// version or a conversation's draft, which `person` must read, as a copy does.
    ///
    /// The person needs Write on the document's space. With `source.replaces`, the version
    /// replaces that version only. An agent action the person accepted passes its `provenance`.
    /// Replaying `key` answers the stored receipt, or retries a failed attempt.
    pub(crate) async fn add_version(
        &self,
        person: &HumanActor,
        key: Uuid,
        id: Uuid,
        source: &NewVersion,
        services: CopyServices<'_>,
        provenance: Option<&Provenance>,
    ) -> AppResult<(bool, UploadReceipt)> {
        let request = source.copy();
        request.check()?;
        if source.version_id.is_some() && source.source_document_id != Some(id) {
            return Err(super::invalid(
                "A version is restored from its own document.",
            ));
        }
        let (document, _, target) = self.version_target(person, id, source.replaces).await?;
        let copy = Copy {
            actor: person.uid(),
            token: person.token(),
            key,
            target,
            name: Some(document.name),
            fingerprint: fingerprint(serde_json::json!(["documents.version.v1", id, source])),
            kind: UploadKind::Copy,
            profile: document.profile,
            provenance,
        };
        let stored = self
            .copy_from(&copy, &request, source.version_id, services)
            .await?;
        if stored.0 {
            audit(person, &stored.1, provenance);
        }
        Ok(stored)
    }

    /// Adds an uploaded file as a version of the drive document `id`, like `add_version`.
    pub(crate) async fn add_version_file(
        &self,
        person: &HumanActor,
        key: Uuid,
        id: Uuid,
        multipart: Multipart,
        services: CopyServices<'_>,
    ) -> AppResult<(bool, UploadReceipt)> {
        let (document, space, target) = self.version_target(person, id, None).await?;
        let _permit = self
            .admit_transfer(document.profile, services.processing)
            .await?;
        let spool = tokio::time::timeout(self.deadline(), self.spool(multipart))
            .await
            .map_err(|_| super::exceeded())??;
        let copy = Copy {
            actor: person.uid(),
            token: person.token(),
            key,
            target,
            name: Some(document.name),
            kind: UploadKind::Upload,
            fingerprint: fingerprint(serde_json::json!([
                "documents.version_file.v1",
                id,
                spool.name,
                spool.size,
                spool.sha256(),
            ])),
            profile: document.profile,
            provenance: None,
        };
        let retry_of = match self.copy_replay(&copy).await? {
            Prior::Stored(receipt) => return Ok((false, *receipt)),
            Prior::Failed(attempt) => Some(attempt),
            Prior::None => None,
        };
        let source = ResolvedSource {
            name: spool.name.clone(),
            spool,
            organization: space.organization,
        };
        let stored = self.store_copy(&copy, source, retry_of, services).await?;
        if stored.0 {
            audit(person, &stored.1, None);
        }
        Ok(stored)
    }

    /// The versions of the drive document `id` that `actor` reads, newest first.
    pub async fn versions(&self, actor: &str, id: Uuid) -> AppResult<Vec<DocumentVersion>> {
        let document = crate::db::document(&self.pool, id).await?;
        authorization::authorize(&self.pool, actor, document.space_id, Permission::Read)
            .await
            .map_err(dependency_error)?;
        Ok(sqlx::query_as(
            "select v.id, v.size, v.mime, v.sha256, v.published_at as added_at, v.current,
                coalesce(u.actor, d.created_by) as added_by, u.agent_name,
                case when not v.current then v.cleanup_after end as kept_until
             from document_version v join document d on d.id = v.document_id
             left join document_upload u on u.content_id = v.id
             where v.document_id = $1 order by v.published_at desc, v.id desc limit 50",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?)
    }

    /// The bytes of the kept version `version` of the drive document `id`, for `actor`.
    pub async fn version_content(
        &self,
        actor: &str,
        id: Uuid,
        version: Uuid,
    ) -> AppResult<Response> {
        let document = crate::db::document(&self.pool, id).await?;
        authorization::authorize(&self.pool, actor, document.space_id, Permission::Read)
            .await
            .map_err(dependency_error)?;
        let (key, size, sha256): (String, i64, String) = sqlx::query_as(
            "select object_key, size, sha256 from document_version where id = $1 and document_id = $2",
        )
        .bind(version)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        self.stream_content(version, &key, &document.name, size, &sha256)
            .await
    }
}

fn audit(person: &HumanActor, receipt: &UploadReceipt, provenance: Option<&Provenance>) {
    tracing::info!(target: "fred.security.audit", audit_event = "document.version_added",
        document_id = ?receipt.document_id, content_id = ?receipt.content_id,
        space_id = %receipt.space_id, actor_uid = %person.uid(),
        agent_instance_id = ?provenance.map(|p| p.agent_instance_id), outcome = "succeeded",
        "Document version added");
}
