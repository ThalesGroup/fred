// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Owner intent annotates a diagnostic segment; it never controls execution.
use super::*;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new().routes(utoipa_axum::routes!(record_chat_stream_stop))
}

/// Only Control Plane combines runtime facts with the owner's durable intent.
pub(super) fn annotate(facts: &mut Value, requested: bool) {
    if requested {
        facts["stop_requested"] = json!(true);
    }
    facts["chat_stream_end"] = if facts["outcome"] == "unknown"
        && facts["failure_category"] == "stream_interrupted"
        && facts["discarded"] != true
    {
        json!(if requested {
            TraceChatStreamEnd::StopRequested
        } else {
            TraceChatStreamEnd::Disconnected
        })
    } else {
        Value::Null
    };
}

#[utoipa::path(put,path="/spaces/{space_id}/sessions/{session_id}/trace-stop/{segment_id}",params(("space_id"=Uuid,Path),("session_id"=Uuid,Path),("segment_id"=Uuid,Path)),responses((status=204)))]
async fn record_chat_stream_stop(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, session, segment)): ApiPath<(Uuid, Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let mut tx = crate::sessions::lock_owner(&s.pool, &user.uid, space, session).await?;
    // Keep the publisher/retirement order: session, capture, then segment. The
    // segment UUID cannot annotate another session or a different runtime's row.
    let capture: Uuid = sqlx::query_scalar(
        "select t.id from conversation_trace t
         join conversation_trace_segment g on g.capture_id=t.id
         join session_metadata m on m.session_id=t.session_id
         where g.id=$1 and t.session_id=$2 and t.runtime_id=m.runtime_id
         and not t.retired and t.expires_at>clock_timestamp() for update of t",
    )
    .bind(segment)
    .bind(session)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let mut facts: Value = sqlx::query_scalar(
        "select facts from conversation_trace_segment where id=$1 and capture_id=$2 for update",
    )
    .bind(segment)
    .bind(capture)
    .fetch_one(&mut *tx)
    .await?;
    if facts["discarded"] == true {
        return Err(AppError::NotFound);
    }
    if facts["stop_requested"] == true
        || matches!(facts["outcome"].as_str(), Some("completed" | "failed"))
    {
        return Ok(StatusCode::NO_CONTENT);
    }
    annotate(&mut facts, true);
    sqlx::query("update conversation_trace_segment set facts=$2 where id=$1")
        .bind(segment)
        .bind(facts)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
