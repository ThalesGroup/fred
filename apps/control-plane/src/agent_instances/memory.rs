// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Shared memory of one agent instance: short notes visible to every member using it.
//! Editors of the space change notes directly, from the agent settings or through
//! their own conversation with the instance. Anyone else's change is only a proposal:
//! an editor approves or rejects it in the agent settings, and the agent never sees it
//! before. Delegated writes are a deliberate exception to delegated calls being
//! read-only elsewhere: the person only needs Read on the space (checked at turn
//! admission), and the conversation binding is checked on every call. Editing a note
//! forgets it and remembers its replacement in one transaction; the replacement keeps
//! the original creation date.

use axum::{
    Json,
    extract::{FromRef, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::{self, Delegation, RuntimeCaller},
    domain::Space,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding,
    roles::SpacePermission,
    spaces,
};

use super::require_instance_space;

const MAX_ACTIVE_NOTES: i64 = 20;
const MAX_PENDING_PROPOSALS: i64 = 20;
const MAX_NOTE_CHARS: usize = 500;
/// Most recent history returned; older history stays stored.
const HISTORY_SIZE: i64 = 200;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(agent_memory, remember_agent_memory_note))
        .routes(routes!(edit_agent_memory_note, forget_agent_memory_note))
        .routes(routes!(decide_agent_memory_proposal))
}

