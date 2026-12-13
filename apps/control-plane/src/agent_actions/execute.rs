// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The person's decision on a proposal, and its execution with their current rights.
//!
//! Each execution is one attempt: it starts `executing` and ends `done` or `failed`. A
//! folder or a link runs in the transaction that starts and ends its attempt, under the
//! organization lock then the proposal's row lock. A copy or a version transfers bytes,
//! so it never holds a transaction across the transfer: its attempt starts, the transfer
//! runs under that attempt's upload key, and the attempt ends with what it did. A
//! transfer interrupted meanwhile is reconciled from its upload journal.

use axum::http::{HeaderValue, StatusCode};
use fred_business_process::process::{ActionKind, ProcessAction};
use sqlx::{PgConnection, types::Json};
use uuid::Uuid;

use super::{ActionRequest, AgentActionDenial, AgentActionResult, AgentActionView, Row, Status};
use crate::{
    api::AppState,
    authorization::HumanActor,
    documents::{
        Change,
        copies::{CopyServices, Provenance},
        models::{UploadReceipt, UploadStatus},
    },
    domain::Permission,
    error::{AppError, AppResult},
    processing::retrievable::Reprojection,
};

/// At most this many executions of one proposal; the schema holds the same bound.
const ATTEMPTS: i16 = 20;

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
    denial: Option<AgentActionDenial>,
}

impl Failure {
    fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            denial: None,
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

    /// What a write made in the acceptance's transaction tells of its error.
    fn written(error: AppError) -> Self {
        Self::of(&error).unwrap_or_else(|| Self::new("invalid", error.client_message()))
    }

    /// An operation's refusal; none for an outage, which reaches the person as the HTTP
    /// error it is.
    fn of(error: &AppError) -> Option<Self> {
        let code = match error {
            AppError::Forbidden | AppError::Denied(_) => return Some(Self::forbidden()),
            AppError::NotFound => return Some(Self::gone()),
            AppError::Conflict(_) => "name_conflict",
            AppError::BadRequest(_) | AppError::Unprocessable(_) => "invalid",
            AppError::Problem { status, code, .. }
                if status.is_client_error() && *status != StatusCode::TOO_MANY_REQUESTS =>
            {
                code
            }
            _ => return None,
        };
        Some(Self::new(code, error.client_message()))
    }
}

/// Starts a new attempt of an undecided or failed proposal, locked by `tx`.
async fn start(tx: &mut PgConnection, row: &Row) -> AppResult<Row> {
    let started = sqlx::query_as::<_, Row>(
        "update agent_action set status = 'executing', attempt = attempt + 1,
            decided_at = clock_timestamp(), error_code = null, error_message = null, denial = null
         where id = $1 and attempt < $2 returning *, false as expired",
    )
    .bind(row.id)
    .bind(ATTEMPTS)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        conflict(
            "agent_action_attempts",
            "This request was tried too many times: nothing more can be done with it",
        )
    })?;
    super::audit(&started, "agent_action.accepted");
    Ok(started)
}

/// Ends an attempt with what it wrote or why it failed; an attempt already ended, or
/// superseded, stays as it is.
async fn finish<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    row: &Row,
    outcome: Result<AgentActionResult, Failure>,
) -> AppResult<()> {
    let (result, failure, denial) = match outcome {
        Ok(result) => (Some(Json(result)), None, None),
        Err(Failure {
            code,
            message,
            denial,
        }) => (None, Some((code, message)), denial.map(Json)),
    };
    let finished = sqlx::query_as::<_, Row>(
        "update agent_action set status = case when $3::jsonb is null then 'failed' else 'done' end,
            result = $3, error_code = $4, error_message = left($5, 500), denial = $6
         where id = $1 and attempt = $2 and status = 'executing' returning *, false as expired",
    )
    .bind(row.id)
    .bind(row.attempt)
    .bind(result)
    .bind(failure.as_ref().map(|f| f.0.as_str()))
    .bind(failure.as_ref().map(|f| f.1.as_str()))
    .bind(denial)
    .fetch_optional(ex)
    .await?;
    if let Some(row) = finished {
        let event = match row.status {
            Status::Done => "agent_action.done",
            _ => "agent_action.failed",
        };
        super::audit(&row, event);
    }
    Ok(())
}

