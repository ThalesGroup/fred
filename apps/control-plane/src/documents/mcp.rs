// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the `document_organization` capability, served as native MCP to agents that
//! carry it. A call is bound to a conversation of the person the agent acts for, and
//! works only in that conversation's space, even where the person could reach others.
//!
//! Reading is delegated: `list_folder` answers with the person's Read. A delegated call
//! writes no space content (arc42 §3.7): `create_folder` and `save_to_folder` pause for
//! the person's approval card, which creates the folder or copies the document with the
//! person's own token through the Documents routes, the copy keyed by the tool call.
//! After the run resumes, the tool only reads what became of it.

use std::sync::Arc;

use axum::Router;
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    Storage,
    copies::agent_action_key,
    exports::Draft,
    models::{Entry, EntryOrder, EntryQuery, UploadStatus},
};
use crate::{
    api::AppState,
    authorization,
    business_process::mcp::{
        Conversation, bind_conversation, decode, json, protocol_error, tool, tool_error,
        transport_config,
    },
    db,
    domain::{Permission, Space},
    error::{AppError, AppResult},
    processing::models::ProcessingStatus,
    roles::SpacePermission,
};

/// The `_meta` key carrying the runtime's id of the tool call being executed.
const TOOL_CALL_META: &str = "fred/tool_call_id";
/// Entries listed per call, and conversation files listed.
const LISTED: i64 = 50;
const LISTED_FILES: i64 = 50;
/// Names are cut to this many characters in what the model reads.
const NAME_CHARS: usize = 120;

const READ_ONLY: &str = "The person you act for can only read the documents of this space: \
     nothing changed. Tell them what you would create or save, and that a member who can \
     edit here can do it.";
const NOT_DONE: &str = "Nothing changed: the person's approval did not carry out this action. \
     Tell them; they can do it themselves on the Documents page.";

pub fn routes(state: AppState) -> Router {
    let server = Server {
        state: state.clone(),
    };
    let service = StreamableHttpService::new(
        move || Ok(server.clone()),
        Arc::new(NeverSessionManager::default()),
        transport_config(),
    );
    Router::new()
        .route_service("/spaces/{space_id}/documents/mcp", service)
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

#[derive(Serialize)]
struct Outcome {
    /// `created`, `saved` or `in_progress`; else `not_done`, with the reason.
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder: Option<FolderRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<ListedFolder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

fn name(text: &str) -> String {
    text.trim().chars().take(NAME_CHARS).collect()
}

/// The conversation's space, after checking the conversation is the person's there.
async fn open(state: &AppState, bound: &Conversation) -> AppResult<(Space, bool)> {
    let owned: bool = sqlx::query_scalar(
        "select exists(select 1 from session_metadata where session_id = $1 and space_id = $2
            and user_id = $3 and deletion_id is null)",
    )
    .bind(bound.session)
    .bind(bound.space)
    .bind(&bound.person)
    .fetch_one(&state.pool)
    .await?;
    if !owned {
        return Err(AppError::NotFound);
    }
    let facts = authorization::load_facts(&state.pool, &bound.person, bound.space).await?;
    authorization::decide(&facts, SpacePermission::Read)?;
    let can_write = authorization::decide(&facts, SpacePermission::Write).is_ok();
    let space =
        authorization::authorize(&state.pool, &bound.person, bound.space, Permission::Read).await?;
    Ok((space, can_write))
}

/// A live folder of the conversation's space, with its path; an unknown one is invalid input.
async fn folder(state: &AppState, space: Uuid, id: Option<Uuid>) -> AppResult<Option<FolderRef>> {
    let Some(id) = id else { return Ok(None) };
    let ancestors = db::folder_ancestors(&state.pool, space, Some(id))
        .await
        .map_err(|_| {
            AppError::Unprocessable(format!(
                "No folder {id} in this conversation's space. Call list_folder to find one."
            ))
        })?;
    Ok(Some(FolderRef {
        id,
        path: ancestors
            .iter()
            .map(|f| name(&f.name))
            .collect::<Vec<_>>()
            .join("/"),
    }))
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
    let (space, _) = open(state, bound).await?;
    let current = folder(state, space.id, input.folder_id).await?;
    let directory = Storage::directory(
        &state.pool,
        &bound.person,
        space.id,
        EntryQuery {
            parent_id: input.folder_id,
            search: input.search,
            order: Some(EntryOrder::NameAsc),
            offset: input.offset,
            limit: Some(LISTED),
        },
    )
    .await?;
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
        space: name(&space.name),
        folder: current,
        can_write: directory.can_write,
        folders,
        documents,
        total: directory.total,
        next_offset: (next < directory.total).then_some(next),
        conversation_files: conversation_files(&state.pool, space.id, bound.session).await?,
    })
}

