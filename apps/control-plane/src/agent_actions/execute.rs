// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The person's decision on a proposal, and its execution with their current rights.
//!
//! Each execution is one attempt: it starts `executing` and ends `done` or `failed`.
//! Acceptance calls the entry point of the person's own request, which opens its
//! transaction under the lock that operation needs; the attempt is joined to that
//! transaction (`Attempt`), so it starts and ends with the write. A copy or a version
//! transfers bytes, so it never holds a transaction across the transfer: its attempt
//! starts, the transfer runs under that attempt's upload key, and the attempt ends with
//! what it did. A transfer interrupted meanwhile is reconciled from its upload journal.

use axum::http::{HeaderValue, StatusCode};
use fred_business_process::process::{ActionKind, ProcessAction};
use sqlx::{PgConnection, types::Json};
use uuid::Uuid;

use super::{ActionRequest, AgentActionResult, AgentActionView, Row, Status, Subject};
use crate::{
    api::AppState,
    authorization::HumanActor,
    documents::{
        Storage,
        copies::{CopyServices, Provenance},
        models::{UploadReceipt, UploadStatus},
    },
    error::{AppError, AppResult},
    spaces::{Join, Joined},
};

/// At most this many executions of one proposal; the schema holds the same bound.
pub(super) const ATTEMPTS: i16 = 20;

fn conflict(code: &'static str, detail: &'static str) -> AppError {
    AppError::problem(StatusCode::CONFLICT, code, detail)
}

/// The proposal `id` of `actor`, row-locked with `lock`; another person's is not found.
pub(super) async fn load<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    actor: &str,
    id: Uuid,
    lock: bool,
) -> AppResult<Row> {
    let sql = if lock {
        concat!(row!(), " where id = $1 and actor = $2 for update")
    } else {
        concat!(row!(), " where id = $1 and actor = $2")
    };
    sqlx::query_as::<_, Row>(sql)
        .bind(id)
        .bind(actor)
        .fetch_optional(ex)
        .await?
        .ok_or(AppError::NotFound)
}

/// The upload key of an accepted copy's attempt, computed by Control Plane only.
fn upload_key(id: Uuid, attempt: i16) -> Uuid {
    Uuid::new_v5(
        &Uuid::NAMESPACE_OID,
        format!("agent-action:{id}:{attempt}").as_bytes(),
    )
}

/// Why an execution wrote nothing, as the card and the model read it.
struct Failure {
    code: String,
    message: String,
}

impl Failure {
    fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    /// The person can no longer write in the conversation's space.
    fn forbidden() -> Self {
        Self::new("forbidden", "You can no longer edit this space.")
    }

    /// What the action names was deleted or moved out of the conversation's space.
    fn gone() -> Self {
        Self::new(
            "not_found",
            "The folder or the document is no longer there.",
        )
    }

    /// A transfer that its request did not end: an outage, or the request cut short.
    fn interrupted() -> Self {
        Self::new("interrupted", "The transfer was interrupted.")
    }

    /// An operation's refusal; none for an outage, a lapsed credential included, which
    /// says nothing of the request: it reaches the person as the HTTP error it is, and
    /// accepting again with a fresh one may succeed.
    fn of(error: &AppError) -> Option<Self> {
        let code = match error {
            AppError::Forbidden | AppError::Denied(_) => return Some(Self::forbidden()),
            AppError::NotFound => return Some(Self::gone()),
            AppError::Conflict(_) => "conflict",
            AppError::BadRequest(_) | AppError::Unprocessable(_) => "invalid",
            AppError::Problem { status, code, .. }
                if status.is_client_error()
                    && !matches!(
                        *status,
                        StatusCode::UNAUTHORIZED | StatusCode::TOO_MANY_REQUESTS
                    ) =>
            {
                code
            }
            _ => return None,
        };
        Some(Self::new(code, error.client_message()))
    }
}