/// What a transfer wrote: the copy or the versioned document, in its folder.
async fn stored(
    state: &AppState,
    row: &Row,
    receipt: UploadReceipt,
) -> AppResult<AgentActionResult> {
    Ok(AgentActionResult {
        folder_id: receipt.folder_id,
        path: Some(crate::db::folder_path(&state.pool, row.space_id, receipt.folder_id).await?),
        document_id: receipt.document_id,
        name: Some(receipt.name),
    })
}

/// A transfer left `executing` by an interrupted request ends as its upload journal
/// says: stored or failed, still in progress, or interrupted. One with no upload after
/// the upload lease is failed under the proposal's row lock, which its reservation
/// holds shared until it commits: a late reservation then refuses, so the failed
/// attempt never stores anything.
pub(super) async fn reconcile(state: &AppState, row: Row) -> AppResult<Row> {
    if row.status != Status::Executing || !row.request.0.transfers() {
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
    let outcome = match receipt {
        Some(receipt) if receipt.status == UploadStatus::Stored => {
            Ok(stored(state, &row, receipt).await?)
        }
        Some(receipt) if receipt.status == UploadStatus::Failed => Err(Failure::new(
            receipt.error_code.unwrap_or_else(|| "interrupted".into()),
            "The transfer failed.",
        )),
        Some(_) => return Ok(row),
        None => {
            let mut tx = state.pool.begin().await?;
            let lapsed: Option<bool> = sqlx::query_scalar(
                "select decided_at < clock_timestamp() - make_interval(secs => $3)
                    and not exists(select 1 from document_upload
                        where actor = $4 and request_key = $5)
                 from agent_action where id = $1 and attempt = $2 and status = 'executing'
                 for update",
            )
            .bind(row.id)
            .bind(row.attempt)
            .bind(storage.config.limits.lease_seconds() as f64)
            .bind(&row.actor)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await?;
            if lapsed != Some(true) {
                return Ok(row);
            }
            let interrupted = Failure::new("interrupted", "The transfer was interrupted.");
            finish(&mut *tx, &row, Err(interrupted)).await?;
            tx.commit().await?;
            return load(&state.pool, &row.actor, row.id, false).await;
        }
    };
    finish(&state.pool, &row, outcome).await?;
    load(&state.pool, &row.actor, row.id, false).await
}

/// Whether the proposal can be executed now; false when it is already done, which
/// answers the acceptance again.
fn acceptable(row: &Row) -> AppResult<bool> {
    match row.status {
        Status::Done => Ok(false),
        Status::Proposed | Status::Failed if !row.expired => Ok(true),
        Status::Proposed | Status::Failed => Err(conflict(
            "agent_action_expired",
            "This request has expired: nothing changed",
        )),
        Status::Refused | Status::Abandoned => Err(conflict(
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
async fn begin(tx: &mut PgConnection, person: &HumanActor, id: Uuid) -> AppResult<Option<Row>> {
    let row = load(&mut *tx, person.uid(), id, true).await?;
    if !acceptable(&row)? {
        return Ok(None);
    }
    require_conversation(&mut *tx, &row).await?;
    start(tx, &row).await.map(Some)
}

/// An execution that wrote nothing: its attempt starts and fails in one transaction.
async fn fail(state: &AppState, person: &HumanActor, id: Uuid, failure: Failure) -> AppResult<Row> {
    let mut tx = state.pool.begin().await?;
    if let Some(row) = begin(&mut tx, person, id).await? {
        finish(&mut *tx, &row, Err(failure)).await?;
    }
    tx.commit().await?;
    load(&state.pool, person.uid(), id, false).await
}

/// The person accepts: Control Plane executes the stored request with their rights.
pub(crate) async fn accept(
    state: &AppState,
    person: &HumanActor,
    id: Uuid,
    bearer: Option<&HeaderValue>,
) -> AppResult<AgentActionView> {
    let row = reconcile(state, load(&state.pool, person.uid(), id, false).await?).await?;
    if !acceptable(&row)? {
        return Ok(row.view());
    }
    require_conversation(&state.pool, &row).await?;
    // The person must still be able to write where the action writes.
    let row = if crate::authorization::authorize(
        &state.pool,
        person.uid(),
        row.space_id,
        Permission::Write,
    )
    .await
    .is_err()
    {
        fail(state, person, id, Failure::forbidden()).await?
    } else if row.request.0.transfers() {
        transfer(state, person, row, bearer).await?
    } else {
        synchronous(state, person, row).await?
    };
    Ok(row.view())
}

/// A folder, a link, a rename or a deletion is written in the transaction that starts
/// and ends its attempt, under the organization lock the person's own request takes.
async fn synchronous(state: &AppState, person: &HumanActor, row: Row) -> AppResult<Row> {
    let (pool, uid, space) = (&state.pool, person.uid(), row.space_id);
    let mutation = if row.request.0.governs() {
        crate::spaces::governance_mutation(pool, uid, space, Permission::Write).await
    } else {
        crate::spaces::authorized_mutation(pool, uid, space, Permission::Write).await
    };
    let (mut tx, space) = match mutation {
        Ok(tx) => tx,
        Err(AppError::Forbidden | AppError::Denied(_) | AppError::NotFound) => {
            return fail(state, person, row.id, Failure::forbidden()).await;
        }
        Err(error) => return Err(error),
    };
    let Some(row) = begin(&mut tx, person, row.id).await? else {
        return load(&state.pool, person.uid(), row.id, false).await;
    };
    // A move's search projection, delivered once the move committed, and the domain's
    // audit of what changed, logged then, as for the person's own change.
    let mut reprojection = Reprojection::default();
    let mut change = None;
    let written = match &row.request.0 {
        ActionRequest::FolderCreate { parent_id, name } => {
            create_folder(&mut tx, row.space_id, *parent_id, name).await
        }
        ActionRequest::LinkDeliverable {
            deliverable_key,
            document_id,
        } => link(&mut tx, &space, person, &row, deliverable_key, *document_id).await,
        ActionRequest::DocumentRename { document_id, name } => {
            crate::documents::rename::rename_in(&mut tx, space.id, *document_id, name.clone())
                .await
                .map(|renamed| {
                    change = renamed.changed.then_some(Change::DocumentRenamed {
                        document: *document_id,
                    });
                    AgentActionResult {
                        document_id: Some(*document_id),
                        name: Some(renamed.name),
                        ..AgentActionResult::default()
                    }
                })
                .map_err(Failure::written)
        }
        ActionRequest::FolderRename { folder_id, name } => {
            rename_folder(&mut tx, space.id, *folder_id, name).await
        }
        ActionRequest::DocumentMove {
            document_id,
            folder_id,
        } => {
            let moved = async {
                let moved = crate::documents::moves::move_document_in(
                    &mut tx,
                    &space,
                    uid,
                    *document_id,
                    *folder_id,
                )
                .await?;
                reprojection = moved.reprojection;
                change = moved.changed.then_some(Change::DocumentMoved {
                    document: *document_id,
                    folder: *folder_id,
                });
                let name = crate::db::document(&mut *tx, *document_id).await?.name;
                placed(&mut tx, space.id, *folder_id, Some(*document_id), name).await
            };
            moved.await.map_err(Failure::written)
        }
        ActionRequest::FolderMove {
            folder_id,
            parent_id,
        } => {
            let moved = async {
                let moved = crate::documents::moves::move_folder_in(
                    &mut tx, &space, uid, *folder_id, *parent_id,
                )
                .await?;
                reprojection = moved.reprojection;
                change = moved.changed.then_some(Change::FolderMoved {
                    folder: *folder_id,
                    parent: *parent_id,
                });
                let name = crate::db::folder(&mut *tx, *folder_id).await?.name;
                placed(&mut tx, space.id, *folder_id, None, name).await
            };
            moved.await.map_err(Failure::written)
        }
        ActionRequest::DocumentDelete { document_id } => state
            .lifecycle
            .accept_document_in(&mut tx, uid, &space, *document_id, None, false)
            .await
            .map(|receipt| {
                change = Some(Change::DocumentDeleted {
                    document: *document_id,
                    operation: receipt.id,
                });
                AgentActionResult::default()
            })
            .map_err(Failure::written),
        ActionRequest::FolderDelete { folder_id } => state
            .lifecycle
            .accept_folder_in(&mut tx, uid, &space, *folder_id, false)
            .await
            .map(|receipt| {
                change = Some(Change::FolderDeleted {
                    folder: *folder_id,
                    operation: receipt.id,
                });
                AgentActionResult::default()
            })
            .map_err(Failure::written),
        ActionRequest::DocumentCopy { .. } | ActionRequest::DocumentVersion { .. } => {
            Err(Failure::new("invalid", "Not synchronous."))
        }
    };
    match written {
        Ok(result) => {
            finish(&mut *tx, &row, Ok(result)).await?;
            tx.commit().await?;
            if let Some(change) = change {
                change.audit(space.id, uid, Some(row.agent_instance_id));
            }
            reprojection.deliver(state.processing.as_deref()).await;
            load(&state.pool, person.uid(), row.id, false).await
        }
        Err(failure) => {
            drop(tx);
            fail(state, person, row.id, failure).await
        }
    }
}

/// A folder named so already there is the one created.
async fn create_folder(
    tx: &mut PgConnection,
    space: Uuid,
    parent: Option<Uuid>,
    name: &str,
) -> Result<AgentActionResult, Failure> {
    let create = async {
        let folder = match crate::db::folder_named(&mut *tx, space, parent, name).await? {
            Some(id) => id,
            None => {
                crate::spaces::create_folder_in_transaction(tx, space, parent, name.to_owned())
                    .await?
                    .id
            }
        };
        Ok::<_, AppError>(AgentActionResult {
            folder_id: Some(folder),
            path: Some(crate::db::folder_path(&mut *tx, space, Some(folder)).await?),
            document_id: None,
            name: Some(name.to_owned()),
        })
    };
    create.await.map_err(Failure::written)
}

/// A moved document or folder, named by its folder's path.
async fn placed(
    tx: &mut PgConnection,
    space: Uuid,
    folder: Uuid,
    document: Option<Uuid>,
    name: String,
) -> AppResult<AgentActionResult> {
    Ok(AgentActionResult {
        folder_id: Some(folder),
        path: Some(crate::db::folder_path(&mut *tx, space, Some(folder)).await?),
        document_id: document,
        name: Some(name),
    })
}

/// The renamed folder, named by its new path.
async fn rename_folder(
    tx: &mut PgConnection,
    space: Uuid,
    folder: Uuid,
    name: &str,
) -> Result<AgentActionResult, Failure> {
    let rename = async {
        crate::spaces::rename_folder_in(tx, space, folder, name).await?;
        Ok::<_, AppError>(AgentActionResult {
            folder_id: Some(folder),
            path: Some(crate::db::folder_path(&mut *tx, space, Some(folder)).await?),
            document_id: None,
            name: Some(name.to_owned()),
        })
    };
    rename.await.map_err(Failure::written)
}

/// The link is the person's process decision, journaled under the proposal's id and
/// checked against the process as it is now; a refusal of the process says why.
async fn link(
    tx: &mut PgConnection,
    space: &crate::domain::Space,
    person: &HumanActor,
    row: &Row,
    deliverable: &str,
    document: Uuid,
) -> Result<AgentActionResult, Failure> {
    let request = ProcessAction {
        action: ActionKind::LinkDeliverable,
        target: Some(deliverable.to_owned()),
        comment: None,
        document_id: Some(document.to_string()),
    };
    let refusal =
        match crate::process::act_in_transaction(tx, space, person, row.id, &request, None).await {
            // The outcome names the link from the request and the preview.
            Ok(()) => return Ok(AgentActionResult::default()),
            Err(refusal) => refusal,
        };
    let message = match &refusal.error {
        AppError::Conflict(detail) | AppError::Unprocessable(detail) => detail.clone(),
        AppError::Problem {
            code: "process_role_required",
            detail,
            ..
        } => detail.to_string(),
        AppError::NotFound => "This project has no process anymore.".to_owned(),
        other => {
            return Err(Failure::of(other)
                .unwrap_or_else(|| Failure::new("invalid", other.client_message())));
        }
    };
    Err(Failure {
        code: "process_refused".into(),
        message,
        denial: refusal.denial,
    })
}

/// A copy or a version runs outside any transaction, under its attempt's upload key.
async fn transfer(
    state: &AppState,
    person: &HumanActor,
    row: Row,
    bearer: Option<&HeaderValue>,
) -> AppResult<Row> {
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    // The action stays in its conversation's space, whatever moved meanwhile.
    let (folder, documents) = match &row.request.0 {
        ActionRequest::DocumentCopy { folder_id, copy } => {
            (Some(*folder_id), vec![copy.source_document_id])
        }
        ActionRequest::DocumentVersion {
            document_id,
            source,
            ..
        } => (None, vec![Some(*document_id), source.source_document_id]),
        _ => return Err(AppError::Internal(anyhow::anyhow!("not a transfer"))),
    };
    let documents: Vec<Uuid> = documents.into_iter().flatten().collect();
    let in_space: bool = sqlx::query_scalar(
        "select ($1::uuid is null or exists(select 1 from folder where id = $1
                and space_id = $3 and deletion_id is null))
            and not exists(select 1 from unnest($2::uuid[]) as named(id) where not exists(
                select 1 from document d where d.id = named.id and d.space_id = $3
                and d.deletion_id is null))",
    )
    .bind(folder)
    .bind(&documents)
    .bind(row.space_id)
    .fetch_one(&state.pool)
    .await?;
    if !in_space {
        return fail(state, person, row.id, Failure::gone()).await;
    }
    let mut tx = state.pool.begin().await?;
    let started = begin(&mut tx, person, row.id).await?;
    tx.commit().await?;
    let Some(row) = started else {
        return load(&state.pool, person.uid(), row.id, false).await;
    };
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
    let transferred = match &row.request.0 {
        ActionRequest::DocumentCopy { folder_id, copy } => {
            Box::pin(storage.copy_to_folder(
                person,
                key,
                *folder_id,
                copy,
                services,
                Some(&provenance),
            ))
            .await
        }
        ActionRequest::DocumentVersion {
            document_id,
            source,
        } => {
            Box::pin(storage.add_version(
                person,
                key,
                *document_id,
                source,
                services,
                Some(&provenance),
            ))
            .await
        }
        _ => return Err(AppError::Internal(anyhow::anyhow!("not a transfer"))),
    };
    match transferred {
        Ok((_, receipt)) => {
            let result = stored(state, &row, receipt).await?;
            finish(&state.pool, &row, Ok(result)).await?;
        }
        Err(error) => match Failure::of(&error) {
            Some(failure) => finish(&state.pool, &row, Err(failure)).await?,
            // An outage, a busy transfer slot included, reaches the person as such; the
            // card offers the retry.
            None => {
                let failure = Failure::new("interrupted", error.client_message());
                finish(&state.pool, &row, Err(failure)).await?;
                return Err(error);
            }
        },
    }
    load(&state.pool, person.uid(), row.id, false).await
}

/// The person refuses: nothing is written. Refusing a closed proposal changes nothing.
pub(crate) async fn refuse(
    state: &AppState,
    person: &HumanActor,
    id: Uuid,
) -> AppResult<AgentActionView> {
    reconcile(state, load(&state.pool, person.uid(), id, false).await?).await?;
    let mut tx = state.pool.begin().await?;
    let row = load(&mut *tx, person.uid(), id, true).await?;
    match row.status {
        Status::Proposed | Status::Failed => {
            let refused = sqlx::query_as::<_, Row>(
                "update agent_action set status = 'refused', decided_at = clock_timestamp(),
                    error_code = null, error_message = null, denial = null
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
    Ok(
        reconcile(state, load(&state.pool, person.uid(), id, false).await?)
            .await?
            .view(),
    )
}
