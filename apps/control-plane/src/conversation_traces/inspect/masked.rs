// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(get_conversation_trace_masked_access))
        .routes(utoipa_axum::routes!(get_conversation_trace_masked_evidence))
}

/// The runtime may project an indexed artifact, but this never grants original bytes.
async fn access(
    s: &AppState,
    actor: &str,
    c: &Conversation,
    exchange: &str,
    kind: TraceMaskedKind,
    reference: Option<&str>,
) -> AppResult<TraceMaskedAccess> {
    observer(s, actor, c.organization_id).await?;
    if !valid_id(exchange, 255) {
        return Err(AppError::NotFound);
    }
    let mut access = TraceMaskedAccess {
        owner_id: c.user_id.clone(),
        remote_tool: false,
        outgoing: false,
        highest_rank: None,
    };
    if kind == TraceMaskedKind::History {
        if reference.is_some() {
            return Err(AppError::NotFound);
        }
        match ingest::capture(&s.pool, c.session_id, exchange).await {
            Ok(_) => (),
            Err(AppError::NotFound) => {
                access.highest_rank = Some(
                    grant(consent(&s.pool, c.session_id).await?.as_ref())?
                        .ok_or(AppError::NotFound)?
                        .cutoff
                        .last_rank,
                );
            }
            Err(e) => return Err(e),
        }
        return Ok(access);
    }
    let reference = reference.ok_or(AppError::NotFound)?;
    let index_kind = if kind == TraceMaskedKind::SseHeaders {
        "sse"
    } else {
        kind.as_str()
    };
    let artifact =
        artifacts::indexed_artifact(s, c.session_id, index_kind, exchange, reference).await?;
    match kind {
        TraceMaskedKind::Http => access.remote_tool = !artifact.metadata["tool_ref"].is_null(),
        TraceMaskedKind::Sse
            if artifact.metadata["page_starts_ms"]
                .as_array()
                .is_none_or(Vec::is_empty) =>
        {
            return Err(AppError::NotFound);
        }
        TraceMaskedKind::SseHeaders
            if artifact.metadata["headers_available"].as_bool() != Some(true) =>
        {
            return Err(AppError::NotFound);
        }
        _ => (),
    }
    access.outgoing = artifact.outgoing;
    Ok(access)
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct AccessQuery {
    runtime_id: String,
    exchange_id: String,
    kind: TraceMaskedKind,
    r#ref: Option<String>,
}

#[utoipa::path(get,path="/admin/conversation-traces/{session_id}/masked-access",params(("session_id"=Uuid,Path),AccessQuery),responses((status=200,body=TraceMaskedAccess)))]
async fn get_conversation_trace_masked_access(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(session): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<AccessQuery>,
) -> AppResult<Json<TraceMaskedAccess>> {
    let c = conversation(&s.pool, session).await?;
    if c.runtime_id != q.runtime_id {
        return Err(AppError::Forbidden);
    }
    let result = access(
        &s,
        &user.uid,
        &c,
        &q.exchange_id,
        q.kind,
        q.r#ref.as_deref(),
    )
    .await?;
    Ok(Json(result))
}

#[derive(Default, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(super) struct EvidenceQuery {
    pub r#ref: Option<String>,
    pub index: Option<i64>,
    pub after_rank: Option<i64>,
    pub batch: Option<bool>,
}

pub(super) async fn evidence(
    s: &AppState,
    actor: &str,
    c: &Conversation,
    headers: &HeaderMap,
    exchange: &str,
    kind: TraceMaskedKind,
    q: EvidenceQuery,
) -> AppResult<TraceMaskedEvidence> {
    let index = q.index.unwrap_or(0);
    let after = q.after_rank.unwrap_or(-1);
    if !(0..=i64::from(i32::MAX)).contains(&index) || !(-1..=i64::from(i32::MAX)).contains(&after) {
        return Err(AppError::Unprocessable("Invalid trace pagination".into()));
    }
    let permission = access(s, actor, c, exchange, kind, q.r#ref.as_deref()).await?;
    let mut params = vec![
        ("index", index.to_string()),
        ("after_rank", after.to_string()),
    ];
    if let Some(reference) = &q.r#ref {
        params.push(("ref", reference.clone()));
    }
    if q.batch == Some(true) {
        params.push(("batch", "true".into()));
    }
    let result = runtime_read(
        s,
        c,
        headers,
        &format!("trace-masked/{exchange}/{}", kind.as_str()),
        &params,
    )
    .await?;
    let result = serde_json::from_value(result)
        .map_err(|_| AppError::Unavailable("Invalid masked trace response".into()))?;
    let fresh = conversation(&s.pool, c.session_id).await?;
    if fresh.runtime_id != c.runtime_id
        || fresh.organization_id != c.organization_id
        || permission != access(s, actor, &fresh, exchange, kind, q.r#ref.as_deref()).await?
    {
        return Err(AppError::Forbidden);
    }
    Ok(result)
}

#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces/{session_id}/masked/{exchange_id}/{kind}",params(("organization_id"=Uuid,Path),("session_id"=Uuid,Path),("exchange_id"=String,Path),("kind"=TraceMaskedKind,Path),EvidenceQuery),responses((status=200,body=TraceMaskedEvidence)))]
async fn get_conversation_trace_masked_evidence(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((org, session, exchange, kind)): ApiPath<(Uuid, Uuid, String, TraceMaskedKind)>,
    headers: HeaderMap,
    ApiQuery(q): ApiQuery<EvidenceQuery>,
) -> AppResult<Json<TraceMaskedEvidence>> {
    let c = authorized(&s, &user.uid, org, session).await?;
    let result = evidence(&s, &user.uid, &c, &headers, &exchange, kind, q).await?;
    Ok(Json(result))
}
