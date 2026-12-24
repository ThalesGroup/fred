// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A Wiki file is a frozen copy of a conversation file, taken when it is proposed
//! (D14). It reuses the upload journal: reserve, copy and verify outside SQL, publish.
use super::{
    access::{self, Access, Query},
    store::by_slug,
    *,
};
use crate::{
    api::AppState,
    auth::CurrentUser,
    documents::{
        Storage, conflict,
        copies::CopyContent,
        exceeded,
        exports::Draft,
        in_progress,
        models::{FileMetadata, UploadStatus},
        replayed, unavailable,
    },
    domain::Permission,
};
use axum::http::{HeaderMap, StatusCode};
use sha2::{Digest, Sha256};

/// The current content of a conversation output, then its live PDF preview.
#[derive(sqlx::FromRow)]
struct Part {
    content_id: Option<Uuid>,
    object_key: Option<String>,
    #[sqlx(flatten)]
    file: FileMetadata,
}

struct Target {
    page: Option<Uuid>,
    base: Option<Uuid>,
    title: Option<String>,
    parent: Option<Uuid>,
}

/// One journal row and one catalogue content per copied part.
struct Copy {
    stored: CopyContent,
    part: Part,
}

fn content_changed() -> Error {
    conflict(
        "content_changed",
        "The conversation file changed; read it again before proposing it",
    )
    .into()
}

/// Returns whether this request created the proposal; a replay answers the same one.
#[allow(clippy::too_many_arguments)]
pub(super) async fn propose(
    state: &AppState,
    user: &CurrentUser,
    query: &Query,
    space: Uuid,
    key: Uuid,
    body: ProposeWikiFileRequest,
    headers: &HeaderMap,
) -> Result<(bool, WikiProposal)> {
    validate_source(&body, query)?;
    let storage = state.content.as_deref().ok_or_else(unavailable)?;
    // A replay needs the live conversation too: once it is deleted, the key answers 404.
    let mut access = open(state, user, query, space, false).await?;
    let fingerprint = request_fingerprint(space, access.session, &body)?;
    if let Some((id, status)) = access.replay(key, &fingerprint).await? {
        replayed(status)?;
        let proposal = access.proposal(id).await?;
        access.tx.commit().await?;
        return Ok((false, proposal));
    }
    if !storage.config.uploads_enabled {
        return Err(unavailable().into());
    }
    let _permit = storage.uploads.clone().try_acquire_owned().map_err(|_| {
        AppError::problem(
            StatusCode::TOO_MANY_REQUESTS,
            "transfer_capacity",
            "All document transfer slots are busy",
        )
    })?;
    // Resolve only the configured pod of the checked conversation; no SQL lock
    // survives the authenticated export. The spool has no durable pathname.
    let (parts, mut exported) = if let Some(draft) = &body.draft {
        let (name, endpoint) = export_endpoint(state, &mut access, draft, &body).await?;
        access.target(&body, &name, false).await?;
        access.tx.commit().await?;
        let spool = draft
            .export(
                storage,
                &endpoint,
                &name,
                headers.get(axum::http::header::AUTHORIZATION),
            )
            .await?;
        let part = Part {
            content_id: None,
            object_key: None,
            file: FileMetadata {
                name: spool.name.clone(),
                mime: spool.mime.clone(),
                size: spool.size,
                sha256: spool.sha256(),
            },
        };
        access = open(state, user, query, space, false).await?;
        (vec![part], Some(spool))
    } else {
        (
            access
                .source(
                    body.document_id.ok_or_else(|| invalid("Missing source"))?,
                    body.expected_content_id,
                )
                .await?,
            None,
        )
    };
    let target = access.target(&body, &parts[0].file.name, false).await?;
    let copies = reserve(storage, &mut access, key, &fingerprint, parts).await?;
    access.tx.commit().await?;
    // Boxed like the Drive upload path, for the debug-build test stack.
    let outcome = Box::pin(async {
        for copy in &copies {
            let spool = if let Some(spool) = exported.take() {
                spool
            } else {
                tokio::time::timeout(
                    storage.deadline(),
                    storage.spool_object(
                        copy.part.object_key.as_deref().ok_or_else(unavailable)?,
                        copy.part.file.name.clone(),
                        copy.part.file.mime.clone(),
                        copy.part.file.size,
                        &copy.part.file.sha256,
                    ),
                )
                .await
                .map_err(|_| exceeded())??
            };
            storage
                .transfer_upload(copy.stored.id, &copy.stored.object_key, spool)
                .await?;
        }
        publish(storage, state, user, query, space, &body, &copies, &target).await
    })
    .await;
    if outcome.is_err() {
        for copy in &copies {
            if storage
                .fail(copy.stored.id, "wiki_copy_interrupted")
                .await
                .is_err()
            {
                tracing::warn!(operation_id=%copy.stored.id, outcome="uncertain", "Wiki copy awaits reconciliation");
            }
        }
    }
    outcome.map(|proposal| (true, proposal))
}

