// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Immutable document copies share the upload journal, quota and content cleanup.
//! Their owning domain checks access and binds the published document in its transaction.
//!
//! A copy into a drive folder is a new document: the source keeps its place, and the
//! copy is stored, processed and counted like a person's upload of the same bytes. A
//! new version of a drive document takes the same steps into that document
//! (`versions`).
use super::{
    Storage, conflict, dependency_error, exceeded, invalid,
    models::{
        Destination, DocumentCopy, FileMetadata, UploadKind, UploadReceipt, UploadRow, UploadStatus,
    },
    names, unavailable,
    upload::SourceUpload,
};
use crate::{
    auth::CurrentUser,
    authorization::{self, HumanActor},
    db,
    domain::{Permission, Space},
    error::{AppError, AppResult},
    sessions,
};
use axum::http::{HeaderValue, StatusCode};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// The accepted agent action a copy executes: its attempt, its conversation and its
/// agent, named as it was then.
pub(crate) struct Provenance {
    pub action: Uuid,
    pub attempt: i16,
    pub session: Uuid,
    pub agent_instance_id: Uuid,
    pub agent_name: String,
}

impl Provenance {
    /// Refuses a reservation once its attempt no longer executes: holding the proposal's
    /// row until the reservation commits, it serializes with the reconciliation that
    /// fails an attempt with no upload, whatever their timing.
    async fn require_executing(&self, tx: &mut sqlx::PgConnection) -> AppResult<()> {
        let executing = sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from agent_action where id = $1 and attempt = $2
                and status = 'executing' for share)",
        )
        .bind(self.action)
        .bind(self.attempt)
        .fetch_one(tx)
        .await?;
        if !executing {
            return Err(conflict(
                "agent_action_interrupted",
                "This attempt was interrupted; accept the request again to retry",
            ));
        }
        Ok(())
    }
}

/// A copy source: a live document's current, published content, or a kept version.
#[derive(sqlx::FromRow)]
pub(crate) struct Source {
    pub space_id: Uuid,
    pub session_id: Option<Uuid>,
    /// `source`, or `output` for a file produced in a conversation.
    pub purpose: String,
    object_key: String,
    #[sqlx(flatten)]
    pub file: FileMetadata,
}

/// The document `document` a copy or a version may be made of, its current content or its
/// kept `version`: a drive document, or an attachment or produced file of the
/// conversation `session`. Access is the caller's to check.
pub(crate) async fn source_document<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    document: Uuid,
    version: Option<Uuid>,
    session: Option<Uuid>,
) -> AppResult<Source> {
    sqlx::query_as(
        "select d.space_id, d.session_id, d.purpose, c.object_key, d.name, c.mime, c.size, c.sha256
         from document d join document_version c
            on c.document_id = d.id and c.id = coalesce($3, d.current_content_id)
         where d.id = $1
           and ((d.session_id is null and d.purpose = 'source')
             or (d.session_id = $2 and d.purpose in ('source', 'output')))",
    )
    .bind(document)
    .bind(session)
    .bind(version)
    .fetch_optional(ex)
    .await?
    .ok_or(AppError::NotFound)
}

/// A request's identity, from its versioned description: a copy's stored name may carry
/// a number, so a replay is matched by the request, never by the stored name.
pub(super) fn fingerprint(identity: serde_json::Value) -> String {
    format!("{:x}", Sha256::digest(identity.to_string()))
}

pub(crate) struct CopyContent {
    pub id: Uuid,
    pub object_key: String,
    pub file: FileMetadata,
}

