// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! An agent's write, proposed in a conversation and decided by its owner (arc42 §3.7).
//!
//! A native tool that writes never writes: the domain that owns the tool validates the
//! call fully, with the person's rights, and proposes it here as a normalized request
//! with a frozen preview. The runtime pauses the run on a card; the person accepts or
//! refuses it with their own token, and Control Plane executes the stored request with
//! that person's current rights (`execute`). When the run resumes, the same call reads
//! what became of its proposal, by id. Proposing writes no space content.

/// A stored proposal, with its expiry evaluated by the database clock.
macro_rules! row {
    () => {
        "select *, clock_timestamp() >= expires_at as expired from agent_action"
    };
}

mod execute;
pub mod http;

use std::future::Future;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::types::Json;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    api::AppState,
    documents::models::{DocumentCopy, NewVersion},
    domain::{Space, SpaceKind},
    error::{AppError, AppResult},
    mcp::Conversation,
    process::FilledDeliverable,
};

/// The `_meta` keys of a proposing tool call: the runtime's graph task and tool call,
/// which a replay after the pause repeats, and, once the person answered the card, the
/// proposal the call reads.
const TOOL_CALL_META: &str = "fred/tool_call_id";
const GRAPH_TASK_META: &str = "fred/graph_task";
const ANSWERED_META: &str = "fred/agent_action_id";
/// The `_meta` key a proposing tool's definition carries.
const PROPOSES_ACTION_META: &str = "fred/proposes_action";

/// What an agent may propose: its stored request's `kind` tag, read back as stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, ToSchema)]
#[sqlx(type_name = "text")]
pub enum AgentActionKind {
    #[serde(rename = "folder.create")]
    #[sqlx(rename = "folder.create")]
    FolderCreate,
    #[serde(rename = "document.copy")]
    #[sqlx(rename = "document.copy")]
    DocumentCopy,
    #[serde(rename = "document.version")]
    #[sqlx(rename = "document.version")]
    DocumentVersion,
    #[serde(rename = "document.rename")]
    #[sqlx(rename = "document.rename")]
    DocumentRename,
    #[serde(rename = "folder.rename")]
    #[sqlx(rename = "folder.rename")]
    FolderRename,
    #[serde(rename = "document.move")]
    #[sqlx(rename = "document.move")]
    DocumentMove,
    #[serde(rename = "folder.move")]
    #[sqlx(rename = "folder.move")]
    FolderMove,
    #[serde(rename = "document.delete")]
    #[sqlx(rename = "document.delete")]
    DocumentDelete,
    #[serde(rename = "folder.delete")]
    #[sqlx(rename = "folder.delete")]
    FolderDelete,
    #[serde(rename = "process.link_deliverable")]
    #[sqlx(rename = "process.link_deliverable")]
    LinkDeliverable,
    #[serde(rename = "process.change")]
    #[sqlx(rename = "process.change")]
    ProcessChange,
}

/// A stored proposal's lifecycle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "text", rename_all = "snake_case")]
enum Status {
    Proposed,
    Executing,
    Done,
    Failed,
    Refused,
    Abandoned,
}

/// A proposal's lifecycle as the person sees it: an undecided proposal past its
/// `expires_at` is `expired`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentActionStatus {
    Proposed,
    Executing,
    Done,
    Failed,
    Refused,
    Abandoned,
    Expired,
}

