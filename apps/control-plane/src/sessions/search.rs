// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Search private, visible conversation history through its owning runtime.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use axum::http::HeaderMap;
use regex::RegexBuilder;
use rig_memory::{AsyncStore, Store};
use tokio::{
    sync::Semaphore,
    time::{Instant, timeout_at},
};

use super::*;

const BATCH: usize = 50;
const DEADLINE: Duration = Duration::from_secs(60);
const MAX_BODY: usize = 32 * 1024;
// Reject excess requests rather than accumulating a queue of searches. Detached
// blocking decoders keep their own permits until the CPU/memory work really ends.
static SEARCHES: Semaphore = Semaphore::const_new(8);
static DECODERS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(4)));
static HTTP: LazyLock<Result<reqwest::Client, reqwest::Error>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(15))
        .build()
});

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ConversationSearchCursor {
    pub created_at: DateTime<Utc>,
    pub session_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ConversationSearchRequest {
    #[schema(min_length = 2, max_length = 200)]
    pub query: String,
    pub before: Option<ConversationSearchCursor>,
    #[schema(minimum = 1, maximum = 5, default = 5)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, Serialize, ToSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ConversationSearchRole {
    User,
    Assistant,
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct ConversationSearchMatch {
    pub session_id: Uuid,
    pub role: ConversationSearchRole,
    #[schema(max_length = 286)]
    pub excerpt: String,
    #[schema(required = true)]
    pub message_rank: usize,
    #[schema(required = true)]
    pub message_timestamp: DateTime<Utc>,
    #[schema(required = true, minimum = 1)]
    pub matching_messages: usize,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ConversationSearchResult {
    #[serde(flatten)]
    pub matched: ConversationSearchMatch,
    pub agent_instance_id: Uuid,
    pub agent_display_name: String,
    #[schema(required = true)]
    pub title: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ConversationSearchResponse {
    pub results: Vec<ConversationSearchResult>,
    /// Last completely inspected candidate. Retry this cursor after a partial
    /// response; null means that all remaining histories were inspected.
    #[schema(required = true)]
    pub next_page: Option<ConversationSearchCursor>,
    pub history_unavailable: bool,
    pub timed_out: bool,
}

#[derive(sqlx::FromRow)]
struct Candidate {
    session_id: Uuid,
    created_at: DateTime<Utc>,
    runtime_id: String,
    agent_instance_id: Uuid,
    agent_display_name: String,
    title: Option<String>,
}

impl Candidate {
    fn cursor(&self) -> ConversationSearchCursor {
        ConversationSearchCursor {
            created_at: self.created_at,
            session_id: self.session_id,
        }
    }
}

async fn candidates(
    pool: &PgPool,
    actor: &str,
    space: Uuid,
    before: &ConversationSearchCursor,
) -> AppResult<Vec<Candidate>> {
    Ok(sqlx::query_as(
        "select s.session_id, s.created_at, s.runtime_id, s.agent_instance_id,
         coalesce(a.display_name, s.agent_display_name) as agent_display_name, s.title
         from session_metadata s left join agent_instance a
         on a.agent_instance_id=s.agent_instance_id and a.space_id=s.agent_space_id
         where s.space_id=$1 and s.user_id=$2 and s.deletion_id is null
           and s.parent_session_id is null and (s.fork_state is null or s.fork_state='ready')
           and (s.created_at,s.session_id)<($3,$4)
         order by s.created_at desc,s.session_id desc limit $5",
    )
    .bind(space)
    .bind(actor)
    .bind(before.created_at)
    .bind(before.session_id)
    .bind((BATCH + 1) as i64)
    .fetch_all(pool)
    .await?)
}

#[derive(Debug)]
enum SearchFailure {
    Unavailable,
    TimedOut,
}

impl From<reqwest::Error> for SearchFailure {
    fn from(error: reqwest::Error) -> Self {
        if error.is_timeout() {
            Self::TimedOut
        } else {
            Self::Unavailable
        }
    }
}

impl ConversationSearchResponse {
    fn failed(&mut self, failure: SearchFailure) {
        match failure {
            SearchFailure::Unavailable => self.history_unavailable = true,
            SearchFailure::TimedOut => self.timed_out = true,
        }
    }
}

#[utoipa::path(post, path = "/spaces/{space_id}/sessions/search",
    params(("space_id" = Uuid, Path)), request_body = ConversationSearchRequest,
    responses((status = 200, body = ConversationSearchResponse),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody),
        (status = 429, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)))]
pub(super) async fn search_sessions(
    State(state): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(request): ApiJson<ConversationSearchRequest>,
) -> AppResult<impl IntoResponse> {
    let query = request.query.trim();
    let limit = request.limit.unwrap_or(5);
    if !(2..=200).contains(&query.chars().count()) || !(1..=5).contains(&limit) {
        return Err(AppError::Unprocessable(
            "Search needs 2 to 200 characters and a limit from 1 to 5.".into(),
        ));
    }
    authorization::authorize(&state.pool, &user.uid, space_id, Permission::Read).await?;
    let _permit = SEARCHES.try_acquire().map_err(|_| {
        AppError::problem(
            StatusCode::TOO_MANY_REQUESTS,
            "conversation_search_busy",
            "Conversation search is busy. Please retry.",
        )
    })?;
    // Use the database clock, like created_at's SQL default. An initial anchor
    // also makes a failure before the first history explicitly retryable.
    let before = match request.before {
        Some(before) => before,
        None => ConversationSearchCursor {
            created_at: sqlx::query_scalar("select clock_timestamp()")
                .fetch_one(&state.pool)
                .await?,
            session_id: Uuid::max(),
        },
    };
    let mut response = ConversationSearchResponse {
        results: vec![],
        next_page: Some(before),
        history_unavailable: false,
        timed_out: false,
    };
    let deadline = Instant::now() + DEADLINE;
    while let Some(before) = response.next_page.as_ref() {
        let page = match timeout_at(
            deadline,
            candidates(&state.pool, &user.uid, space_id, before),
        )
        .await
        {
            Ok(page) => page?,
            Err(_) => {
                response.failed(SearchFailure::TimedOut);
                break;
            }
        };
        let has_older = page.len() > BATCH;
        let page = &page[..page.len().min(BATCH)];
        if page.is_empty() {
            response.next_page = None;
            break;
        }
        let mut start = 0;
        while start < page.len() {
            let runtime = &page[start].runtime_id;
            // Ralph decodes one log at a time: completed large logs can advance
            // the cursor even when the next log exceeds the remaining deadline.
            let end = if runtime == fred_rust_agent::DEFINITION.provider {
                start + 1
            } else {
                start
                    + page[start..]
                        .iter()
                        .take_while(|c| c.runtime_id == *runtime)
                        .count()
            };
            let block = &page[start..end];
            let remaining = limit - response.results.len();
            let lookup = async {
                if runtime == fred_rust_agent::DEFINITION.provider {
                    local(&state.pool, block[0].session_id, query).await
                } else {
                    remote(
                        &state.agent_catalog,
                        &headers,
                        space_id,
                        block,
                        query,
                        remaining,
                    )
                    .await
                }
            };
            let matches = match timeout_at(deadline, lookup).await {
                Ok(Ok(matches)) => matches,
                Ok(Err(failure)) => {
                    response.failed(failure);
                    break;
                }
                Err(_) => {
                    response.failed(SearchFailure::TimedOut);
                    break;
                }
            };
            // A full result group may truncate the runtime response. Only the
            // candidates through its last returned match are then consumed.
            let full = matches.len() == remaining;
            let consumed = if full {
                matches
                    .last()
                    .and_then(|m| block.iter().position(|c| c.session_id == m.session_id))
                    .map_or(0, |i| i + 1)
            } else {
                block.len()
            };
            for matched in matches {
                if let Some(candidate) = block.iter().find(|c| c.session_id == matched.session_id) {
                    response.results.push(ConversationSearchResult {
                        matched,
                        agent_instance_id: candidate.agent_instance_id,
                        agent_display_name: candidate.agent_display_name.clone(),
                        title: candidate.title.clone(),
                    });
                }
            }
            if consumed > 0 {
                response.next_page = Some(block[consumed - 1].cursor());
            }
            start += consumed;
            if !has_older && start == page.len() {
                response.next_page = None;
            }
            if full {
                break;
            }
        }
        if response.history_unavailable || response.timed_out || response.results.len() == limit {
            break;
        }
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(response)))
}

