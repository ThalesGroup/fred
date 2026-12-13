// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The person's decision on a proposal, and its execution with their current rights.
//!
//! A synchronous action (a folder) runs in the transaction that marks it done, under the
//! organization lock then the proposal's row lock. A copy transfers bytes, so it never
//! holds a transaction across the transfer: the proposal is marked `executing` with a new
//! attempt, the copy runs under that attempt's upload key, and its outcome is recorded
//! by attempt. A copy interrupted meanwhile is reconciled from its upload journal.

use axum::http::{HeaderValue, StatusCode};
use fred_business_process::process::{ActionKind, ProcessAction};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::{
    ActionRequest, AgentActionResult, AgentActionStatus, AgentActionView, CopySource, Row,
};
use crate::{
    api::AppState,
    authorization::HumanActor,
    documents::{
        copies::{CopyServices, Provenance},
        models::{DocumentCopy, UploadStatus},
    },
    domain::Permission,
    error::{AppError, AppResult},
};

fn conflict(code: &'static str, detail: &'static str) -> AppError {
    AppError::problem(StatusCode::CONFLICT, code, detail)
}

/// The proposal `id` of `actor`; another person's is not found.
pub(super) async fn load<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    actor: &str,
    id: Uuid,
) -> AppResult<Row> {
    sqlx::query_as::<_, Row>(concat!(row!(), " where id = $1 and actor = $2"))
        .bind(id)
        .bind(actor)
        .fetch_optional(ex)
        .await?
        .ok_or(AppError::NotFound)
}

async fn lock(tx: &mut Transaction<'_, Postgres>, actor: &str, id: Uuid) -> AppResult<Row> {
    sqlx::query_as::<_, Row>(concat!(row!(), " where id = $1 and actor = $2 for update"))
        .bind(id)
        .bind(actor)
        .fetch_optional(&mut **tx)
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

/// Ends an execution: done with what it wrote, or failed with why.
async fn finish<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    row: &Row,
    outcome: Result<&AgentActionResult, (&str, &str)>,
) -> AppResult<()> {
    let (result, failure) = match outcome {
        Ok(result) => (Some(Json(result)), None),
        Err(failure) => (None, Some(failure)),
    };
    sqlx::query(
        "update agent_action set status = case when $3::jsonb is null then 'failed' else 'done' end,
            result = $3, error_code = $4, error_message = left($5, 500)
         where id = $1 and attempt = $2 and status = 'executing'",
    )
    .bind(row.id)
    .bind(row.attempt)
    .bind(result)
    .bind(failure.map(|f| f.0))
    .bind(failure.map(|f| f.1))
    .execute(ex)
    .await?;
    Ok(())
}

/// A copy left `executing` by an interrupted request ends as its upload journal says:
/// stored or failed, still in progress, or interrupted when nothing was reserved within
/// the upload lease.
pub(super) async fn reconcile(state: &AppState, row: Row) -> AppResult<Row> {
    if row.status != AgentActionStatus::Executing {
        return Ok(row);
    }
    let ActionRequest::DocumentCopy { folder_id, .. } = row.request()? else {
        return Ok(row);
    };
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    let receipt = storage
        .copy_receipt(&row.actor, upload_key(row.id, row.attempt))
        .await?
        .map(|(_, upload)| upload.receipt);
    match receipt {
        Some(receipt) if receipt.status == UploadStatus::Stored => {
            let result = AgentActionResult {
                folder_id: Some(folder_id),
                path: Some(folder_path(&state.pool, row.space_id, Some(folder_id)).await?),
                document_id: receipt.document_id,
                name: Some(receipt.name),
            };
            finish(&state.pool, &row, Ok(&result)).await?;
        }
        Some(receipt) if receipt.status == UploadStatus::Failed => {
            let code = receipt.error_code.unwrap_or_else(|| "interrupted".into());
            finish(&state.pool, &row, Err((&code, "The copy failed."))).await?;
        }
        Some(_) => return Ok(row),
        None => {
            sqlx::query(
                "update agent_action set status = 'failed', error_code = 'interrupted',
                    error_message = 'The copy was interrupted.'
                 where id = $1 and attempt = $2 and status = 'executing'
                    and decided_at < clock_timestamp() - make_interval(secs => $3)",
            )
            .bind(row.id)
            .bind(row.attempt)
            .bind(storage.config.limits.lease_seconds() as f64)
            .execute(&state.pool)
            .await?;
        }
    }
    load(&state.pool, &row.actor, row.id).await
}

