// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};

const PROJECTION: &str = include_str!("catalog.sql");
const SELECTION_LIMIT: i64 = 50_000;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(list_conversation_traces))
        .routes(utoipa_axum::routes!(list_conversation_trace_teams))
        .routes(utoipa_axum::routes!(list_conversation_trace_failures))
}

#[derive(Serialize, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
#[serde(default, deny_unknown_fields)]
pub(super) struct CatalogQuery {
    #[param(required = false)]
    failed_only: bool,
    #[param(required = false)]
    technical_failures_only: bool,
    #[param(required = false)]
    completed_only: bool,
    #[param(required = false)]
    outcomes: Vec<String>,
    #[param(required = false)]
    include_content_policy_blocked: bool,
    #[param(required = false)]
    team_ids: Vec<Uuid>,
    #[param(required = false)]
    personal_spaces: bool,
    #[param(required = false)]
    user_id: Option<String>,
    #[param(value_type = TraceConsentFilter)]
    #[param(required = false)]
    consent: String,
    #[param(required = false)]
    query: String,
    #[param(required = false)]
    query_outcomes: Vec<String>,
    #[param(required = false)]
    query_content_policy_blocked: bool,
    #[param(required = false)]
    since: Option<DateTime<Utc>>,
    #[param(required = false)]
    until: Option<DateTime<Utc>>,
    #[param(value_type = TraceCatalogSort)]
    #[param(required = false)]
    sort: String,
    #[param(required = false)]
    direction: String,
    #[param(required = false)]
    limit: i64,
    #[param(required = false)]
    cursor: Option<String>,
    #[param(required = false)]
    include_total: bool,
    #[param(required = false)]
    selection_only: bool,
}
impl Default for CatalogQuery {
    fn default() -> Self {
        Self {
            failed_only: true,
            technical_failures_only: false,
            completed_only: false,
            outcomes: vec![],
            include_content_policy_blocked: false,
            team_ids: vec![],
            personal_spaces: false,
            user_id: None,
            consent: "all".into(),
            query: String::new(),
            query_outcomes: vec![],
            query_content_policy_blocked: false,
            since: None,
            until: None,
            sort: "latest".into(),
            direction: "desc".into(),
            limit: 50,
            cursor: None,
            include_total: false,
            selection_only: false,
        }
    }
}
fn catalog_query(raw: Option<String>) -> AppResult<CatalogQuery> {
    let url = reqwest::Url::parse(&format!("http://local/?{}", raw.unwrap_or_default()))
        .map_err(|_| invalid_query())?;
    let mut value = json!({});
    for (key, v) in url.query_pairs() {
        match key.as_ref() {
            "outcomes" | "team_ids" | "query_outcomes" => {
                let array = value
                    .as_object_mut()
                    .ok_or_else(invalid_query)?
                    .entry(key.to_string())
                    .or_insert(json!([]));
                if let Some(array) = array.as_array_mut() {
                    array.push(json!(v));
                }
            }
            "failed_only"
            | "technical_failures_only"
            | "completed_only"
            | "include_content_policy_blocked"
            | "personal_spaces"
            | "query_content_policy_blocked"
            | "include_total"
            | "selection_only" => {
                value[key.as_ref()] = json!(v.parse::<bool>().map_err(|_| invalid_query())?)
            }
            "limit" => value[key.as_ref()] = json!(v.parse::<i64>().map_err(|_| invalid_query())?),
            _ => value[key.as_ref()] = json!(v),
        }
    }
    let q: CatalogQuery = serde_json::from_value(value).map_err(|_| invalid_query())?;
    if !(1..=200).contains(&q.limit)
        || q.query.len() > 255
        || q.team_ids.len() > 500
        || q.outcomes.len() > 20
        || q.query_outcomes.len() > 20
        || q.cursor.as_ref().is_some_and(|v| v.len() > 1024)
        || q.since.zip(q.until).is_some_and(|(a, b)| a > b)
        || !["all", "shared", "masked"].contains(&q.consent.as_str())
        || !["asc", "desc"].contains(&q.direction.as_str())
        || q.outcomes.iter().chain(&q.query_outcomes).any(|v| {
            ![
                "completed",
                "failed",
                "paused",
                "unknown",
                "in_progress",
                "stop_requested",
                "disconnected",
                "http_5xx",
                "http_429",
                "http_400",
                "http_other_4xx",
                "stream_interrupted",
                "timeout_or_connection",
                "context_limit",
                "tool_or_capability",
                "internal_or_unknown",
                "content_policy_blocked",
            ]
            .contains(&v.as_str())
        })
    {
        return Err(invalid_query());
    }
    Ok(q)
}
fn invalid_query() -> AppError {
    AppError::Unprocessable("Invalid trace query".into())
}

#[derive(Serialize, Deserialize)]
struct Cursor {
    scope: String,
    session: String,
    revision: String,
}