impl Storage {
    /// Reserve before transfer. Preview callers reserve zero bytes explicitly.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn reserve_copy(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        actor: &str,
        space: &Space,
        key: Uuid,
        purpose: &str,
        reserved_bytes: i64,
        fingerprint: Option<&str>,
        file: &FileMetadata,
    ) -> AppResult<Option<CopyContent>> {
        self.ensure_budgets(tx, space).await?;
        self.require_cleanup_capacity(&mut **tx).await?;
        let (owner, _) = self.quota(space)?;
        let id = Uuid::new_v4();
        let object_key = format!("{}{id}/input/{}", self.prefix, file.name);
        if object_key.len() > 1024 {
            return Err(invalid(
                "The encoded file name exceeds the object-store key limit.",
            ));
        }
        let inserted = sqlx::query("insert into document_upload(id,request_key,actor,organization_id,space_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,put_pending,purpose,reserved_bytes,request_fingerprint,kind) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',clock_timestamp()+make_interval(secs=>$12),true,$13,$14,$15,'copy') on conflict (actor,request_key) do nothing")
            .bind(id).bind(key).bind(actor).bind(space.organization).bind(space.id).bind(owner)
            .bind(&file.name).bind(&file.mime).bind(file.size).bind(&file.sha256).bind(&object_key)
            .bind(self.config.limits.lease_seconds() as f64).bind(purpose).bind(reserved_bytes).bind(fingerprint)
            .execute(&mut **tx).await?.rows_affected();
        Ok((inserted != 0).then(|| CopyContent {
            id,
            object_key,
            file: file.clone(),
        }))
    }

    /// Accept one verified primary copy and its optional previews atomically with its owner.
    pub(crate) async fn publish_copy(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        actor: &str,
        space: &Space,
        purpose: &str,
        copies: &[&CopyContent],
    ) -> AppResult<Uuid> {
        let primary = copies.first().ok_or_else(super::unavailable)?;
        let id = primary.id;
        let ids: Vec<_> = copies.iter().map(|copy| copy.id).collect();
        let stored = sqlx::query("update document_upload set status='stored',completed_at=clock_timestamp() where id=any($1) and status='pending' and not put_pending and expires_at>clock_timestamp()")
            .bind(&ids).execute(&mut **tx).await?.rows_affected();
        if stored != ids.len() as u64 {
            return Err(conflict(
                "upload_expired",
                "This copy can no longer be published",
            ));
        }
        let (owner, _) = self.quota(space)?;
        sqlx::query("insert into document(id,space_id,name,created_by,quota_owner,purpose) values($1,$2,$3,$4,$5,$6)")
            .bind(id).bind(space.id).bind(&primary.file.name).bind(actor).bind(owner).bind(purpose)
            .execute(&mut **tx).await?;
        for copy in copies {
            let preview = (copy.id != id).then_some(id);
            sqlx::query("insert into document_content(id,document_id,kind,source_content_id,object_key,mime,size,sha256,published_at) values($1,$2,case when $3::uuid is null then 'primary' else 'preview' end,$3,$4,$5,$6,$7,clock_timestamp())")
                .bind(copy.id).bind(id).bind(preview).bind(&copy.object_key).bind(&copy.file.mime)
                .bind(copy.file.size).bind(&copy.file.sha256).execute(&mut **tx).await?;
        }
        // SQL transfers reservations to used bytes and enforces both quota ceilings.
        sqlx::query("update document set current_content_id=$1 where id=$1")
            .bind(id)
            .execute(&mut **tx)
            .await?;
        sqlx::query(
            "update document_upload set target_document_id=$2,content_id=id where id=any($1)",
        )
        .bind(&ids)
        .bind(id)
        .execute(&mut **tx)
        .await?;
        Ok(id)
    }
}

/// What a copy reaches beyond storage: processing, the pods holding drafts, the
/// person's bearer, which alone may export a draft, and the retention a replaced version
/// keeps.
#[derive(Clone, Copy)]
pub struct CopyServices<'a> {
    pub processing: Option<&'a crate::processing::Processing>,
    pub platform: &'a crate::agents::PlatformConfig,
    pub bearer: Option<&'a HeaderValue>,
    pub lifecycle: &'a crate::lifecycle::Lifecycle,
}

/// One of the caller's live conversations.
struct Conversation {
    space: Space,
    runtime_id: String,
}

/// A copy's source, read and checked before any destination write: its bytes spooled
/// under the name the copy asks for, and the organization it belongs to.
pub(super) struct ResolvedSource {
    pub spool: super::Spool,
    /// The name asked for; the spool takes the name the reservation gives it.
    pub name: String,
    pub organization: Uuid,
}

/// Where a copy's bytes go.
#[derive(Clone, Copy)]
pub(super) enum Target {
    /// A new document in this folder.
    Folder(Uuid),
    /// A new version of this document of `folder`; `base`, when given, is the version it
    /// replaces, and another one current by then refuses it.
    Version {
        document: Uuid,
        folder: Uuid,
        base: Option<Uuid>,
    },
}

impl Target {
    fn folder(self) -> Uuid {
        match self {
            Self::Folder(folder) | Self::Version { folder, .. } => folder,
        }
    }