#[derive(Deserialize)]
struct MemoryQuery {
    #[serde(flatten)]
    delegation: Delegation,
    /// The delegated conversation; ignored for a person's own call.
    session_id: Option<Uuid>,
    /// Flattened query values stay strings; parsed explicitly.
    include_forgotten: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RememberAgentMemoryNoteRequest {
    /// Trimmed before storage.
    #[schema(min_length = 1, max_length = 500)]
    pub content: String,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct AgentMemoryNote {
    pub note_id: Uuid,
    pub content: String,
    /// Who said it: for an approved proposal, its proposer.
    pub created_by: String,
    #[sqlx(skip)]
    #[schema(required = true)]
    pub created_by_name: Option<String>,
    /// Null when the note was added from the agent settings.
    #[schema(required = true)]
    pub created_session_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    /// The note this one replaced; null for a note created from scratch.
    #[schema(required = true)]
    pub revises_note_id: Option<Uuid>,
    /// Creation date of the first version: the active list keeps edited notes in place.
    pub origin_created_at: DateTime<Utc>,
    #[schema(required = true)]
    pub forgotten_by: Option<String>,
    #[sqlx(skip)]
    #[schema(required = true)]
    pub forgotten_by_name: Option<String>,
    /// Null while the note is active.
    #[schema(required = true)]
    pub forgotten_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, sqlx::Type, ToSchema)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum AgentMemoryProposalKind {
    Remember,
    Edit,
    Forget,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, sqlx::Type, ToSchema)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum AgentMemoryProposalDecision {
    /// By an editor: the change applies.
    Approved,
    /// By an editor: the change is dropped.
    Rejected,
    /// By its proposer, before any decision.
    Withdrawn,
}

/// A member's change waiting for an editor, or a recent decision on one.
#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct AgentMemoryProposal {
    pub proposal_id: Uuid,
    pub kind: AgentMemoryProposalKind,
    /// The note an edit or a forget targets.
    #[schema(required = true)]
    pub note_id: Option<Uuid>,
    /// The proposed text of a remember or an edit.
    #[schema(required = true)]
    pub content: Option<String>,
    pub proposed_by: String,
    #[sqlx(skip)]
    #[schema(required = true)]
    pub proposed_by_name: Option<String>,
    #[schema(required = true)]
    pub proposed_session_id: Option<Uuid>,
    pub proposed_at: DateTime<Utc>,
    /// Null while pending.
    #[schema(required = true)]
    pub decision: Option<AgentMemoryProposalDecision>,
    #[schema(required = true)]
    pub decided_by: Option<String>,
    #[sqlx(skip)]
    #[schema(required = true)]
    pub decided_by_name: Option<String>,
    #[schema(required = true)]
    pub decided_at: Option<DateTime<Utc>>,
    /// The note an approved remember or edit resulted in.
    #[schema(required = true)]
    pub result_note_id: Option<Uuid>,
}

#[derive(Serialize, ToSchema)]
pub struct AgentMemory {
    /// Active notes oldest first by original creation, then (on request) the most recently forgotten first.
    pub notes: Vec<AgentMemoryNote>,
    /// Pending proposals oldest first, then (on request) the most recently decided first.
    pub proposals: Vec<AgentMemoryProposal>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DecideAgentMemoryProposalRequest {
    pub decision: AgentMemoryProposalDecision,
}

struct Access {
    tx: Transaction<'static, Postgres>,
    person: String,
    /// The delegated conversation, once bound to this person, space and instance.
    session: Option<Uuid>,
    /// Write on the space: changes apply directly instead of being proposed.
    editor: bool,
}

/// One short transaction: no network call or human wait occurs inside it.
async fn open(
    state: &AppState,
    caller: &CurrentUser,
    query: &MemoryQuery,
    space_id: Uuid,
    agent_instance_id: Uuid,
    mutation: bool,
) -> AppResult<Access> {
    let person = query.delegation.subject(state, caller)?.to_owned();
    let delegated = query.delegation.agent.is_some();
    if delegated {
        let bound = query
            .delegation
            .agent
            .as_deref()
            .and_then(|id| Uuid::parse_str(id).ok());
        if bound != Some(agent_instance_id) {
            return Err(AppError::NotFound);
        }
        if query.session_id.is_none() {
            return Err(AppError::Unprocessable(
                "The bound conversation is required.".into(),
            ));
        }
    } else {
        let admission = onboarding::AdmissionState::from_ref(state);
        onboarding::require_admitted(&admission.pool, &admission.auth, &person).await?;
        if admission.auth.enabled() {
            onboarding::require_accepted(&admission.pool, admission.version.as_deref(), &person)
                .await?;
        }
        crate::users::snapshot(&admission, caller).await;
    }
    let mut tx = spaces::storage_transaction(&state.pool, space_id, true).await?;
    let facts = authorization::load_facts(&mut *tx, &person, space_id).await?;
    // Admission already checked the person's direct space rights for a delegated
    // turn; their role still decides whether a change applies or is proposed.
    if !delegated {
        authorization::decide(&facts, SpacePermission::Read)?;
    }
    let editor = authorization::decide(&facts, SpacePermission::Write).is_ok();
    let space = Space::from(facts.space);
    require_instance_space(space.kind)?;
    crate::lifecycle::store::require_active(&mut *tx, space.id).await?;
    crate::lifecycle::store::require_active(&mut *tx, space.organization).await?;
    // Holding the instance row serializes the caps without blocking the foreign-key
    // checks of concurrent inserts. Like instance deletion, notes stay manageable
    // after the template is revoked: they disclose nothing of it.
    sqlx::query_scalar::<_, i32>(if mutation {
        "select 1 from agent_instance where agent_instance_id=$1 and space_id=$2 for no key update"
    } else {
        "select 1 from agent_instance where agent_instance_id=$1 and space_id=$2"
    })
    .bind(agent_instance_id)
    .bind(space_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let session = if delegated {
        // The conversation belongs to the person, with this instance, and runs in
        // the agent's space or in a space below it (agent_space_id records the former).
        let session = query.session_id;
        let read_only: bool = sqlx::query_scalar(
            "select parent_session_id is not null or space_id <> $2 from session_metadata where session_id=$1
             and $2 in (space_id, agent_space_id) and user_id=$3 and agent_instance_id=$4 and deletion_id is null",
        )
        .bind(session)
        .bind(space_id)
        .bind(&person)
        .bind(agent_instance_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
        // Only a direct conversation in the owning space can change memory:
        // inherited and called agents read the shared notes without proposals.
        if read_only && mutation {
            return Err(AppError::problem(
                StatusCode::CONFLICT,
                "agent_memory_read_only",
                "This conversation can only read the agent memory.",
            ));
        }
        session
    } else {
        None
    };
    Ok(Access {
        tx,
        person,
        session,
        editor,
    })
}

/// Directory names for notes and proposals. The directory can be remote: call it
/// only after releasing the transaction.
async fn name_memory(
    s: &AppState,
    notes: &mut [AgentMemoryNote],
    proposals: &mut [AgentMemoryProposal],
) {
    let subjects = notes
        .iter()
        .flat_map(|note| std::iter::once(note.created_by.clone()).chain(note.forgotten_by.clone()))
        .chain(proposals.iter().flat_map(|proposal| {
            std::iter::once(proposal.proposed_by.clone()).chain(proposal.decided_by.clone())
        }))
        .collect();
    let names = async {
        crate::api::organization_directory(s)?
            .display_names(subjects)
            .await
    };
    let names = names.await.unwrap_or_else(|_| {
        tracing::warn!("Agent memory author names unavailable");
        Default::default()
    });
    let name = |id: &Option<String>| id.as_ref().and_then(|id| names.get(id)).cloned();
    for note in notes {
        note.created_by_name = names.get(&note.created_by).cloned();
        note.forgotten_by_name = name(&note.forgotten_by);
    }
    for proposal in proposals {
        proposal.proposed_by_name = names.get(&proposal.proposed_by).cloned();
        proposal.decided_by_name = name(&proposal.decided_by);
    }
}

async fn named_note(s: &AppState, mut note: AgentMemoryNote) -> AgentMemoryNote {
    name_memory(s, std::slice::from_mut(&mut note), &mut []).await;
    note
}

async fn named_proposal(s: &AppState, mut proposal: AgentMemoryProposal) -> AgentMemoryProposal {
    name_memory(s, &mut [], std::slice::from_mut(&mut proposal)).await;
    proposal
}

/// The stored form of a note's content: trimmed, 1..=500 characters.
fn note_content(raw: &str) -> AppResult<&str> {
    let content = raw.trim();
    if !(1..=MAX_NOTE_CHARS).contains(&content.chars().count()) || content.contains('\0') {
        return Err(AppError::Unprocessable(format!(
            "content: expected 1..{MAX_NOTE_CHARS} characters after trimming"
        )));
    }
    Ok(content)
}

macro_rules! note_columns {
    () => {
        "note_id,content,created_by,created_session_id,created_at,revises_note_id,origin_created_at,forgotten_by,forgotten_at"
    };
}

macro_rules! proposal_columns {
    () => {
        "proposal_id,kind,note_id,content,proposed_by,proposed_session_id,proposed_at,decision,decided_by,decided_at,result_note_id"
    };
}

fn memory_full() -> AppError {
    AppError::problem(
        StatusCode::CONFLICT,
        "memory_full",
        "The agent memory already holds 20 notes; forget one first.",
    )
}

fn note_forgotten() -> AppError {
    AppError::problem(
        StatusCode::CONFLICT,
        "memory_note_forgotten",
        "This note was already forgotten or replaced.",
    )
}

async fn active_note_with(
    tx: &mut Transaction<'static, Postgres>,
    agent_instance_id: Uuid,
    content: &str,
) -> AppResult<Option<AgentMemoryNote>> {
    Ok(sqlx::query_as(concat!(
        "select ",
        note_columns!(),
        " from agent_memory_note where agent_instance_id=$1 and forgotten_at is null
         and content=$2 order by created_at limit 1"
    ))
    .bind(agent_instance_id)
    .bind(content)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn locked_note(
    tx: &mut Transaction<'static, Postgres>,
    agent_instance_id: Uuid,
    note_id: Uuid,
) -> AppResult<AgentMemoryNote> {
    sqlx::query_as(concat!(
        "select ",
        note_columns!(),
        " from agent_memory_note where note_id=$1 and agent_instance_id=$2 for update"
    ))
    .bind(note_id)
    .bind(agent_instance_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(AppError::NotFound)
}

/// A new active note, within the cap. `author` is who said it.
async fn insert_note(
    tx: &mut Transaction<'static, Postgres>,
    space_id: Uuid,
    agent_instance_id: Uuid,
    content: &str,
    author: &str,
    session: Option<Uuid>,
) -> AppResult<AgentMemoryNote> {
    let active: i64 = sqlx::query_scalar(
        "select count(*) from agent_memory_note where agent_instance_id=$1 and forgotten_at is null",
    )
    .bind(agent_instance_id)
    .fetch_one(&mut **tx)
    .await?;
    if active >= MAX_ACTIVE_NOTES {
        return Err(memory_full());
    }
    Ok(sqlx::query_as(concat!(
        "with clock as (select clock_timestamp() as ts)
         insert into agent_memory_note(note_id,space_id,agent_instance_id,content,created_by,
             created_session_id,created_at,origin_created_at)
         select $1,$2,$3,$4,$5,$6,ts,ts from clock returning ",
        note_columns!()
    ))
    .bind(Uuid::new_v4())
    .bind(space_id)
    .bind(agent_instance_id)
    .bind(content)
    .bind(author)
    .bind(session)
    .fetch_one(&mut **tx)
    .await?)
}

async fn mark_forgotten(
    tx: &mut Transaction<'static, Postgres>,
    note_id: Uuid,
    by: &str,
    session: Option<Uuid>,
) -> AppResult<()> {
    sqlx::query(
        "update agent_memory_note set forgotten_by=$2,forgotten_session_id=$3,forgotten_at=clock_timestamp()
         where note_id=$1",
    )
    .bind(note_id)
    .bind(by)
    .bind(session)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Replaces an active, locked note; the active count is unchanged, so the cap needs no check.
async fn replace_note(
    tx: &mut Transaction<'static, Postgres>,
    space_id: Uuid,
    agent_instance_id: Uuid,
    note: &AgentMemoryNote,
    content: &str,
    author: &str,
    session: Option<Uuid>,
) -> AppResult<AgentMemoryNote> {
    mark_forgotten(tx, note.note_id, author, session).await?;
    Ok(sqlx::query_as(concat!(
        "insert into agent_memory_note(note_id,space_id,agent_instance_id,content,created_by,
             created_session_id,revises_note_id,origin_created_at)
         values($1,$2,$3,$4,$5,$6,$7,$8) returning ",
        note_columns!()
    ))
    .bind(Uuid::new_v4())
    .bind(space_id)
    .bind(agent_instance_id)
    .bind(content)
    .bind(author)
    .bind(session)
    .bind(note.note_id)
    .bind(note.origin_created_at)
    .fetch_one(&mut **tx)
    .await?)
}

/// Retry a member's own pending proposal, preserving authorship and withdrawal rights.
async fn propose(
    access: &mut Access,
    space_id: Uuid,
    agent_instance_id: Uuid,
    kind: AgentMemoryProposalKind,
    note_id: Option<Uuid>,
    content: Option<&str>,
) -> AppResult<AgentMemoryProposal> {
    let pending: Option<AgentMemoryProposal> = sqlx::query_as(concat!(
        "select ",
        proposal_columns!(),
        " from agent_memory_proposal where agent_instance_id=$1 and decision is null
         and kind=$2 and note_id is not distinct from $3 and content is not distinct from $4
         and proposed_by=$5
         order by proposed_at limit 1"
    ))
    .bind(agent_instance_id)
    .bind(kind)
    .bind(note_id)
    .bind(content)
    .bind(&access.person)
    .fetch_optional(&mut *access.tx)
    .await?;
    if let Some(pending) = pending {
        return Ok(pending);
    }
    let count: i64 = sqlx::query_scalar(
        "select count(*) from agent_memory_proposal where agent_instance_id=$1 and decision is null",
    )
    .bind(agent_instance_id)
    .fetch_one(&mut *access.tx)
    .await?;
    if count >= MAX_PENDING_PROPOSALS {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "memory_proposals_full",
            "20 memory proposals already wait for an editor of this agent.",
        ));
    }
    let proposal: AgentMemoryProposal = sqlx::query_as(concat!(
        "insert into agent_memory_proposal(proposal_id,space_id,agent_instance_id,kind,note_id,
             content,proposed_by,proposed_session_id)
         values($1,$2,$3,$4,$5,$6,$7,$8) returning ",
        proposal_columns!()
    ))
    .bind(Uuid::new_v4())
    .bind(space_id)
    .bind(agent_instance_id)
    .bind(kind)
    .bind(note_id)
    .bind(content)
    .bind(&access.person)
    .bind(access.session)
    .fetch_one(&mut *access.tx)
    .await?;
    tracing::info!(target: "fred.security.audit", audit_event = "agent_memory.change_proposed",
        actor_uid = %access.person, space_id = %space_id, agent_instance_id = %agent_instance_id,
        proposal_id = %proposal.proposal_id, kind = ?kind, delegated = access.session.is_some(),
        session_id = ?access.session, outcome = "succeeded", "Agent memory change proposed");
    Ok(proposal)
}

#[utoipa::path(get, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/memory",
    operation_id = "agent_memory",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path),
        ("include_forgotten" = Option<bool>, Query, description = "Also return recent history"),
        ("person" = Option<String>, Query), ("run" = Option<String>, Query),
        ("agent" = Option<String>, Query), ("session_id" = Option<Uuid>, Query)),
    responses((status = 200, body = AgentMemory), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody)))]
