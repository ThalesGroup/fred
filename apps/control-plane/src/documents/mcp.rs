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
        AgentActionSourceKind, AgentActionSpace, Call, Outcome, OutcomeDocument, OutcomeFolder,
        Proposal,
    },
    api::AppState,
    authorization, db,
    domain::{Document, Folder, Permission, Space},
    error::{AppError, AppResult},
    mcp::{Conversation, bind_conversation, bound, decode, json, reply, service, tool},
    processing::models::{ProcessingStatus, Profile},
    roles::SpacePermission,
};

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

/// The conversation's space and whether the person can write there, from one decision;
/// the proposal already checked that the conversation is theirs there.
async fn open(state: &AppState, bound: &Conversation) -> AppResult<(Space, bool)> {
    let facts = authorization::load_facts(&state.pool, &bound.person, bound.space).await?;
    authorization::decide(&facts, SpacePermission::Read)?;
    let can_write = authorization::decide(&facts, SpacePermission::Write).is_ok();
    Ok((facts.space.into(), can_write))
}

/// A rule a call breaks, in words for the model: the runtime passes on only invalid
/// input's words, so a refusal of the operation's state is told as one.
fn refused(error: AppError) -> AppError {
    let detail = match error {
        AppError::Problem {
            code: "knowledge_base_managed",
            ..
        } => "A knowledge base fills this from its source; it changes only there.".into(),
        AppError::Problem {
            code: "processing_active",
            ..
        } => "This document is being processed or receiving a new version; try again once \
              list_folder shows its processing done."
            .into(),
        AppError::Problem {
            status: StatusCode::CONFLICT,
            detail,
            ..
        } => detail.into_owned(),
        AppError::Conflict(detail) => detail,
        other => return other,
    };
    AppError::Unprocessable(format!("{detail} Nothing changed."))
}

fn no_folder(id: Uuid) -> AppError {
    AppError::Unprocessable(format!(
        "No folder {id} in this conversation's space. Call list_folder to find one."
    ))
}

/// A folder path from the top level, e.g. `Réunions/2027`.
fn path(ancestors: &[crate::domain::Folder]) -> String {
    ancestors
        .iter()
        .map(|f| name(&f.name))
        .collect::<Vec<_>>()
        .join("/")
}

