// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Immutable document copies share the upload journal, quota and content cleanup.
//! Their owning domain checks access and binds the published document in its transaction.
//!
//! A copy into a drive folder is a new document: the source keeps its place, and the
//! copy is stored, processed and counted like a person's upload of the same bytes.
use super::{
    Storage, conflict, dependency_error, exceeded, invalid,
    models::{Destination, DocumentCopy, FileMetadata, UploadReceipt, UploadRow},
    unavailable,
    upload::{SourceUpload, name, replayed},
};
use crate::{
    auth::CurrentUser,
    authorization, db,
    domain::{Permission, Space},
    error::{AppError, AppResult},
    sessions,
};
use axum::http::{HeaderValue, StatusCode};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// Numbered names tried for a copy before the folder counts as full of that name.
const NUMBERED_NAMES: u32 = 100;

/// The conversation a copy came from and its agent, named as it was then.
pub(crate) struct Provenance {
    pub session: Uuid,
    pub agent_instance_id: Uuid,
    pub agent_name: String,
}

/// A copy source: a live document's current, published content.
#[derive(sqlx::FromRow)]
struct Source {
    space_id: Uuid,
    session_id: Option<Uuid>,
    object_key: String,
    #[sqlx(flatten)]
    file: FileMetadata,
}

/// `report.pdf` numbered `report (2).pdf`; the stem shortens to keep 255 characters.
fn numbered(name: &str, number: u32) -> String {
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    let suffix = format!(" ({number}){extension}");
    let room = 255_usize.saturating_sub(suffix.chars().count());
    let stem: String = stem.chars().take(room).collect();
    format!("{}{suffix}", stem.trim_end())
}

/// Versioned request identity: the stored name may carry a number, the request does not.
fn fingerprint(folder: Uuid, request: &DocumentCopy, name: Option<&str>) -> String {
    let identity = serde_json::json!([
        "documents.folder_copy.v1",
        folder,
        request.source_document_id,
        request.session_id,
        name,
        request.profile,
        request.draft,
        request.tool_call_id,
    ]);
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
        let inserted = sqlx::query("insert into document_upload(id,request_key,actor,organization_id,space_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,put_pending,purpose,reserved_bytes,request_fingerprint) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',clock_timestamp()+make_interval(secs=>$12),true,$13,$14,$15) on conflict (actor,request_key) do nothing")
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

/// The key of an agent's action accepted on its approval card: the card writes with it,
/// and the agent's tool reads the outcome by it after the run resumes.
pub fn agent_action_key(session: Uuid, tool_call: &str) -> Uuid {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("fred:agent-action:{session}:{tool_call}").as_bytes(),
    )
}

/// What a copy reaches beyond storage: processing, the pods holding drafts, and the
/// person's bearer, which alone may export a draft.
#[derive(Clone, Copy)]
pub struct CopyServices<'a> {
    pub processing: Option<&'a crate::processing::Processing>,
    pub platform: &'a crate::agents::PlatformConfig,
    pub bearer: Option<&'a HeaderValue>,
}

/// One of the caller's live conversations, with its agent named as it is now.
struct Conversation {
    space: Space,
    runtime_id: String,
    agent_instance_id: Uuid,
    agent_name: String,
}

fn outside_conversation_space() -> AppError {
    AppError::problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "outside_conversation_space",
        "An agent's action stays in its conversation's space",
    )
}