async fn remote(
    config: &crate::agents::PlatformConfig,
    headers: &HeaderMap,
    space: Uuid,
    block: &[Candidate],
    query: &str,
    limit: usize,
) -> Result<Vec<ConversationSearchMatch>, SearchFailure> {
    let source = config
        .runtime_catalog_sources
        .iter()
        .find(|s| s.enabled && s.runtime_id == block[0].runtime_id)
        .ok_or(SearchFailure::Unavailable)?;
    let client = HTTP.as_ref().map_err(|_| SearchFailure::Unavailable)?;
    let url = format!(
        "{}/agents/spaces/{space}/sessions/search",
        source.base_url.trim_end_matches('/')
    );
    let mut request = client.post(url).json(&serde_json::json!({
        "query": query, "session_ids": block.iter().map(|c| c.session_id).collect::<Vec<_>>(), "limit": limit,
    }));
    // Development without authentication has no bearer. Never substitute a
    // workload credential for the caller's ownership and history-access checks.
    if let Some(authorization) = headers.get(header::AUTHORIZATION) {
        request = request.header(header::AUTHORIZATION, authorization);
    }
    let mut response = request.send().await?;
    if !response.status().is_success() {
        return Err(SearchFailure::Unavailable);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(SearchFailure::Unavailable);
        }
        body.extend_from_slice(&chunk);
    }
    let matches: Vec<ConversationSearchMatch> =
        serde_json::from_slice(&body).map_err(|_| SearchFailure::Unavailable)?;
    validate_matches(&matches, block, limit)?;
    Ok(matches)
}