async fn agent_memory(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<MemoryQuery>,
) -> AppResult<Json<AgentMemory>> {
    let history = match q.include_forgotten.as_deref() {
        None | Some("false") => false,
        Some("true") => true,
        Some(_) => {
            return Err(AppError::Unprocessable(
                "include_forgotten: expected true or false".into(),
            ));
        }
    };
    let mut access = open(&s, &user, &q, space_id, agent_instance_id, false).await?;
    let mut notes: Vec<AgentMemoryNote> = sqlx::query_as(concat!(
        "select ",
        note_columns!(),
        " from agent_memory_note where agent_instance_id=$1
         and forgotten_at is null order by origin_created_at, created_at, note_id"
    ))
    .bind(agent_instance_id)
    .fetch_all(&mut *access.tx)
    .await?;
    let mut proposals: Vec<AgentMemoryProposal> = sqlx::query_as(concat!(
        "select ",
        proposal_columns!(),
        " from agent_memory_proposal where agent_instance_id=$1
         and decision is null order by proposed_at, proposal_id"
    ))
    .bind(agent_instance_id)
    .fetch_all(&mut *access.tx)
    .await?;
    if history {
        notes.extend(
            sqlx::query_as::<_, AgentMemoryNote>(concat!(
                "select ",
                note_columns!(),
                " from agent_memory_note where agent_instance_id=$1
                 and forgotten_at is not null order by forgotten_at desc, note_id limit $2"
            ))
            .bind(agent_instance_id)
            .bind(HISTORY_SIZE)
            .fetch_all(&mut *access.tx)
            .await?,
        );
        proposals.extend(
            sqlx::query_as::<_, AgentMemoryProposal>(concat!(
                "select ",
                proposal_columns!(),
                " from agent_memory_proposal where agent_instance_id=$1
                 and decision is not null order by decided_at desc, proposal_id limit $2"
            ))
            .bind(agent_instance_id)
            .bind(HISTORY_SIZE)
            .fetch_all(&mut *access.tx)
            .await?,
        );
    }
    access.tx.commit().await?;
    // Named for the agent too, so it can say who told it something.
    name_memory(&s, &mut notes, &mut proposals).await;
    Ok(Json(AgentMemory { notes, proposals }))
}