async fn create(state: &AppState, bound: &Conversation, input: CreateFolder) -> AppResult<Outcome> {
    let (space, can_write) = open(state, bound).await?;
    let wanted = crate::spaces::folder_name(&input.name)?;
    let parent = folder(state, space.id, input.parent_id).await?;
    if !can_write {
        return Err(AppError::Denied(READ_ONLY.into()));
    }
    // The card created it, or found it already there.
    let id: Option<Uuid> = sqlx::query_scalar(
        "select id from folder where space_id = $1 and parent_id is not distinct from $2
            and name = $3 and deletion_id is null",
    )
    .bind(space.id)
    .bind(input.parent_id)
    .bind(&wanted)
    .fetch_optional(&state.pool)
    .await?;
    Ok(match id {
        Some(id) => Outcome {
            status: "created",
            folder: Some(FolderRef {
                id,
                path: parent.map(|p| p.path + "/").unwrap_or_default() + &name(&wanted),
            }),
            document: None,
            note: Some(
                "The folder is there; if it already existed, it is the one returned.".into(),
            ),
        },
        None => Outcome {
            status: "not_done",
            folder: None,
            document: None,
            note: Some(NOT_DONE.into()),
        },
    })
}

impl SaveToFolder {
    /// The source as the approval card copies it: a document, or a draft.
    fn source(&self) -> AppResult<(Option<Uuid>, Option<Draft>)> {
        let draft = match (
            &self.writable_document_id,
            self.word_template_document.unwrap_or(false),
            &self.workspace_path,
        ) {
            (Some(id), false, None) => Some(Draft::WritableDocument {
                document_id: id.trim().to_owned(),
                sha256: None,
            }),
            (None, true, None) => Some(Draft::WordTemplate {}),
            (None, false, Some(path)) => Some(Draft::WorkspaceFile {
                path: path.trim().trim_start_matches('/').to_owned(),
                sha256: None,
            }),
            (None, false, None) => None,
            _ => return Err(one_source()),
        };
        if draft.is_some() == self.document_id.is_some() {
            return Err(one_source());
        }
        if let Some(draft) = &draft {
            draft.validate()?;
        }
        Ok((self.document_id, draft))
    }
}

fn one_source() -> AppError {
    AppError::Unprocessable(
        "Give exactly one source: document_id, writable_document_id, word_template_document \
         or workspace_path."
            .into(),
    )
}

async fn save(
    state: &AppState,
    bound: &Conversation,
    input: SaveToFolder,
    tool_call: Option<&str>,
) -> AppResult<Outcome> {
    let (space, can_write) = open(state, bound).await?;
    let destination = folder(state, space.id, Some(input.folder_id)).await?;
    let (document, draft) = input.source()?;
    // The name the person was shown, before any number added on a clash.
    let wanted = match (&input.name, document, &draft) {
        (Some(wanted), _, _) => Some(wanted.nfc().collect::<String>()),
        (None, Some(document), _) => {
            let source: Option<(Uuid, String)> = sqlx::query_as(
                "select space_id, name from document where id = $1 and deletion_id is null
                    and ((session_id is null and purpose = 'source')
                      or (session_id = $2 and purpose in ('source', 'output')))",
            )
            .bind(document)
            .bind(bound.session)
            .fetch_optional(&state.pool)
            .await?;
            match source {
                Some((source_space, _)) if source_space != space.id => {
                    return Err(AppError::Unprocessable(
                        "This document is in another space. You act only in this conversation's \
                         space: ask the person to copy it from the Documents page."
                            .into(),
                    ));
                }
                Some((_, source)) => Some(source),
                None => {
                    return Err(AppError::Unprocessable(format!(
                        "No document {document} here: give a document of this space, or an \
                         attachment or produced file of this conversation (list_folder lists them)."
                    )));
                }
            }
        }
        (None, None, Some(draft)) => draft.file_name(None).ok(),
        (None, None, None) => None,
    };
    if !can_write {
        return Err(AppError::Denied(READ_ONLY.into()));
    }
    let not_done = || Outcome {
        status: "not_done",
        folder: None,
        document: None,
        note: Some(NOT_DONE.into()),
    };
    let Some(call) = tool_call else {
        return Ok(not_done());
    };
    let key = agent_action_key(bound.session, call);
    let receipt: Option<(Option<Uuid>, String, UploadStatus, Option<String>)> = sqlx::query_as(
        "select folder_id, name, status, error_code from document_upload
         where actor = $1 and request_key = $2",
    )
    .bind(&bound.person)
    .bind(key)
    .fetch_optional(&state.pool)
    .await?;
    let Some((placed, saved, status, error)) = receipt else {
        return Ok(not_done());
    };
    if placed != Some(input.folder_id) {
        return Ok(not_done());
    }
    let document_id: Option<Uuid> = sqlx::query_scalar(
        "select target_document_id from document_upload where actor = $1 and request_key = $2",
    )
    .bind(&bound.person)
    .bind(key)
    .fetch_one(&state.pool)
    .await?;
    Ok(match status {
        UploadStatus::Stored => {
            let renamed = wanted.as_deref().is_some_and(|wanted| wanted != saved);
            let processed: bool = sqlx::query_scalar(
                "select exists(select 1 from document_processing where document_id = $1)",
            )
            .bind(document_id)
            .fetch_one(&state.pool)
            .await?;
            let mut notes = Vec::new();
            if renamed {
                notes.push(format!(
                    "A document named \"{}\" was already in this folder, so the copy was saved \
                     as \"{}\". If the person meant to replace that document, tell them that \
                     adding a new version of an existing document is not available here yet.",
                    name(wanted.as_deref().unwrap_or_default()),
                    name(&saved)
                ));
            }
            if processed {
                notes.push(
                    "It is being processed like an uploaded document; search finds it once that \
                     is done."
                        .into(),
                );
            }
            Outcome {
                status: "saved",
                folder: destination,
                document: document_id.map(|id| ListedFolder {
                    id,
                    name: name(&saved),
                }),
                note: (!notes.is_empty()).then(|| notes.join(" ")),
            }
        }
        UploadStatus::Pending => Outcome {
            status: "in_progress",
            folder: destination,
            document: None,
            note: Some(
                "The copy is still being saved; call list_folder in a moment to see it.".into(),
            ),
        },
        UploadStatus::Failed => Outcome {
            status: "not_done",
            folder: destination,
            document: None,
            note: Some(format!(
                "The copy failed ({}); nothing was saved.",
                error.as_deref().unwrap_or("unknown")
            )),
        },
    })
}