/// Sources are identities checked by their owner, never browser download URLs.
fn validate_source(body: &ProposeWikiFileRequest, query: &Query) -> Result<()> {
    if body.document_id.is_some() == body.draft.is_some() {
        return Err(invalid("Name exactly one conversation source."));
    }
    if body.destination_title.is_some()
        && (query.delegation.agent.is_some()
            || body.slug.is_some()
            || body.base_revision_id.is_some())
    {
        return Err(invalid(
            "Only a person creates a destination for new files.",
        ));
    }
    if let Some(draft) = &body.draft {
        draft.validate()?;
        if query.delegation.agent.is_some()
            || body.expected_content_id.is_some()
            || body.slug.is_some()
            || body.base_revision_id.is_some()
            || (body.parent_slug.is_none() && body.destination_title.is_none())
        {
            return Err(invalid("An exported document requires a destination page."));
        }
        if draft.digest().is_none() {
            return Err(invalid(
                "A draft is shared with the SHA-256 of the content the person saw.",
            ));
        }
    }
    Ok(())
}

/// The draft's exported name and its pod route, for the checked conversation.
async fn export_endpoint(
    state: &AppState,
    access: &mut Access,
    draft: &Draft,
    body: &ProposeWikiFileRequest,
) -> Result<(String, reqwest::Url)> {
    let runtime: String =
        sqlx::query_scalar("select runtime_id from session_metadata where session_id=$1")
            .bind(access.session)
            .fetch_one(&mut *access.tx)
            .await?;
    let session = access
        .session
        .ok_or_else(|| invalid("Missing conversation"))?;
    let name = draft.file_name(
        match draft {
            Draft::WritableDocument { .. } => body.title.as_deref(),
            _ => None,
        },
        "A Wiki file",
    )?;
    let endpoint = draft.endpoint(&state.agent_catalog, &runtime, session, &name)?;
    Ok((name, endpoint))
}

/// Versioned JSON array: UUIDs are canonical, slugs stay exact, titles use the
/// existing NFC/trim validation. Omitted and null options are identical; absence
/// stays null, never a default read from the mutable source or Wiki tree.
fn request_fingerprint(
    space: Uuid,
    session: Option<Uuid>,
    body: &ProposeWikiFileRequest,
) -> Result<String> {
    let request = serde_json::json!([
        "wiki.conversation_file.v3",
        space,
        session,
        body.document_id,
        body.expected_content_id,
        body.draft,
        body.title.as_deref().map(title).transpose()?,
        body.parent_slug,
        body.destination_title
            .as_deref()
            .map(super::title)
            .transpose()?,
        body.slug,
        body.base_revision_id,
    ]);
    Ok(format!("{:x}", Sha256::digest(request.to_string())))
}

/// Every step re-checks the person's live conversation and the Wiki under the space lock.
async fn open(
    state: &AppState,
    user: &CurrentUser,
    query: &Query,
    space: Uuid,
    mutation: bool,
) -> Result<Access> {
    let mut access =
        access::open(state, user, query, space, Permission::Read, mutation, false).await?;
    access.require_enabled()?;
    let session = query
        .session_id
        .ok_or_else(|| invalid("The source conversation is required."))?;
    access.own_session(session).await?;
    Ok(access)
}

async fn reserve(
    storage: &Storage,
    access: &mut Access,
    key: Uuid,
    fingerprint: &str,
    parts: Vec<Part>,
) -> Result<Vec<Copy>> {
    let mut copies = Vec::new();
    for (index, part) in parts.into_iter().enumerate() {
        // The primary copy reserves its bytes; the preview stays outside quota (D14).
        let (purpose, reserved, request) = if index == 0 {
            ("wiki", part.file.size, key)
        } else {
            ("preview", 0, Uuid::new_v4())
        };
        let stored = storage
            .reserve_copy(
                &mut access.tx,
                &access.person,
                &access.space,
                request,
                purpose,
                reserved,
                (index == 0).then_some(fingerprint),
                &part.file,
            )
            .await?;
        let Some(stored) = stored else {
            // A concurrent reservation won. Check its identity before answering
            // in-progress, including when it belongs to another conversation.
            if let Some((_, status)) = access.replay(request, fingerprint).await? {
                replayed(status)?;
            }
            return Err(in_progress().into());
        };
        copies.push(Copy { stored, part });
    }
    Ok(copies)
}