#[utoipa::path(post, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/memory",
    operation_id = "remember_agent_memory_note",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path),
        ("person" = Option<String>, Query), ("run" = Option<String>, Query),
        ("agent" = Option<String>, Query), ("session_id" = Option<Uuid>, Query)),
    request_body = RememberAgentMemoryNoteRequest,
    responses((status = 201, body = AgentMemoryNote, description = "An editor's note, active now"),
        (status = 200, body = AgentMemoryNote, description = "The same active note already exists"),
        (status = 202, body = AgentMemoryProposal,
            description = "Anyone else's note, waiting for an editor of the agent"),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody,
            description = "memory_full: 20 active notes; memory_proposals_full: 20 pending proposals; agent_memory_read_only: called by another agent"),
        (status = 422, body = crate::error::ErrorBody)))]
async fn remember_agent_memory_note(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<MemoryQuery>,
    ApiJson(body): ApiJson<RememberAgentMemoryNoteRequest>,
) -> AppResult<Response> {
    let content = note_content(&body.content)?;
    let mut access = open(&s, &user, &q, space_id, agent_instance_id, true).await?;
    // Retries and re-remembering the same fact return the existing active note.
    if let Some(note) = active_note_with(&mut access.tx, agent_instance_id, content).await? {
        access.tx.commit().await?;
        return Ok((StatusCode::OK, Json(named_note(&s, note).await)).into_response());
    }
    if !access.editor {
        let proposal = propose(
            &mut access,
            space_id,
            agent_instance_id,
            AgentMemoryProposalKind::Remember,
            None,
            Some(content),
        )
        .await?;
        access.tx.commit().await?;
        return Ok((
            StatusCode::ACCEPTED,
            Json(named_proposal(&s, proposal).await),
        )
            .into_response());
    }
    let note = insert_note(
        &mut access.tx,
        space_id,
        agent_instance_id,
        content,
        &access.person,
        access.session,
    )
    .await?;
    access.tx.commit().await?;
    tracing::info!(target: "fred.security.audit", audit_event = "agent_memory.note_added",
        actor_uid = %access.person, space_id = %space_id, agent_instance_id = %agent_instance_id,
        note_id = %note.note_id, delegated = access.session.is_some(),
        session_id = ?access.session, outcome = "succeeded", "Agent memory note added");
    Ok((StatusCode::CREATED, Json(named_note(&s, note).await)).into_response())
}

