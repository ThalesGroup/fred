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
    documents::exports::Draft,
    domain::SpaceKind,
    error::{AppError, AppResult},
    mcp::Conversation,
};

/// The `_meta` keys of a proposing tool call: the runtime's ids of the call and of its
/// exchange, and, on the call after the run resumed, that the person's card was answered.
const TOOL_CALL_META: &str = "fred/tool_call_id";
const EXCHANGE_META: &str = "fred/exchange_id";
const ANSWERED_META: &str = "fred/approval_answered";
/// The `_meta` key a proposing tool's definition carries.
const PROPOSES_ACTION_META: &str = "fred/proposes_action";

/// What an agent may propose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub enum AgentActionKind {
    #[serde(rename = "folder.create")]
    FolderCreate,
    #[serde(rename = "document.copy")]
    DocumentCopy,
    #[serde(rename = "process.link_deliverable")]
    LinkDeliverable,
}

/// A proposal's lifecycle. `expired` is computed for an undecided proposal past its
/// `expires_at`, never stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, ToSchema)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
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
#[serde(tag = "kind", content = "request", deny_unknown_fields)]
pub(crate) enum ActionRequest {
    #[serde(rename = "folder.create")]
    FolderCreate {
        parent_id: Option<Uuid>,
        /// Canonical folder name.
        name: String,
    },
    #[serde(rename = "document.copy")]
    DocumentCopy {
        folder_id: Uuid,
        source: CopySource,
        /// Canonical name; none keeps the source's.
        name: Option<String>,
        profile: Option<crate::processing::models::Profile>,
    },
    #[serde(rename = "process.link_deliverable")]
    LinkDeliverable {
        activity_key: String,
        deliverable_key: String,
        document_id: Uuid,
    },
}

/// A copy's source: a document of the space or of the conversation, or a draft.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum CopySource {
    Document(Uuid),
    Draft(Draft),
}

impl ActionRequest {
    fn kind(&self) -> AgentActionKind {
        match self {
            Self::FolderCreate { .. } => AgentActionKind::FolderCreate,
            Self::DocumentCopy { .. } => AgentActionKind::DocumentCopy,
            Self::LinkDeliverable { .. } => AgentActionKind::LinkDeliverable,
        }
    }
}

/// What the card shows, resolved and frozen when proposed.
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionPreview {
    /// The conversation's space, where the action writes.
    pub space: AgentActionSpace,
    /// The parent of a new folder, a copy's destination, or a linked document's folder.
    pub folder: AgentActionFolder,
    /// The new folder's name, the copy's, or the linked document's.
    pub name: String,
    /// The name a copy gets because `name` was taken when proposed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numbered_name: Option<String>,
    /// What a copy copies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AgentActionSource>,
    /// Whether a copy is processed for search.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processed: Option<bool>,
    /// The deliverable a link fills.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<AgentActionLink>,
}

/// An expected deliverable of the project's process, as named when proposed.
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionLink {
    /// The activity's number, e.g. `1.2`: the second activity of phase 1.
    pub activity_number: String,
    pub activity_name: String,
    pub deliverable_key: String,
    pub deliverable_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct AgentActionSpace {
    pub id: Uuid,
    pub name: String,
    pub kind: SpaceKind,
}

#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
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
    /// The created folder, or the copy's folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<Uuid>,
    /// That folder's path from the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// The copy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_id: Option<Uuid>,
    /// The created folder's or the copy's final name.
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
    kind: String,
    request: Json<Value>,
    preview: Json<AgentActionPreview>,
    status: AgentActionStatus,
    attempt: i16,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
    result: Option<Json<AgentActionResult>>,
    error_code: Option<String>,
    error_message: Option<String>,
    expired: bool,
}

impl Row {
    fn request(&self) -> AppResult<ActionRequest> {
        serde_json::from_value(json!({"kind": self.kind, "request": self.request.0}))
            .map_err(|error| AppError::Internal(error.into()))
    }