/// Starts a new attempt of an acceptable proposal, locked by `tx`: below its attempt
/// cap, since a failed one at the cap is no longer retryable.
async fn start(tx: &mut PgConnection, row: &Row) -> AppResult<Row> {
    Ok(sqlx::query_as::<_, Row>(
        "update agent_action set status = 'executing', attempt = attempt + 1,
            decided_at = clock_timestamp(), error_code = null, error_message = null
         where id = $1 returning *, false as expired",
    )
    .bind(row.id)
    .fetch_one(&mut *tx)
    .await?)
}

/// Ends an attempt with what it wrote or why it failed, and returns it; an attempt
/// already ended, or superseded, stays as it is.
async fn finish<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    row: &Row,
    outcome: Result<AgentActionResult, Failure>,
) -> AppResult<Option<Row>> {
    let (result, failure) = match outcome {
        Ok(result) => (Some(Json(result)), None),
        Err(Failure { code, message }) => (None, Some((code, message))),
    };
    Ok(sqlx::query_as::<_, Row>(
        "update agent_action set status = case when $3::jsonb is null then 'failed' else 'done' end,
            result = $3, error_code = $4, error_message = left($5, 500)
         where id = $1 and attempt = $2 and status = 'executing' returning *, false as expired",
    )
    .bind(row.id)
    .bind(row.attempt)
    .bind(result)
    .bind(failure.as_ref().map(|f| f.0.as_str()))
    .bind(failure.as_ref().map(|f| f.1.as_str()))
    .fetch_optional(ex)
    .await?)
}

/// Logs an attempt's start and end once committed, never for a rolled-back transaction.
fn audit(started: Option<&Row>, ended: Option<&Row>) {
    if let Some(row) = started {
        super::audit(row, "agent_action.accepted");
    }
    if let Some(row) = ended {
        let event = match row.status {
            Status::Done => "agent_action.done",
            _ => "agent_action.failed",
        };
        super::audit(row, event);
    }
}

/// What an attempt wrote: a folder, named by its path, or a document in it.
async fn wrote(
    conn: &mut PgConnection,
    space: Uuid,
    folder: Option<Uuid>,
    document: Option<Uuid>,
    name: String,
) -> AppResult<AgentActionResult> {
    Ok(AgentActionResult {
        folder_id: folder,
        path: match folder {
            Some(_) => Some(crate::db::folder_path(conn, space, folder).await?),
            None => None,
        },
        document_id: document,
        name: Some(name),
    })
}

/// What a transfer wrote: the copy or the versioned document, in its folder.
async fn stored(
    state: &AppState,
    row: &Row,
    receipt: UploadReceipt,
) -> AppResult<AgentActionResult> {
    let mut conn = state.pool.acquire().await?;
    let (folder, document) = (receipt.folder_id, receipt.document_id);
    wrote(&mut conn, row.space_id, folder, document, receipt.name).await
}

/// Fails a transfer's attempt as interrupted when it left no upload, under the
/// proposal's row lock, which a reservation holds shared until it commits: a late
/// reservation then refuses, so the failed attempt never stores anything. With
/// `lapsed`, only once the upload lease is over. An attempt with an upload is settled
/// from its journal instead.
async fn interrupt(state: &AppState, storage: &Storage, row: &Row, lapsed: bool) -> AppResult<()> {
    let mut tx = state.pool.begin().await?;
    let uploadless: Option<bool> = sqlx::query_scalar(
        "select (not $6 or decided_at < clock_timestamp() - make_interval(secs => $3))
            and not exists(select 1 from document_upload where actor = $4 and request_key = $5)
         from agent_action where id = $1 and attempt = $2 and status = 'executing'
         for update",
    )
    .bind(row.id)
    .bind(row.attempt)
    .bind(storage.config.limits.lease_seconds() as f64)
    .bind(&row.actor)
    .bind(upload_key(row.id, row.attempt))
    .bind(lapsed)
    .fetch_optional(&mut *tx)
    .await?;
    if uploadless == Some(true) {
        let ended = finish(&mut *tx, row, Err(Failure::interrupted())).await?;
        tx.commit().await?;
        audit(None, ended.as_ref());
    }
    Ok(())
}