#[utoipa::path(patch, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}",
    operation_id = "edit_agent_memory_note",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path), ("note_id" = Uuid, Path),
        ("person" = Option<String>, Query), ("run" = Option<String>, Query),
        ("agent" = Option<String>, Query), ("session_id" = Option<Uuid>, Query)),
    request_body = RememberAgentMemoryNoteRequest,
    responses((status = 200, body = AgentMemoryNote,
            description = "The replacing note, or the same note when its content is unchanged"),
        (status = 202, body = AgentMemoryProposal,
            description = "Anyone else's edit, waiting for an editor of the agent"),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody,
            description = "memory_note_forgotten: the note was already forgotten or replaced; memory_proposals_full; agent_memory_read_only: called by another agent"),
        (status = 422, body = crate::error::ErrorBody)))]
async fn edit_agent_memory_note(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space_id, agent_instance_id, note_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<MemoryQuery>,
    ApiJson(body): ApiJson<RememberAgentMemoryNoteRequest>,
) -> AppResult<Response> {
    let content = note_content(&body.content)?;
    let mut access = open(&s, &user, &q, space_id, agent_instance_id, true).await?;
    let note = locked_note(&mut access.tx, agent_instance_id, note_id).await?;
    // Someone else forgot or edited it meanwhile: the edit would resurrect a stale note.
    if note.forgotten_at.is_some() {
        return Err(note_forgotten());
    }
    if note.content == content {
        access.tx.commit().await?;
        return Ok(Json(named_note(&s, note).await).into_response());
    }
    if !access.editor {
        let proposal = propose(
            &mut access,
            space_id,
            agent_instance_id,
            AgentMemoryProposalKind::Edit,
            Some(note_id),
            Some(content),
        )
        .await?;
        access.tx.commit().await?;
        return Ok((
            StatusCode::ACCEPTED,
            Json(named_proposal(&s, proposal).await),
        )
            .into_response());
    }
    let note = replace_note(
        &mut access.tx,
        space_id,
        agent_instance_id,
        &note,
        content,
        &access.person,
        access.session,
    )
    .await?;
    access.tx.commit().await?;
    tracing::info!(target: "fred.security.audit", audit_event = "agent_memory.note_edited",
        actor_uid = %access.person, space_id = %space_id, agent_instance_id = %agent_instance_id,
        note_id = %note.note_id, revises_note_id = %note_id, delegated = access.session.is_some(),
        session_id = ?access.session, outcome = "succeeded", "Agent memory note edited");
    Ok(Json(named_note(&s, note).await).into_response())
}