/// A live folder of the conversation's space, with its path; an unknown one is invalid input.
async fn folder(state: &AppState, space: Uuid, id: Option<Uuid>) -> AppResult<Option<FolderRef>> {
    let Some(id) = id else { return Ok(None) };
    let path = db::folder_path(&state.pool, space, Some(id))
        .await
        .map_err(|error| match error {
            sqlx::Error::RowNotFound => no_folder(id),
            other => other.into(),
        })?;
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
    .await
    .map_err(|error| match (error, input.folder_id) {
        // The conversation is the person's here: what is not found is the folder.
        (AppError::NotFound, Some(id)) => no_folder(id),
        (error, _) => error,
    })?;
    let current = input.folder_id.map(|id| FolderRef {
        id,
        path: path(&directory.ancestors),
    });
    let (mut folders, mut documents) = (Vec::new(), Vec::new());
    for entry in directory.items {
        match entry {
            Entry::Folder(f) => folders.push(ListedFolder {
                id: f.id,
                name: name(&f.name),
            }),
            Entry::Document(d) => documents.push(ListedDocument {
                id: d.id,
                processing: directory.processing.get(&d.id).map(|p| p.status),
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

/// The space as the card names it, after checking the person may write there.
fn writable(space: &Space, can_write: bool) -> AppResult<AgentActionSpace> {
    if !can_write {
        return Err(AppError::Denied(READ_ONLY.into()));
    }
    Ok(space.into())
}

/// A folder of this space as the card names it.
async fn located(state: &AppState, space: Uuid, id: Option<Uuid>) -> AppResult<AgentActionFolder> {
    let path = folder(state, space, id).await?.map(|f| f.path);
    Ok(AgentActionFolder {
        id,
        path: path.unwrap_or_default(),
    })
}

/// A folder of this space the person may add to: not one a knowledge base manages.
async fn destination(
    state: &AppState,
    space: Uuid,
    id: Option<Uuid>,
) -> AppResult<AgentActionFolder> {
    let folder = located(state, space, id).await?;
    if let Some(id) = id {
        crate::knowledge_bases::documents::require_manual_folder(&state.pool, id).await?;
    }
    Ok(folder)
}

/// The person's own request on the conversation's space, under the organization's
/// exclusive lock, in which a proposal runs the operation it proposes and then rolls it
/// back: the same rules as when the person accepts, with nothing written.
async fn trial(
    state: &AppState,
    bound: &Conversation,
) -> AppResult<(sqlx::Transaction<'static, sqlx::Postgres>, Space)> {
    crate::spaces::governance_mutation(&state.pool, &bound.person, bound.space, Permission::Write)
        .await
        .map_err(|error| match error {
            AppError::Forbidden => AppError::Denied(READ_ONLY.into()),
            other => other,
        })
}

/// A live document of the conversation's space; an unknown one is invalid input.
async fn document(conn: &mut PgConnection, space: Uuid, id: Uuid) -> AppResult<Document> {
    match db::document(conn, id).await {
        Ok(document) if document.space_id == space => Ok(document),
        Ok(_) | Err(sqlx::Error::RowNotFound) => Err(AppError::Unprocessable(format!(
            "No document {id} in this conversation's space. Call list_folder to find one."
        ))),
        Err(error) => Err(error.into()),
    }
}

/// A live folder of the conversation's space; an unknown one is invalid input.
async fn live_folder(conn: &mut PgConnection, space: Uuid, id: Uuid) -> AppResult<Folder> {
    match db::folder(conn, id).await {
        Ok(folder) if folder.space_id == space => Ok(folder),
        Ok(_) | Err(sqlx::Error::RowNotFound) => Err(no_folder(id)),
        Err(error) => Err(error.into()),
    }
}

async fn create(
    state: &AppState,
    bound: &Conversation,
    input: CreateFolder,
) -> AppResult<Proposal> {
    let (space, can_write) = open(state, bound).await?;
    let wanted = crate::spaces::folder_name(&input.name)?;
    let parent = destination(state, space.id, input.parent_id).await?;
    let space = writable(&space, can_write)?;
    if let Some(id) = db::folder_named(&state.pool, space.id, input.parent_id, &wanted).await? {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            folder: Some(OutcomeFolder {
                id,
                path: match parent.path.as_str() {
                    "" => name(&wanted),
                    parent => format!("{parent}/{}", name(&wanted)),
                },
            }),
            note: Some("This folder was already there: nothing was created.".into()),
            ..Outcome::default()
        }));
    }
    let levels = parent
        .path
        .split('/')
        .filter(|level| !level.is_empty())
        .count();
    crate::spaces::require_subfolder_room(levels)?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::FolderCreate {
            parent_id: input.parent_id,
            name: wanted.clone(),
        },
        AgentActionPreview::new(space, parent, wanted),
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

/// What a copy or a version is made of, as the card names it, and the name it gets:
/// `wanted`, else the source's, keeping the source's extension.
async fn source(
    state: &AppState,
    bound: &Conversation,
    space: Uuid,
    document: Option<Uuid>,
    draft: Option<&Draft>,
    wanted: Option<String>,
    what: &str,
) -> AppResult<(String, AgentActionSource)> {
    let Some(document) = document else {
        let draft = draft.ok_or_else(one_source)?;
        let name = draft.file_name(wanted.as_deref(), what)?;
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
    let found: Option<(Uuid, String, Option<Uuid>, String, i64)> = sqlx::query_as(
        "select d.space_id, d.name, d.session_id, d.purpose, c.size from document d
         join document_content c on c.id = d.current_content_id
         where d.id = $1 and d.deletion_id is null
            and ((d.session_id is null and d.purpose = 'source')
              or (d.session_id = $2 and d.purpose in ('source', 'output')))",
    )
    .bind(document)
    .bind(bound.session)
    .fetch_optional(&state.pool)
    .await?;
    let (source_space, source_name, session, purpose, size) = found.ok_or_else(|| {
        AppError::Unprocessable(format!(
            "No document {document} here: give a document of this space, or an \
             attachment or produced file of this conversation (list_folder lists them)."
        ))
    })?;
    if source_space != space {
        return Err(AppError::Unprocessable(
            "This document is in another space. You act only in this conversation's \
             space: ask the person to copy it from the Documents page."
                .into(),
        ));
    }
    let name = match wanted {
        Some(wanted) if !names::same_extension(&source_name, &wanted) => {
            return Err(names::extension_changed(what));
        }
        Some(wanted) => wanted,
        None => source_name.clone(),
    };
    let kind = match (session, purpose.as_str()) {
        (None, _) => AgentActionSourceKind::Document,
        (Some(_), "output") => AgentActionSourceKind::Produced,
        (Some(_), _) => AgentActionSourceKind::Attachment,
    };
    Ok((
        name,
        AgentActionSource {
            kind,
            name: source_name,
            size: Some(size),
        },
    ))
}

async fn save(state: &AppState, bound: &Conversation, input: SaveToFolder) -> AppResult<Proposal> {
    let (space, can_write) = open(state, bound).await?;
    let folder = destination(state, space.id, Some(input.folder_id)).await?;
    let mut copy = input.copy(bound.session)?;
    let wanted = copy.name.take();
    let (name, preview) = source(
        state,
        bound,
        space.id,
        copy.source_document_id,
        copy.draft.as_ref(),
        wanted,
        "A copy",
    )
    .await?;
    let space = writable(&space, can_write)?;
    // An estimate: the copy takes the first free name when it is made.
    let free = names::free(
        &mut *state.pool.acquire().await?,
        space.id,
        Destination::Folder(input.folder_id),
        &name,
    )
    .await?;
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
            ..AgentActionPreview::new(space, folder, name)
        },
    ))))
}