/// A transfer left `executing` by an interrupted request ends as its upload journal
/// says: stored, still in progress, or else interrupted. A refusal ends its attempt in
/// its request, so a failed journal here records an outage or a request cut short: the
/// attempt is interrupted, which accepting again may overcome, whatever code the journal
/// holds (a refusal journaled just before a crash is met again, then final). With no
/// upload, only after the upload lease. Only a transfer stays `executing` across requests.
pub(super) async fn reconcile(state: &AppState, row: Row) -> AppResult<Row> {
    if row.status != Status::Executing {
        return Ok(row);
    }
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    let key = upload_key(row.id, row.attempt);
    let receipt = storage
        .copy_receipt(&row.actor, key)
        .await?
        .map(|(_, upload)| upload.receipt);
    let ended = match receipt {
        Some(receipt) if receipt.status == UploadStatus::Stored => {
            let result = stored(state, &row, receipt).await?;
            finish(&state.pool, &row, Ok(result)).await?
        }
        Some(receipt) if receipt.status == UploadStatus::Failed => {
            tracing::info!(agent_action_id = %row.id, attempt = row.attempt,
                journal = ?receipt.error_code, outcome = "interrupted",
                "agent action transfer settled from its upload journal");
            finish(&state.pool, &row, Err(Failure::interrupted())).await?
        }
        Some(_) => return Ok(row),
        None => {
            interrupt(state, storage, &row, true).await?;
            None
        }
    };
    audit(None, ended.as_ref());
    load(&state.pool, &row.actor, row.id, false).await
}

/// Whether the proposal can be executed now; false when it is already done, which
/// answers the acceptance again.
fn acceptable(row: &Row) -> AppResult<bool> {
    match row.status {
        Status::Done => Ok(false),
        Status::Proposed | Status::Failed if row.expired => Err(conflict(
            "agent_action_expired",
            "This request has expired: nothing changed",
        )),
        Status::Proposed => Ok(true),
        // A final failure would fail the same way: it closes the proposal.
        Status::Failed if row.retryable() => Ok(true),
        Status::Failed | Status::Refused | Status::Abandoned => Err(conflict(
            "agent_action_closed",
            "This request was closed without being carried out",
        )),
        Status::Executing => Err(conflict(
            "agent_action_in_progress",
            "This request is being carried out",
        )),
    }
}

/// The conversation is still live: a retired one decides nothing more.
async fn require_conversation<'e>(ex: impl sqlx::PgExecutor<'e>, row: &Row) -> AppResult<()> {
    let live: bool = sqlx::query_scalar(
        "select exists(select 1 from session_metadata where session_id = $1
            and deletion_id is null for share)",
    )
    .bind(row.session_id)
    .fetch_one(ex)
    .await?;
    if live {
        Ok(())
    } else {
        Err(conflict(
            "conversation_deleted",
            "This conversation was deleted: nothing changed",
        ))
    }
}

/// Locks an acceptable proposal of a live conversation and starts its attempt in `tx`;
/// none when it is already done.
async fn begin(tx: &mut PgConnection, person: &HumanActor, row: &Row) -> AppResult<Option<Row>> {
    // Refusal takes the conversation before the proposal; acceptance must do the same.
    require_conversation(&mut *tx, row).await?;
    let row = load(&mut *tx, person.uid(), row.id, true).await?;
    if !acceptable(&row)? {
        return Ok(None);
    }
    start(tx, &row).await.map(Some)
}

/// An execution that wrote nothing: its attempt starts and fails in one transaction.
async fn fail(state: &AppState, person: &HumanActor, id: Uuid, failure: Failure) -> AppResult<()> {
    let row = load(&state.pool, person.uid(), id, false).await?;
    let mut tx =
        crate::sessions::lock_owner(&state.pool, person.uid(), row.space_id, row.session_id)
            .await?;
    let Some(started) = begin(&mut tx, person, &row).await? else {
        return Ok(());
    };
    let ended = finish(&mut *tx, &started, Err(failure)).await?;
    tx.commit().await?;
    audit(Some(&started), ended.as_ref());
    Ok(())
}

