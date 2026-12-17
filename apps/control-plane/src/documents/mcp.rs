// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the `document_organization` capability, served as native MCP to agents that
//! carry it. A call is bound to a conversation of the person the agent acts for, and
//! works only in that conversation's space, even where the person could reach others.
//!
//! Reading is delegated: `list_folder` answers with the person's Read. A delegated call
//! writes no space content (arc42 §3.7): every other tool validates the call with the
//! person's rights and proposes it as an agent action, which the person accepts or
//! refuses on a card; the same call then reads what became of it.

use axum::{Router, http::StatusCode};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, ListToolsResult, PaginatedRequestParams,
        ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    Storage,
    exports::Draft,
    models::{Destination, DocumentCopy, Entry, EntryOrder, EntryQuery, NewVersion},
    names,
};
use crate::{
    agent_actions::{
        self, ActionRequest, AgentActionFolder, AgentActionPreview, AgentActionSource,
        AgentActionSourceKind, Call, Outcome, OutcomeDocument, OutcomeFolder, Proposal,
    },
    api::AppState,
    db,
    domain::{Document, Folder, Permission, Space},
    error::{AppError, AppResult},
    mcp::{Conversation, bind_conversation, bound, decode, json, reply, service, tool},
    process::FilledDeliverable,
    processing::models::{ProcessingStatus, Profile},
};

/// The capability these tools belong to, which the conversation's agent must carry.
const CAPABILITY: &str = "document_organization";
/// Entries listed per call, and conversation files listed.
const LISTED: i64 = 50;
const LISTED_FILES: i64 = 50;
/// Names are cut to this many characters in what the model reads.
const NAME_CHARS: usize = 120;

const READ_ONLY: &str = "The person you act for can only read the documents of this space: \
     nothing changed. Tell them what you would do, and that a member who can edit here can \
     do it.";

pub fn routes(state: AppState) -> Router {
    service(
        "/spaces/{space_id}/documents/mcp",
        Server {
            state: state.clone(),
        },
    )
    .route_layer(axum::middleware::from_fn_with_state(
        state,
        bind_conversation,
    ))
}