/// A new version of a document of this space, made of a conversation file or another
/// document: proposed on the document's current content, which it must still be when
/// the person accepts.
async fn version(state: &AppState, bound: &Conversation, input: AddVersion) -> AppResult<Proposal> {
    let (space, can_write) = open(state, bound).await?;
    let new = input.source(bound.session)?;
    let missing = || {
        AppError::Unprocessable(format!(
            "No document {} in this space: give the id of one of its documents \
             (list_folder lists them).",
            input.document_id
        ))
    };
    let replaced = match super::versions::replaced(
        &mut *state.pool.acquire().await?,
        input.document_id,
        false,
    )
    .await
    {
        Ok(document) if document.space_id == space.id => document,
        Ok(_) | Err(AppError::NotFound) => return Err(missing()),
        Err(error) => return Err(error),
    };
    let folder = destination(state, space.id, replaced.folder_id).await?;
    crate::knowledge_bases::documents::require_manual_document(&state.pool, input.document_id)
        .await?;
    let (name, preview) = source(
        state,
        bound,
        space.id,
        new.source_document_id,
        new.draft.as_ref(),
        Some(replaced.name.clone()),
        "A version",
    )
    .await?;
    let space = writable(&space, can_write)?;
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
            ..AgentActionPreview::new(space, folder, name)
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
        super::moves::move_document_in(&mut tx, &space, &bound.person, current.id, input.folder_id)
            .await?;
    tx.rollback().await?;
    let destination = located(state, space.id, Some(input.folder_id)).await?;
    if !moved.changed {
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
    let moved =
        super::moves::move_folder_in(&mut tx, &space, &bound.person, current.id, input.parent_id)
            .await?;
    tx.rollback().await?;
    if !moved.changed {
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
    let person = &bound.person;
    (state.lifecycle)
        .accept_document_in(&mut tx, person, &space, current.id, None, false)
        .await?;
    tx.rollback().await?;
    let folder = located(state, space.id, current.folder_id).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::DocumentDelete {
            document_id: current.id,
        },
        AgentActionPreview::new((&space).into(), folder, current.name),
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
    let (documents, subfolders): (i64, i64) = sqlx::query_as(
        "with recursive subtree as (
            select id from folder where id = $1
            union all select f.id from folder f join subtree p on f.parent_id = p.id
                where f.deletion_id is null
         ) select (select count(*) from document d join subtree s on s.id = d.folder_id
                    where d.deletion_id is null),
                  (select count(*) - 1 from subtree)",
    )
    .bind(current.id)
    .fetch_one(&mut *tx)
    .await?;
    let tried = (state.lifecycle)
        .accept_folder_in(&mut tx, &bound.person, &space, current.id, false)
        .await;
    tx.rollback().await?;
    match tried {
        Err(AppError::Problem {
            code: "folder_not_empty",
            ..
        }) => {
            return Err(AppError::Unprocessable(format!(
                "\"{}\" still holds {documents} document(s), in it or its subfolders: nothing \
                 changed. A folder is deleted only once it holds no document; if the person \
                 wants them gone, propose delete_document for each first.",
                name(&current.name)
            )));
        }
        tried => tried?,
    };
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
        if name == "list_folder" {
            return json(list(state, bound, decode(args)?).await?);
        }
        let call = Call::new(bound, meta, name, &args)?;
        agent_actions::propose(state, &call, async {
            let validated = match name {
                "create_folder" => create(state, bound, decode(args)?).await,
                "save_to_folder" => save(state, bound, decode(args)?).await,
                "add_version" => version(state, bound, decode(args)?).await,
                "rename_document" => rename_document(state, bound, decode(args)?).await,
                "rename_folder" => rename_folder(state, bound, decode(args)?).await,
                "move_document" => move_document(state, bound, decode(args)?).await,
                "move_folder" => move_folder(state, bound, decode(args)?).await,
                "delete_document" => delete_document(state, bound, decode(args)?).await,
                "delete_folder" => delete_folder(state, bound, decode(args)?).await,
                _ => Err(AppError::NotFound),
            };
            validated.map_err(refused)
        })
        .await
    }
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
                    "Create a folder in this conversation's space, at the top level or under parent_id. The person accepts or refuses it on a card first; the result says what they decided. If a folder with this name is already there, it is returned.",
                )?),
                agent_actions::proposing(tool::<SaveToFolder>(
                    "save_to_folder",
                    "Save a copy into a folder of this conversation's space. The source is one of: a document of this space, an attachment or produced file of this conversation (document_id); a document written in this conversation (writable_document_id); this conversation's Word document made from a template (word_template_document); a workspace file (workspace_path). The person accepts or refuses it on a card first, and the source stays where it is. The copy is processed for search like an uploaded document. A name already taken in the folder gets a number: to update that document instead, use add_version. Returns the saved document and its final name, or what the person decided.",
                )?),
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
                    "Delete a document of this space: it leaves the space and search. The person confirms it on a card first, one card per document; nothing is deleted unless they accept. Delete only what the person asked to delete.",
                )?),
                agent_actions::proposing(tool::<DeleteFolder>(
                    "delete_folder",
                    "Delete a folder of this space with its subfolders. Only a folder holding no document, in it or its subfolders, can be deleted. The person confirms it on a card first; nothing is deleted unless they accept. Delete only what the person asked to delete.",
                )?),
                agent_actions::proposing(tool::<AddVersion>(
                    "add_version",
                    "Add a new version of a document of this space (document_id), keeping its name, folder and links; the previous version stays retrievable for a while. The new content, with the same extension, is one of: a document of this space, an attachment or produced file of this conversation (source_document_id); a document written in this conversation (writable_document_id); this conversation's Word document made from a template (word_template_document); a workspace file (workspace_path). The person accepts or refuses it on a card first. Returns the updated document, or what the person decided.",
                )?),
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
            Box::pin(self.dispatch(&request.name, args, &bound, &context.meta.0.0)).await,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