    /// The operation, as a refusal names it.
    fn noun(self) -> &'static str {
        match self {
            Self::Folder(_) => "A copy",
            Self::Version { .. } => "A version",
        }
    }
}

/// One copy request of `actor`, as the steps after its validation see it.
pub(super) struct Copy<'a> {
    pub actor: &'a str,
    pub token: &'a CurrentUser,
    pub key: Uuid,
    pub target: Target,
    /// The requested name in its canonical form; none keeps the source's. A version
    /// asks for its document's name.
    pub name: Option<String>,
    pub fingerprint: String,
    /// A file the person sent as a version is theirs to send again; any other is a copy.
    pub kind: UploadKind,
    /// A new document's processing; a version's follows its document.
    pub profile: Option<crate::processing::models::Profile>,
    /// The agent action the person accepted, which the copy records.
    pub provenance: Option<&'a Provenance>,
}

/// What an earlier request with the same key became.
pub(super) enum Prior {
    /// The key is new.
    None,
    /// The copy is stored: replaying the key answers it.
    Stored(Box<UploadReceipt>),
    /// The last attempt failed: the same key retries it, linked by `retry_of`.
    Failed(Uuid),
}

/// Reservations tried when a concurrent writer takes the chosen name first.
const NAME_ATTEMPTS: usize = 5;

impl DocumentCopy {
    /// The request's shape.
    pub(crate) fn check(&self) -> AppResult<()> {
        if self.source_document_id.is_some() == self.draft.is_some() {
            return Err(invalid("Name exactly one source: a document or a draft."));
        }
        if let Some(draft) = &self.draft {
            draft.validate()?;
            if self.session_id.is_none() {
                return Err(invalid("A draft is copied from its conversation."));
            }
        }
        Ok(())
    }
}

impl Storage {
    /// Copies a document's current bytes, or a conversation's draft, into `folder` as a
    /// new document for `actor`.
    ///
    /// Only the person writes, with their own token. A drive source must be readable by `actor` in the destination's organization; an
    /// attachment, produced file or draft is reached through `session_id`, a conversation
    /// of theirs. The destination needs Write. A name already taken gets the first free
    /// number, `name (2).ext`, also when a concurrent writer takes it first. An agent
    /// action the person accepted passes its `provenance`, which the copy records; no
    /// request can assert it. Replaying `key` answers the stored receipt, and retries the
    /// copy when its last attempt failed; the boolean says whether this call stored it.
    ///
    /// Three steps, none holding a transaction across network IO: resolve and spool the
    /// source within the transfer deadline, reserve the name and quota, then transfer and
    /// publish like an upload.
    pub(crate) async fn copy_to_folder(
        &self,
        person: &HumanActor,
        key: Uuid,
        folder: Uuid,
        request: &DocumentCopy,
        services: CopyServices<'_>,
        provenance: Option<&Provenance>,
    ) -> AppResult<(bool, UploadReceipt)> {
        request.check()?;
        let name = request.name.as_deref().map(names::canonical).transpose()?;
        let copy = Copy {
            actor: person.uid(),
            token: person.token(),
            key,
            target: Target::Folder(folder),
            kind: UploadKind::Copy,
            fingerprint: fingerprint(serde_json::json!([
                "documents.folder_copy.v1",
                folder,
                request.source_document_id,
                request.session_id,
                name,
                request.profile,
                request.draft,
            ])),
            name,
            profile: request.profile,
            provenance,
        };
        let stored = self.copy_from(&copy, request, None, services).await?;
        if stored.0 {
            tracing::info!(target: "fred.security.audit", audit_event="document.copied", source_document_id=?request.source_document_id, draft=?request.draft.as_ref().map(|_| "conversation"), document_id=?stored.1.document_id, space_id=%stored.1.space_id, actor_uid=%copy.actor, agent_instance_id=?provenance.map(|p| p.agent_instance_id), outcome="succeeded", "Document copied");
        }
        Ok(stored)
    }