#[derive(Clone)]
struct Server {
    state: AppState,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ListFolder {
    /// The folder to list; omit it for the top level of the space's documents.
    #[serde(default)]
    folder_id: Option<Uuid>,
    /// Keep only the entries whose name contains this text.
    #[serde(default)]
    #[schema(max_length = 255)]
    search: Option<String>,
    /// How many entries to skip, to read past the first page.
    #[serde(default)]
    offset: Option<i64>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CreateFolder {
    /// The folder to create it in; omit it for the top level.
    #[serde(default)]
    parent_id: Option<Uuid>,
    /// The new folder's name.
    #[schema(max_length = 255)]
    name: String,
}

/// Exactly one source.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SaveToFolder {
    /// The destination folder, in this conversation's space.
    folder_id: Uuid,
    /// A document of this space, or an attachment or produced file of this conversation.
    #[serde(default)]
    document_id: Option<Uuid>,
    /// Or a document written in this conversation, by its id.
    #[serde(default)]
    #[schema(max_length = 128)]
    writable_document_id: Option<String>,
    /// Or true for this conversation's Word document made from a template.
    #[serde(default)]
    word_template_document: Option<bool>,
    /// Or the path of a file of this conversation's workspace.
    #[serde(default)]
    #[schema(max_length = 4096)]
    workspace_path: Option<String>,
    /// The saved document's name, with the source's extension; a written document is
    /// saved as Word for a `.docx` name, else as Markdown (`.md`). Defaults to the
    /// source's name.
    #[serde(default)]
    #[schema(max_length = 255)]
    name: Option<String>,
}

/// Exactly one source.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct AddVersion {
    /// The document of this space to update; it keeps its name, folder and links.
    document_id: Uuid,
    /// Its new content: an attachment or produced file of this conversation, or another
    /// document of this space, with the same extension.
    #[serde(default)]
    source_document_id: Option<Uuid>,
    /// Or a document written in this conversation, by its id; exported as Word for a
    /// `.docx` document, else as Markdown.
    #[serde(default)]
    #[schema(max_length = 128)]
    writable_document_id: Option<String>,
    /// Or true for this conversation's Word document made from a template.
    #[serde(default)]
    word_template_document: Option<bool>,
    /// Or the path of a file of this conversation's workspace.
    #[serde(default)]
    #[schema(max_length = 4096)]
    workspace_path: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct RenameDocument {
    /// A document of this space.
    document_id: Uuid,
    /// Its new name, with the same extension.
    #[schema(max_length = 255)]
    name: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct RenameFolder {
    /// A folder of this space.
    folder_id: Uuid,
    /// Its new name.
    #[schema(max_length = 255)]
    name: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct MoveDocument {
    /// A document of this space.
    document_id: Uuid,
    /// The folder of this space to move it into.
    folder_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct MoveFolder {
    /// A folder of this space.
    folder_id: Uuid,
    /// The folder of this space to move it under; omit it for the top level.
    #[serde(default)]
    parent_id: Option<Uuid>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct DeleteDocument {
    /// A document of this space.
    document_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct DeleteFolder {
    /// A folder of this space that holds no document.
    folder_id: Uuid,
}

#[derive(Serialize)]
struct FolderRef {
    id: Uuid,
    /// From the top level, e.g. `Réunions/2027`.
    path: String,
}

#[derive(Serialize)]
struct ListedFolder {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
struct ListedDocument {
    id: Uuid,
    name: String,
    size: i64,
    added_at: chrono::DateTime<chrono::Utc>,
    /// The latest processing for search, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    processing: Option<ProcessingStatus>,
    /// The project process deliverables it is linked to: deleting it leaves them not
    /// linked, a new version keeps them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deliverables: Vec<FilledDeliverable>,
}

/// An attachment or a file produced in the conversation, that `save_to_folder` can save.
#[derive(Serialize)]
pub(crate) struct ConversationFile {
    pub id: Uuid,
    pub name: String,
    /// `attachment` or `produced`.
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Serialize)]
struct Listing {
    space: String,
    /// The listed folder; none for the top level.
    folder: Option<FolderRef>,
    /// Whether the person you act for can add folders and documents here.
    can_write: bool,
    folders: Vec<ListedFolder>,
    documents: Vec<ListedDocument>,
    /// Folders and documents in this folder, matching `search`.
    total: i64,
    /// Pass it as `offset` to read the next entries.
    #[serde(skip_serializing_if = "Option::is_none")]
    next_offset: Option<i64>,
    conversation_files: Vec<ConversationFile>,
}

fn name(text: &str) -> String {
    text.trim().chars().take(NAME_CHARS).collect()
}

/// The conversation's space name, after checking the conversation is the person's there.
async fn conversation_space(state: &AppState, bound: &Conversation) -> AppResult<String> {
    sqlx::query_scalar(
        "select s.name from session_metadata m join space s on s.id = m.space_id
         where m.session_id = $1 and m.space_id = $2 and m.user_id = $3 and m.deletion_id is null",
    )
    .bind(bound.session)
    .bind(bound.space)
    .bind(&bound.person)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)
}

/// A folder path from the top level, e.g. `Réunions/2027`.
fn path(ancestors: &[crate::domain::Folder]) -> String {
    ancestors
        .iter()
        .map(|f| name(&f.name))
        .collect::<Vec<_>>()
        .join("/")
}

/// A live folder of the conversation's space, with its path.
async fn folder(state: &AppState, space: Uuid, id: Option<Uuid>) -> AppResult<Option<FolderRef>> {
    let Some(id) = id else { return Ok(None) };
    let path = db::folder_path(&state.pool, space, Some(id)).await?;
    Ok(Some(FolderRef { id, path }))
}

/// The conversation's attachments and produced files, newest first.
pub(crate) async fn conversation_files(
    pool: &sqlx::PgPool,
    space: Uuid,
    session: Uuid,
) -> AppResult<Vec<ConversationFile>> {
    let files: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "select id, name, purpose, parent_path from document where space_id = $1
            and session_id = $2 and deletion_id is null and purpose in ('source', 'output')
         order by created_at desc, id limit $3",
    )
    .bind(space)
    .bind(session)
    .bind(LISTED_FILES)
    .fetch_all(pool)
    .await?;
    Ok(files
        .into_iter()
        .map(|(id, file, purpose, parent)| ConversationFile {
            id,
            kind: if purpose == "output" {
                "produced"
            } else {
                "attachment"
            },
            path: (purpose == "output").then(|| {
                if parent.is_empty() {
                    file.clone()
                } else {
                    format!("{parent}/{file}")
                }
            }),
            name: name(&file),
        })
        .collect())
}

async fn list(state: &AppState, bound: &Conversation, input: ListFolder) -> AppResult<Listing> {
    // The listing makes the one authorization decision, and reads the folder's path.
    let space = conversation_space(state, bound).await?;
    let directory = Storage::directory(
        &state.pool,
        &bound.person,
        bound.space,
        EntryQuery {
            parent_id: input.folder_id,
            search: input.search,
            order: Some(EntryOrder::NameAsc),
            offset: input.offset,
            limit: Some(LISTED),
        },
    )
    .await?;
    let current = input.folder_id.map(|id| FolderRef {
        id,
        path: path(&directory.ancestors),
    });
    let (mut folders, mut documents) = (Vec::new(), Vec::new());
    let mut deliverables = directory.deliverables;
    for entry in directory.items {
        match entry {
            Entry::Folder(f) => folders.push(ListedFolder {
                id: f.id,
                name: name(&f.name),
            }),
            Entry::Document(d) => documents.push(ListedDocument {
                id: d.id,
                processing: directory.processing.get(&d.id).map(|p| p.status),
                deliverables: deliverables.remove(&d.id).unwrap_or_default(),
                name: name(&d.name),
                size: d.size,
                added_at: d.created_at,
            }),
        }
    }
    let next = directory.offset + directory.limit;
    Ok(Listing {
        space: name(&space),
        folder: current,
        can_write: directory.can_write,
        folders,
        documents,
        total: directory.total,
        next_offset: (next < directory.total).then_some(next),
        conversation_files: conversation_files(&state.pool, bound.space, bound.session).await?,
    })
}

/// A folder of this space as the card names it.
async fn located(state: &AppState, space: Uuid, id: Option<Uuid>) -> AppResult<AgentActionFolder> {
    let path = folder(state, space, id).await?.map(|f| f.path);
    Ok(AgentActionFolder {
        id,
        path: path.unwrap_or_default(),
    })
}

/// The person's own request on the conversation's space, in which a proposal runs the
/// operation it proposes and then rolls it back: the same rules as when the person
/// accepts, with nothing written. It takes the shared content guard, never the
/// organization's exclusive lock: acceptance runs the same code again under that lock.
async fn trial(
    state: &AppState,
    bound: &Conversation,
) -> AppResult<(sqlx::Transaction<'static, sqlx::Postgres>, Space)> {
    crate::spaces::authorized_mutation(&state.pool, &bound.person, bound.space, Permission::Write)
        .await
        .map_err(|error| match error {
            AppError::Forbidden => AppError::Denied(READ_ONLY.into()),
            other => other,
        })
}

/// A live document of the conversation's space; another space's is not found.
async fn document(conn: &mut PgConnection, space: Uuid, id: Uuid) -> AppResult<Document> {
    let document = db::document(conn, id).await?;
    if document.space_id != space {
        return Err(AppError::NotFound);
    }
    Ok(document)
}

/// A live folder of the conversation's space; another space's is not found.
async fn live_folder(conn: &mut PgConnection, space: Uuid, id: Uuid) -> AppResult<Folder> {
    let folder = db::folder(conn, id).await?;
    (folder.space_id == space)
        .then_some(folder)
        .ok_or(AppError::NotFound)
}

/// What the model reads when an id it gave names nothing of this space: the one place a
/// tool's not-found is worded.
fn not_found(error: AppError) -> AppError {
    match error {
        AppError::NotFound => AppError::problem(
            StatusCode::NOT_FOUND,
            "not_found",
            "No such document or folder in this conversation's space. Call list_folder to \
             find one.",
        ),
        other => other,
    }
}

/// A new folder, run on trial: one already there is done, unless a knowledge base
/// fills it.
async fn create(
    state: &AppState,
    bound: &Conversation,
    input: CreateFolder,
) -> AppResult<Proposal> {
    let wanted = crate::spaces::folder_name(&input.name)?;
    let (mut tx, space) = trial(state, bound).await?;
    if let Some(parent) = input.parent_id {
        live_folder(&mut tx, space.id, parent).await?;
    }
    let existing = db::folder_named(&mut *tx, space.id, input.parent_id, &wanted).await?;
    match existing {
        Some(id) => crate::knowledge_bases::documents::require_manual_folder(&mut *tx, id).await?,
        None => {
            crate::spaces::create_folder_in_transaction(
                &mut tx,
                space.id,
                input.parent_id,
                wanted.clone(),
            )
            .await?;
        }
    }
    tx.rollback().await?;
    if let Some(id) = existing {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            folder: Some(OutcomeFolder {
                id,
                path: db::folder_path(&state.pool, space.id, Some(id)).await?,
            }),
            note: Some("This folder was already there: nothing was created.".into()),
            ..Outcome::default()
        }));
    }
    let parent = located(state, space.id, input.parent_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::FolderCreate {
            parent_id: input.parent_id,
            name: wanted.clone(),
        },
        AgentActionPreview::new((&space).into(), parent, wanted),
    ))))
}