/// What the card named is still as it was proposed: the person decided on that state.
/// One gone since is not found; one changed refuses with `content_changed`.
async fn unchanged(conn: &mut PgConnection, row: &Row) -> AppResult<()> {
    match &row.request.0 {
        ActionRequest::FolderDelete { folder_id, subtree } => {
            // The deletion owner holds the exclusive organization lock: no child can
            // enter, leave or be renamed between this comparison and retirement.
            let current: Vec<(Uuid, Option<Uuid>, String)> = sqlx::query_as(
                "with recursive subtree as (
                    select id, parent_id, name from folder where id = $1 and deletion_id is null
                    union all select f.id, f.parent_id, f.name from folder f
                    join subtree p on f.parent_id = p.id where f.deletion_id is null
                 ) select id, parent_id, name from subtree order by id",
            )
            .bind(folder_id)
            .fetch_all(&mut *conn)
            .await?;
            if &current != subtree {
                return Err(super::content_changed());
            }
        }
        ActionRequest::LinkDeliverable {
            deliverable_key,
            expected_document_id,
            ..
        } => {
            // Hold the process row until act commits; unrelated process actions do
            // not invalidate this card, but replacing the link shown on it does.
            let state: Json<fred_business_process::process::ProcessState> = sqlx::query_scalar(
                "select state from process_instance where space_id = $1 for update",
            )
            .bind(row.space_id)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or(AppError::NotFound)?;
            let linked = state
                .deliverables
                .get(deliverable_key)
                .and_then(|d| d.document_id.as_deref())
                .and_then(|id| Uuid::parse_str(id).ok());
            let current: Option<Uuid> = sqlx::query_scalar(
                "select id from document where id = $1 and space_id = $2
                 and purpose = 'source' and session_id is null and deletion_id is null",
            )
            .bind(linked)
            .bind(row.space_id)
            .fetch_optional(&mut *conn)
            .await?;
            if current != *expected_document_id {
                return Err(super::content_changed());
            }
        }
        _ => {}
    }
    let preview = &row.preview.0;
    let state: Option<(bool, bool)> = match row.request.0.subject() {
        None => return Ok(()),
        Some(Subject::Document(id)) => sqlx::query_as(
            "select deletion_id is null, folder_id is not distinct from $2 and name = $3
                and current_content_id = coalesce($4, current_content_id)
             from document where id = $1",
        )
        .bind(id)
        .bind(preview.folder.id)
        .bind(&preview.name)
        .bind(preview.version),
        Some(Subject::Folder(id)) => sqlx::query_as(
            "select deletion_id is null, parent_id is not distinct from $2 and name = $3
             from folder where id = $1",
        )
        .bind(id)
        .bind(preview.folder.id)
        .bind(&preview.name),
    }
    .fetch_optional(conn)
    .await?;
    match state {
        Some((true, true)) => Ok(()),
        Some((true, false)) => Err(super::content_changed()),
        _ => Err(AppError::NotFound),
    }
}

/// An accepted proposal's attempt, joined to the person's write: it starts, once what
/// the card named is found unchanged, before the write, and ends with what `result`
/// reads of the write, in the write's transaction.
struct Attempt<'a, F> {
    person: &'a HumanActor,
    row: &'a Row,
    started: Option<Row>,
    result: F,
}

impl<'a, F> Attempt<'a, F> {
    fn new(person: &'a HumanActor, row: &'a Row, result: F) -> Self {
        Self {
            person,
            row,
            started: None,
            result,
        }
    }
}

impl<T, F> Join<T> for Attempt<'_, F>
where
    F: AsyncFnOnce(&mut PgConnection, &T) -> AppResult<AgentActionResult>,
{
    type Joined = Ended;

    async fn begin(&mut self, tx: &mut PgConnection) -> AppResult<()> {
        // Accepted twice at once: the first one wrote it, this one writes nothing.
        let row = begin(tx, self.person, self.row)
            .await?
            .ok_or_else(|| conflict("agent_action_done", "This request was already carried out"))?;
        unchanged(tx, &row).await?;
        self.started = Some(row);
        Ok(())
    }

    async fn written(self, tx: &mut PgConnection, written: &T) -> AppResult<Ended> {
        let started = self.started.ok_or_else(|| {
            AppError::Internal(anyhow::anyhow!("an attempt ends after it begins"))
        })?;
        let result = (self.result)(tx, written).await?;
        let ended = finish(tx, &started, Ok(result)).await?;
        Ok(Ended { started, ended })
    }
}