impl Storage {
    /// Copies a document's current bytes, or a conversation's draft, into `folder` as a
    /// new document for `actor`.
    ///
    /// `token` authenticates the caller: the person, or a workload acting for them.
    /// A drive source must be readable by `actor` in the destination's organization; an
    /// attachment, produced file or draft is reached through `session_id`, a conversation
    /// of theirs. The destination needs Write. A name already taken gets the first free
    /// number, `name (2).ext`. With `tool_call_id`, the copy is an agent's action the person
    /// accepted: it stays in the conversation's space and records its agent. Replaying
    /// `key` answers the stored receipt; the boolean says whether this call created it.
    pub async fn copy_to_folder(
        &self,
        actor: &str,
        token: &CurrentUser,
        key: Uuid,
        folder: Uuid,
        request: &DocumentCopy,
        services: CopyServices<'_>,
    ) -> AppResult<(bool, UploadReceipt)> {
        if usize::from(request.source_document_id.is_some()) + usize::from(request.draft.is_some())
            != 1
        {
            return Err(invalid("Name exactly one source: a document or a draft."));
        }
        if let Some(draft) = &request.draft {
            draft.validate()?;
            if request.session_id.is_none() {
                return Err(invalid("A draft is copied from its conversation."));
            }
        }
        if let Some(call) = request.tool_call_id.as_deref() {
            let session = request
                .session_id
                .ok_or_else(|| invalid("An agent's action names its conversation."))?;
            if !(1..=256).contains(&call.chars().count()) || call.chars().any(char::is_control) {
                return Err(invalid("Invalid tool call."));
            }
            if key != agent_action_key(session, call) {
                return Err(AppError::problem(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "agent_action_key",
                    "An agent's action is written with its tool call's key",
                ));
            }
        }
        let processing = services.processing;
        let wanted = request.name.as_deref().map(name).transpose()?;
        let fingerprint = fingerprint(folder, request, wanted.as_deref());
        if let Some(receipt) = self.copy_replay(actor, key, &fingerprint).await? {
            return Ok((false, receipt));
        }
        if !self.config.uploads_enabled {
            return Err(unavailable());
        }
        if request.profile.is_some() && processing.is_none_or(|p| !p.config.enabled) {
            return Err(crate::processing::unavailable());
        }
        let _permit = self.uploads.clone().try_acquire_owned().map_err(|_| {
            AppError::problem(
                StatusCode::TOO_MANY_REQUESTS,
                "transfer_capacity",
                "All document transfer slots are busy",
            )
        })?;
        let conversation = match request.session_id {
            Some(session) => Some(self.conversation(actor, session).await?),
            None => None,
        };
        let agent = request.tool_call_id.is_some();
        let provenance = match (&conversation, request.session_id) {
            (Some(conversation), Some(session)) if agent => Some(Provenance {
                session,
                agent_instance_id: conversation.agent_instance_id,
                agent_name: conversation.agent_name.clone(),
            }),
            _ => None,
        };
        if request.profile.is_some() {
            Box::pin(
                processing
                    .ok_or_else(crate::processing::unavailable)?
                    .derived
                    .validate_bucket(),
            )
            .await
            .map_err(|_| crate::processing::unavailable())?;
        }
        let (mut spool, organization) = match (request.source_document_id, &request.draft) {
            (Some(document), _) => {
                let (source, organization) = self
                    .copy_source(actor, document, request.session_id)
                    .await?;
                if agent
                    && conversation
                        .as_ref()
                        .is_some_and(|c| c.space.id != source.space_id)
                {
                    return Err(outside_conversation_space());
                }
                let wanted = match wanted {
                    Some(wanted) => {
                        if super::rename::extension(&wanted)
                            != super::rename::extension(&source.file.name)
                        {
                            return Err(AppError::problem(
                                StatusCode::UNPROCESSABLE_ENTITY,
                                "extension_changed",
                                "A copy keeps the file extension",
                            ));
                        }
                        wanted
                    }
                    None => source.file.name.clone(),
                };
                let spool = tokio::time::timeout(
                    self.deadline(),
                    self.spool_object(
                        &source.object_key,
                        wanted,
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
                let name = draft.file_name(wanted.as_deref())?;
                let endpoint =
                    draft.endpoint(services.platform, &conversation.runtime_id, session, &name)?;
                let spool = draft
                    .export(self, &endpoint, &name, services.bearer)
                    .await?;
                (spool, conversation.space.organization)
            }
            (None, None) => return Err(invalid("Missing source")),
        };
        let wanted = spool.name.clone();
        let destination = Destination::Folder(folder);
        let reserved = async {
            let space = db::folder(&self.pool, folder).await?.space_id;
            let mut tx = self.writer(actor, token, destination, space).await?;
            let space: Space = sqlx::query_as::<_, crate::domain::SpaceRow>(
                "select * from space where id=$1 and deletion_id is null",
            )
            .bind(space)
            .fetch_one(&mut *tx)
            .await?
            .into();
            // Copies stay inside one organization; another one does not exist here.
            if space.organization != organization
                || db::folder(&mut *tx, folder).await?.space_id != space.id
            {
                return Err(AppError::NotFound);
            }
            if agent
                && conversation
                    .as_ref()
                    .is_some_and(|c| c.space.id != space.id)
            {
                return Err(outside_conversation_space());
            }
            crate::knowledge_bases::documents::require_manual_folder(&mut *tx, folder).await?;
            spool.name = free_name(&mut tx, space.id, folder, &wanted).await?;
            let row = self
                .reserve_source(
                    &mut tx,
                    &space,
                    SourceUpload {
                        actor,
                        key,
                        destination,
                        file: &spool,
                        profile: request.profile,
                        retry_of: None,
                        target: None,
                        source: None,
                        fingerprint: Some(&fingerprint),
                        provenance: provenance.as_ref(),
                    },
                )
                .await?;
            tx.commit().await?;
            Ok(row)
        }
        .await;
        let row: UploadRow = match reserved {
            Ok(row) => row,
            // A concurrent request with the same key won the reservation.
            Err(error) => {
                return match self.copy_replay(actor, key, &fingerprint).await? {
                    Some(receipt) => Ok((false, receipt)),
                    None => Err(error),
                };
            }
        };
        // Boxed: inline, this future overflows a 2 MiB test-thread stack in debug builds.
        let outcome = Box::pin(async {
            self.transfer_upload(row.id, &row.object_key, spool).await?;
            self.publish(actor, token, destination, &row, processing)
                .await
        })
        .await;
        match outcome {
            Ok(receipt) => {
                tracing::info!(target: "fred.security.audit", audit_event="document.copied", operation_id=%row.id, source_document_id=?request.source_document_id, draft=?request.draft.as_ref().map(|_| "conversation"), space_id=%row.receipt.space_id, actor_uid=%actor, agent_instance_id=?provenance.as_ref().map(|p| p.agent_instance_id), outcome="succeeded", "Document copied");
                Ok((true, receipt))
            }
            Err(error) => {
                if self.fail(row.id, "copy_interrupted").await.is_err() {
                    tracing::warn!(operation_id=%row.id, outcome="uncertain", "document copy awaits reconciliation");
                }
                Err(error)
            }
        }
    }

    /// The stored receipt of `key`, if this person already used it for the same copy.
    async fn copy_replay(
        &self,
        actor: &str,
        key: Uuid,
        fingerprint: &str,
    ) -> AppResult<Option<UploadReceipt>> {
        #[derive(sqlx::FromRow)]
        struct Prior {
            request_fingerprint: Option<String>,
            #[sqlx(flatten)]
            row: UploadRow,
        }
        let prior: Option<Prior> = sqlx::query_as(
            "select *, case when status='stored' then id end as document_id
             from document_upload where actor=$1 and request_key=$2",
        )
        .bind(actor)
        .bind(key)
        .fetch_optional(&self.pool)
        .await?;
        let Some(Prior {
            request_fingerprint: prior,
            row,
        }) = prior
        else {
            return Ok(None);
        };
        if prior.as_deref() != Some(fingerprint) {
            return Err(conflict(
                "idempotency_conflict",
                "This request key identifies another write",
            ));
        }
        replayed(row.receipt.status)?;
        Ok(Some(row.receipt))
    }

    /// One of `actor`'s live conversations, in a space they still read.
    async fn conversation(&self, actor: &str, session: Uuid) -> AppResult<Conversation> {
        let (space_id, runtime_id, agent_instance_id, agent_name): (Uuid, String, Uuid, String) =
            sqlx::query_as(
                "select space_id, runtime_id, agent_instance_id, agent_display_name
                 from session_metadata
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
        Ok(Conversation {
            space,
            runtime_id,
            agent_instance_id,
            agent_name,
        })
    }

    /// The source's current content and organization, after checking `actor` may read it:
    /// a drive document, or a file of their conversation `session`.
    async fn copy_source(
        &self,
        actor: &str,
        document: Uuid,
        session: Option<Uuid>,
    ) -> AppResult<(Source, Uuid)> {
        let source: Source = sqlx::query_as(
            "select d.space_id, d.session_id, c.object_key, d.name, c.mime, c.size, c.sha256
             from document d join document_content c on c.id = d.current_content_id
             where d.id = $1 and d.deletion_id is null
               and c.published_at is not null and c.cleaned_at is null
               and ((d.session_id is null and d.purpose = 'source')
                 or (d.session_id = $2 and d.purpose in ('source', 'output')))",
        )
        .bind(document)
        .bind(session)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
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

/// The wanted name, or the first numbered one free in the folder, documents and pending
/// uploads alike. The unique index on pending names arbitrates a concurrent writer.
async fn free_name(
    tx: &mut Transaction<'_, Postgres>,
    space: Uuid,
    folder: Uuid,
    wanted: &str,
) -> AppResult<String> {
    let candidates: Vec<String> = std::iter::once(wanted.to_owned())
        .chain((2..=NUMBERED_NAMES).map(|number| numbered(wanted, number)))
        .collect();
    let taken: Vec<String> = sqlx::query_scalar(
        "select name from document where purpose='source' and deletion_id is null and space_id=$1
            and folder_id=$2 and session_id is null and name=any($3)
         union select name from document_upload where purpose='source' and status='pending'
            and space_id=$1 and folder_id=$2 and session_id is null and name=any($3)",
    )
    .bind(space)
    .bind(folder)
    .bind(&candidates)
    .fetch_all(&mut **tx)
    .await?;
    candidates
        .into_iter()
        .find(|candidate| !taken.contains(candidate))
        .ok_or_else(|| {
            conflict(
                "name_conflict",
                "This folder already holds too many documents with this name",
            )
        })
}

#[cfg(test)]
mod tests {
    use super::numbered;

    #[test]
    fn copies_are_numbered_before_the_extension() {
        assert_eq!(numbered("report.pdf", 2), "report (2).pdf");
        assert_eq!(numbered("archive.tar.gz", 3), "archive.tar (3).gz");
        assert_eq!(numbered("README", 2), "README (2)");
        assert_eq!(numbered(".env", 2), ".env (2)");
        assert_eq!(numbered("notes .md", 2), "notes (2).md");
        let long = format!("{}.pdf", "a".repeat(251));
        let copy = numbered(&long, 12);
        assert_eq!(copy.chars().count(), 255);
        assert!(copy.ends_with("a (12).pdf"));
    }
}