    /// Copies `request`'s source, or its kept version `version`, as `copy` says: a replay
    /// answers or retries its key, else the source is resolved, then stored.
    pub(super) async fn copy_from(
        &self,
        copy: &Copy<'_>,
        request: &DocumentCopy,
        version: Option<Uuid>,
        services: CopyServices<'_>,
    ) -> AppResult<(bool, UploadReceipt)> {
        let retry_of = match self.copy_replay(copy).await? {
            Prior::Stored(receipt) => return Ok((false, *receipt)),
            Prior::Failed(attempt) => Some(attempt),
            Prior::None => None,
        };
        let _permit = self
            .admit_transfer(copy.profile, services.processing)
            .await?;
        // A resource bound only: an agent action's attempt and its reservation serialize
        // on the proposal's row (`Provenance::require_executing`).
        let source = tokio::time::timeout(
            self.deadline(),
            self.resolve_source(copy, request, version, services),
        )
        .await
        .map_err(|_| exceeded())??;
        self.store_copy(copy, source, retry_of, services).await
    }

    /// Steps 2 and 3 of a resolved source: reserve, retrying when a concurrent writer
    /// took the chosen name, then transfer and publish. The caller holds a transfer slot.
    pub(super) async fn store_copy(
        &self,
        copy: &Copy<'_>,
        mut source: ResolvedSource,
        mut retry_of: Option<Uuid>,
        services: CopyServices<'_>,
    ) -> AppResult<(bool, UploadReceipt)> {
        let mut attempts = 0;
        let row = loop {
            attempts += 1;
            let error = match self
                .reserve_target(copy, &mut source, retry_of, services)
                .await
            {
                Ok(row) => break row,
                Err(error) => error,
            };
            // A concurrent request with the same key may have won; else a concurrent
            // writer took the name, and the next free one is tried.
            match self.copy_replay(copy).await? {
                Prior::Stored(receipt) => return Ok((false, *receipt)),
                _ if attempts == NAME_ATTEMPTS => return Err(error),
                Prior::Failed(attempt) if retry_of != Some(attempt) => retry_of = Some(attempt),
                _ if matches!(
                    error,
                    AppError::Conflict(_)
                        | AppError::Problem {
                            code: "name_conflict",
                            ..
                        }
                ) => {}
                _ => return Err(error),
            }
        };
        self.complete_copy(copy, &row, source, services.processing)
            .await
            .map(|receipt| (true, receipt))
    }

    /// Admission of a new transfer: uploads open, processing ready when a profile is
    /// requested, and a free transfer slot, held until the copy ends.
    pub(super) async fn admit_transfer(
        &self,
        profile: Option<crate::processing::models::Profile>,
        processing: Option<&crate::processing::Processing>,
    ) -> AppResult<tokio::sync::OwnedSemaphorePermit> {
        if !self.config.uploads_enabled {
            return Err(unavailable());
        }
        if profile.is_some() && processing.is_none_or(|p| !p.config.enabled) {
            return Err(crate::processing::unavailable());
        }
        let permit = self.uploads.clone().try_acquire_owned().map_err(|_| {
            AppError::problem(
                StatusCode::TOO_MANY_REQUESTS,
                "transfer_capacity",
                "All document transfer slots are busy",
            )
        })?;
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
        Ok(permit)
    }

    /// Step 1: checks that the person may read the source, then spools its bytes outside
    /// SQL under the requested name, or the source's own. A draft is exported from its pod.
    async fn resolve_source(
        &self,
        copy: &Copy<'_>,
        request: &DocumentCopy,
        version: Option<Uuid>,
        services: CopyServices<'_>,
    ) -> AppResult<ResolvedSource> {
        let actor = copy.actor;
        let conversation = match request.session_id {
            Some(session) => Some(self.conversation(actor, session).await?),
            None => None,
        };
        let (spool, organization) = match (request.source_document_id, &request.draft) {
            (Some(document), _) => {
                let (source, organization) = self
                    .copy_source(actor, document, version, request.session_id)
                    .await?;
                let name = match &copy.name {
                    Some(name) if !names::same_extension(&source.file.name, name) => {
                        return Err(names::extension_changed(copy.target.noun()));
                    }
                    Some(name) => name.clone(),
                    None => source.file.name.clone(),
                };
                let spool = tokio::time::timeout(
                    self.deadline(),
                    self.spool_object(
                        &source.object_key,
                        name,
                        source.file.mime.clone(),
                        source.file.size,
                        &source.file.sha256,
                    ),
                )
                .await
                .map_err(|_| exceeded())??;
                (spool, organization)
            }
            (None, Some(draft)) => {
                let conversation = conversation.as_ref().ok_or(AppError::NotFound)?;
                let session = request.session_id.ok_or(AppError::NotFound)?;
                let name = draft.file_name(copy.name.as_deref(), copy.target.noun())?;
                // Write on the destination first: a person who cannot write there reads
                // that, not why the pod could not export the draft. The reservation
                // checks it again under its lock.
                let space = db::folder(&self.pool, copy.target.folder()).await?.space_id;
                authorization::authorize(&self.pool, actor, space, Permission::Write)
                    .await
                    .map_err(dependency_error)?;
                let endpoint =
                    draft.endpoint(services.platform, &conversation.runtime_id, session, &name)?;
                let spool = draft
                    .export(self, &endpoint, &name, services.bearer)
                    .await?;
                (spool, conversation.space.organization)
            }
            (None, None) => return Err(invalid("Missing source")),
        };
        Ok(ResolvedSource {
            name: spool.name.clone(),
            spool,
            organization,
        })
    }