    /// The status a reader sees.
    fn status(&self) -> AgentActionStatus {
        if self.status == AgentActionStatus::Proposed && self.expired {
            AgentActionStatus::Expired
        } else {
            self.status
        }
    }

    fn kind(&self) -> AppResult<AgentActionKind> {
        Ok(self.request()?.kind())
    }
}

/// How the person's card and the Agent action routes see a proposal.
#[derive(Serialize, ToSchema)]
pub struct AgentActionView {
    pub id: Uuid,
    pub kind: AgentActionKind,
    pub status: AgentActionStatus,
    pub created_at: DateTime<Utc>,
    /// After it, an undecided proposal is expired and a failed one cannot be retried.
    pub expires_at: DateTime<Utc>,
    pub agent: ProposingAgent,
    pub session_id: Uuid,
    pub preview: AgentActionPreview,
    pub result: Option<AgentActionResult>,
    pub failure: Option<AgentActionFailure>,
    /// Whether accepting again retries a failed execution.
    pub can_retry: bool,
}

/// The agent that proposed it, named as it was then.
#[derive(Serialize, ToSchema)]
pub struct ProposingAgent {
    pub instance_id: Uuid,
    pub name: String,
}

/// Why the last execution failed.
#[derive(Serialize, ToSchema)]
pub struct AgentActionFailure {
    /// `forbidden`, `not_found`, `quota_exceeded`, `name_conflict`,
    /// `knowledge_base_managed`, `content_changed`, `extension_changed`,
    /// `file_too_large`, `upload_timeout`, `transfer_capacity`, `interrupted`,
    /// `process_refused`, or another error code of the operation.
    pub code: String,
    pub message: String,
}

impl Row {
    fn view(&self) -> AppResult<AgentActionView> {
        let status = self.status();
        Ok(AgentActionView {
            id: self.id,
            kind: self.kind()?,
            status,
            created_at: self.created_at,
            expires_at: self.expires_at,
            agent: ProposingAgent {
                instance_id: self.agent_instance_id,
                name: self.agent_name.clone(),
            },
            session_id: self.session_id,
            preview: self.preview.0.clone(),
            result: self.result.as_ref().map(|r| r.0.clone()),
            failure: self.error_code.as_ref().map(|code| AgentActionFailure {
                code: code.clone(),
                message: self.error_message.clone().unwrap_or_default(),
            }),
            can_retry: status == AgentActionStatus::Failed && !self.expired,
        })
    }
}