/// The stored request Control Plane executes on acceptance; never sent by a browser.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub(crate) enum ActionRequest {
    #[serde(rename = "folder.create")]
    FolderCreate {
        parent_id: Option<Uuid>,
        /// Canonical folder name.
        name: String,
    },
    /// The copy the Documents page would make into `folder_id`, from the conversation.
    #[serde(rename = "document.copy")]
    DocumentCopy { folder_id: Uuid, copy: DocumentCopy },
    /// The version the Documents page would add to `document_id`, from the conversation,
    /// in place of its current version when proposed (`source.replaces`).
    #[serde(rename = "document.version")]
    DocumentVersion {
        document_id: Uuid,
        source: NewVersion,
    },
    #[serde(rename = "process.link_deliverable")]
    LinkDeliverable {
        deliverable_key: String,
        document_id: Uuid,
        expected_document_id: Option<Uuid>,
    },
    #[serde(rename = "process.change")]
    ProcessChange {
        change: crate::process::change::Change,
    },
    /// The rename the Documents page would make, to a canonical `name`.
    #[serde(rename = "document.rename")]
    DocumentRename { document_id: Uuid, name: String },
    #[serde(rename = "folder.rename")]
    FolderRename { folder_id: Uuid, name: String },
    /// The move the Documents page would make, within the conversation's space.
    #[serde(rename = "document.move")]
    DocumentMove { document_id: Uuid, folder_id: Uuid },
    /// A folder's move under `parent_id`, or to the top level, with its content.
    #[serde(rename = "folder.move")]
    FolderMove {
        folder_id: Uuid,
        parent_id: Option<Uuid>,
    },
    /// The deletion the Documents page would make, with the space's retention.
    #[serde(rename = "document.delete")]
    DocumentDelete { document_id: Uuid },
    /// The deletion of a folder holding no document, with its subfolders.
    #[serde(rename = "folder.delete")]
    FolderDelete {
        folder_id: Uuid,
        subtree: Vec<(Uuid, Option<Uuid>, String)>,
    },
}

/// What a request changes, which its card names.
pub(crate) enum Subject {
    Document(Uuid),
    Folder(Uuid),
}

impl ActionRequest {
    /// The document or folder of the space the request changes; none for a request
    /// that only adds to the space.
    fn subject(&self) -> Option<Subject> {
        match self {
            Self::DocumentVersion { document_id, .. }
            | Self::DocumentRename { document_id, .. }
            | Self::DocumentMove { document_id, .. }
            | Self::DocumentDelete { document_id } => Some(Subject::Document(*document_id)),
            Self::FolderRename { folder_id, .. }
            | Self::FolderMove { folder_id, .. }
            | Self::FolderDelete { folder_id, .. } => Some(Subject::Folder(*folder_id)),
            Self::FolderCreate { .. }
            | Self::DocumentCopy { .. }
            | Self::LinkDeliverable { .. }
            | Self::ProcessChange { .. } => None,
        }
    }
}

/// The document or folder a request changes is no longer as its card showed it.
fn content_changed() -> AppError {
    AppError::problem(
        axum::http::StatusCode::CONFLICT,
        "content_changed",
        "What this request is about changed since it was proposed: nothing changed.",
    )
}

/// What the card shows, resolved and frozen when proposed. For a request that changes
/// a document or a folder, its `folder`, `name` and `version` are the state the person
/// decides on: acceptance refuses once they no longer hold.
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionPreview {
    /// The conversation's space, where the action writes.
    pub space: AgentActionSpace,
    /// The parent of a new, renamed, moved or deleted folder, a copy's destination, or
    /// the folder of the document the action is about.
    pub folder: AgentActionFolder,
    /// Where a move puts the document or folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<AgentActionFolder>,
    /// The new folder's name, the copy's, or the current name of the document or folder
    /// the action is about.
    pub name: String,
    /// The current version of the document a deletion or a version replaces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<Uuid>,
    /// The name a rename gives.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_name: Option<String>,
    /// The subfolders a folder's deletion removes with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subfolders: Option<i64>,
    /// The name a copy gets because `name` was taken when proposed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numbered_name: Option<String>,
    /// What a copy or a version is made of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AgentActionSource>,
    /// Whether a copy or a version is processed for search.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processed: Option<bool>,
    /// Exact consequences of a project process change, frozen before the person decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process: Option<crate::process::change::ProcessReview>,
    /// The deliverable a link fills.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<AgentActionLink>,
    /// The project process deliverables a deleted document fills: once it is deleted,
    /// they are no longer linked.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<FilledDeliverable>,
}

