// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
mod artifacts;
mod catalog;
mod export;
mod masked;
#[cfg(test)]
mod tests;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .merge(catalog::routes())
        .routes(utoipa_axum::routes!(get_conversation_trace))
        .routes(utoipa_axum::routes!(get_conversation_trace_history_access))
        .routes(utoipa_axum::routes!(get_conversation_trace_history))
        .merge(artifacts::routes())
        .merge(export::routes())
        .merge(masked::routes())
}
async fn authorized(
    s: &AppState,
    actor: &str,
    org: Uuid,
    session: Uuid,
) -> AppResult<Conversation> {
    observer(s, actor, org).await?;
    let c = conversation(&s.pool, session).await?;
    if c.organization_id != org {
        return Err(AppError::NotFound);
    }
    Ok(c)
}
pub(super) async fn facts(pool: &PgPool, id: Uuid) -> AppResult<Vec<Value>> {
    Ok(sqlx::query_scalar("select facts from conversation_trace_segment where capture_id=$1 order by started_at,id limit 64").bind(id).fetch_all(pool).await?)
}
#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct Page {
    limit: Option<i64>,
    cursor: Option<String>,
}
#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces/{session_id}",params(("organization_id"=Uuid,Path),("session_id"=Uuid,Path),Page),responses((status=200,body=ConversationTraceDetail)))]
async fn get_conversation_trace(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((org, session)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(page): ApiQuery<Page>,
    headers: HeaderMap,
) -> AppResult<Json<ConversationTraceDetail>> {
    let c = authorized(&s, &user.uid, org, session).await?;
    detail(&s, &c, page, &headers, true).await.map(Json)
}
async fn detail(
    s: &AppState,
    c: &Conversation,
    page: Page,
    headers: &HeaderMap,
    resolve_masked_cutoffs: bool,
) -> AppResult<ConversationTraceDetail> {
    let limit = page.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(AppError::Unprocessable("Invalid trace page".into()));
    }
    let after = match page.cursor {
        Some(v) => Some(
            serde_json::from_str::<(i32, String)>(&v)
                .map_err(|_| AppError::Unprocessable("Invalid trace cursor".into()))?,
        ),
        None => None,
    };
    let captures:Vec<ingest::Capture>=sqlx::query_as("select id,session_id,organization_id,exchange_id,history_rank,started_at from conversation_trace where session_id=$1 and not retired and expires_at>clock_timestamp() and ($2::integer is null or (history_rank,exchange_id)>($2,$3)) order by history_rank,exchange_id limit $4")
        .bind(c.session_id).bind(after.as_ref().map(|v|v.0)).bind(after.as_ref().map(|v|&v.1)).bind(limit+1).fetch_all(&s.pool).await?;
    let consent = consent(&s.pool, c.session_id).await?;
    let summary = catalog::summary(s, c).await?;
    let projected = catalog::turns(
        s,
        c,
        &captures
            .iter()
            .map(|v| v.exchange_id.clone())
            .collect::<Vec<_>>(),
    )
    .await?;
    let mut turns = Vec::new();
    let mut ranks: std::collections::BTreeMap<String, i64> = captures
        .iter()
        .map(|v| (v.exchange_id.clone(), i64::from(v.history_rank)))
        .collect();
    for capture in captures {
        let segments = facts(&s.pool, capture.id).await?;
        let latest = segments
            .iter()
            .find(|v| matches!(v["outcome"].as_str(), Some("completed" | "failed")))
            .or_else(|| segments.last())
            .cloned()
            .unwrap_or(json!({}));
        let result = projected
            .iter()
            .find(|v| v["exchange_id"] == capture.exchange_id)
            .ok_or(AppError::NotFound)?;
        let duration = segments
            .iter()
            .filter_map(|v| v["duration_ms"].as_i64())
            .sum::<i64>();
        let has_evidence = segments.iter().any(|v| !v["storage"].is_null());
        let partial = segments
            .iter()
            .any(|v| v["http_incomplete"].as_bool() == Some(true) || !v["degradation"].is_null());
        let pending = segments
            .iter()
            .any(|v| v["evidence_pending"].as_bool() == Some(true));
        let call_ids: std::collections::BTreeSet<String> = segments
            .iter()
            .filter_map(|v| v["call_ids"].as_array())
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect();
        let access = if covers(
            consent.as_ref(),
            &capture.exchange_id,
            capture.history_rank.into(),
        ) {
            TraceContentAccess::Shared
        } else {
            TraceContentAccess::Masked
        };
        turns.push(ConversationTraceTurn {
            exchange_id: capture.exchange_id.clone(),
            turn_number: latest["turn_number"].as_i64(),
            started_at: capture.started_at,
            duration_ms: Some(duration),
            outcome: decode(result["outcome"].clone())?,
            chat_stream_end: decode(result["chat_stream_end"].clone())?,
            content_policy_http_status: result["http_status"].as_i64(),
            checkpoint_status: decode(
                latest
                    .get("checkpoint_status")
                    .cloned()
                    .unwrap_or(json!("unknown")),
            )?,
            failure_category: decode(result["failure_category"].clone())?,
            availability: if has_evidence {
                if partial {
                    TraceAvailability::Partial
                } else {
                    TraceAvailability::Captured
                }
            } else {
                TraceAvailability::MetadataOnly
            },
            capture_status: Some(
                if pending {
                    "saving"
                } else if partial {
                    "partial"
                } else {
                    "complete"
                }
                .into(),
            ),
            degradation_reason: decode(latest.get("degradation").cloned().unwrap_or(Value::Null))?,
            call_ids: call_ids.into_iter().collect(),
            trace_id: latest["trace_id"].as_str().map(str::to_owned),
            span_id: latest["span_id"].as_str().map(str::to_owned),
            access,
            retained_cutoff: None,
            support_error_ref: latest["support_error_ref"].as_str().map(str::to_owned),
            reported_failures: vec![],
        });
    }
    if resolve_masked_cutoffs || grant(consent.as_ref())?.is_some() {
        let mut params = vec![("limit", (limit + 1).to_string())];
        if let Some((rank, exchange)) = &after {
            params.push(("after_rank", rank.to_string()));
            params.push(("after_exchange", exchange.clone()));
        }
        let mut retained = match runtime_read(s, c, headers, "trace-history-turns", &params).await {
            Ok(value) => decode::<Vec<TraceHistoryBoundary>>(value)?,
            Err(AppError::Unavailable(_)) => vec![],
            Err(error) => return Err(error),
        };
        // A sampled capture may lie beyond the history page; one bounded batch resolves its exact boundary.
        let mut missing: Vec<_> = turns
            .iter()
            .filter(|turn| !retained.iter().any(|b| b.exchange_id == turn.exchange_id))
            .map(|turn| ("exchange_ids", turn.exchange_id.clone()))
            .collect();
        if resolve_masked_cutoffs && !missing.is_empty() {
            missing.push(("limit", (limit + 1).to_string()));
            match runtime_read(s, c, headers, "trace-history-turns", &missing).await {
                Ok(value) => retained.extend(decode::<Vec<TraceHistoryBoundary>>(value)?),
                Err(AppError::Unavailable(_)) => (),
                Err(error) => return Err(error),
            }
        }
        // This independent read must not release an old title or consent snapshot.
        conversation(&s.pool, c.session_id).await?;
        if wire(grant(consent.as_ref())?)?
            != wire(grant(
                super::consent(&s.pool, c.session_id).await?.as_ref(),
            )?)?
        {
            return Err(AppError::Forbidden);
        }
        for boundary in retained {
            let shared = covers(consent.as_ref(), &boundary.exchange_id, boundary.first_rank);
            if let Some(turn) = turns
                .iter_mut()
                .find(|v| v.exchange_id == boundary.exchange_id)
            {
                turn.retained_cutoff = Some(boundary);
            } else if shared {
                ranks.insert(boundary.exchange_id.clone(), boundary.first_rank);
                turns.push(history_turn(boundary, None));
            }
        }
    }
    if let Some(incidents) = consent.as_ref().and_then(|v| v.incidents.as_array()) {
        for raw in incidents {
            let incident: TraceHistoryIncident = decode(raw.clone())?;
            let policy_status = if incident.content_policy_blocked
                && incident.failure_category == Some(TraceFailureCategory::Http400)
            {
                Some(400)
            } else {
                None
            };
            let failure_category = if incident.content_policy_blocked {
                Some(TraceFailureCategory::ContentPolicyBlocked)
            } else {
                incident.failure_category
            };
            if let Some(turn) = turns
                .iter_mut()
                .find(|v| v.exchange_id == incident.cutoff.exchange_id)
            {
                turn.retained_cutoff.get_or_insert(incident.cutoff.clone());
                turn.reported_failures.push(TraceReportedFailure {
                    support_error_ref: incident.support_error_ref,
                    failure_category,
                    content_policy_http_status: policy_status,
                });
            } else if after.as_ref().is_none_or(|(rank, exchange)| {
                (
                    incident.cutoff.first_rank,
                    incident.cutoff.exchange_id.as_str(),
                ) > (i64::from(*rank), exchange.as_str())
            }) {
                ranks.insert(
                    incident.cutoff.exchange_id.clone(),
                    incident.cutoff.first_rank,
                );
                turns.push(ConversationTraceTurn {
                    exchange_id: incident.cutoff.exchange_id.clone(),
                    turn_number: Some(incident.cutoff.turn_number),
                    started_at: incident.cutoff.started_at,
                    duration_ms: None,
                    outcome: TraceOutcome::Failed,
                    chat_stream_end: None,
                    checkpoint_status: TraceCheckpointStatus::Unknown,
                    failure_category,
                    content_policy_http_status: policy_status,
                    availability: TraceAvailability::HistoryOnly,
                    capture_status: None,
                    degradation_reason: None,
                    call_ids: vec![],
                    trace_id: None,
                    span_id: None,
                    access: TraceContentAccess::Shared,
                    retained_cutoff: Some(incident.cutoff),
                    support_error_ref: Some(incident.support_error_ref),
                    reported_failures: vec![],
                });
            }
        }
    }
    turns.sort_by(|a, b| {
        (ranks.get(&a.exchange_id), &a.exchange_id)
            .cmp(&(ranks.get(&b.exchange_id), &b.exchange_id))
    });
    let more = turns.len() > limit as usize;
    turns.truncate(limit as usize);
    let next_cursor = if more {
        turns
            .last()
            .map(|v| json!([ranks.get(&v.exchange_id), v.exchange_id]).to_string())
    } else {
        None
    };
    Ok(ConversationTraceDetail {
        session_id: c.session_id.to_string(),
        title: consent
            .as_ref()
            .filter(|v| v.cutoff.is_some() && v.title == c.title)
            .and_then(|_| c.title.clone()),
        agent_display_name: c.agent_display_name.clone(),
        team_id: c.space_id.to_string(),
        space_kind: decode(summary["space_kind"].clone())?,
        turns,
        next_cursor,
        consent_cutoff: grant(consent.as_ref())?.map(|v| v.cutoff),
        consent_version: consent.as_ref().map(|v| v.version.to_string()),
        can_renew_title_consent: false,
        team_name: summary["team_name"].as_str().map(str::to_owned),
        team_avatar_image_url: None,
        agent_instance_id: summary["agent_instance_id"].as_str().map(str::to_owned),
        agent_kind: None,
        agent_role: None,
        agent_description: summary["agent_description"].as_str().map(str::to_owned),
        user_id: Some(c.user_id.clone()),
        user_display_name: summary["user_display_name"].as_str().map(str::to_owned),
        user_first_name: summary["user_first_name"].as_str().map(str::to_owned),
        user_email: summary["user_email"].as_str().map(str::to_owned),
        user_avatar_image_url: None,
        has_failed_turn: summary["has_failed_turn"].as_bool().unwrap_or(false),
    })
}
fn history_turn(
    boundary: TraceHistoryBoundary,
    failure: Option<TraceFailureCategory>,
) -> ConversationTraceTurn {
    ConversationTraceTurn {
        exchange_id: boundary.exchange_id.clone(),
        turn_number: Some(boundary.turn_number),
        started_at: boundary.started_at,
        duration_ms: None,
        outcome: if failure.is_some() {
            TraceOutcome::Failed
        } else {
            TraceOutcome::Unknown
        },
        checkpoint_status: TraceCheckpointStatus::Unknown,
        failure_category: failure,
        content_policy_http_status: None,
        chat_stream_end: None,
        availability: TraceAvailability::HistoryOnly,
        capture_status: None,
        degradation_reason: None,
        call_ids: vec![],
        trace_id: None,
        span_id: None,
        access: TraceContentAccess::Shared,
        retained_cutoff: Some(boundary),
        support_error_ref: None,
        reported_failures: vec![],
    }
}
#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct HistoryQuery {
    runtime_id: Option<String>,
    exchange_id: Option<String>,
    after_rank: Option<i64>,
    limit: Option<i64>,
}
async fn history_access(
    s: &AppState,
    actor: &str,
    c: &Conversation,
    q: &HistoryQuery,
) -> AppResult<TraceHistoryAccess> {
    observer(s, actor, c.organization_id).await?;
    if q.runtime_id.as_ref().is_some_and(|v| v != &c.runtime_id) {
        return Err(AppError::Forbidden);
    }
    let consent = consent(&s.pool, c.session_id).await?;
    let Some(grant) = grant(consent.as_ref())? else {
        if q.exchange_id.is_some() {
            return Err(AppError::Forbidden);
        }
        require_visible(&s.pool, c.session_id).await?;
        // The runtime can verify a consent boundary; transcript and evidence readers
        // still require a cutoff/grant. Organization observation alone grants no content.
        return Ok(TraceHistoryAccess {
            owner_id: c.user_id.clone(),
            cutoff: None,
            grant_id: None,
            local_content_access: false,
            captured_rank: None,
        });
    };
    let mut cutoff = grant.cutoff.clone();
    if let Some(exchange) = &q.exchange_id
        && let Ok(capture) = ingest::capture(&s.pool, c.session_id, exchange).await
        && !covers(consent.as_ref(), exchange, capture.history_rank.into())
    {
        return Err(AppError::Forbidden);
    }
    // The runtime verifies an uncaptured exchange's own durable history boundary.
    // The runtime clips transcript reads to this immutable owner-approved boundary.
    cutoff.last_rank = cutoff.last_rank.min(i32::MAX.into());
    Ok(TraceHistoryAccess {
        owner_id: c.user_id.clone(),
        cutoff: Some(cutoff),
        grant_id: Some(grant.grant_id),
        local_content_access: false,
        captured_rank: None,
    })
}
#[utoipa::path(get,path="/admin/conversation-traces/{session_id}/history-access",params(("session_id"=Uuid,Path),HistoryQuery),responses((status=200,body=TraceHistoryAccess)))]
async fn get_conversation_trace_history_access(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(session): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<HistoryQuery>,
) -> AppResult<Json<TraceHistoryAccess>> {
    let c = conversation(&s.pool, session).await?;
    history_access(&s, &user.uid, &c, &q).await.map(Json)
}
#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in=Query)]
struct HistoryPage {
    after_rank: Option<i64>,
    limit: Option<i64>,
}
#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces/{session_id}/history/{exchange_id}",params(("organization_id"=Uuid,Path),("session_id"=Uuid,Path),("exchange_id"=String,Path),HistoryPage),responses((status=200,body=TraceHistoryTranscript)))]
async fn get_conversation_trace_history(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((org, session, exchange)): ApiPath<(Uuid, Uuid, String)>,
    ApiQuery(page): ApiQuery<HistoryPage>,
    headers: HeaderMap,
) -> AppResult<Json<TraceHistoryTranscript>> {
    let c = authorized(&s, &user.uid, org, session).await?;
    if !valid_id(&exchange, 255) {
        return Err(AppError::NotFound);
    }
    let q = HistoryQuery {
        runtime_id: None,
        exchange_id: Some(exchange.clone()),
        after_rank: page.after_rank,
        limit: page.limit,
    };
    let access = wire(history_access(&s, &user.uid, &c, &q).await?)?;
    let mut params = vec![];
    if let Some(v) = q.after_rank {
        if v < -1 {
            return Err(AppError::Unprocessable("Invalid history rank".into()));
        }
        params.push(("after_rank", v.to_string()));
    }
    if let Some(v) = q.limit {
        if !(1..=100).contains(&v) {
            return Err(AppError::Unprocessable("Invalid history limit".into()));
        }
        params.push(("limit", v.to_string()));
    }
    if let Some(v) = &q.exchange_id {
        params.push(("exchange_id", v.clone()));
    }
    let result = runtime_read(
        &s,
        &c,
        &headers,
        &format!("trace-history-turns/{exchange}"),
        &params,
    )
    .await?;
    let fresh = conversation(&s.pool, session).await?;
    if access != wire(history_access(&s, &user.uid, &fresh, &q).await?)? {
        return Err(AppError::Forbidden);
    }
    Ok(Json(decode(result)?))
}