/// The conversation draft a tool call names, if any, and whether it names more than one.
fn draft(
    writable: &Option<String>,
    word_template: Option<bool>,
    workspace: &Option<String>,
) -> AppResult<Option<Draft>> {
    match (writable, word_template.unwrap_or(false), workspace) {
        (Some(id), false, None) => Ok(Some(Draft::WritableDocument {
            document_id: id.trim().to_owned(),
            sha256: None,
        })),
        (None, true, None) => Ok(Some(Draft::WordTemplate {})),
        (None, false, Some(path)) => Ok(Some(Draft::WorkspaceFile {
            path: path.trim().trim_start_matches('/').to_owned(),
            sha256: None,
        })),
        (None, false, None) => Ok(None),
        _ => Err(one_source()),
    }
}

impl SaveToFolder {
    /// The copy the Documents page would make from this conversation: of a document, or
    /// of a draft.
    fn copy(&self, session: Uuid) -> AppResult<DocumentCopy> {
        let draft = draft(
            &self.writable_document_id,
            self.word_template_document,
            &self.workspace_path,
        )?;
        if self.document_id.is_some() == draft.is_some() {
            return Err(one_source());
        }
        let copy = DocumentCopy {
            source_document_id: self.document_id,
            draft,
            session_id: Some(session),
            name: self.name.as_deref().map(names::canonical).transpose()?,
            profile: None,
        };
        copy.check()?;
        Ok(copy)
    }
}