#[utoipa::path(delete, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}",
    operation_id = "forget_agent_memory_note",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path), ("note_id" = Uuid, Path),
        ("person" = Option<String>, Query), ("run" = Option<String>, Query),
        ("agent" = Option<String>, Query), ("session_id" = Option<Uuid>, Query)),
    responses((status = 204, description = "Forgotten, or already forgotten"),
        (status = 202, body = AgentMemoryProposal,
            description = "Anyone else's removal, waiting for an editor of the agent"),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody,
            description = "memory_proposals_full; agent_memory_read_only: called by another agent"),
        (status = 422, body = crate::error::ErrorBody)))]
async fn forget_agent_memory_note(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space_id, agent_instance_id, note_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<MemoryQuery>,
) -> AppResult<Response> {
    let mut access = open(&s, &user, &q, space_id, agent_instance_id, true).await?;
    let note = locked_note(&mut access.tx, agent_instance_id, note_id).await?;
    if note.forgotten_at.is_some() {
        access.tx.commit().await?;
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    if !access.editor {
        let proposal = propose(
            &mut access,
            space_id,
            agent_instance_id,
            AgentMemoryProposalKind::Forget,
            Some(note_id),
            None,
        )
        .await?;
        access.tx.commit().await?;
        return Ok((
            StatusCode::ACCEPTED,
            Json(named_proposal(&s, proposal).await),
        )
            .into_response());
    }
    mark_forgotten(&mut access.tx, note_id, &access.person, access.session).await?;
    access.tx.commit().await?;
    tracing::info!(target: "fred.security.audit", audit_event = "agent_memory.note_forgotten",
        actor_uid = %access.person, space_id = %space_id, agent_instance_id = %agent_instance_id,
        note_id = %note_id, delegated = access.session.is_some(),
        session_id = ?access.session, outcome = "succeeded", "Agent memory note forgotten");
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[utoipa::path(post,
    path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/memory/proposals/{proposal_id}",
    operation_id = "decide_agent_memory_proposal",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path), ("proposal_id" = Uuid, Path)),
    request_body = DecideAgentMemoryProposalRequest,
    responses((status = 200, body = AgentMemoryProposal,
            description = "Decided, or already decided the same way"),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody,
            description = "Approving and rejecting need Write; withdrawing is for the proposer"),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody,
            description = "memory_proposal_decided: decided otherwise; memory_full; memory_note_forgotten: the edited note changed meanwhile; agent_memory_read_only: called by another agent"),
        (status = 422, body = crate::error::ErrorBody)))]