fn validate_matches(
    matches: &[ConversationSearchMatch],
    block: &[Candidate],
    limit: usize,
) -> Result<(), SearchFailure> {
    let mut previous = None;
    if matches.len() > limit {
        return Err(SearchFailure::Unavailable);
    }
    for matched in matches {
        let index = block
            .iter()
            .position(|c| c.session_id == matched.session_id)
            .ok_or(SearchFailure::Unavailable)?;
        if previous.is_some_and(|p| index <= p)
            || matched.excerpt.chars().count() > 286
            || matched.matching_messages == 0
        {
            return Err(SearchFailure::Unavailable);
        }
        previous = Some(index);
    }
    Ok(())
}

async fn local(
    pool: &PgPool,
    session: Uuid,
    query: &str,
) -> Result<Vec<ConversationSearchMatch>, SearchFailure> {
    // Acquired BEFORE reading the log, to bound retained log buffers too. The
    // owned permit moves into spawn_blocking and survives HTTP cancellation.
    let permit = DECODERS
        .clone()
        .try_acquire_owned()
        .map_err(|_| SearchFailure::Unavailable)?;
    let log = match crate::embedded_agent::store::ConversationStore(pool.clone())
        .read_log_async(&session.to_string())
        .await
    {
        Ok(log) => log,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err(SearchFailure::Unavailable),
    };
    let query = query.to_owned();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        search_log(log, session, &query)
    })
    .await
    .map_err(|_| SearchFailure::Unavailable)?
}

fn search_log(
    log: Vec<u8>,
    session: Uuid,
    query: &str,
) -> Result<Vec<ConversationSearchMatch>, SearchFailure> {
    let store = rig_memory::MemoryStore::default();
    let name = session.to_string();
    store
        .replace_log(&name, 0, &log)
        .map_err(|_| SearchFailure::Unavailable)?;
    drop(log);
    let conversation = rig_memory::load(&store, &name).map_err(|_| SearchFailure::Unavailable)?;
    drop(store);
    // Project the whole browser history BEFORE filtering: tool rows contribute
    // to the rank used when the browser jumps to a matching final message.
    let rows = fred_rust_agent::history::messages(&conversation, &name);
    drop(conversation);
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|_| SearchFailure::Unavailable)?;
    let mut selected = None;
    let mut count = 0;
    for row in rows {
        if row.channel != "final" {
            continue;
        }
        let role = match row.role {
            "user" => ConversationSearchRole::User,
            "assistant" => ConversationSearchRole::Assistant,
            _ => continue,
        };
        for part in row.parts {
            if let fred_rust_agent::history::MessagePart::Text { text } = part
                && let Some(found) = pattern.find(&text)
            {
                let offset = text[..found.start()].chars().count();
                let start = offset.saturating_sub(40);
                let mut chars = text.chars().skip(start);
                let snippet: String = chars.by_ref().take(280).collect();
                let truncated = chars.next().is_some();
                let excerpt = format!(
                    "{}{}{}",
                    if start > 0 { "..." } else { "" },
                    snippet,
                    if truncated { "..." } else { "" }
                );
                count += 1;
                selected = Some(ConversationSearchMatch {
                    session_id: session,
                    role,
                    excerpt,
                    message_rank: row.rank,
                    message_timestamp: DateTime::parse_from_rfc3339(&row.timestamp)
                        .map_err(|_| SearchFailure::Unavailable)?
                        .with_timezone(&Utc),
                    matching_messages: count,
                });
                break;
            }
        }
    }
    Ok(selected.into_iter().collect())
}

#[cfg(test)]
mod tests;