impl AddVersion {
    /// The version the Documents page would add from this conversation.
    fn source(&self, session: Uuid) -> AppResult<NewVersion> {
        let draft = draft(
            &self.writable_document_id,
            self.word_template_document,
            &self.workspace_path,
        )?;
        if self.source_document_id.is_some() == draft.is_some() {
            return Err(one_source());
        }
        let source = NewVersion {
            source_document_id: self.source_document_id,
            version_id: None,
            draft,
            session_id: Some(session),
            replaces: None,
        };
        source.copy().check()?;
        Ok(source)
    }
}

fn one_source() -> AppError {
    AppError::Unprocessable(
        "Give exactly one source: a document id, writable_document_id, word_template_document \
         or workspace_path."
            .into(),
    )
}

/// The capabilities that make each kind of draft; a workspace file needs none.
fn draft_makers(draft: &Draft) -> &'static [&'static str] {
    match draft {
        Draft::WritableDocument { .. } => &["writable_document", "open_writable_document"],
        Draft::WordTemplate {} => &["word_template"],
        Draft::WorkspaceFile { .. } => &[],
    }
}

/// The runtime's `_meta` key listing the conversation's drafts, by kind.
const DRAFTS_META: &str = "fred/drafts";
/// The tool's `_meta` key that asks the runtime for `fred/drafts` with each call: only a
/// tool that reads a draft gets that listing.
const READS_DRAFTS_META: &str = "fred/reads_drafts";

/// A proposing tool whose calls carry the conversation's drafts (`fred/drafts`).
fn reading_drafts(mut tool: rmcp::model::Tool) -> rmcp::model::Tool {
    tool.meta
        .get_or_insert_with(Default::default)
        .0
        .insert(READS_DRAFTS_META.into(), true.into());
    tool
}

/// Whether this agent carries a capability that makes `draft`; a workspace file needs none.
async fn makes(state: &AppState, bound: &Conversation, draft: &Draft) -> AppResult<bool> {
    let makers = draft_makers(draft);
    if makers.is_empty() {
        return Ok(true);
    }
    let Some(agent) = bound.agent.as_deref().and_then(|agent| agent.parse().ok()) else {
        return Ok(false);
    };
    for capability in makers {
        if crate::agent_instances::carries(&state.pool, agent, bound.space, capability).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// A draft only this agent's capabilities can make: one it cannot hold is refused before
/// any card, and so is one its runtime reports missing (`fred/drafts`). That report grants
/// nothing: whether the draft exists only its pod knows, for the person's own token, so
/// a draft it does not report missing fails for good on acceptance (`draft_not_found`),
/// and the agent reads why.
async fn drafted_here(
    state: &AppState,
    bound: &Conversation,
    draft: &Draft,
    drafts: Option<&Value>,
) -> AppResult<()> {
    if !makes(state, bound, draft).await? {
        return Err(AppError::Unprocessable(
            match draft {
                Draft::WordTemplate {} => {
                    "You make no Word document from a template in this conversation: \
                     word_template_document has nothing to copy. To save a document you wrote, \
                     give its writable_document_id; a name ending in .docx saves it as a Word file."
                }
                _ => {
                    "You write no document in this conversation: writable_document_id has nothing \
                     to copy. Give the document id of a file of this conversation or a \
                     workspace_path instead."
                }
            }
            .into(),
        ));
    }
    if draft.reported_missing(drafts) {
        return Err(AppError::Unprocessable(draft.missing().into()));
    }
    Ok(())
}

/// What a copy or a version is made of, as the card names it, and the name it gets:
/// `wanted`, else the source's, keeping the source's extension.
async fn source(
    state: &AppState,
    bound: &Conversation,
    document: Option<Uuid>,
    draft: Option<&Draft>,
    drafts: Option<&Value>,
    wanted: Option<String>,
    what: &str,
) -> AppResult<(String, AgentActionSource)> {
    let Some(document) = document else {
        let draft = draft.ok_or_else(one_source)?;
        let name = draft.file_name(wanted.as_deref(), what)?;
        drafted_here(state, bound, draft, drafts).await?;
        let (kind, source_name) = match draft {
            Draft::WritableDocument { .. } => (AgentActionSourceKind::Written, name.clone()),
            Draft::WordTemplate {} => (AgentActionSourceKind::WordTemplate, name.clone()),
            Draft::WorkspaceFile { path, .. } => {
                (AgentActionSourceKind::WorkspaceFile, path.clone())
            }
        };
        return Ok((
            name,
            AgentActionSource {
                kind,
                name: source_name,
                size: None,
            },
        ));
    };
    let found =
        super::copies::source_document(&state.pool, document, None, Some(bound.session)).await?;
    if found.space_id != bound.space {
        return Err(AppError::Unprocessable(
            "This document is in another space. You act only in this conversation's \
             space: ask the person to copy it from the Documents page."
                .into(),
        ));
    }
    let source_name = found.file.name;
    let name = match wanted {
        Some(wanted) if !names::same_extension(&source_name, &wanted) => {
            return Err(names::extension_changed(what));
        }
        Some(wanted) => wanted,
        None => source_name.clone(),
    };
    let kind = match (found.session_id, found.purpose.as_str()) {
        (None, _) => AgentActionSourceKind::Document,
        (Some(_), "output") => AgentActionSourceKind::Produced,
        (Some(_), _) => AgentActionSourceKind::Attachment,
    };
    Ok((
        name,
        AgentActionSource {
            kind,
            name: source_name,
            size: Some(found.file.size),
        },
    ))
}

/// A copy into a folder of this space, its destination run on trial: the name it gets is
/// an estimate, the first free one when proposed.
async fn save(
    state: &AppState,
    bound: &Conversation,
    input: SaveToFolder,
    drafts: Option<&Value>,
) -> AppResult<Proposal> {
    let mut copy = input.copy(bound.session)?;
    let wanted = copy.name.take();
    // Read on the pool before the trial: the trial holds its connection to the end.
    let (name, preview) = source(
        state,
        bound,
        copy.source_document_id,
        copy.draft.as_ref(),
        drafts,
        wanted,
        "A copy",
    )
    .await?;
    let (mut tx, space) = trial(state, bound).await?;
    live_folder(&mut tx, space.id, input.folder_id).await?;
    crate::knowledge_bases::documents::require_manual_folder(&mut *tx, input.folder_id).await?;
    let free = names::free(
        &mut tx,
        space.id,
        Destination::Folder(input.folder_id),
        &name,
    )
    .await?;
    tx.rollback().await?;
    let folder = located(state, space.id, Some(input.folder_id)).await?;
    // A copy is processed for search like the Documents page's uploads, when available.
    let profile = state
        .processing
        .as_ref()
        .is_some_and(|p| p.config.enabled)
        .then_some(Profile::Fast);
    copy.name = Some(name.clone());
    copy.profile = profile;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentCopy {
            folder_id: input.folder_id,
            copy,
        },
        AgentActionPreview {
            numbered_name: (free != name).then_some(free),
            source: Some(preview),
            processed: Some(profile.is_some()),
            ..AgentActionPreview::new((&space).into(), folder, name)
        },
    ))))
}