async fn decide_agent_memory_proposal(
    State(s): State<AppState>,
    user: CurrentUser,
    ApiPath((space_id, agent_instance_id, proposal_id)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiJson(body): ApiJson<DecideAgentMemoryProposalRequest>,
) -> AppResult<Json<AgentMemoryProposal>> {
    // A person's own call only: the agent never decides on its memory.
    let q = MemoryQuery {
        delegation: Delegation {
            person: None,
            run: None,
            agent: None,
        },
        session_id: None,
        include_forgotten: None,
    };
    let mut access = open(&s, &user, &q, space_id, agent_instance_id, true).await?;
    let proposal: AgentMemoryProposal = sqlx::query_as(concat!(
        "select ",
        proposal_columns!(),
        " from agent_memory_proposal where proposal_id=$1 and agent_instance_id=$2 for update"
    ))
    .bind(proposal_id)
    .bind(agent_instance_id)
    .fetch_optional(&mut *access.tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let allowed = match body.decision {
        AgentMemoryProposalDecision::Withdrawn => proposal.proposed_by == access.person,
        _ => access.editor,
    };
    if !allowed {
        return Err(AppError::Forbidden);
    }
    if let Some(decision) = proposal.decision {
        access.tx.commit().await?;
        return if decision == body.decision {
            Ok(Json(named_proposal(&s, proposal).await))
        } else {
            Err(AppError::problem(
                StatusCode::CONFLICT,
                "memory_proposal_decided",
                "This proposal was already decided.",
            ))
        };
    }
    let result_note_id = if body.decision == AgentMemoryProposalDecision::Approved {
        apply(&mut access.tx, space_id, agent_instance_id, &proposal).await?
    } else {
        None
    };
    let proposal: AgentMemoryProposal = sqlx::query_as(concat!(
        "update agent_memory_proposal set decision=$2,decided_by=$3,decided_at=clock_timestamp(),
             result_note_id=$4 where proposal_id=$1 returning ",
        proposal_columns!()
    ))
    .bind(proposal_id)
    .bind(body.decision)
    .bind(&access.person)
    .bind(result_note_id)
    .fetch_one(&mut *access.tx)
    .await?;
    access.tx.commit().await?;
    tracing::info!(target: "fred.security.audit", audit_event = "agent_memory.proposal_decided",
        actor_uid = %access.person, space_id = %space_id, agent_instance_id = %agent_instance_id,
        proposal_id = %proposal_id, decision = ?body.decision, result_note_id = ?result_note_id,
        outcome = "succeeded", "Agent memory proposal decided");
    Ok(Json(named_proposal(&s, proposal).await))
}

/// Applies an approved proposal with its proposer as author; returns the resulting note.
async fn apply(
    tx: &mut Transaction<'static, Postgres>,
    space_id: Uuid,
    agent_instance_id: Uuid,
    proposal: &AgentMemoryProposal,
) -> AppResult<Option<Uuid>> {
    let author = proposal.proposed_by.as_str();
    let session = proposal.proposed_session_id;
    match (proposal.kind, proposal.note_id, proposal.content.as_deref()) {
        (AgentMemoryProposalKind::Remember, None, Some(content)) => {
            if let Some(note) = active_note_with(tx, agent_instance_id, content).await? {
                return Ok(Some(note.note_id));
            }
            let note =
                insert_note(tx, space_id, agent_instance_id, content, author, session).await?;
            Ok(Some(note.note_id))
        }
        (AgentMemoryProposalKind::Edit, Some(note_id), Some(content)) => {
            let note = locked_note(tx, agent_instance_id, note_id).await?;
            if note.forgotten_at.is_some() {
                return Err(note_forgotten());
            }
            if note.content == content {
                return Ok(Some(note.note_id));
            }
            let note = replace_note(
                tx,
                space_id,
                agent_instance_id,
                &note,
                content,
                author,
                session,
            )
            .await?;
            Ok(Some(note.note_id))
        }
        (AgentMemoryProposalKind::Forget, Some(note_id), None) => {
            let note = locked_note(tx, agent_instance_id, note_id).await?;
            if note.forgotten_at.is_none() {
                mark_forgotten(tx, note_id, author, session).await?;
            }
            Ok(None)
        }
        _ => Err(AppError::Internal(anyhow::anyhow!(
            "agent memory proposal {} has an invalid shape",
            proposal.proposal_id
        ))),
    }
}