impl Server {
    async fn dispatch(
        &self,
        name: &str,
        args: Value,
        bound: &Conversation,
        tool_call: Option<&str>,
    ) -> AppResult<Value> {
        match name {
            "list_folder" => json(list(&self.state, bound, decode(args)?).await?),
            "create_folder" => json(create(&self.state, bound, decode(args)?).await?),
            "save_to_folder" => json(save(&self.state, bound, decode(args)?, tool_call).await?),
            _ => Err(AppError::NotFound),
        }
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
                tool::<CreateFolder>(
                    "create_folder",
                    "Create a folder in this conversation's space, at the top level or under parent_id. The person confirms it in the conversation first. If a folder with this name is already there, it is returned.",
                )?,
                tool::<SaveToFolder>(
                    "save_to_folder",
                    "Save a copy into a folder of this conversation's space. The source is one of: a document of this space, an attachment or produced file of this conversation (document_id); a document written in this conversation (writable_document_id); this conversation's Word document made from a template (word_template_document); a workspace file (workspace_path). The person confirms it in the conversation first, and the source stays where it is. The copy is processed for search like an uploaded document. Returns the saved document and its final name.",
                )?,
            ],
            ..Default::default()
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let bound = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|parts| parts.extensions.get::<Conversation>())
            .cloned()
            .ok_or_else(protocol_error)?;
        // rmcp moves the request's `_meta` into the context.
        let tool_call = context
            .meta
            .get(TOOL_CALL_META)
            .and_then(Value::as_str)
            .filter(|call| (1..=256).contains(&call.chars().count()))
            .map(str::to_owned);
        let args = Value::Object(request.arguments.unwrap_or_default());
        let result = match Box::pin(self.dispatch(
            &request.name,
            args,
            &bound,
            tool_call.as_deref(),
        ))
        .await
        {
            Ok(value) => CallToolResult::structured(value),
            Err(error) => tool_error(error),
        };
        Ok(result.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_names_exactly_one_source() {
        let save = |value: Value| decode::<SaveToFolder>(value).unwrap().source();
        let folder = Uuid::nil();
        assert!(save(serde_json::json!({"folder_id": folder})).is_err());
        assert!(
            save(serde_json::json!({"folder_id": folder, "document_id": folder, "workspace_path": "a.txt"}))
                .is_err()
        );
        assert!(matches!(
            save(serde_json::json!({"folder_id": folder, "word_template_document": true})),
            Ok((None, Some(Draft::WordTemplate {})))
        ));
        assert!(matches!(
            save(serde_json::json!({"folder_id": folder, "workspace_path": "/notes/a.md"})),
            Ok((None, Some(Draft::WorkspaceFile { path, .. }))) if path == "notes/a.md"
        ));
        assert!(
            save(serde_json::json!({"folder_id": folder, "workspace_path": "../a.md"})).is_err()
        );
        assert!(decode::<SaveToFolder>(serde_json::json!({"folder_id": folder, "x": 1})).is_err());
    }

    #[test]
    fn agent_actions_are_keyed_by_their_tool_call() {
        let session = Uuid::nil();
        assert_eq!(
            agent_action_key(session, "call_1"),
            agent_action_key(session, "call_1")
        );
        assert_ne!(
            agent_action_key(session, "call_1"),
            agent_action_key(session, "call_2")
        );
        // The browser card derives the same key: UUID v5, URL namespace.
        assert_eq!(
            agent_action_key(session, "call_1").to_string(),
            "ae39cd88-8aba-58f5-b8c9-5506b0d13676"
        );
    }
}