#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces",params(("organization_id"=Uuid,Path),CatalogQuery),responses((status=200,body=ConversationTraceCatalog),(status=409,description="stale_trace_cursor",body=crate::error::ErrorBody)))]
async fn list_conversation_traces(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
    axum::extract::RawQuery(raw): axum::extract::RawQuery,
) -> AppResult<Json<ConversationTraceCatalog>> {
    observer(&s, &user.uid, org).await?;
    catalog(&s, org, catalog_query(raw)?).await.map(Json)
}

// Parameterized filters share the projection; the only SQL interpolation is a closed sort/direction vocabulary.
const FILTERS: &str = r#"
, filtered as (select * from catalog c where
    (not ($3->>'technical_failures_only')::boolean or has_technical_failure)
    and (not ($3->>'completed_only')::boolean or (outcome = 'completed' and chat_stream_end is null))
    and ($3->>'consent' = 'all' or access = $3->>'consent')
    and ($3->>'user_id' is null or user_id = $3->>'user_id' or lower(username) = lower($3->>'user_id'))
    and ((jsonb_array_length($3->'team_ids') = 0 and not ($3->>'personal_spaces')::boolean)
        or $3->'team_ids' ? team_id or (($3->>'personal_spaces')::boolean and personal_space))
    and (case when jsonb_array_length($3->'outcomes') > 0 or ($3->>'include_content_policy_blocked')::boolean
        then exists(select 1 from unnest(outcomes) state where $3->'outcomes' ? state)
            or (($3->>'include_content_policy_blocked')::boolean and 'content_policy_blocked' = any(outcomes))
        else not ($3->>'failed_only')::boolean or has_diagnostics end)
    and ($3->>'since' is null or latest_started_at >= ($3->>'since')::timestamptz)
    and ($3->>'until' is null or latest_started_at <= ($3->>'until')::timestamptz)
    and ($3->>'query' = '' or title ilike '%' || ($3->>'query') || '%'
        or agent_display_name ilike '%' || ($3->>'query') || '%'
        or agent_instance_id = $3->>'query' or session_id = $3->>'query'
        or user_id ilike '%' || ($3->>'query') || '%' or username ilike '%' || ($3->>'query') || '%'
        or user_display_name ilike '%' || ($3->>'query') || '%' or team_name ilike '%' || ($3->>'query') || '%'
        or $3->>'query' = any(support_error_refs)
        or exists(select 1 from unnest(outcomes) state where $3->'query_outcomes' ? state)
        or (($3->>'query_content_policy_blocked')::boolean and 'content_policy_blocked' = any(outcomes)))
)
"#;