/// A new version of a document of this space, made of a conversation file or another
/// document: proposed on the document's current content, which it must still be when
/// the person accepts.
async fn version(
    state: &AppState,
    bound: &Conversation,
    input: AddVersion,
    drafts: Option<&Value>,
) -> AppResult<Proposal> {
    let new = input.source(bound.session)?;
    // The reservation's own checks: managed, another version on its way, being included
    // in search. Processing in flight is no refusal: the version will supersede it.
    let (mut tx, space) = trial(state, bound).await?;
    document(&mut tx, space.id, input.document_id).await?;
    let replaced = super::versions::replaceable(&mut tx, input.document_id, None).await?;
    tx.rollback().await?;
    let folder = located(state, space.id, replaced.folder_id).await?;
    let (name, preview) = source(
        state,
        bound,
        new.source_document_id,
        new.draft.as_ref(),
        drafts,
        Some(replaced.name.clone()),
        "A version",
    )
    .await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentVersion {
            document_id: input.document_id,
            source: NewVersion {
                replaces: Some(replaced.current_content_id),
                ..new
            },
        },
        AgentActionPreview {
            source: Some(preview),
            processed: Some(replaced.profile.is_some()),
            version: Some(replaced.current_content_id),
            ..AgentActionPreview::new((&space).into(), folder, name)
        },
    ))))
}

/// A rename of a document of this space, run on trial: already named so, it is done.
async fn rename_document(
    state: &AppState,
    bound: &Conversation,
    input: RenameDocument,
) -> AppResult<Proposal> {
    let wanted = names::canonical(&input.name)?;
    let (mut tx, space) = trial(state, bound).await?;
    let current = document(&mut tx, space.id, input.document_id).await?;
    let renamed = super::rename::rename_in(&mut tx, space.id, current.id, wanted).await?;
    tx.rollback().await?;
    if !renamed.changed {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            document: Some(OutcomeDocument {
                id: current.id,
                name: name(&renamed.name),
            }),
            note: Some("It already has this name: nothing changed.".into()),
            ..Outcome::default()
        }));
    }
    let folder = located(state, space.id, current.folder_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentRename {
            document_id: current.id,
            name: renamed.name.clone(),
        },
        AgentActionPreview {
            new_name: Some(renamed.name),
            ..AgentActionPreview::new((&space).into(), folder, current.name)
        },
    ))))
}

/// A rename of a folder of this space, run on trial: already named so, it is done.
async fn rename_folder(
    state: &AppState,
    bound: &Conversation,
    input: RenameFolder,
) -> AppResult<Proposal> {
    let wanted = crate::spaces::folder_name(&input.name)?;
    let (mut tx, space) = trial(state, bound).await?;
    let current = live_folder(&mut tx, space.id, input.folder_id).await?;
    let changed = crate::spaces::rename_folder_in(&mut tx, space.id, current.id, &wanted).await?;
    tx.rollback().await?;
    let parent = located(state, space.id, current.parent_id).await?;
    if !changed {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            folder: Some(OutcomeFolder {
                id: current.id,
                path: db::folder_path(&state.pool, space.id, Some(current.id)).await?,
            }),
            note: Some("It already has this name: nothing changed.".into()),
            ..Outcome::default()
        }));
    }
    Ok(Proposal::Action(Box::new((
        ActionRequest::FolderRename {
            folder_id: current.id,
            name: wanted.clone(),
        },
        AgentActionPreview {
            new_name: Some(wanted),
            ..AgentActionPreview::new((&space).into(), parent, current.name)
        },
    ))))
}