impl AgentActionPreview {
    /// Where the action writes and what it is about, with nothing more to show.
    pub(crate) fn new(space: AgentActionSpace, folder: AgentActionFolder, name: String) -> Self {
        Self {
            space,
            folder,
            destination: None,
            name,
            version: None,
            new_name: None,
            subfolders: None,
            numbered_name: None,
            source: None,
            processed: None,
            link: None,
            process: None,
            deliverables: Vec::new(),
        }
    }
}

/// An expected deliverable of the project's process, as named when proposed: produced
/// by an activity or by a checkpoint.
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionLink {
    /// The activity's number, e.g. `1.2`: the second activity of phase 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_name: Option<String>,
    /// The checkpoint producing it, such as its minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_name: Option<String>,
    pub deliverable_key: String,
    pub deliverable_name: String,
    /// The document linked to the deliverable when proposed, which the link replaces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionSpace {
    pub id: Uuid,
    pub name: String,
    pub kind: SpaceKind,
}

impl From<&Space> for AgentActionSpace {
    fn from(space: &Space) -> Self {
        Self {
            id: space.id,
            name: space.name.clone(),
            kind: space.kind,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, ToSchema)]
pub struct AgentActionFolder {
    /// None for the top level.
    pub id: Option<Uuid>,
    /// From the top level, e.g. `Réunions/2027`; empty for the top level.
    pub path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionSource {
    pub kind: AgentActionSourceKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<i64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentActionSourceKind {
    /// A document of the space.
    Document,
    /// A file the person attached to the conversation.
    Attachment,
    /// A file produced in the conversation.
    Produced,
    /// A document written in the conversation.
    Written,
    /// The conversation's Word document made from a template.
    WordTemplate,
    /// A file of the conversation's workspace.
    WorkspaceFile,
}

/// What an executed action wrote.
#[derive(Clone, Debug, Default, Serialize, Deserialize, ToSchema)]
pub struct AgentActionResult {
    /// The created or moved folder, or the copy's, versioned or moved document's folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<Uuid>,
    /// That folder's path from the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// The copy, or the versioned document.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_id: Option<Uuid>,
    /// The created folder's or the document's final name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// One stored proposal, read with `row!()`.
#[derive(sqlx::FromRow)]
pub(crate) struct Row {
    id: Uuid,
    session_id: Uuid,
    space_id: Uuid,
    actor: String,
    agent_instance_id: Uuid,
    agent_name: String,
    kind: AgentActionKind,
    request: Json<ActionRequest>,
    preview: Json<AgentActionPreview>,
    status: Status,
    attempt: i16,
    expires_at: DateTime<Utc>,
    result: Option<Json<AgentActionResult>>,
    error_code: Option<String>,
    error_message: Option<String>,
    expired: bool,
}

/// How the person's card and the Agent action routes see a proposal.
#[derive(Serialize, ToSchema)]
pub struct AgentActionView {
    pub id: Uuid,
    pub kind: AgentActionKind,
    pub status: AgentActionStatus,
    /// After it, an undecided proposal is expired and a failed one cannot be retried.
    pub expires_at: DateTime<Utc>,
    /// The agent that proposed it, named as it was then.
    pub agent_name: String,
    pub preview: AgentActionPreview,
    pub result: Option<AgentActionResult>,
    pub failure: Option<AgentActionFailure>,
    /// Whether accepting again retries a failed execution: only after a transient failure
    /// (work under way, a transfer cut short); any other failure is final.
    pub can_retry: bool,
}

/// Why the last execution failed.
#[derive(Serialize, ToSchema)]
pub struct AgentActionFailure {
    /// `forbidden`, `not_found`, `invalid`, `quota_exceeded`, `name_conflict`, `conflict`,
    /// `knowledge_base_managed`, `content_changed`, `draft_not_found`, `extension_changed`,
    /// `file_too_large`, `upload_timeout`, `interrupted`, `process_refused`,
    /// `processing_active`, `retrieval_pending`, `version_pending`, `folder_not_empty`,
    /// `upload_pending`, or
    /// another error code of the operation.
    pub code: String,
    pub message: String,
}

impl Row {
    /// The status a reader sees.
    fn status(&self) -> AgentActionStatus {
        match self.status {
            Status::Proposed if self.expired => AgentActionStatus::Expired,
            Status::Proposed => AgentActionStatus::Proposed,
            Status::Executing => AgentActionStatus::Executing,
            Status::Done => AgentActionStatus::Done,
            Status::Failed => AgentActionStatus::Failed,
            Status::Refused => AgentActionStatus::Refused,
            Status::Abandoned => AgentActionStatus::Abandoned,
        }
    }

    fn view(&self) -> AgentActionView {
        let status = self.status();
        AgentActionView {
            id: self.id,
            kind: self.kind,
            status,
            expires_at: self.expires_at,
            agent_name: self.agent_name.clone(),
            preview: self.preview.0.clone(),
            result: self.result.as_ref().map(|r| r.0.clone()),
            failure: self.error_code.as_ref().map(|code| AgentActionFailure {
                code: code.clone(),
                message: self.error_message.clone().unwrap_or_default(),
            }),
            can_retry: self.retryable(),
        }
    }

    /// Whether accepting again may carry out a failed execution: only after a transient
    /// failure, before its expiry and within its attempts. Any other failure is final: it
    /// would fail the same way, so the run resumes and the agent reads it.
    fn retryable(&self) -> bool {
        self.status == Status::Failed
            && !self.expired
            && self.attempt < execute::ATTEMPTS
            && self.error_code.as_deref().is_some_and(transient)
    }
}

/// Failures a later attempt may overcome: work under way on a document (`busy`), a
/// concurrent change, a corpus reindex, an import under way in the folder, or a transfer
/// interrupted, lapsed, stalled or still running, since each attempt uploads under its
/// own key. An outage or a lapsed credential records no failure but `interrupted`, the
/// attempt left to its journal (`execute::reconcile`). Any other code is final, as the
/// same request fails the same way: rights, a source or destination gone, a name, content
/// or extension changed since the proposal, a full space (`quota_exceeded`) or a folder
/// not empty (`folder_not_empty`) wait for the person, who asks the agent again.
fn transient(code: &str) -> bool {
    busy(code).is_some()
        || matches!(
            code,
            "conflict"
                | "corpus_reindex_running"
                | "interrupted"
                | "upload_expired"
                | "upload_in_progress"
                | "upload_pending"
                | "upload_timeout"
        )
}

/// A call of a proposing tool: its conversation, its invocation and its raw input.
pub(crate) struct Call {
    bound: Conversation,
    invocation: String,
    digest: String,
    /// The proposal whose card the person answered: the call then only reads it.
    answered: Option<Uuid>,
}

impl Call {
    /// Identifies the call from its `_meta`; without the runtime's ids it cannot pause
    /// for the person, so it is refused.
    pub(crate) fn new(
        bound: &Conversation,
        meta: &Map<String, Value>,
        tool: &str,
        args: &Value,
    ) -> AppResult<Self> {
        let cannot_ask = || {
            AppError::Unprocessable(
                "This call cannot ask the person: nothing changed. Tell them what you would \
                 do, so they can do it themselves."
                    .into(),
            )
        };
        let id = |key| {
            meta.get(key)
                .and_then(Value::as_str)
                .filter(|id| {
                    (1..=256).contains(&id.chars().count()) && !id.chars().any(char::is_control)
                })
                .ok_or_else(cannot_ask)
        };
        let answered = match meta.get(ANSWERED_META) {
            None => None,
            Some(id) => Some(
                id.as_str()
                    .and_then(|id| id.parse().ok())
                    .ok_or_else(cannot_ask)?,
            ),
        };
        // serde_json maps are sorted: the same input always gives the same digest.
        let digest = format!(
            "{:x}",
            Sha256::digest(json!([tool, args]).to_string().as_bytes())
        );
        Ok(Self {
            bound: bound.clone(),
            invocation: format!("{}:{}", id(GRAPH_TASK_META)?, id(TOOL_CALL_META)?),
            digest,
            answered,
        })
    }
}

/// A tool that proposes an agent action, as its definition declares it.
pub(crate) fn proposing(tool: rmcp::model::Tool) -> rmcp::model::Tool {
    let mut meta = rmcp::model::MetaObject::new();
    meta.0.insert(PROPOSES_ACTION_META.into(), true.into());
    tool.with_meta(meta)
}

/// What the domain makes of a new call.
pub(crate) enum Proposal {
    /// Ask the person.
    Action(Box<(ActionRequest, AgentActionPreview)>),
    /// Nothing to ask: what the call wants is already there.
    AlreadyDone(Outcome),
}

/// What the model reads about a call, the same shape for every kind.
#[derive(Default, Serialize)]
pub(crate) struct Outcome {
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<OutcomeFolder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<OutcomeDocument>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<OutcomeLink>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct OutcomeFolder {
    pub id: Uuid,
    pub path: String,
}

#[derive(Serialize)]
pub(crate) struct OutcomeDocument {
    pub id: Uuid,
    pub name: String,
}

#[derive(Serialize)]
pub(crate) struct OutcomeLink {
    /// The activity's number, or the checkpoint's name.
    pub producer: String,
    pub deliverable: String,
    pub document: OutcomeDocument,
}

/// Proposes the call, or reads its proposal: what the runtime or the model reads.
/// `validate` runs only for a new call; it checks the input with the person's rights and
/// resolves the preview, and its errors reach the model with no proposal and no card.
pub(crate) async fn propose(
    state: &AppState,
    call: &Call,
    validate: impl Future<Output = AppResult<Proposal>>,
) -> AppResult<Value> {
    let bound = &call.bound;
    let agent: Uuid = bound
        .agent
        .as_deref()
        .and_then(|agent| agent.parse().ok())
        .ok_or_else(|| AppError::Unprocessable("A bound agent is required.".into()))?;
    // The conversation is the person's, live, and run by the asserted agent.
    let agent_name: String = sqlx::query_scalar(
        "select agent_display_name from session_metadata where session_id = $1
            and space_id = $2 and user_id = $3 and agent_instance_id = $4 and deletion_id is null",
    )
    .bind(bound.session)
    .bind(bound.space)
    .bind(&bound.person)
    .bind(agent)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    // This call's proposal: by id once answered, else by its invocation and input.
    let mine = concat!(
        row!(),
        " where session_id = $1 and actor = $2 and input_digest = $3",
        " and (id = $4 or ($4 is null and invocation = $5))"
    );
    let find = || {
        sqlx::query_as::<_, Row>(mine)
            .bind(bound.session)
            .bind(&bound.person)
            .bind(&call.digest)
            .bind(call.answered)
            .bind(&call.invocation)
            .fetch_optional(&state.pool)
    };
    let row = match find().await? {
        Some(row) => row,
        None if call.answered.is_some() => {
            return Err(AppError::Unprocessable(
                "This call has no proposal: nothing changed.".into(),
            ));
        }
        None => {
            let (request, preview) = match validate.await? {
                Proposal::Action(action) => *action,
                Proposal::AlreadyDone(outcome) => return model_value(&outcome),
            };
            let inserted = sqlx::query_as::<_, Row>(
                "insert into agent_action(id, session_id, space_id, actor, agent_instance_id,
                    agent_name, invocation, input_digest, kind, request, preview, expires_at)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9->>'kind', $9, $10,
                    clock_timestamp() + interval '7 days')
                 on conflict (session_id, invocation, input_digest) do nothing
                 returning *, false as expired",
            )
            .bind(Uuid::new_v4())
            .bind(bound.session)
            .bind(bound.space)
            .bind(&bound.person)
            .bind(agent)
            .bind(&agent_name)
            .bind(&call.invocation)
            .bind(&call.digest)
            .bind(Json(&request))
            .bind(Json(&preview))
            .fetch_optional(&state.pool)
            .await?;
            match inserted {
                Some(row) => {
                    audit(&row, "agent_action.proposed");
                    row
                }
                // A concurrent replay of the same call proposed it first.
                None => find().await?.ok_or(AppError::NotFound)?,
            }
        }
    };
    let mut row = execute::reconcile(state, row).await?;
    // An expired proposal stays expired; a live undecided one waits for its card.
    if row.status() == AgentActionStatus::Proposed {
        if call.answered.is_none() {
            return Ok(json!({"agent_action": {
                "id": row.id, "kind": row.kind, "status": "awaiting_approval",
            }}));
        }
        // The run resumed with no decision recorded: the proposal closes undecided.
        let abandoned = sqlx::query_as::<_, Row>(
            "update agent_action set status = 'abandoned', decided_at = clock_timestamp()
             where id = $1 and status = 'proposed' returning *, false as expired",
        )
        .bind(row.id)
        .fetch_optional(&state.pool)
        .await?;
        row = match abandoned {
            Some(row) => {
                audit(&row, "agent_action.abandoned");
                row
            }
            // The person decided meanwhile.
            None => execute::load(&state.pool, &row.actor, row.id, false).await?,
        };
    }
    model_value(&row.outcome())
}

fn model_value(outcome: &Outcome) -> AppResult<Value> {
    serde_json::to_value(outcome).map_err(|error| AppError::Internal(error.into()))
}

/// One security audit event of a proposal's lifecycle.
fn audit(row: &Row, event: &'static str) {
    tracing::info!(target: "fred.security.audit", audit_event = event,
        action_id = %row.id, kind = ?row.kind, space_id = %row.space_id,
        actor_uid = %row.actor, agent_instance_id = %row.agent_instance_id,
        attempt = row.attempt, failure = ?row.error_code, outcome = "succeeded",
        "Agent action {event}");
}

const NOTHING_CHANGED: &str = "Nothing changed. Do not propose it again unless they ask.";

/// What the model reads when work under way on a document refuses a change. That work
/// outlasts an answer, so the change is refused again however soon it is asked, as is
/// one on a copy just saved: the one place a conversation reads it. Processing alone
/// holds no new version, which supersedes it: the model is told so, since replacing a
/// just-saved document is the common case.
const BUSY: &str = "Work is under way on this document: processing for search, a new \
    version being stored, or its entry into or exit from search. It usually takes a minute \
    or two, longer for a large document, and does not end while you answer: until then \
    renaming, moving or deleting it is refused the same way, and so is that change to a \
    copy just saved, which is processed too. Processing alone does not hold a new version: \
    add_version replaces the content being processed, unless the document is entering or \
    leaving search. Nothing changed. Tell the person, and propose the change again in a \
    later message; list_folder shows each document's processing.";

/// What the model reads when another version, being stored, refuses a new version.
const VERSION_PENDING: &str = "Another new version of this document is being stored \
    right now. Nothing changed. Tell the person, and propose this version again in a later \
    message if it is still wanted.";

/// What the model reads for a refusal by work under way on a document, if it is one.
fn busy(code: &str) -> Option<&'static str> {
    match code {
        "processing_active" | "retrieval_pending" => Some(BUSY),
        "version_pending" => Some(VERSION_PENDING),
        _ => None,
    }
}

/// A refusal of a proposal as the model reads it: work under way on a document is worded
/// for a conversation; any other refusal is unchanged.
pub(crate) fn for_the_model(error: AppError) -> AppError {
    match error {
        AppError::Problem { status, code, .. } if let Some(note) = busy(code) => {
            AppError::problem(status, code, note)
        }
        other => other,
    }
}

impl Row {
    /// What the model reads about a decided proposal.
    fn outcome(&self) -> Outcome {
        let preview = &self.preview.0;
        let result = self.result.as_ref().map(|r| &r.0);
        let (status, note) = match self.status() {
            AgentActionStatus::Done => ("done", self.done_note()),
            AgentActionStatus::Executing => (
                "in_progress",
                Some(
                    "It is still being carried out; call list_folder in a moment to see it."
                        .to_owned(),
                ),
            ),
            AgentActionStatus::Failed => (
                "failed",
                Some(match self.error_code.as_deref().unwrap_or("unknown") {
                    code if let Some(note) = busy(code) => note.to_owned(),
                    code => format!(
                        "It failed ({code}): {} Nothing changed.",
                        self.error_message.as_deref().unwrap_or_default()
                    ),
                }),
            ),
            AgentActionStatus::Expired => (
                "expired",
                Some(
                    "The person did not answer in time: nothing changed. Ask again if it is \
                     still wanted."
                        .to_owned(),
                ),
            ),
            AgentActionStatus::Refused => (
                "refused",
                Some(format!("The person declined. {NOTHING_CHANGED}")),
            ),
            AgentActionStatus::Abandoned | AgentActionStatus::Proposed => (
                "refused",
                Some(format!("The person did not accept it. {NOTHING_CHANGED}")),
            ),
        };
        Outcome {
            status,
            folder: result.and_then(|r| {
                r.folder_id.map(|id| OutcomeFolder {
                    id,
                    path: r.path.clone().unwrap_or_default(),
                })
            }),
            document: result.and_then(|r| {
                Some(OutcomeDocument {
                    id: r.document_id?,
                    name: r.name.clone()?,
                })
            }),
            link: match (&self.request.0, &preview.link) {
                (ActionRequest::LinkDeliverable { document_id, .. }, Some(link)) => {
                    Some(OutcomeLink {
                        producer: link
                            .activity_number
                            .clone()
                            .unwrap_or_else(|| link.checkpoint_name.clone().unwrap_or_default()),
                        deliverable: link.deliverable_key.clone(),
                        document: OutcomeDocument {
                            id: *document_id,
                            name: preview.name.clone(),
                        },
                    })
                }
                _ => None,
            },
            note,
        }
    }