/// An attempt that started and ended with its write.
struct Ended {
    started: Row,
    ended: Option<Row>,
}

impl Joined for Ended {
    fn committed(self) -> Option<Uuid> {
        audit(Some(&self.started), self.ended.as_ref());
        Some(self.started.agent_instance_id)
    }
}

/// Why an acceptance wrote nothing: a refusal its attempt records, or an outage that
/// reaches the person as the HTTP error it is, the proposal left as it was.
enum Unwritten {
    Refused(Failure),
    Outage(AppError),
}

impl From<AppError> for Unwritten {
    fn from(error: AppError) -> Self {
        match Failure::of(&error) {
            Some(failure) => Self::Refused(failure),
            None => Self::Outage(error),
        }
    }
}

/// The person accepts: Control Plane executes the stored request with their rights.
pub(crate) async fn accept(
    state: &AppState,
    person: &HumanActor,
    id: Uuid,
    bearer: Option<&HeaderValue>,
) -> AppResult<AgentActionView> {
    let row = load(&state.pool, person.uid(), id, false).await?;
    crate::sessions::require_owner(&state.pool, person.uid(), row.space_id, row.session_id).await?;
    let row = reconcile(state, row).await?;
    if !acceptable(&row)? {
        return Ok(row.view());
    }
    match execute(state, person, &row, bearer).await {
        Ok(()) => {}
        Err(Unwritten::Refused(failure)) => fail(state, person, id, failure).await?,
        Err(Unwritten::Outage(error)) => return Err(error),
    }
    Ok(load(&state.pool, person.uid(), id, false).await?.view())
}

