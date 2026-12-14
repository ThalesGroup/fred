// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! HTTP admission and SSE framing for the embedded agent library.

pub(crate) mod kf_search;
pub mod store;
mod title;
mod usage;

use axum::{
    Json,
    extract::State,
    http::{HeaderValue, StatusCode, header},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
};
use fred_rust_agent::{ExecuteError, ExecuteRequest, RequestedTarget, RuntimeEvent};
use futures::StreamExt;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

use crate::{
    agent_instances,
    api::AppState,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
};

/// Whether an agent template is the one this runtime embeds.
pub(crate) fn serves(runtime_id: &str, template: &str) -> bool {
    runtime_id == fred_rust_agent::DEFINITION.provider && template == fred_rust_agent::AGENT_ID
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(execute_stream))
        .routes(routes!(messages))
}

/// Embedded Ralph: saved conversations and at most one document search per admitted turn.
/// Direct demonstration remains a fixed response without an LLM call.
#[utoipa::path(
    post, path = "/agents/execute/stream",
    request_body = ExecuteRequest,
    responses(
        (status = 200, description = "SSE data frames containing RuntimeEvent JSON; final closes the stream without a sentinel", body = RuntimeEvent, content_type = "text/event-stream"),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn execute_stream(
    State(state): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiJson(request): ApiJson<ExecuteRequest>,
) -> AppResult<Response> {
    let target = request.validate().map_err(|error| match error {
        ExecuteError::Invalid(detail) => AppError::Unprocessable(detail.into()),
        ExecuteError::UnknownAgent => AppError::NotFound,
    })?;
    let events = if let RequestedTarget::Managed {
        instance_id,
        space_id,
        session_id,
        choice,
        reasoning,
    } = target
    {
        let instance_id = Uuid::parse_str(instance_id)
            .map_err(|_| AppError::Unprocessable("Invalid agent_instance_id.".into()))?;
        let space_id = Uuid::parse_str(space_id)
            .map_err(|_| AppError::Unprocessable("Invalid runtime_context.space_id.".into()))?;
        let session_id = Uuid::parse_str(session_id.ok_or_else(|| {
            AppError::Unprocessable("session_id is required for managed Ralph execution.".into())
        })?)
        .map_err(|_| AppError::Unprocessable("Invalid session_id.".into()))?;
        let composer = request
            .composer
            .as_ref()
            .map(|value| {
                let mut snapshot = value.as_object().cloned().ok_or_else(|| {
                    AppError::Unprocessable("Invalid composer submission.".into())
                })?;
                snapshot.insert("input".into(), request.input.clone().into());
                snapshot.insert("turn_token".into(), serde_json::Value::Null);
                snapshot.insert("title_attempt".into(), serde_json::Value::Null);
                serde_json::from_value::<crate::sessions::draft::Submission>(snapshot.into())
                    .map_err(|_| AppError::Unprocessable("Invalid composer submission.".into()))
            })
            .transpose()?;
        let binding = agent_instances::resolve_person_runtime_binding(
            &state,
            &user,
            space_id,
            instance_id,
            (
                session_id,
                composer.as_ref().is_some_and(|c| c.first_message),
            ),
            choice.as_ref(),
            reasoning,
        )
        .await?;
        if !serves(&binding.agent.runtime_id, &binding.agent.template_key) {
            return Err(AppError::problem(
                StatusCode::CONFLICT,
                "agent_runtime_mismatch",
                "The requested instance is not served by the embedded Ralph runtime.",
            ));
        }
        let span = tracing::info_span!("inference_turn",
            user_id = %binding.subject_id, space_id = %binding.space.id,
            organization_id = ?binding.space.organization_id,
            agent_instance_id = %binding.agent.instance_id,
            configuration_revision = binding.agent.configuration_revision,
            conversation_id = ?binding.conversation_id);
        let search = state
            .agent_catalog
            .knowledge_flow_url
            .as_deref()
            .map(|url| {
                kf_search::Search::new(
                    url,
                    state.directory.clone(),
                    &binding.subject_id,
                    binding.agent.instance_id,
                    binding.space.id,
                    &binding.authorized_space_ids,
                )
            })
            .transpose()
            .map_err(|_| {
                AppError::problem(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "document_search_unavailable",
                    "Document search provisioning is unavailable.",
                )
            })?;
        // The agent runs in the conversation's space, even when it belongs to an ancestor.
        let conversation_space = binding.space.id;
        let title_attempt = binding.title.as_ref().map(|t| t.attempt_id);
        let title = binding.title.map(|attempt| {
            title::generate(
                &state,
                span.clone(),
                title::TitledTurn {
                    subject_id: binding.subject_id.clone(),
                    instance_id,
                    space_id: conversation_space,
                    session_id,
                },
                request.input.clone(),
                attempt,
            )
        });
        let admission = binding.inference.ok_or_else(|| {
            AppError::problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "inference_connection_unavailable",
                "Inference admission is unavailable.",
            )
        })?;
        let offer = admission.selection.key.clone();
        let turn = span
            .in_scope(|| admit_inference(admission, &state.agent_catalog.inference_credentials))
            .map_err(|_| {
                AppError::problem(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "inference_provisioning_unavailable",
                    "Local inference provisioning is unavailable or inconsistent.",
                )
            })?;
        let submission = composer.as_ref().map(|send| send.submission_id);
        if let Some(mut send) = composer {
            send.title_attempt = title_attempt;
            let result = crate::sessions::draft::accept(
                &state,
                &binding.subject_id,
                space_id,
                instance_id,
                session_id,
                &send,
            )
            .await?;
            if result.replay {
                return Ok((
                    [
                        (header::CONTENT_TYPE, "text/event-stream"),
                        (header::CACHE_CONTROL, "no-store"),
                    ],
                    ": accepted\n\n",
                )
                    .into_response());
            }
        }
        let pool = state.pool.clone();
        let provenance = crate::sessions::UsageProvenance {
            session_id,
            space_id: conversation_space,
            user_id: binding.subject_id,
            agent_instance_id: binding.agent.instance_id,
        };
        let events = fred_rust_agent::answer::execute(
            turn,
            request.input,
            binding.platform_prompt,
            Some((
                store::ConversationStore(state.pool.clone(), submission),
                session_id.to_string(),
            )),
            search.map(|search| move |query| async move { search.run(query).await }),
            move |tokens| usage::report(pool, span, provenance, offer, tokens),
        )
        .boxed();
        let db = state.pool.clone();
        title::stream(events, title)
            .then(move |event| {
                let db = db.clone();
                async move {
                    if let Some(id) = submission
                        && matches!(event, RuntimeEvent::Error { .. })
                    {
                        // A disconnected stream is covered by the same expiry fence.
                        if sqlx::query(
                            "update composer_submission set embedded_until=null where id=$1",
                        )
                        .bind(id)
                        .execute(&db)
                        .await
                        .is_err()
                        {
                            tracing::warn!("Failed to release embedded turn");
                        }
                    }
                    event
                }
            })
            .boxed()
    } else {
        fred_rust_agent::demo::execute().boxed()
    };
    let stream = events.map(|event| Event::default().json_data(event));
    let mut response = Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

/// The caller's saved conversation; retirement and loss of space access both hide it.
#[utoipa::path(get, path = "/agents/sessions/{session_id}/messages",
    params(("session_id" = Uuid, Path)),
    responses((status = 200, body = [fred_rust_agent::history::ChatMessage]),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn messages(
    State(state): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(session_id): ApiPath<Uuid>,
) -> AppResult<impl IntoResponse> {
    let space_id: Uuid = sqlx::query_scalar(
        "select space_id from session_metadata
         where session_id=$1 and user_id=$2 and runtime_id=$3 and deletion_id is null",
    )
    .bind(session_id)
    .bind(&user.uid)
    .bind(fred_rust_agent::DEFINITION.provider)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    crate::authorization::authorize(
        &state.pool,
        &user.uid,
        space_id,
        crate::domain::Permission::Read,
    )
    .await
    .map_err(|error| match error {
        AppError::Forbidden
        | AppError::Denied(_)
        | AppError::Problem {
            code: crate::lifecycle::store::PENDING_DELETION,
            ..
        } => AppError::NotFound,
        other => other,
    })?;
    let name = session_id.to_string();
    let conversation =
        rig_memory::load_async(&store::ConversationStore(state.pool.clone(), None), &name)
            .await
            .map_err(|error| AppError::Internal(error.into()))?;
    let saved = fred_rust_agent::history::messages(&conversation, &name);
    // Rig commits complete answers only. Interleave durable user openings
    // for failed or interrupted turns by ordinal, never by text or time.
    let openings = sqlx::query_as::<_, (Uuid, i32, bool, String, chrono::DateTime<chrono::Utc>)>(
        "select id,opening_rank,embedded_saved,body,accepted_at from composer_submission
         where session_id=$1 and turn_token is null order by opening_rank,accepted_at,id",
    )
    .bind(session_id)
    .fetch_all(&state.pool)
    .await?;
    let mut openings = openings.into_iter().peekable();
    let mut messages = Vec::new();
    let mut index = 0;
    let mut exchange = None;
    for message in saved.into_iter().map(Some).chain([None]) {
        if message.as_ref().is_none_or(|m| m.role == "user") {
            exchange = None;
            while openings
                .peek()
                .is_some_and(|o| message.is_none() || o.1 == index)
            {
                let Some((id, _, complete, text, at)) = openings.next() else {
                    break;
                };
                if complete && message.is_some() {
                    exchange = Some(id.to_string());
                    break;
                }
                messages.push(fred_rust_agent::history::ChatMessage {
                    session_id: name.clone(),
                    exchange_id: id.to_string(),
                    rank: messages.len(),
                    timestamp: at.to_rfc3339(),
                    role: "user",
                    channel: "final",
                    parts: vec![fred_rust_agent::history::MessagePart::Text { text }],
                    metadata: Default::default(),
                });
            }
            index += 1;
        }
        if let Some(mut message) = message {
            if let Some(id) = &exchange {
                message.exchange_id.clone_from(id);
            }
            message.rank = messages.len();
            messages.push(message);
        }
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(messages)))
}
pub(crate) fn admit_inference(
    admission: fred_rust_sdk::inference::InferenceAdmission,
    credentials: &[fred_rust_sdk::inference::InferenceCredentialBinding],
) -> Result<fred_rust_agent::turn::InferenceTurn, fred_rust_agent::turn::InferenceError> {
    let secret = crate::model_catalog::sources::admitted_credential(&admission)
        .map_err(|_| fred_rust_agent::turn::InferenceError::Credential)?;
    match secret {
        Some(secret) => fred_rust_agent::turn::InferenceTurn::admit_with_key(admission, secret),
        None => fred_rust_agent::turn::InferenceTurn::admit(admission, credentials),
    }
}