    /// What a done copy or version tells the model: a copy's numbered name, and the
    /// processing.
    fn done_note(&self) -> Option<String> {
        let mut notes = Vec::new();
        let processed = self.preview.0.processed == Some(true);
        match &self.request.0 {
            ActionRequest::DocumentCopy { .. } => {
                let saved = self.result.as_ref().and_then(|r| r.0.name.as_deref());
                let wanted = &self.preview.0.name;
                if let Some(saved) = saved.filter(|saved| saved != wanted) {
                    notes.push(format!(
                        "A document named \"{wanted}\" was already in this folder, so the copy \
                         was saved as \"{saved}\". If the person meant to update the \
                         existing \"{wanted}\", propose add_version on that document (list_folder \
                         gives its id), not on this copy; they can delete the copy."
                    ));
                }
                if processed {
                    notes.push(
                        "It is processed for search like an uploaded document; search finds it \
                         once that is done."
                            .to_owned(),
                    );
                }
            }
            ActionRequest::DocumentVersion { .. } if processed => notes.push(
                "The new version is processed for search like an upload; until that is done, \
                 the document and search keep the previous version."
                    .to_owned(),
            ),
            ActionRequest::DocumentMove { .. } | ActionRequest::FolderMove { .. } => {
                notes.push(format!(
                    "\"{}\" is moved, with its id and links. If it is in search, search finds \
                     it again in its new place in a moment.",
                    self.preview.0.name
                ));
            }
            ActionRequest::ProcessChange { .. } => notes.push(
                "The person accepted the changes. Read the updated process state before continuing.".into(),
            ),
            ActionRequest::LinkDeliverable { .. } => notes.push(
                "The person accepted the card: the document is linked to this deliverable \
                 now, and nothing is left for them to accept. Finishing the activity and \
                 deciding a checkpoint stay the people's actions."
                    .to_owned(),
            ),
            ActionRequest::DocumentDelete { .. } | ActionRequest::FolderDelete { .. } => {
                notes.push(format!(
                    "\"{}\" is deleted: it no longer appears in this space or in search.",
                    self.preview.0.name
                ));
                for filled in &self.preview.0.deliverables {
                    notes.push(format!(
                        "The deliverable \"{}\"{} it filled is no longer linked.",
                        filled.deliverable_name,
                        filled
                            .activity_number
                            .as_ref()
                            // A phase's number has no dot: `2`, an activity's has: `2.1`.
                            .map(|number| {
                                let kind = if number.contains('.') {
                                    "activity"
                                } else {
                                    "phase"
                                };
                                format!(" of {kind} {number}")
                            })
                            .unwrap_or_default()
                    ));
                }
            }
            _ => {}
        }
        (!notes.is_empty()).then(|| notes.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::exports::Draft;

    fn bound() -> Conversation {
        Conversation {
            space: Uuid::nil(),
            person: "bob".into(),
            session: Uuid::nil(),
            agent: None,
        }
    }

    fn meta(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn a_call_is_its_invocation_and_its_raw_input() {
        let ids = meta(json!({"fred/graph_task": "tools:t1", "fred/tool_call_id": "c1"}));
        let call = |meta: &Map<String, Value>, args: Value| {
            Call::new(&bound(), meta, "create_folder", &args).unwrap()
        };
        let first = call(&ids, json!({"name": "A", "parent_id": null}));
        assert_eq!(first.invocation, "tools:t1:c1");
        assert!(first.answered.is_none());
        // Key order does not matter; values do.
        assert_eq!(
            first.digest,
            call(&ids, json!({"parent_id": null, "name": "A"})).digest
        );
        assert_ne!(first.digest, call(&ids, json!({"name": "B"})).digest);
        let id = Uuid::new_v4();
        let answered = meta(json!({
            "fred/graph_task": "tools:t1", "fred/tool_call_id": "c1", "fred/agent_action_id": id,
        }));
        assert_eq!(call(&answered, json!({})).answered, Some(id));
        for invalid in [
            json!({}),
            json!({"fred/tool_call_id": "c1"}),
            json!({"fred/graph_task": "", "fred/tool_call_id": "c1"}),
            json!({"fred/graph_task": "t", "fred/tool_call_id": "c1", "fred/agent_action_id": "x"}),
        ] {
            assert!(Call::new(&bound(), &meta(invalid), "t", &json!({})).is_err());
        }
    }

    #[test]
    fn a_request_is_stored_tagged_with_its_kind() {
        let request = ActionRequest::DocumentCopy {
            folder_id: Uuid::nil(),
            copy: DocumentCopy {
                source_document_id: None,
                draft: Some(Draft::WordTemplate {}),
                session_id: Some(Uuid::nil()),
                name: None,
                profile: None,
            },
        };
        let value = serde_json::to_value(&request).unwrap();
        assert_eq!(value["kind"], "document.copy");
        assert_eq!(value["copy"]["draft"]["kind"], "word_template");
        // The stored kind is the request's tag, read back as an agent action kind.
        let kind: AgentActionKind = serde_json::from_value(value["kind"].clone()).unwrap();
        assert_eq!(kind, AgentActionKind::DocumentCopy);
        let back: ActionRequest = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(&back).unwrap(), value);
        let unknown = json!({"kind": "folder.create", "name": "A", "parent_id": null, "x": 1});
        assert!(serde_json::from_value::<ActionRequest>(unknown).is_err());
        // A move to the top level keeps its null parent.
        let to_top = json!({"kind": "folder.move", "folder_id": Uuid::nil(), "parent_id": null});
        let back: ActionRequest = serde_json::from_value(to_top.clone()).unwrap();
        assert_eq!(serde_json::to_value(&back).unwrap(), to_top);
    }

    #[test]
    fn only_a_failure_a_new_attempt_may_overcome_is_transient() {
        for code in [
            "processing_active",
            "upload_expired",
            "upload_timeout",
            "interrupted",
        ] {
            assert!(transient(code), "{code}");
        }
        for code in [
            "forbidden",
            "not_found",
            "draft_not_found",
            "quota_exceeded",
            "folder_not_empty",
        ] {
            assert!(!transient(code), "{code}");
        }
    }
}