/// Runs the stored request through the entry point of the person's own request.
async fn execute(
    state: &AppState,
    person: &HumanActor,
    row: &Row,
    bearer: Option<&HeaderValue>,
) -> Result<(), Unwritten> {
    let (pool, uid, space) = (&state.pool, person.uid(), row.space_id);
    match &row.request.0 {
        ActionRequest::FolderCreate { parent_id, name } => {
            let attempt = Attempt::new(
                person,
                row,
                async |tx: &mut PgConnection, folder: &crate::domain::Folder| {
                    wrote(tx, space, Some(folder.id), None, folder.name.clone()).await
                },
            );
            crate::spaces::create_folder(pool, uid, space, *parent_id, name.clone(), attempt)
                .await?;
        }
        ActionRequest::DocumentRename { document_id, name } => {
            let attempt = Attempt::new(
                person,
                row,
                async |_: &mut PgConnection, renamed: &crate::documents::rename::Renamed| {
                    Ok(AgentActionResult {
                        document_id: Some(*document_id),
                        name: Some(renamed.name.clone()),
                        ..AgentActionResult::default()
                    })
                },
            );
            crate::documents::rename::rename(pool, uid, *document_id, name, attempt).await?;
        }
        ActionRequest::FolderRename { folder_id, name } => {
            let attempt = Attempt::new(person, row, async |tx: &mut PgConnection, _: &()| {
                wrote(tx, space, Some(*folder_id), None, name.clone()).await
            });
            crate::spaces::rename_folder(pool, uid, *folder_id, name, attempt).await?;
        }
        ActionRequest::DocumentMove {
            document_id,
            folder_id,
        } => {
            let attempt = Attempt::new(person, row, async |tx: &mut PgConnection, _: &bool| {
                let name = crate::db::document(&mut *tx, *document_id).await?.name;
                wrote(tx, space, Some(*folder_id), Some(*document_id), name).await
            });
            let (document, folder) = (*document_id, *folder_id);
            crate::documents::moves::move_document(pool, uid, document, folder, attempt).await?;
        }
        ActionRequest::FolderMove {
            folder_id,
            parent_id,
        } => {
            let attempt = Attempt::new(person, row, async |tx: &mut PgConnection, _: &bool| {
                let name = crate::db::folder(&mut *tx, *folder_id).await?.name;
                wrote(tx, space, Some(*folder_id), None, name).await
            });
            crate::documents::moves::move_folder(pool, uid, *folder_id, *parent_id, attempt)
                .await?;
        }
        ActionRequest::DocumentDelete { document_id } => {
            let attempt = Attempt::new(person, row, async |_: &mut PgConnection, _: &_| {
                Ok(AgentActionResult::default())
            });
            (state.lifecycle)
                .accept_document(pool, uid, *document_id, None, false, attempt)
                .await?;
        }
        ActionRequest::FolderDelete { folder_id, .. } => {
            let attempt = Attempt::new(person, row, async |_: &mut PgConnection, _: &_| {
                Ok(AgentActionResult::default())
            });
            (state.lifecycle)
                .accept_folder(pool, uid, *folder_id, false, attempt)
                .await?;
        }
        ActionRequest::ProcessChange { change } => {
            let attempt = Attempt::new(person, row, async |_: &mut PgConnection, _: &()| {
                Ok(AgentActionResult::default())
            });
            crate::process::change::accept(
                state,
                person,
                space,
                change,
                row.preview.0.process.as_ref(),
                attempt,
            )
            .await
            .map_err(process_refusal)?;
        }
        ActionRequest::LinkDeliverable {
            deliverable_key,
            document_id,
            ..
        } => {
            // The outcome names the link from the request and the preview.
            let attempt = Attempt::new(person, row, async |_: &mut PgConnection, _: &()| {
                Ok(AgentActionResult::default())
            });
            let request = ProcessAction {
                action: ActionKind::LinkDeliverable,
                target: Some(deliverable_key.clone()),
                comment: None,
                document_id: Some(document_id.to_string()),
                decision: None,
            };
            crate::process::act(state, person, space, row.id, &request, None, attempt)
                .await
                .map_err(process_refusal)?;
        }
        ActionRequest::DocumentCopy { folder_id, copy } => {
            transfer(
                state,
                person,
                row,
                bearer,
                async |storage, key, services, provenance| {
                    Box::pin(storage.copy_to_folder(
                        person,
                        key,
                        *folder_id,
                        copy,
                        services,
                        Some(provenance),
                    ))
                    .await
                },
            )
            .await
            .map_err(Unwritten::Outage)?;
        }
        ActionRequest::DocumentVersion {
            document_id,
            source,
        } => {
            transfer(
                state,
                person,
                row,
                bearer,
                async |storage, key, services, provenance| {
                    Box::pin(storage.add_version(
                        person,
                        key,
                        *document_id,
                        source,
                        services,
                        Some(provenance),
                    ))
                    .await
                },
            )
            .await
            .map_err(Unwritten::Outage)?;
        }
    }
    Ok(())
}

/// A link is the person's process action, journaled under the proposal's id and
/// checked against the process as it is now; a refusal of the process says why.
fn process_refusal(error: AppError) -> Unwritten {
    let message = match &error {
        AppError::Conflict(detail) | AppError::Unprocessable(detail) => detail.clone(),
        AppError::NotFound => "This project has no process anymore.".to_owned(),
        _ => return error.into(),
    };
    Unwritten::Refused(Failure::new("process_refused", message))
}