    /// Step 2: under the shared content guard, rechecks Write on the destination and
    /// reserves the name and the quota in one short transaction: the first free name in a
    /// folder, or the document's own for a version. A retry replaces the failed attempt
    /// `retry_of` of the same request.
    async fn reserve_target(
        &self,
        copy: &Copy<'_>,
        source: &mut ResolvedSource,
        retry_of: Option<Uuid>,
        services: CopyServices<'_>,
    ) -> AppResult<UploadRow> {
        let destination = Destination::Folder(copy.target.folder());
        let space = db::folder(&self.pool, copy.target.folder()).await?.space_id;
        let mut tx = self
            .writer(copy.actor, copy.token, destination, space)
            .await?;
        let space: Space = sqlx::query_as::<_, crate::domain::SpaceRow>(
            "select * from space where id=$1 and deletion_id is null",
        )
        .bind(space)
        .fetch_one(&mut *tx)
        .await?
        .into();
        // Copies stay inside one organization; another one does not exist here.
        if space.organization != source.organization
            || db::folder(&mut *tx, copy.target.folder()).await?.space_id != space.id
        {
            return Err(AppError::NotFound);
        }
        let (destination, target, profile, keep_replaced, superseded) = match copy.target {
            Target::Folder(folder) => {
                crate::knowledge_bases::documents::require_manual_folder(&mut *tx, folder).await?;
                source.spool.name =
                    names::free(&mut tx, space.id, destination, &source.name).await?;
                (destination, None, copy.profile, None, None)
            }
            Target::Version { document, base, .. } => {
                let replaced = super::versions::replaceable(&mut tx, document, base).await?;
                if !names::same_extension(&replaced.name, &source.name) {
                    return Err(names::extension_changed(copy.target.noun()));
                }
                // The run in flight ends first, so the growth it reserved is released
                // before the version reserves its own.
                let superseded = super::versions::supersede(&mut tx, document).await?;
                // An uploaded version keeps its source filename in the receipt, so the
                // device can reselect exactly the file used by its request fingerprint.
                if copy.kind != UploadKind::Upload {
                    source.spool.name = replaced.name;
                }
                let (deletion, _) = services.lifecycle.catalog.resolve(space.id, space.kind);
                // Where the document is now, under its lock: it may have moved since the
                // request, and moves no more until its version is published.
                let folder = replaced.folder_id.ok_or(AppError::NotFound)?;
                (
                    Destination::Folder(folder),
                    Some(document),
                    replaced.profile,
                    Some(deletion.retention.duration()),
                    superseded,
                )
            }
        };
        // A retry gets its own journal key; the request's key reaches it by `retry_of`.
        let attempt = match retry_of {
            Some(_) => Uuid::new_v4(),
            None => copy.key,
        };
        let row = self
            .reserve_source(
                &mut tx,
                &space,
                SourceUpload {
                    actor: copy.actor,
                    key: attempt,
                    destination,
                    file: &source.spool.metadata(),
                    profile,
                    retry_of,
                    target,
                    source: None,
                    fingerprint: Some(&copy.fingerprint),
                    kind: copy.kind,
                    provenance: copy.provenance,
                    keep_replaced,
                },
            )
            .await?;
        if let Some(failed) = retry_of {
            super::upload::supersede(&mut tx, failed, attempt).await?;
        }
        if let Some(provenance) = copy.provenance {
            provenance.require_executing(&mut tx).await?;
        }
        tx.commit().await?;
        if let (Some(operation), Some(document)) = (superseded, target) {
            tracing::info!(operation_id = %operation, document_id = %document,
                upload_id = %row.id, outcome = "superseded",
                "Document processing superseded by a new version");
        }
        Ok(row)
    }