pub(super) async fn catalog(
    s: &AppState,
    org: Uuid,
    mut q: CatalogQuery,
) -> AppResult<ConversationTraceCatalog> {
    let sort = match q.sort.as_str() {
        "latest" => "to_char(latest_started_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US')",
        "last_error" => {
            "coalesce(to_char(last_error_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US'),'')"
        }
        "title" => "coalesce(title,'')",
        "user" => "coalesce(user_display_name,username,user_id)",
        "team" => "team_name",
        "outcome" => "coalesce(chat_stream_end,failure_category,outcome)",
        "consent" => "access",
        _ => return Err(invalid_query()),
    };
    let direction = match q.direction.as_str() {
        "asc" => "asc",
        "desc" => "desc",
        _ => return Err(invalid_query()),
    };
    let cursor = q
        .cursor
        .take()
        .map(|v| {
            let bytes = URL_SAFE_NO_PAD.decode(v).map_err(|_| invalid_query())?;
            serde_json::from_slice::<Cursor>(&bytes).map_err(|_| invalid_query())
        })
        .transpose()?;
    let mut scope = wire(&q)?;
    for key in ["limit", "include_total", "selection_only"] {
        scope.as_object_mut().ok_or_else(invalid_query)?.remove(key);
    }
    let scope = format!("{:x}", Sha256::digest(format!("{org}:{scope}")));
    if cursor.as_ref().is_some_and(|v| v.scope != scope) {
        return Err(stale_cursor());
    }
    let comparison = if direction == "asc" { ">" } else { "<" };
    let sql = format!(
        r#"{PROJECTION}{FILTERS}, ordered as (
        select *, {sort} as sort_key, md5(to_jsonb(filtered)::text) as revision from filtered
    ), anchor as (select * from ordered where session_id = $4 and revision = $5), page as (
        select * from ordered where $6 or $4::text is null
            or (sort_key, session_id) {comparison} (select sort_key, session_id from anchor)
        order by sort_key {direction}, session_id {direction} limit $7
    ) select jsonb_build_object(
        'valid', $4::text is null or exists(select 1 from anchor),
        'rows', coalesce((select jsonb_agg(case when $6 then jsonb_build_object('session_id',session_id,'access',access) else to_jsonb(page) end) from page), '[]'),
        'total', case when $8 then (select count(*) from ordered) end,
        'offset', case when $8 then case when $4::text is null then 0 else
            (select count(*) from ordered where (sort_key,session_id) {comparison} (select sort_key,session_id from anchor)) end end)
    "#
    );
    let result: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(org)
        .bind(None::<Uuid>)
        .bind(wire(&q)?)
        .bind(cursor.as_ref().map(|v| &v.session))
        .bind(cursor.as_ref().map(|v| &v.revision))
        .bind(q.selection_only)
        .bind(if q.selection_only {
            SELECTION_LIMIT + 1
        } else {
            q.limit + 1
        })
        .bind(q.include_total)
        .fetch_one(&s.pool)
        .await?;
    if result["valid"] != true {
        return Err(stale_cursor());
    }
    let mut rows: Vec<Value> = decode(result["rows"].clone())?;
    if q.selection_only && rows.len() > SELECTION_LIMIT as usize {
        return Err(AppError::Unprocessable(
            "trace_catalog_selection_too_large".into(),
        ));
    }
    let more = !q.selection_only && rows.len() > q.limit as usize;
    if !q.selection_only {
        rows.truncate(q.limit as usize);
    }
    let next_cursor = if more {
        rows.last()
            .map(|row| {
                serde_json::to_vec(&Cursor {
                    scope,
                    session: row["session_id"].as_str().unwrap_or_default().into(),
                    revision: row["revision"].as_str().unwrap_or_default().into(),
                })
                .map(|v| URL_SAFE_NO_PAD.encode(v))
                .map_err(|_| invalid_query())
            })
            .transpose()?
    } else {
        None
    };
    let total = result["total"].as_i64();
    let offset = total.map(|total| {
        if cursor.is_none() {
            0
        } else {
            total - result["offset"].as_i64().unwrap_or(0)
        }
    });
    let selection = if q.selection_only {
        Some(rows.iter().cloned().map(decode).collect::<AppResult<_>>()?)
    } else {
        None
    };
    Ok(ConversationTraceCatalog {
        conversations: if q.selection_only {
            vec![]
        } else {
            rows.into_iter().map(decode).collect::<AppResult<_>>()?
        },
        next_cursor,
        total,
        offset,
        selection,
    })
}
fn stale_cursor() -> AppError {
    AppError::problem(
        StatusCode::CONFLICT,
        "stale_trace_cursor",
        "Trace catalogue changed; restart pagination",
    )
}

pub(super) async fn summary(s: &AppState, c: &Conversation) -> AppResult<Value> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "{PROJECTION} select to_jsonb(catalog) from catalog"
    )))
    .bind(c.organization_id)
    .bind(c.session_id)
    .fetch_optional(&s.pool)
    .await?
    .ok_or(AppError::NotFound)
}

#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces/teams",params(("organization_id"=Uuid,Path)),responses((status=200,body=[TraceTeamOption])))]
async fn list_conversation_trace_teams(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
) -> AppResult<Json<Vec<TraceTeamOption>>> {
    observer(&s, &user.uid, org).await?;
    let rows: Vec<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("{PROJECTION} select jsonb_build_object('team_id',team_id,'name',team_name) from catalog group by team_id,team_name order by team_name,team_id limit 500")))
        .bind(org).bind(None::<Uuid>).fetch_all(&s.pool).await?;
    rows.into_iter()
        .map(decode)
        .collect::<AppResult<Vec<_>>>()
        .map(Json)
}

#[utoipa::path(get,path="/organizations/{organization_id}/conversation-traces/{session_id}/failures",params(("organization_id"=Uuid,Path),("session_id"=Uuid,Path)),responses((status=200,body=[TraceCatalogTurnFailure])))]
async fn list_conversation_trace_failures(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((org, session)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<Vec<TraceCatalogTurnFailure>>> {
    authorized(&s, &user.uid, org, session).await?;
    let rows: Vec<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("{PROJECTION} select distinct jsonb_build_object('exchange_id',exchange_id,'turn_number',turn_number,'outcome',outcome,'http_status',http_status) as item from failures order by item limit 50001")))
        .bind(org).bind(session).fetch_all(&s.pool).await?;
    if rows.len() > SELECTION_LIMIT as usize {
        return Err(AppError::Unprocessable("trace_failures_too_large".into()));
    }
    rows.into_iter()
        .map(decode)
        .collect::<AppResult<Vec<_>>>()
        .map(Json)
}

// Page-sized turn reads use exactly the same terminal result and policy classification.
pub(super) async fn turns(
    s: &AppState,
    c: &Conversation,
    exchanges: &[String],
) -> AppResult<Vec<Value>> {
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "{PROJECTION} select to_jsonb(captured) from captured where exchange_id = any($3)"
    )))
    .bind(c.organization_id)
    .bind(c.session_id)
    .bind(exchanges)
    .fetch_all(&s.pool)
    .await?)
}
