// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Turns per agent in one project, for every project member: no tokens, cost or
//! person. Tokens stay in analytics, behind ReadUsage.
use axum::{Json, extract::State};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    api::AppState,
    authorization,
    domain::{Permission, SpaceKind},
    error::{AppError, AppResult, ErrorBody},
    extract::{ApiPath, ApiQuery},
    onboarding::AdmittedUser,
};

const LISTED: i64 = 20;

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct AgentTurnsQuery {
    /// Inclusive start, rounded down to its UTC day; at most 366 days before `until`.
    pub since: DateTime<Utc>,
    /// Exclusive end, rounded up to the next UTC midnight.
    pub until: DateTime<Utc>,
}

/// Midnight UTC of the instant's day.
fn day_start(at: DateTime<Utc>) -> DateTime<Utc> {
    at.date_naive().and_time(chrono::NaiveTime::MIN).and_utc()
}

#[derive(Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct AgentTurns {
    pub agent_instance_id: Uuid,
    /// Current agent name, absent once the agent is deleted.
    #[schema(required = true)]
    pub display_name: Option<String>,
    /// Turns that called a model in the period, delegated turns included.
    pub turns: i64,
}

/// The project's most active agents over the period, most turns first, at most 20.
/// Requires Read on the project. Whole UTC days only, so a member cannot time
/// other members' conversations; platform agents are not listed.
#[utoipa::path(get, path = "/spaces/{id}/agent-turns", operation_id = "project_agent_turns",
    params(("id" = Uuid, Path), AgentTurnsQuery), responses(
        (status = 200, body = [AgentTurns]), (status = 401, body = ErrorBody),
        (status = 403, body = ErrorBody), (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody), (status = 422, body = ErrorBody),
        (status = 503, body = ErrorBody)))]
async fn project_agent_turns(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<AgentTurnsQuery>,
) -> AppResult<Json<Vec<AgentTurns>>> {
    let since = day_start(query.since);
    let until = if day_start(query.until) == query.until {
        query.until
    } else {
        day_start(query.until) + Duration::days(1)
    };
    if query.since >= query.until || until - since > Duration::days(366) {
        return Err(AppError::Unprocessable(
            "since must precede until by at most 366 days".into(),
        ));
    }
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, &user.uid, id, Permission::Read).await?;
    if space.kind != SpaceKind::Project {
        return Err(AppError::Unprocessable("project required".into()));
    }
    let rows: Vec<AgentTurns> = sqlx::query_as(
        "select u.agent_instance_id, a.display_name, u.turns
         from (select agent_instance_id, count(distinct (session_id, exchange_id)) as turns
               from model_usage where space_id = $1 and occurred_at >= $2 and occurred_at < $3
               group by agent_instance_id) u
         left join agent_instance a on a.agent_instance_id = u.agent_instance_id
         where a.platform_role is null
         order by u.turns desc, u.agent_instance_id
         limit $4",
    )
    .bind(id)
    .bind(since)
    .bind(until)
    .bind(LISTED)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new().routes(utoipa_axum::routes!(project_agent_turns))
}