/// A call of a proposing tool: its conversation, its invocation and its raw input.
pub(crate) struct Call {
    bound: Conversation,
    invocation: String,
    digest: String,
    /// The call after the run resumed on the person's answer: it reads, never proposes.
    answered: bool,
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
        let id = |key| {
            meta.get(key)
                .and_then(Value::as_str)
                .filter(|id| {
                    (1..=256).contains(&id.chars().count()) && !id.chars().any(char::is_control)
                })
                .ok_or_else(|| {
                    AppError::Unprocessable(
                        "This call cannot ask the person: nothing changed. Tell them what you \
                         would do, so they can do it themselves."
                            .into(),
                    )
                })
        };
        let invocation = format!("{}:{}", id(EXCHANGE_META)?, id(TOOL_CALL_META)?);
        // serde_json maps are sorted: the same input always gives the same digest.
        let digest = format!(
            "{:x}",
            Sha256::digest(json!([tool, args]).to_string().as_bytes())
        );
        Ok(Self {
            bound: bound.clone(),
            invocation,
            digest,
            answered: meta.get(ANSWERED_META).and_then(Value::as_bool) == Some(true),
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
    /// Nothing to ask: what the call wants is already there. The model reads this.
    AlreadyDone(Value),
}

/// Proposes the call, or reads its earlier proposal: what the runtime or the model reads.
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
    let earlier = sqlx::query_as::<_, Row>(concat!(
        row!(),
        " where session_id = $1 and invocation = $2 and input_digest = $3 and actor = $4"
    ))
    .bind(bound.session)
    .bind(&call.invocation)
    .bind(&call.digest)
    .bind(&bound.person)
    .fetch_optional(&state.pool)
    .await?;
    let row = match earlier {
        Some(row) => row,
        None if call.answered => {
            return Err(AppError::Unprocessable(
                "This call has no proposal: nothing changed.".into(),
            ));
        }
        None => {
            let (request, preview) = match validate.await? {
                Proposal::Action(action) => *action,
                Proposal::AlreadyDone(outcome) => return Ok(outcome),
            };
            let Value::Object(mut stored) =
                serde_json::to_value(&request).map_err(|error| AppError::Internal(error.into()))?
            else {
                return Err(AppError::Internal(anyhow::anyhow!("untagged agent action")));
            };
            let inserted = sqlx::query_as::<_, Row>(
                "insert into agent_action(id, session_id, space_id, actor, agent_instance_id,
                    agent_name, invocation, input_digest, kind, request, preview, expires_at)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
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
            .bind(
                stored
                    .remove("kind")
                    .and_then(|k| k.as_str().map(str::to_owned)),
            )
            .bind(Json(stored.remove("request")))
            .bind(Json(&preview))
            .fetch_optional(&state.pool)
            .await?;
            match inserted {
                Some(row) => {
                    tracing::info!(target: "fred.security.audit", audit_event = "agent_action.proposed",
                        action_id = %row.id, kind = %row.kind, space_id = %row.space_id,
                        actor_uid = %row.actor, agent_instance_id = %row.agent_instance_id,
                        outcome = "succeeded", "Agent action proposed");
                    row
                }
                // A concurrent replay of the same call proposed it first.
                None => {
                    sqlx::query_as::<_, Row>(concat!(
                        row!(),
                        " where session_id = $1 and invocation = $2 and input_digest = $3"
                    ))
                    .bind(bound.session)
                    .bind(&call.invocation)
                    .bind(&call.digest)
                    .fetch_one(&state.pool)
                    .await?
                }
            }
        }
    };
    let mut row = execute::reconcile(state, row).await?;
    if row.status() == AgentActionStatus::Proposed {
        if !call.answered {
            return Ok(json!({"agent_action": {
                "id": row.id, "kind": row.kind()?, "status": "awaiting_approval",
            }}));
        }
        // The run resumed with no decision recorded: the proposal closes undecided.
        sqlx::query(
            "update agent_action set status = 'abandoned', decided_at = clock_timestamp()
             where id = $1 and status = 'proposed'",
        )
        .bind(row.id)
        .execute(&state.pool)
        .await?;
        row = execute::load(&state.pool, &bound.person, row.id).await?;
    }
    outcome(&row)
}

const NOTHING_CHANGED: &str = "Nothing changed. Do not propose it again unless they ask.";

/// What the model reads about a decided proposal, the same shape for every kind.
fn outcome(row: &Row) -> AppResult<Value> {
    let request = row.request()?;
    let result = row.result.as_ref().map(|r| &r.0);
    let mut outcome = Map::new();
    let status = match row.status() {
        AgentActionStatus::Done => "done",
        AgentActionStatus::Executing => "in_progress",
        AgentActionStatus::Failed => "failed",
        AgentActionStatus::Expired => "expired",
        AgentActionStatus::Refused | AgentActionStatus::Abandoned | AgentActionStatus::Proposed => {
            "refused"
        }
    };
    outcome.insert("status".into(), status.into());
    if let ActionRequest::LinkDeliverable { document_id, .. } = &request
        && let Some(link) = &row.preview.0.link
    {
        outcome.insert(
            "link".into(),
            json!({
                "activity": link.activity_number,
                "deliverable": link.deliverable_key,
                "document": {"id": document_id, "name": row.preview.0.name},
            }),
        );
    }
    if let Some(result) = result {
        if let Some(id) = result.folder_id {
            outcome.insert(
                "folder".into(),
                json!({"id": id, "path": result.path.clone().unwrap_or_default()}),
            );
        }
        if let (Some(id), Some(name)) = (result.document_id, &result.name) {
            outcome.insert("document".into(), json!({"id": id, "name": name}));
        }
    }
    let note = match row.status() {
        AgentActionStatus::Done => match &request {
            ActionRequest::FolderCreate { .. } | ActionRequest::LinkDeliverable { .. } => None,
            ActionRequest::DocumentCopy { profile, .. } => {
                let mut notes = Vec::new();
                let saved = result.and_then(|r| r.name.as_deref()).unwrap_or_default();
                let wanted = &row.preview.0.name;
                if wanted != saved {
                    notes.push(format!(
                        "A document named \"{wanted}\" was already in this folder, so the copy \
                         was saved as \"{saved}\". If the person meant to replace that document, \
                         tell them that adding a new version of an existing document is not \
                         available here yet."
                    ));
                }
                if profile.is_some() {
                    notes.push(
                        "It is processed for search like an uploaded document; search finds it \
                         once that is done."
                            .to_owned(),
                    );
                }
                (!notes.is_empty()).then(|| notes.join(" "))
            }
        },
        AgentActionStatus::Executing => Some(
            "It is still being carried out; call list_folder in a moment to see it.".to_owned(),
        ),
        AgentActionStatus::Failed => Some(format!(
            "It failed ({}): {} Nothing changed.",
            row.error_code.as_deref().unwrap_or("unknown"),
            row.error_message.as_deref().unwrap_or_default()
        )),
        AgentActionStatus::Expired => Some(
            "The person did not answer in time: nothing changed. Ask again if it is still wanted."
                .to_owned(),
        ),
        AgentActionStatus::Refused => Some(format!("The person declined. {NOTHING_CHANGED}")),
        AgentActionStatus::Abandoned | AgentActionStatus::Proposed => {
            Some(format!("The person did not accept it. {NOTHING_CHANGED}"))
        }
    };
    if let Some(note) = note {
        outcome.insert("note".into(), note.into());
    }
    Ok(Value::Object(outcome))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let ids = meta(json!({"fred/exchange_id": "x1", "fred/tool_call_id": "c1"}));
        let call = |meta: &Map<String, Value>, args: Value| {
            Call::new(&bound(), meta, "create_folder", &args).unwrap()
        };
        let first = call(&ids, json!({"name": "A", "parent_id": null}));
        assert_eq!(first.invocation, "x1:c1");
        assert!(!first.answered);
        // Key order does not matter; values do.
        assert_eq!(
            first.digest,
            call(&ids, json!({"parent_id": null, "name": "A"})).digest
        );
        assert_ne!(first.digest, call(&ids, json!({"name": "B"})).digest);
        let answered = meta(
            json!({"fred/exchange_id": "x1", "fred/tool_call_id": "c1", "fred/approval_answered": true}),
        );
        assert!(call(&answered, json!({})).answered);
        for missing in [
            json!({}),
            json!({"fred/tool_call_id": "c1"}),
            json!({"fred/exchange_id": "", "fred/tool_call_id": "c1"}),
        ] {
            assert!(Call::new(&bound(), &meta(missing), "t", &json!({})).is_err());
        }
    }

    #[test]
    fn a_request_is_stored_as_its_kind_and_fields() {
        let request = ActionRequest::DocumentCopy {
            folder_id: Uuid::nil(),
            source: CopySource::Draft(Draft::WordTemplate {}),
            name: None,
            profile: None,
        };
        let value = serde_json::to_value(&request).unwrap();
        assert_eq!(value["kind"], "document.copy");
        assert_eq!(value["request"]["source"]["draft"]["kind"], "word_template");
        let back: ActionRequest = serde_json::from_value(value).unwrap();
        assert_eq!(back.kind(), AgentActionKind::DocumentCopy);
    }
}