/// A folder's path from the top level; empty for the top level.
async fn folder_path<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space: Uuid,
    folder: Option<Uuid>,
) -> AppResult<String> {
    Ok(crate::db::folder_ancestors(ex, space, folder)
        .await?
        .iter()
        .map(|f| f.name.as_str())
        .collect::<Vec<_>>()
        .join("/"))
}

/// Whether the proposal can still be accepted, read from the row (locked or not).
fn acceptable(row: &Row) -> AppResult<()> {
    match row.status() {
        AgentActionStatus::Proposed => Ok(()),
        AgentActionStatus::Failed if !row.expired => Ok(()),
        AgentActionStatus::Expired | AgentActionStatus::Failed => Err(conflict(
            "agent_action_expired",
            "This request has expired: nothing changed",
        )),
        AgentActionStatus::Refused | AgentActionStatus::Abandoned => Err(conflict(
            "agent_action_closed",
            "This request was closed without being carried out",
        )),
        AgentActionStatus::Executing => Err(conflict(
            "agent_action_in_progress",
            "This request is being carried out",
        )),
        AgentActionStatus::Done => Err(conflict(
            "agent_action_done",
            "This request was already carried out",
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

/// Why an operation refused to write, as the card shows it; none for an outage, which
/// reaches the person as the HTTP error it is.
fn failure(error: &AppError) -> Option<(&'static str, String)> {
    let code = match error {
        AppError::Forbidden | AppError::Denied(_) => "forbidden",
        AppError::NotFound => "not_found",
        AppError::Conflict(_) => "name_conflict",
        AppError::BadRequest(_) | AppError::Unprocessable(_) => "invalid",
        AppError::Problem { status, code, .. }
            if status.is_client_error() && *status != StatusCode::TOO_MANY_REQUESTS =>
        {
            code
        }
        _ => return None,
    };
    let message = match error {
        AppError::Forbidden => "You can no longer edit this space.".to_owned(),
        AppError::NotFound => "The folder or the document is no longer there.".to_owned(),
        other => other.client_message(),
    };
    Some((code, message))
}

/// The person accepts: Control Plane executes the stored request with their rights.
pub(crate) async fn accept(
    state: &AppState,
    person: HumanActor<'_>,
    id: Uuid,
    bearer: Option<&HeaderValue>,
) -> AppResult<AgentActionView> {
    let row = reconcile(state, load(&state.pool, person.uid(), id).await?).await?;
    if row.status == AgentActionStatus::Done {
        return row.view();
    }
    acceptable(&row)?;
    require_conversation(&state.pool, &row).await?;
    let row = match row.request()? {
        ActionRequest::DocumentCopy {
            folder_id,
            source,
            name,
            profile,
        } => {
            let request = DocumentCopy {
                source_document_id: match &source {
                    CopySource::Document(id) => Some(*id),
                    CopySource::Draft(_) => None,
                },
                draft: match source {
                    CopySource::Draft(draft) => Some(draft),
                    CopySource::Document(_) => None,
                },
                session_id: Some(row.session_id),
                name,
                profile,
            };
            copy(state, person, row, folder_id, request, bearer).await?
        }
        request => synchronous(state, person, row, request).await?,
    };
    let (event, outcome) = match row.status {
        AgentActionStatus::Failed => ("agent_action.failed", "failed"),
        AgentActionStatus::Executing => ("agent_action.accepted", "in_progress"),
        _ => ("agent_action.accepted", "succeeded"),
    };
    tracing::info!(target: "fred.security.audit", audit_event = event,
        action_id = %row.id, kind = %row.kind, space_id = %row.space_id, actor_uid = %row.actor,
        agent_instance_id = %row.agent_instance_id, attempt = row.attempt,
        failure = ?row.error_code, outcome, "Agent action accepted");
    row.view()
}

/// An execution that wrote nothing ends failed, with a new attempt.
async fn refused_execution(state: &AppState, row: Row, error: AppError) -> AppResult<Row> {
    let Some((code, message)) = failure(&error) else {
        return Err(error);
    };
    sqlx::query(
        "update agent_action set status = 'failed', attempt = attempt + 1,
            decided_at = clock_timestamp(), result = null, error_code = $2, error_message = $3
         where id = $1 and status in ('proposed', 'failed')",
    )
    .bind(row.id)
    .bind(code)
    .bind(message)
    .execute(&state.pool)
    .await?;
    load(&state.pool, &row.actor, row.id).await
}

/// A folder or a link is written in the transaction that marks the proposal done, under
/// the organization lock then the proposal's row lock.
async fn synchronous(
    state: &AppState,
    person: HumanActor<'_>,
    row: Row,
    request: ActionRequest,
) -> AppResult<Row> {
    let (mut tx, space) = match crate::spaces::authorized_mutation(
        &state.pool,
        person.uid(),
        row.space_id,
        Permission::Write,
    )
    .await
    {
        Ok(tx) => tx,
        Err(error) => return refused_execution(state, row, error).await,
    };
    let row = lock(&mut tx, person.uid(), row.id).await?;
    acceptable(&row)?;
    require_conversation(&mut *tx, &row).await?;
    let written = match request {
        ActionRequest::FolderCreate { parent_id, name } => {
            create_folder(&mut tx, row.space_id, parent_id, name).await
        }
        ActionRequest::LinkDeliverable {
            deliverable_key,
            document_id,
            ..
        } => link(&mut tx, &space, &person, &row, deliverable_key, document_id).await,
        ActionRequest::DocumentCopy { .. } => Err(AppError::Internal(anyhow::anyhow!(
            "a copy is not synchronous"
        ))),
    };
    match written {
        Ok(result) => {
            sqlx::query(
                "update agent_action set status = 'done', attempt = attempt + 1,
                    decided_at = clock_timestamp(), result = $2, error_code = null,
                    error_message = null
                 where id = $1",
            )
            .bind(row.id)
            .bind(Json(result))
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            load(&state.pool, person.uid(), row.id).await
        }
        Err(error) => {
            drop(tx);
            refused_execution(state, row, error).await
        }
    }
}

/// A folder named so already there is the one created.
async fn create_folder(
    tx: &mut Transaction<'static, Postgres>,
    space: Uuid,
    parent: Option<Uuid>,
    name: String,
) -> AppResult<AgentActionResult> {
    let existing: Option<Uuid> = sqlx::query_scalar(
        "select id from folder where space_id = $1 and parent_id is not distinct from $2
            and name = $3 and deletion_id is null",
    )
    .bind(space)
    .bind(parent)
    .bind(&name)
    .fetch_optional(&mut **tx)
    .await?;
    let folder = match existing {
        Some(id) => id,
        None => {
            crate::spaces::create_folder_in_transaction(tx, space, parent, name.clone())
                .await?
                .id
        }
    };
    Ok(AgentActionResult {
        folder_id: Some(folder),
        path: Some(folder_path(&mut **tx, space, Some(folder)).await?),
        document_id: None,
        name: Some(name),
    })
}

/// The link is the person's process decision, journaled under the proposal's id and
/// checked against the process as it is now; a refusal of the process says why.
async fn link(
    tx: &mut Transaction<'static, Postgres>,
    space: &crate::domain::Space,
    person: &HumanActor<'_>,
    row: &Row,
    deliverable: String,
    document: Uuid,
) -> AppResult<AgentActionResult> {
    let request = ProcessAction {
        action: ActionKind::LinkDeliverable,
        target: Some(deliverable),
        comment: None,
        document_id: Some(document.to_string()),
    };
    crate::process::act_in_transaction(tx, space, person, row.id, &request, None)
        .await
        .map_err(|error| match error {
            AppError::Conflict(detail) | AppError::Unprocessable(detail) => {
                AppError::problem(StatusCode::UNPROCESSABLE_ENTITY, "process_refused", detail)
            }
            AppError::Problem {
                code: "process_role_required",
                detail,
                ..
            } => AppError::problem(StatusCode::UNPROCESSABLE_ENTITY, "process_refused", detail),
            AppError::NotFound => AppError::problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "process_refused",
                "This project has no process anymore.",
            ),
            other => other,
        })?;
    Ok(AgentActionResult {
        document_id: Some(document),
        name: Some(row.preview.0.name.clone()),
        ..AgentActionResult::default()
    })
}

/// A copy runs outside any transaction, under its attempt's upload key.
async fn copy(
    state: &AppState,
    person: HumanActor<'_>,
    row: Row,
    folder: Uuid,
    request: DocumentCopy,
    bearer: Option<&HeaderValue>,
) -> AppResult<Row> {
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    // The action stays in its conversation's space, whatever moved meanwhile.
    let in_space: bool = sqlx::query_scalar(
        "select exists(select 1 from folder where id = $1 and space_id = $3 and deletion_id is null)
            and ($2::uuid is null or exists(select 1 from document where id = $2
                and space_id = $3 and deletion_id is null))",
    )
    .bind(folder)
    .bind(request.source_document_id)
    .bind(row.space_id)
    .fetch_one(&state.pool)
    .await?;
    if !in_space {
        return refused_execution(state, row, AppError::NotFound).await;
    }
    let mut tx = state.pool.begin().await?;
    let row = lock(&mut tx, person.uid(), row.id).await?;
    acceptable(&row)?;
    require_conversation(&mut *tx, &row).await?;
    sqlx::query(
        "update agent_action set status = 'executing', attempt = attempt + 1,
            decided_at = clock_timestamp(), error_code = null, error_message = null
         where id = $1",
    )
    .bind(row.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let row = load(&state.pool, person.uid(), row.id).await?;
    let provenance = Provenance {
        session: row.session_id,
        agent_instance_id: row.agent_instance_id,
        agent_name: row.agent_name.clone(),
    };
    let copied = Box::pin(storage.copy_to_folder(
        person,
        upload_key(row.id, row.attempt),
        folder,
        &request,
        CopyServices {
            processing: state.processing.as_deref(),
            platform: &state.agent_catalog,
            bearer,
        },
        Some(&provenance),
    ))
    .await;
    match copied {
        Ok((_, receipt)) => {
            let result = AgentActionResult {
                folder_id: Some(folder),
                path: Some(folder_path(&state.pool, row.space_id, Some(folder)).await?),
                document_id: receipt.document_id,
                name: Some(receipt.name),
            };
            finish(&state.pool, &row, Ok(&result)).await?;
        }
        Err(error) => {
            let (code, message) =
                failure(&error).unwrap_or(("interrupted", error.client_message()));
            finish(&state.pool, &row, Err((code, &message))).await?;
            // An outage, a busy transfer slot included, reaches the person as such; the
            // card offers the retry.
            if failure(&error).is_none() {
                return Err(error);
            }
        }
    }
    load(&state.pool, person.uid(), row.id).await
}

/// The person refuses: nothing is written. Refusing a closed proposal changes nothing.
pub(crate) async fn refuse(
    state: &AppState,
    person: HumanActor<'_>,
    id: Uuid,
) -> AppResult<AgentActionView> {
    reconcile(state, load(&state.pool, person.uid(), id).await?).await?;
    let mut tx = state.pool.begin().await?;
    let row = lock(&mut tx, person.uid(), id).await?;
    match row.status {
        AgentActionStatus::Proposed | AgentActionStatus::Failed => {
            sqlx::query(
                "update agent_action set status = 'refused', decided_at = clock_timestamp(),
                    error_code = null, error_message = null
                 where id = $1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            tracing::info!(target: "fred.security.audit", audit_event = "agent_action.refused",
                action_id = %row.id, kind = %row.kind, space_id = %row.space_id,
                actor_uid = %row.actor, agent_instance_id = %row.agent_instance_id,
                outcome = "succeeded", "Agent action refused");
        }
        AgentActionStatus::Refused | AgentActionStatus::Abandoned | AgentActionStatus::Expired => {}
        AgentActionStatus::Executing => {
            return Err(conflict(
                "agent_action_in_progress",
                "This request is being carried out",
            ));
        }
        AgentActionStatus::Done => {
            return Err(conflict(
                "agent_action_done",
                "This request was already carried out",
            ));
        }
    }
    load(&state.pool, person.uid(), id).await?.view()
}

/// The person reads their proposal, its interrupted copy reconciled.
pub(crate) async fn view(
    state: &AppState,
    person: HumanActor<'_>,
    id: Uuid,
) -> AppResult<AgentActionView> {
    reconcile(state, load(&state.pool, person.uid(), id).await?)
        .await?
        .view()
}