/// The proposal and its catalogue copy appear together; SQL checks the bytes still
/// match the conversation output and counts the copy in the space quota (D15).
#[allow(clippy::too_many_arguments)]
async fn publish(
    storage: &Storage,
    state: &AppState,
    user: &CurrentUser,
    query: &Query,
    space: Uuid,
    body: &ProposeWikiFileRequest,
    copies: &[Copy],
    expected_target: &Target,
) -> Result<WikiProposal> {
    let primary = &copies.first().ok_or_else(unavailable)?.part;
    let mut access = open(state, user, query, space, true).await?;
    // The copied content must still be the output's current content.
    if let Some(document) = body.document_id {
        access.source(document, primary.content_id).await?;
    }
    let target = access.target(body, &primary.file.name, true).await?;
    if (expected_target.parent.is_some() && target.parent != expected_target.parent)
        || target.page != expected_target.page
    {
        return Err(content_changed());
    }
    let contents: Vec<_> = copies.iter().map(|copy| &copy.stored).collect();
    let id = storage
        .publish_copy(
            &mut access.tx,
            &access.person,
            &access.space,
            "wiki",
            &contents,
        )
        .await?;
    access
        .insert_proposal(
            id,
            "file",
            target.page,
            target.base,
            target.title.as_deref(),
            target.parent,
            "",
            match &body.draft {
                Some(Draft::WritableDocument { document_id, .. }) => Some(document_id.as_str()),
                _ => None,
            },
            match &body.draft {
                Some(Draft::WorkspaceFile { path, .. }) => Some(path.as_str()),
                _ => None,
            },
        )
        .await?;
    let proposal = access.settle(id).await?;
    access.tx.commit().await?;
    tracing::info!(target:"fred.security.audit", audit_event="wiki.file_proposed", operation_id=%id, actor_uid=%access.person, space_id=%space, outcome="succeeded", "Wiki file proposed");
    Ok(proposal)
}

impl Access {
    /// The receipt owns request identity even before publication or after deletion.
    async fn replay(
        &mut self,
        key: Uuid,
        fingerprint: &str,
    ) -> Result<Option<(Uuid, UploadStatus)>> {
        let prior: Option<(Uuid, Option<String>, UploadStatus)> = sqlx::query_as(
            "select id,request_fingerprint,status from document_upload where actor=$1 and request_key=$2",
        )
        .bind(&self.person)
        .bind(key)
        .fetch_optional(&mut *self.tx)
        .await?;
        let Some((id, prior_fingerprint, status)) = prior else {
            return Ok(None);
        };
        if prior_fingerprint.as_deref() != Some(fingerprint) {
            return Err(conflict(
                "idempotency_conflict",
                "This request key identifies another write",
            )
            .into());
        }
        Ok(Some((id, status)))
    }

    /// The current content of an output of the checked conversation, as its reader saw
    /// it, then its live preview.
    async fn source(&mut self, document: Uuid, expected: Option<Uuid>) -> Result<Vec<Part>> {
        let parts: Vec<Part> = sqlx::query_as("select c.id as content_id,c.object_key,
            case when c.kind='preview' then d.name||'.pdf' else d.name end as name,c.mime,c.size,c.sha256
            from document d join document_content c on c.id=d.current_content_id
                or (c.source_content_id=d.current_content_id and c.mime='application/pdf' and c.published_at is not null and c.cleaned_at is null)
            where d.id=$1 and d.space_id=$2 and d.session_id=$3 and (d.purpose='output' or ($4 and d.purpose='source')) and d.deletion_id is null
            order by c.kind='preview'")
            .bind(document).bind(self.session_space.unwrap_or(self.space.id)).bind(self.session).bind(!self.delegated).fetch_all(&mut *self.tx).await?;
        let current = parts
            .first()
            .ok_or(AppError::NotFound)?
            .content_id
            .ok_or(AppError::NotFound)?;
        if expected.is_some_and(|expected| expected != current) {
            return Err(content_changed());
        }
        Ok(parts)
    }

    /// A new file entry, or a new version of the same type of an unchanged file (Q1).
    async fn target(
        &mut self,
        body: &ProposeWikiFileRequest,
        name: &str,
        create_destination: bool,
    ) -> Result<Target> {
        match (
            &body.slug,
            body.base_revision_id,
            &body.title,
            &body.parent_slug,
        ) {
            (Some(slug), Some(base), None, None) => {
                let current = by_slug(&mut self.tx, self.space.id, slug).await?;
                if current.page.kind != "file" {
                    return Err(invalid("Only a Wiki file receives a new file version."));
                }
                same_extension(&current.page.title, name)?;
                if current.revision_id != Some(base) {
                    return Err(conflict(
                        "revision_changed",
                        "The Wiki file changed; read it again before proposing a version",
                    )
                    .into());
                }
                Ok(Target {
                    page: Some(current.page.page_id),
                    base: Some(base),
                    title: None,
                    parent: None,
                })
            }
            (None, None, title_value, parent) => {
                let title = title(title_value.as_deref().unwrap_or(name))?;
                same_extension(&title, name)?;
                let parent = if let Some(destination) = &body.destination_title {
                    if !self.editor {
                        return Err(AppError::Forbidden.into());
                    }
                    self.file_destination(
                        parent.as_deref(),
                        destination,
                        &title,
                        create_destination,
                    )
                    .await?
                } else {
                    self.new_entry(parent.as_deref(), &title).await?
                };
                Ok(Target {
                    page: None,
                    base: None,
                    title: Some(title),
                    parent,
                })
            }
            _ => Err(invalid(
                "A new version names its file and base revision only; a new file names neither.",
            )),
        }
    }
}