    /// Step 3: transfers the spooled bytes, then publishes the document or its version and
    /// admits its processing like an upload. A failure leaves a failed attempt that the
    /// same key retries.
    async fn complete_copy(
        &self,
        copy: &Copy<'_>,
        row: &UploadRow,
        source: ResolvedSource,
        processing: Option<&crate::processing::Processing>,
    ) -> AppResult<UploadReceipt> {
        // The folder the reservation found, a version's document included.
        let destination = Destination::Folder(row.receipt.folder_id.ok_or_else(unavailable)?);
        // Boxed: inline, this future overflows a 2 MiB test-thread stack in debug builds.
        let outcome = Box::pin(async {
            self.transfer_upload(row.id, &row.object_key, source.spool)
                .await?;
            self.publish(copy.actor, copy.token, destination, row, processing)
                .await
        })
        .await;
        if let Err(error) = &outcome
            && self
                .fail(row.id, super::upload::failure_code(error))
                .await
                .is_err()
        {
            tracing::warn!(operation_id=%row.id, outcome="uncertain", "document copy awaits reconciliation");
        }
        outcome
    }

    /// The last attempt of the copy `key` identifies for `actor`, following the retries
    /// linked by `retry_of`, if any. Another request under the same key is a conflict.
    pub(crate) async fn copy_receipt(
        &self,
        actor: &str,
        key: Uuid,
    ) -> AppResult<Option<(Option<String>, UploadRow)>> {
        #[derive(sqlx::FromRow)]
        struct Attempt {
            request_fingerprint: Option<String>,
            #[sqlx(flatten)]
            row: UploadRow,
        }
        let attempt: Option<Attempt> = sqlx::query_as(concat!(
            "with recursive attempt(id, depth) as (
                select id, 0 from document_upload where actor=$1 and request_key=$2
                union all
                select retry.id, attempt.depth + 1 from attempt
                join document_upload retry on retry.retry_of = attempt.id
             )
             select u.*, ",
            receipt_document!(),
            "
             from attempt join document_upload u using (id)
             order by attempt.depth desc limit 1",
        ))
        .bind(actor)
        .bind(key)
        .fetch_optional(&self.pool)
        .await?;
        Ok(attempt.map(|a| (a.request_fingerprint, a.row)))
    }

    /// What the copy's key already became, if this person used it for the same copy.
    pub(super) async fn copy_replay(&self, copy: &Copy<'_>) -> AppResult<Prior> {
        let Some((prior, row)) = self.copy_receipt(copy.actor, copy.key).await? else {
            return Ok(Prior::None);
        };
        if prior.as_deref() != Some(copy.fingerprint.as_str()) {
            return Err(conflict(
                "idempotency_conflict",
                "This request key identifies another write",
            ));
        }
        Ok(match row.receipt.status {
            UploadStatus::Stored => Prior::Stored(Box::new(row.receipt)),
            UploadStatus::Pending => return Err(super::in_progress()),
            UploadStatus::Failed => Prior::Failed(row.id),
        })
    }

    /// One of `actor`'s live conversations, in a space they still read.
    async fn conversation(&self, actor: &str, session: Uuid) -> AppResult<Conversation> {
        let (space_id, runtime_id): (Uuid, String) = sqlx::query_as(
            "select space_id, runtime_id from session_metadata
             where session_id = $1 and user_id = $2 and deletion_id is null",
        )
        .bind(session)
        .bind(actor)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        let space = sessions::require_owner(&self.pool, actor, space_id, session)
            .await
            .map_err(dependency_error)?;
        Ok(Conversation { space, runtime_id })
    }

    /// The source's content, its current one or its kept `version`, and its organization,
    /// after checking `actor` may read it: a drive document, or a file of their
    /// conversation `session`.
    async fn copy_source(
        &self,
        actor: &str,
        document: Uuid,
        version: Option<Uuid>,
        session: Option<Uuid>,
    ) -> AppResult<(Source, Uuid)> {
        let source = source_document(&self.pool, document, version, session).await?;
        let space = match source.session_id {
            Some(session) => {
                sessions::require_owner(&self.pool, actor, source.space_id, session).await
            }
            None => {
                authorization::authorize(&self.pool, actor, source.space_id, Permission::Read).await
            }
        }
        .map_err(dependency_error)?;
        Ok((source, space.organization))
    }
}