/// A move of a document of this space into another of its folders, run on trial: already
/// there, it is done.
async fn move_document(
    state: &AppState,
    bound: &Conversation,
    input: MoveDocument,
) -> AppResult<Proposal> {
    let (mut tx, space) = trial(state, bound).await?;
    let current = document(&mut tx, space.id, input.document_id).await?;
    live_folder(&mut tx, space.id, input.folder_id).await?;
    let moved =
        super::moves::move_document_in(&mut tx, &space, current.id, input.folder_id).await?;
    tx.rollback().await?;
    let destination = located(state, space.id, Some(input.folder_id)).await?;
    if !moved {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            folder: Some(OutcomeFolder {
                id: input.folder_id,
                path: destination.path,
            }),
            document: Some(OutcomeDocument {
                id: current.id,
                name: name(&current.name),
            }),
            note: Some("It is already in this folder: nothing changed.".into()),
            ..Outcome::default()
        }));
    }
    let folder = located(state, space.id, current.folder_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentMove {
            document_id: current.id,
            folder_id: input.folder_id,
        },
        AgentActionPreview {
            destination: Some(destination),
            ..AgentActionPreview::new((&space).into(), folder, current.name)
        },
    ))))
}

/// A move of a folder of this space, with its content, under another of its folders or to
/// the top level, run on trial: already there, it is done.
async fn move_folder(
    state: &AppState,
    bound: &Conversation,
    input: MoveFolder,
) -> AppResult<Proposal> {
    let (mut tx, space) = trial(state, bound).await?;
    let current = live_folder(&mut tx, space.id, input.folder_id).await?;
    if let Some(parent) = input.parent_id {
        live_folder(&mut tx, space.id, parent).await?;
    }
    let moved = super::moves::move_folder_in(&mut tx, &space, current.id, input.parent_id).await?;
    tx.rollback().await?;
    if !moved {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            folder: Some(OutcomeFolder {
                id: current.id,
                path: db::folder_path(&state.pool, space.id, Some(current.id)).await?,
            }),
            note: Some("It is already there: nothing changed.".into()),
            ..Outcome::default()
        }));
    }
    let parent = located(state, space.id, current.parent_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::FolderMove {
            folder_id: current.id,
            parent_id: input.parent_id,
        },
        AgentActionPreview {
            destination: Some(located(state, space.id, input.parent_id).await?),
            ..AgentActionPreview::new((&space).into(), parent, current.name)
        },
    ))))
}

/// A deletion of a document of this space, run on trial.
async fn delete_document(
    state: &AppState,
    bound: &Conversation,
    input: DeleteDocument,
) -> AppResult<Proposal> {
    let (mut tx, space) = trial(state, bound).await?;
    let current = document(&mut tx, space.id, input.document_id).await?;
    // A deletion is pinned to the version the card names; a rename or a move is not.
    let version = sqlx::query_scalar("select current_content_id from document where id = $1")
        .bind(current.id)
        .fetch_one(&mut *tx)
        .await?;
    let person = &bound.person;
    (state.lifecycle)
        .accept_document_in(&mut tx, person, &space, current.id, None, false)
        .await?;
    let deliverables = crate::process::filled_by(&mut tx, space.id, &[current.id])
        .await?
        .remove(&current.id)
        .unwrap_or_default();
    tx.rollback().await?;
    let folder = located(state, space.id, current.folder_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentDelete {
            document_id: current.id,
        },
        AgentActionPreview {
            version,
            deliverables,
            ..AgentActionPreview::new((&space).into(), folder, current.name)
        },
    ))))
}

/// A deletion of a folder of this space and its subfolders, run on trial: refused while
/// any of them holds a document.
async fn delete_folder(
    state: &AppState,
    bound: &Conversation,
    input: DeleteFolder,
) -> AppResult<Proposal> {
    let (mut tx, space) = trial(state, bound).await?;
    let current = live_folder(&mut tx, space.id, input.folder_id).await?;
    let receipt = (state.lifecycle)
        .accept_folder_in(&mut tx, &bound.person, &space, current.id, false)
        .await?;
    let subfolders: i64 =
        sqlx::query_scalar("select count(*) - 1 from folder where deletion_id = $1")
            .bind(receipt.id)
            .fetch_one(&mut *tx)
            .await?;
    tx.rollback().await?;
    let parent = located(state, space.id, current.parent_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::FolderDelete {
            folder_id: current.id,
        },
        AgentActionPreview {
            subfolders: Some(subfolders),
            ..AgentActionPreview::new((&space).into(), parent, current.name)
        },
    ))))
}