/// A copy or a version runs outside any transaction, under its attempt's upload key: the
/// attempt starts, `run` transfers, and the attempt ends with what it did. An outage
/// leaves an attempt with an upload to its journal's reconciliation.
async fn transfer(
    state: &AppState,
    person: &HumanActor,
    row: &Row,
    bearer: Option<&HeaderValue>,
    run: impl AsyncFnOnce(
        &Storage,
        Uuid,
        CopyServices<'_>,
        &Provenance,
    ) -> AppResult<(bool, UploadReceipt)>,
) -> AppResult<()> {
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    let mut tx =
        crate::sessions::lock_owner(&state.pool, person.uid(), row.space_id, row.session_id)
            .await?;
    let Some(row) = begin(&mut tx, person, row).await? else {
        return Ok(());
    };
    if let Err(error) = unchanged(&mut tx, &row).await {
        let Some(failure) = Failure::of(&error) else {
            return Err(error);
        };
        let ended = finish(&mut *tx, &row, Err(failure)).await?;
        tx.commit().await?;
        audit(Some(&row), ended.as_ref());
        return Ok(());
    }
    tx.commit().await?;
    audit(Some(&row), None);
    let provenance = Provenance {
        action: row.id,
        attempt: row.attempt,
        session: row.session_id,
        agent_instance_id: row.agent_instance_id,
        agent_name: row.agent_name.clone(),
    };
    let services = CopyServices {
        processing: state.processing.as_deref(),
        platform: &state.agent_catalog,
        bearer,
        lifecycle: &state.lifecycle,
    };
    let key = upload_key(row.id, row.attempt);
    let ended = match run(storage, key, services, &provenance).await {
        Ok((_, receipt)) => {
            let result = stored(state, &row, receipt).await?;
            finish(&state.pool, &row, Ok(result)).await?
        }
        Err(error) => match Failure::of(&error) {
            Some(failure) => finish(&state.pool, &row, Err(failure)).await?,
            // An outage, a busy transfer slot included, reaches the person as such.
            None => {
                interrupt(state, storage, &row, false).await?;
                return Err(error);
            }
        },
    };
    audit(None, ended.as_ref());
    Ok(())
}

/// The person refuses: nothing is written. Refusing a closed proposal, a final failure
/// included, changes nothing: the agent still reads why it failed.
pub(crate) async fn refuse(
    state: &AppState,
    person: &HumanActor,
    id: Uuid,
) -> AppResult<AgentActionView> {
    let row = load(&state.pool, person.uid(), id, false).await?;
    crate::sessions::require_owner(&state.pool, person.uid(), row.space_id, row.session_id).await?;
    let row = reconcile(state, row).await?;
    let mut tx =
        crate::sessions::lock_owner(&state.pool, person.uid(), row.space_id, row.session_id)
            .await?;
    let row = load(&mut *tx, person.uid(), id, true).await?;
    match row.status {
        Status::Failed if !row.retryable() => {}
        Status::Proposed | Status::Failed => {
            let refused = sqlx::query_as::<_, Row>(
                "update agent_action set status = 'refused', decided_at = clock_timestamp(),
                    error_code = null, error_message = null
                 where id = $1 returning *, false as expired",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            tx.commit().await?;
            super::audit(&refused, "agent_action.refused");
        }
        Status::Refused | Status::Abandoned => {}
        Status::Executing => {
            return Err(conflict(
                "agent_action_in_progress",
                "This request is being carried out",
            ));
        }
        Status::Done => {
            return Err(conflict(
                "agent_action_done",
                "This request was already carried out",
            ));
        }
    }
    Ok(load(&state.pool, person.uid(), id, false).await?.view())
}

/// The person reads their proposal, its interrupted copy reconciled.
pub(crate) async fn view(
    state: &AppState,
    person: &HumanActor,
    id: Uuid,
) -> AppResult<AgentActionView> {
    let row = load(&state.pool, person.uid(), id, false).await?;
    crate::sessions::require_owner(&state.pool, person.uid(), row.space_id, row.session_id).await?;
    Ok(reconcile(state, row).await?.view())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_outage_or_a_lapsed_credential_is_no_refusal() {
        for (status, code) in [
            (StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable"),
            (StatusCode::SERVICE_UNAVAILABLE, "processing_unavailable"),
            (StatusCode::UNAUTHORIZED, "token_expired"),
            (StatusCode::TOO_MANY_REQUESTS, "processing_capacity"),
        ] {
            assert!(
                Failure::of(&AppError::problem(status, code, "")).is_none(),
                "{code}"
            );
        }
        let refusal = AppError::problem(StatusCode::CONFLICT, "quota_exceeded", "");
        assert_eq!(Failure::of(&refusal).unwrap().code, "quota_exceeded");
        assert_eq!(Failure::of(&AppError::Forbidden).unwrap().code, "forbidden");
    }
}