impl Server {
    async fn dispatch(
        &self,
        name: &str,
        args: Value,
        bound: &Conversation,
        meta: &serde_json::Map<String, Value>,
    ) -> AppResult<Value> {
        let state = &self.state;
        let agent = bound.agent.as_deref().and_then(|agent| agent.parse().ok());
        let carries = match agent {
            Some(agent) => {
                crate::agent_instances::carries(&state.pool, agent, bound.space, CAPABILITY).await?
            }
            None => false,
        };
        if !carries {
            return Err(crate::agents::enablement::not_enabled(CAPABILITY));
        }
        if name == "list_folder" {
            return json(list(state, bound, decode(args)?).await?);
        }
        let call = Call::new(bound, meta, name, &args)?;
        let drafts = meta.get(DRAFTS_META);
        let mut outcome = agent_actions::propose(state, &call, async {
            match name {
                "create_folder" => create(state, bound, decode(args)?).await,
                "save_to_folder" => save(state, bound, decode(args)?, drafts).await,
                "add_version" => version(state, bound, decode(args)?, drafts).await,
                "rename_document" => rename_document(state, bound, decode(args)?).await,
                "rename_folder" => rename_folder(state, bound, decode(args)?).await,
                "move_document" => move_document(state, bound, decode(args)?).await,
                "move_folder" => move_folder(state, bound, decode(args)?).await,
                "delete_document" => delete_document(state, bound, decode(args)?).await,
                "delete_folder" => delete_folder(state, bound, decode(args)?).await,
                _ => Err(AppError::NotFound),
            }
        })
        .await?;
        if name == "create_folder" {
            point_to_deliverables_folders(state, bound.space, &mut outcome).await?;
        }
        Ok(outcome)
    }
}

/// In a project with a process, an activity without activities or a checkpoint with its own
/// deliverables may have a deliverables folder: a decided folder creation tells the model
/// so, whatever the person decided. The documents tools do not know whether the agent
/// reads the process, so no process tool is named.
async fn point_to_deliverables_folders(
    state: &AppState,
    space: Uuid,
    outcome: &mut Value,
) -> AppResult<()> {
    // A proposal still waiting for the person is read by the runtime, not the model.
    if outcome.get("status").is_none() {
        return Ok(());
    }
    let process: bool =
        sqlx::query_scalar("select exists(select 1 from process_instance where space_id = $1)")
            .bind(space)
            .fetch_one(&state.pool)
            .await?;
    if process {
        let hint = "This project follows a process: an activity without activities, or a \
            checkpoint with its own deliverables, may have a deliverables folder \
            (deliverables_folder). A deliverable of one goes there, not into a folder you \
            create.";
        let note = match outcome.get("note").and_then(Value::as_str) {
            Some(note) => format!("{note} {hint}"),
            None => hint.to_owned(),
        };
        outcome["note"] = note.into();
    }
    Ok(())
}

impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult {
            tools: vec![
                tool::<ListFolder>(
                    "list_folder",
                    "List one folder of this conversation's space: its subfolders and documents with their ids, including documents still being processed, the folder's path, whether the person you act for can add to it, and this conversation's attachments and produced files. Omit folder_id for the top level; use offset to read further.",
                )?,
                agent_actions::proposing(tool::<CreateFolder>(
                    "create_folder",
                    "Create a folder in this conversation's space, at the top level or under parent_id. The person accepts or refuses it on a card first; the result says what they decided. If a folder with this name is already there, it is returned. For a deliverable of a project's process, do not create one when its activity or checkpoint has a deliverables_folder: save it there.",
                )?),
                reading_drafts(agent_actions::proposing(tool::<SaveToFolder>(
                    "save_to_folder",
                    "Save a copy into a folder of this conversation's space. The source is one of: a document of this space, an attachment or produced file of this conversation (document_id); a document written in this conversation (writable_document_id); this conversation's Word document made from a template (word_template_document); a workspace file (workspace_path). The person accepts or refuses it on a card first, and the source stays where it is. The copy is processed for search like an uploaded document. A name already taken in the folder gets a number: to update that document instead, use add_version. A deliverable of a project's process activity or checkpoint that has a deliverables_folder goes into that folder, not into a folder you create. Returns the saved document and its final name, or what the person decided.",
                )?)),
                agent_actions::proposing(tool::<RenameDocument>(
                    "rename_document",
                    "Rename a document of this space, keeping its extension, folder, content and links. The person accepts or refuses it on a card first; the result says what they decided. A name another document of its folder has is refused.",
                )?),
                agent_actions::proposing(tool::<RenameFolder>(
                    "rename_folder",
                    "Rename a folder of this space, keeping its content. The person accepts or refuses it on a card first; the result says what they decided. A name another folder beside it has is refused.",
                )?),
                agent_actions::proposing(tool::<MoveDocument>(
                    "move_document",
                    "Move a document of this space into another of its folders, keeping its name, content and links. The person accepts or refuses it on a card first; the result says what they decided. A name another document of that folder has is refused: propose rename_document first. Documents move only within this space.",
                )?),
                agent_actions::proposing(tool::<MoveFolder>(
                    "move_folder",
                    "Move a folder of this space, with its subfolders and documents, under another of its folders (parent_id) or to the top level. The person accepts or refuses it on a card first; the result says what they decided. A name another folder there has, or a move into the folder itself, is refused.",
                )?),
                agent_actions::proposing(tool::<DeleteDocument>(
                    "delete_document",
                    "Delete a document of this space: it leaves the space and search, and a process deliverable it fills is no longer linked. The person confirms it on a card first, one card per document; nothing is deleted unless they accept. Delete only what the person asked to delete: to replace a document's content, propose add_version, which keeps its links and its previous version.",
                )?),
                agent_actions::proposing(tool::<DeleteFolder>(
                    "delete_folder",
                    "Delete a folder of this space with its subfolders. Only a folder holding no document, in it or its subfolders, can be deleted. The person confirms it on a card first; nothing is deleted unless they accept. Delete only what the person asked to delete.",
                )?),
                reading_drafts(agent_actions::proposing(tool::<AddVersion>(
                    "add_version",
                    "Add a new version of a document of this space (document_id), keeping its name, folder and links; the previous version stays retrievable for a while. The new content, with the same extension, is one of: a document of this space, an attachment or produced file of this conversation (source_document_id); a document written in this conversation (writable_document_id); this conversation's Word document made from a template (word_template_document); a workspace file (workspace_path). The person accepts or refuses it on a card first. A document still being processed, a copy just saved included, takes a version: it replaces the content being processed. Returns the updated document, or what the person decided.",
                )?)),
            ],
            ..Default::default()
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let bound: Conversation = bound(&context)?;
        // rmcp moves the request's `_meta` into the context.
        let args = Value::Object(request.arguments.unwrap_or_default());
        Ok(reply(
            Box::pin(self.dispatch(&request.name, args, &bound, &context.meta.0.0))
                .await
                .map_err(not_found)
                .map_err(agent_actions::for_the_model),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_reading_drafts_still_proposes() {
        let save = reading_drafts(agent_actions::proposing(
            tool::<SaveToFolder>("save_to_folder", "Save.").unwrap(),
        ));
        let meta = save.meta.unwrap().0;
        assert_eq!(meta.get("fred/proposes_action"), Some(&Value::Bool(true)));
        assert_eq!(meta.get(READS_DRAFTS_META), Some(&Value::Bool(true)));
    }

    #[test]
    fn a_save_names_exactly_one_source() {
        let save = |value: Value| decode::<SaveToFolder>(value).unwrap().copy(Uuid::nil());
        let folder = Uuid::nil();
        assert!(save(serde_json::json!({"folder_id": folder})).is_err());
        assert!(
            save(serde_json::json!({"folder_id": folder, "document_id": folder, "workspace_path": "a.txt"}))
                .is_err()
        );
        assert!(matches!(
            save(serde_json::json!({"folder_id": folder, "word_template_document": true})),
            Ok(DocumentCopy {
                draft: Some(Draft::WordTemplate {}),
                ..
            })
        ));
        assert!(matches!(
            save(serde_json::json!({"folder_id": folder, "workspace_path": "/notes/a.md"})),
            Ok(DocumentCopy { draft: Some(Draft::WorkspaceFile { path, .. }), .. }) if path == "notes/a.md"
        ));
        assert!(
            save(serde_json::json!({"folder_id": folder, "workspace_path": "../a.md"})).is_err()
        );
        assert!(decode::<SaveToFolder>(serde_json::json!({"folder_id": folder, "x": 1})).is_err());
    }

    #[test]
    fn a_draft_needs_a_capability_that_makes_it() {
        let draft = |value: Value| {
            decode::<SaveToFolder>(value)
                .unwrap()
                .copy(Uuid::nil())
                .unwrap()
                .draft
                .unwrap()
        };
        let folder = Uuid::nil();
        assert_eq!(
            draft_makers(&draft(
                serde_json::json!({"folder_id": folder, "word_template_document": true})
            )),
            ["word_template"]
        );
        assert_eq!(
            draft_makers(&draft(
                serde_json::json!({"folder_id": folder, "writable_document_id": "w1"})
            )),
            ["writable_document", "open_writable_document"]
        );
        assert!(
            draft_makers(&draft(
                serde_json::json!({"folder_id": folder, "workspace_path": "a.md"})
            ))
            .is_empty()
        );
    }

    #[test]
    fn a_version_names_exactly_one_source() {
        let version = |value: Value| decode::<AddVersion>(value).unwrap().source(Uuid::nil());
        let document = Uuid::nil();
        assert!(version(serde_json::json!({"document_id": document})).is_err());
        assert!(
            version(serde_json::json!({"document_id": document, "source_document_id": document, "word_template_document": true}))
                .is_err()
        );
        assert!(matches!(
            version(serde_json::json!({"document_id": document, "writable_document_id": " w1 "})),
            Ok(NewVersion { draft: Some(Draft::WritableDocument { document_id, .. }), version_id: None, .. }) if document_id == "w1"
        ));
        assert!(
            decode::<AddVersion>(serde_json::json!({"document_id": document, "name": "a.md"}))
                .is_err()
        );
    }
}
