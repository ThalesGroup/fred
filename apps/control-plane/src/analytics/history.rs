// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Historical read port. Only authorized aggregate observations reach this boundary.
//! No engine client, DSL, index name or raw response belongs to this service.
use super::models::*;
use crate::error::{AppError, AppResult};
use chrono::{DateTime, Utc};
use futures::future::BoxFuture;
use std::collections::BTreeMap;

pub struct ReadScope<'a> {
    /// None is collective, only after direct ReadUsage on the explicit space.
    pub subject: Option<&'a str>,
    pub bucket: Option<&'a str>,
    pub attribution: bool,
    pub excluded_dates: Vec<chrono::NaiveDate>,
    pub spaces: &'a [uuid::Uuid],
    pub since: DateTime<Utc>,
    pub until: DateTime<Utc>,
    pub limit: usize,
}

pub struct SkillLoads {
    pub name: String,
    pub user: u64,
    pub agent: u64,
}

pub struct SkillResult {
    pub rows: Vec<SkillLoads>,
    pub truncated: bool,
}

/// Complete bounded set, before any public ranking limit.
pub struct TurnCount {
    pub start: Option<DateTime<Utc>>,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub failed: Option<u64>,
    /// Turns another agent asked of this one (#3799), always 0 without attribution.
    /// They stay agent activity but never form or lengthen a conversation.
    pub delegated: u64,
    pub space_id: uuid::Uuid,
    pub agent_instance_id: uuid::Uuid,
    pub display_name: Option<String>,
    pub latest: DateTime<Utc>,
    pub count: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum ReadError {
    #[error("Historical source unavailable or incompatible")]
    Unavailable,
    #[error("Historical aggregation exceeds the bounded read budget")]
    TooLarge,
}

pub struct ToolCount {
    pub name: String,
    pub attempts: u64,
    /// None means at least one missing/unrecognized outcome, never zero.
    pub outcomes: Option<[u64; 4]>, // success, failure, cancelled, awaiting human
}

pub trait Reader: Send + Sync {
    fn tools<'a>(
        &'a self,
        _query: ReadScope<'a>,
    ) -> BoxFuture<'a, Result<Vec<ToolCount>, ReadError>> {
        Box::pin(async { Err(ReadError::Unavailable) })
    }
    fn skill_loads<'a>(
        &'a self,
        query: ReadScope<'a>,
    ) -> BoxFuture<'a, Result<SkillResult, ReadError>>;
    fn completed_turns<'a>(
        &'a self,
        query: ReadScope<'a>,
    ) -> BoxFuture<'a, Result<Vec<TurnCount>, ReadError>>;
}

pub(super) async fn execute(
    pool: &sqlx::PgPool,
    reader: Option<&dyn Reader>,
    user: &crate::auth::CurrentUser,
    request: &AnalyticsRequest,
    plans: &[super::ReadPlan],
) -> AppResult<AnalyticsResponse> {
    // Resolve and authorize the complete batch before any external read, then release SQL.
    let subject = user.uid.as_str();
    let mut scopes = Vec::with_capacity(plans.len());
    let mut tx = pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    for plan in plans {
        let q = &request.queries[plan.query];
        let scope = super::authorize(&mut tx, user, &q.scope).await?;
        let spaces: Vec<uuid::Uuid> = match scope {
            crate::sessions::usage::read::UsageScope::Person { organization, .. } => {
                sqlx::query_scalar(concat!(
                    crate::sessions::usage::read::organization_spaces!("$1"),
                    " limit 50001"
                ))
                .bind(organization)
                .fetch_all(&mut *tx)
                .await?
            }
            crate::sessions::usage::read::UsageScope::Space { id, team } => {
                sqlx::query_scalar(concat!(
                    crate::sessions::usage::read::collective_spaces!("$1", "$2"),
                    " limit 50001"
                ))
                .bind(id)
                .bind(team)
                .fetch_all(&mut *tx)
                .await?
            }
        };
        if spaces.is_empty() || spaces.len() > 50000 {
            return Err(super::too_large());
        }
        scopes.push(spaces);
    }
    // The same current-membership reader as /me/spaces. It is not an authority
    // substitute: every organization above was authorized independently.
    let memberships = if request
        .queries
        .iter()
        .any(|q| q.group_by == [AnalyticsGrouping::Space])
    {
        crate::authorization::memberships(&mut *tx, subject).await?
    } else {
        Vec::new()
    };
    tx.commit().await?;
    let reader = reader
        .ok_or_else(|| AppError::Unavailable("Historical source is not configured".into()))?;
    let mut results = BTreeMap::new();
    for (plan, spaces) in plans.iter().zip(&scopes) {
        let q = &request.queries[plan.query];
        if q.measures[0].reader() == ReaderKind::Turns {
            let data = reader
                .completed_turns(ReadScope {
                    subject: matches!(q.scope, AnalyticsScope::Personal { .. }).then_some(subject),
                    excluded_dates: q.time.excluded_dates(),
                    attribution: plan.consumers.iter().any(|&i| {
                        request.queries[i]
                            .measures
                            .iter()
                            .any(|m| m.needs_attribution())
                    }),
                    bucket: if plan
                        .consumers
                        .iter()
                        .any(|&i| request.queries[i].measures.iter().any(|m| m.needs_days()))
                    {
                        Some("day")
                    } else {
                        plan.consumers
                            .iter()
                            .any(|&i| request.queries[i].group_by == [AnalyticsGrouping::Time])
                            .then_some(plan.interval.as_str())
                    },
                    spaces,
                    since: q.time.since,
                    until: q.time.until,
                    limit: plan.limit,
                })
                .await
                .map_err(read_error)?;
            let member_spaces: Vec<_> = memberships
                .iter()
                .filter(|(space, _)| {
                    matches!(q.scope, AnalyticsScope::Personal { organization_id } if space.organization_id == organization_id)
                        && space.kind != crate::domain::SpaceKind::Organization
                })
                .map(|(space, _)| space.id)
                .collect();
            for &i in &plan.consumers {
                let q = &request.queries[i];
                results.insert(q.name.clone(), turn_result(q, &data, &member_spaces)?);
            }
            continue;
        }
        if q.measures[0].reader() == ReaderKind::Tools {
            let data = reader
                .tools(ReadScope {
                    subject: matches!(q.scope, AnalyticsScope::Personal { .. }).then_some(subject),
                    bucket: None,
                    attribution: false,
                    excluded_dates: q.time.excluded_dates(),
                    spaces,
                    since: q.time.since,
                    until: q.time.until,
                    limit: plan.limit,
                })
                .await
                .map_err(read_error)?;
            for &i in &plan.consumers {
                let q = &request.queries[i];
                results.insert(q.name.clone(), tool_result(q, &data));
            }
            continue;
        }
        let data = reader
            .skill_loads(ReadScope {
                subject: matches!(q.scope, AnalyticsScope::Personal { .. }).then_some(subject),
                bucket: None,
                attribution: false,
                excluded_dates: q.time.excluded_dates(),
                spaces,
                since: q.time.since,
                until: q.time.until,
                limit: plan.limit,
            })
            .await
            .map_err(read_error)?;
        for &i in &plan.consumers {
            let q = &request.queries[i];
            results.insert(
                q.name.clone(),
                AnalyticsResult {
                    since: q.time.since,
                    until: q.time.until,
                    timezone: q.time.timezone,
                    calendar: q.time.calendar,
                    bucket: None,
                    measures: q.measures.iter().map(|m| m.metadata()).collect(),
                    truncated: data.truncated || data.rows.len() > q.limit.unwrap_or(100),
                    rows: data
                        .rows
                        .iter()
                        .take(q.limit.unwrap_or(100))
                        .map(|r| {
                            let total = r.user.checked_add(r.agent).ok_or_else(super::too_large)?;
                            Ok(AnalyticsRow {
                                dimensions: AnalyticsDimensions::Skill {
                                    name: r.name.clone(),
                                },
                                values: q
                                    .measures
                                    .iter()
                                    .map(|&m| {
                                        (
                                            m,
                                            match m {
                                                ConsumptionMeasure::UserSkillLoads => r.user,
                                                ConsumptionMeasure::AgentSkillLoads => r.agent,
                                                _ => total,
                                            }
                                            .to_string(),
                                        )
                                    })
                                    .collect(),
                                estimates: BTreeMap::new(),
                            })
                        })
                        .collect::<AppResult<_>>()?,
                },
            );
        }
    }
    let response = AnalyticsResponse {
        calculation: request.calculation(),
        collection_completeness: CollectionCompleteness::Unknown,
        results,
    };
    if serde_json::to_vec(&response)
        .map_err(anyhow::Error::from)?
        .len()
        > super::MAX_RESPONSE_BYTES
    {
        return Err(super::too_large());
    }
    Ok(response)
}

fn read_error(error: ReadError) -> AppError {
    match error {
        ReadError::Unavailable => AppError::Unavailable(error.to_string()),
        ReadError::TooLarge => super::too_large(),
    }
}

fn turn_result(
    q: &AnalyticsQuery,
    data: &[TurnCount],
    member_spaces: &[uuid::Uuid],
) -> AppResult<AnalyticsResult> {
    let mut agents = BTreeMap::<uuid::Uuid, (&TurnCount, u128)>::new();
    let mut spaces: BTreeMap<_, u128> = member_spaces.iter().map(|id| (*id, 0)).collect();
    let mut total = 0u128;
    let mut users = std::collections::BTreeSet::new();
    let mut user_days = BTreeMap::<&str, std::collections::BTreeSet<chrono::NaiveDate>>::new();
    let mut days_complete = true;
    let mut conversations = BTreeMap::<&str, u128>::new();
    let mut users_complete = true;
    let mut conversations_complete = true;
    let mut failures = Some(0u128);
    let mut buckets = BTreeMap::<DateTime<Utc>, u128>::new();
    if q.group_by == [AnalyticsGrouping::Time] {
        use chrono::{Datelike, Duration, Timelike};
        let interval = super::interval(&q.time);
        let offset = match interval {
            AnalyticsInterval::Hour => {
                i64::from(q.time.since.minute() * 60 + q.time.since.second())
            }
            AnalyticsInterval::Day => i64::from(q.time.since.num_seconds_from_midnight()),
            AnalyticsInterval::Week => {
                i64::from(q.time.since.weekday().num_days_from_monday()) * 86400
                    + i64::from(q.time.since.num_seconds_from_midnight())
            }
        };
        let step = match interval {
            AnalyticsInterval::Hour => Duration::hours(1),
            AnalyticsInterval::Day => Duration::days(1),
            AnalyticsInterval::Week => Duration::weeks(1),
        };
        let mut start = q.time.since
            - Duration::seconds(offset)
            - Duration::nanoseconds(i64::from(q.time.since.nanosecond()));
        while start < q.time.until {
            buckets.insert(start, 0);
            start += step;
        }
    }
    for row in data {
        if let Some(user) = &row.user_id {
            users.insert(user);
            if let Some(start) = row.start {
                user_days
                    .entry(user)
                    .or_default()
                    .insert(start.date_naive());
            } else {
                days_complete = false;
            }
        } else {
            users_complete = false;
        }
        let conversation_turns = row.count.saturating_sub(row.delegated);
        if conversation_turns > 0 {
            if let Some(session) = &row.session_id {
                *conversations.entry(session).or_default() += u128::from(conversation_turns);
            } else {
                conversations_complete = false;
            }
        }
        failures = failures
            .zip(row.failed)
            .map(|(sum, count)| sum + u128::from(count));
        if let Some(mut start) = row.start {
            if q.group_by == [AnalyticsGrouping::Time]
                && super::interval(&q.time) == AnalyticsInterval::Week
            {
                use chrono::Datelike;
                start -= chrono::Duration::days(i64::from(start.weekday().num_days_from_monday()));
            }
            if let Some(value) = buckets.get_mut(&start) {
                *value += u128::from(row.count);
            } else if q.group_by == [AnalyticsGrouping::Time] {
                return Err(read_error(ReadError::Unavailable));
            }
        } else if q.group_by == [AnalyticsGrouping::Time] {
            return Err(read_error(ReadError::Unavailable));
        }
        let count = u128::from(row.count);
        total += count;
        let agent = agents.entry(row.agent_instance_id).or_insert((row, 0));
        agent.1 += count;
        if (row.latest, row.space_id) > (agent.0.latest, agent.0.space_id) {
            agent.0 = row;
        }
        if let Some(value) = spaces.get_mut(&row.space_id) {
            *value += count;
        }
    }
    let mut ranked: Vec<(AnalyticsDimensions, u128)> = match q.group_by.first() {
        None => vec![],
        Some(AnalyticsGrouping::Time) => buckets
            .into_iter()
            .map(|(start, count)| (AnalyticsDimensions::Time { start }, count))
            .collect(),
        Some(AnalyticsGrouping::Agent) => agents
            .iter()
            .map(|(id, (row, count))| {
                (
                    AnalyticsDimensions::Agent {
                        agent_instance_id: *id,
                        space_id: row.space_id,
                        display_name: row.display_name.clone(),
                    },
                    *count,
                )
            })
            .collect(),
        Some(AnalyticsGrouping::Space) => spaces
            .into_iter()
            .map(|(id, count)| (AnalyticsDimensions::Space { space_id: id }, count))
            .collect(),
        _ => return Err(super::invalid("unsupported turn grouping")),
    };
    // Stable identity ordering comes from BTreeMap; stable sort preserves it for ties.
    let time_series = q.group_by == [AnalyticsGrouping::Time];
    let truncated = !time_series && ranked.len() > q.limit.unwrap_or(100);
    if !time_series {
        ranked.sort_by_key(|row| std::cmp::Reverse(row.1));
        ranked.truncate(q.limit.unwrap_or(100));
    }
    let mut stats = BTreeMap::new();
    use super::statistics::{median, ratio};
    let mut put = |m, value: Option<String>| {
        if let Some(v) = value {
            stats.insert(m, v);
        }
    };
    if users_complete && days_complete {
        let counts: Vec<u128> = user_days.values().map(|d| d.len() as u128).collect();
        let days = q.time.counted_days() as u128;
        let sum: u128 = counts.iter().sum();
        put(ConsumptionMeasure::MedianUsageDays, median(counts.clone()));
        // Median of normalized days: exact twice-median avoids rounding before division.
        let mut ordered = counts;
        ordered.sort_unstable();
        if !ordered.is_empty() && days > 0 {
            let n = ordered.len();
            let twice = ordered[(n - 1) / 2] + ordered[n / 2];
            let week = if q.time.calendar.exclude_weekends {
                5
            } else {
                7
            };
            put(
                ConsumptionMeasure::MedianDaysPerWeek,
                ratio(twice * week, 2 * days.max(week)),
            );
        }
        put(ConsumptionMeasure::MeanDailyActive, ratio(sum, days));
        put(
            ConsumptionMeasure::DailyUsageShare,
            ratio(sum, days * users.len() as u128),
        );
    }
    if conversations_complete {
        put(
            ConsumptionMeasure::MedianTurns,
            median(conversations.values().copied().collect()),
        );
        put(
            ConsumptionMeasure::SingleTurnRate,
            ratio(
                conversations.values().filter(|&&n| n == 1).count() as u128,
                conversations.len() as u128,
            ),
        );
    }
    put(
        ConsumptionMeasure::FailureRate,
        failures.and_then(|n| ratio(n, total)),
    );
    let rows = if q.group_by.is_empty() {
        vec![AnalyticsRow {
            dimensions: AnalyticsDimensions::Total,
            values: q
                .measures
                .iter()
                .filter_map(|&m| {
                    let value = match m {
                        ConsumptionMeasure::CompletedTurns => Some(total.to_string()),
                        ConsumptionMeasure::AgentsUsed => Some(agents.len().to_string()),
                        ConsumptionMeasure::ActiveUsers => {
                            users_complete.then(|| users.len().to_string())
                        }
                        ConsumptionMeasure::ObservedConversations => {
                            conversations_complete.then(|| conversations.len().to_string())
                        }
                        ConsumptionMeasure::SingleTurnConversations => {
                            conversations_complete.then(|| {
                                conversations
                                    .values()
                                    .filter(|&&n| n == 1)
                                    .count()
                                    .to_string()
                            })
                        }
                        ConsumptionMeasure::FailedTurns => failures.map(|n| n.to_string()),
                        _ => stats.get(&m).cloned(),
                    };
                    value.map(|v| (m, v))
                })
                .collect(),
            estimates: BTreeMap::new(),
        }]
    } else {
        ranked
            .into_iter()
            .map(|(dimensions, count)| AnalyticsRow {
                dimensions,
                values: BTreeMap::from([(ConsumptionMeasure::CompletedTurns, count.to_string())]),
                estimates: BTreeMap::new(),
            })
            .collect()
    };
    Ok(AnalyticsResult {
        since: q.time.since,
        until: q.time.until,
        timezone: q.time.timezone,
        calendar: q.time.calendar,
        bucket: time_series.then(|| super::interval(&q.time)),
        measures: q.measures.iter().map(|m| m.metadata()).collect(),
        rows,
        truncated,
    })
}

fn tool_result(q: &AnalyticsQuery, data: &[ToolCount]) -> AnalyticsResult {
    use ConsumptionMeasure::*;
    let values = |rows: &[&ToolCount]| {
        let attempts: u128 = rows.iter().map(|r| u128::from(r.attempts)).sum();
        let outcomes = rows.iter().try_fold([0u128; 4], |mut total, row| {
            let values = row.outcomes?;
            for (sum, value) in total.iter_mut().zip(values) {
                *sum += u128::from(value);
            }
            Some(total)
        });
        q.measures
            .iter()
            .filter_map(|&m| {
                let value = match m {
                    ToolAttempts => Some(attempts.to_string()),
                    ToolSuccesses => outcomes.map(|o| o[0].to_string()),
                    ToolFailures => outcomes.map(|o| o[1].to_string()),
                    ToolCancelled => outcomes.map(|o| o[2].to_string()),
                    ToolWaiting => outcomes.map(|o| o[3].to_string()),
                    ToolFailureRate => {
                        outcomes.and_then(|o| super::statistics::ratio(o[1], o[0] + o[1]))
                    }
                    _ => None,
                };
                value.map(|v| (m, v))
            })
            .collect()
    };
    let mut rows: Vec<_> = data.iter().collect();
    rows.sort_by(|a, b| {
        b.attempts
            .cmp(&a.attempts)
            .then_with(|| a.name.cmp(&b.name))
    });
    let total = q.group_by.is_empty();
    AnalyticsResult {
        since: q.time.since,
        until: q.time.until,
        timezone: q.time.timezone,
        calendar: q.time.calendar,
        bucket: None,
        measures: q.measures.iter().map(|m| m.metadata()).collect(),
        truncated: !total && rows.len() > q.limit.unwrap_or(100),
        rows: if total {
            vec![AnalyticsRow {
                dimensions: AnalyticsDimensions::Total,
                values: values(&rows),
                estimates: BTreeMap::new(),
            }]
        } else {
            rows.into_iter()
                .take(q.limit.unwrap_or(100))
                .map(|r| AnalyticsRow {
                    dimensions: AnalyticsDimensions::Tool {
                        name: r.name.clone(),
                    },
                    values: values(&[r]),
                    estimates: BTreeMap::new(),
                })
                .collect()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use uuid::Uuid;

    #[test]
    fn frequencies_keep_user_days_conversations_and_outcomes_distinct() {
        let q: AnalyticsQuery = serde_json::from_value(json!({
            "name":"stats","scope":{"kind":"space","id":Uuid::from_u128(1)},
            "time":{"since":"2026-01-01T00:00:00Z","until":"2026-01-04T00:00:00Z","timezone":"UTC"},
            "measures":["activity.median_usage_days","activity.median_days_per_week","activity.mean_daily_active",
                "activity.daily_usage_share","activity.median_turns_per_conversation","activity.failure_rate","activity.single_turn_rate"]
        })).unwrap();
        let mut rows: Vec<_> = [
            ("alice", "s1", "2026-01-01T00:00:00Z", 0),
            ("alice", "s1", "2026-01-02T00:00:00Z", 0),
            ("bob", "s2", "2026-01-02T00:00:00Z", 1),
        ]
        .into_iter()
        .map(|(user, session, at, failed)| TurnCount {
            start: Some(at.parse().unwrap()),
            user_id: Some(user.into()),
            session_id: Some(session.into()),
            failed: Some(failed),
            delegated: 0,
            space_id: Uuid::from_u128(1),
            agent_instance_id: Uuid::from_u128(2),
            display_name: None,
            latest: at.parse().unwrap(),
            count: 1,
        })
        .collect();
        let result = turn_result(&q, &rows, &[]).unwrap();
        let v = &result.rows[0].values;
        use ConsumptionMeasure::*;
        for (metric, value) in [
            (MedianUsageDays, "1.5"),
            (MedianDaysPerWeek, "1.5"),
            (MeanDailyActive, "1"),
            (DailyUsageShare, "0.5"),
            (MedianTurns, "1.5"),
            (FailureRate, "0.333333"),
            (SingleTurnRate, "0.5"),
        ] {
            assert_eq!(v[&metric], value);
        }
        rows[0].user_id = None;
        rows[1].failed = None;
        let result = turn_result(&q, &rows, &[]).unwrap();
        assert!(!result.rows[0].values.contains_key(&DailyUsageShare));
        assert!(!result.rows[0].values.contains_key(&FailureRate));
        assert_eq!(result.rows[0].values[&MedianTurns], "1.5");
        let empty = turn_result(&q, &[], &[]).unwrap();
        assert_eq!(empty.rows[0].values[&MeanDailyActive], "0");
        assert!(!empty.rows[0].values.contains_key(&MedianUsageDays));
        assert!(!empty.rows[0].values.contains_key(&FailureRate));
    }

    #[test]
    fn tool_outcomes_share_a_population_and_totals_precede_ranking() {
        let mut q: AnalyticsQuery=serde_json::from_value(json!({
            "name":"tools","scope":{"kind":"space","id":Uuid::from_u128(1)},
            "time":{"since":"2026-01-01T00:00:00Z","until":"2026-01-04T00:00:00Z","timezone":"UTC"},
            "measures":["tools.attempts","tools.successes","tools.failures","tools.cancelled","tools.awaiting_human","tools.failure_rate"]
        })).unwrap();
        let mut rows = vec![
            ToolCount {
                name: "search".into(),
                attempts: 4,
                outcomes: Some([1, 1, 1, 1]),
            },
            ToolCount {
                name: "read".into(),
                attempts: 1,
                outcomes: Some([1, 0, 0, 0]),
            },
        ];
        let result = tool_result(&q, &rows);
        assert_eq!(
            result.rows[0].values[&ConsumptionMeasure::ToolAttempts],
            "5"
        );
        assert_eq!(
            result.rows[0].values[&ConsumptionMeasure::ToolFailureRate],
            "0.333333"
        );
        rows[0].outcomes = None;
        assert!(
            !tool_result(&q, &rows).rows[0]
                .values
                .contains_key(&ConsumptionMeasure::ToolFailures)
        );
        q.group_by = vec![AnalyticsGrouping::Tool];
        q.limit = Some(1);
        assert!(tool_result(&q, &rows).truncated);
    }

    #[test]
    fn exact_distinct_agents_and_membership_rankings_precede_limits() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let left = Uuid::from_u128(11);
        let right = Uuid::from_u128(12);
        let zero = Uuid::from_u128(13);
        let latest = "2026-01-02T00:00:00Z".parse().unwrap();
        let rows = vec![
            TurnCount {
                start: None,
                user_id: None,
                session_id: None,
                failed: None,
                delegated: 0,
                space_id: left,
                agent_instance_id: a,
                display_name: Some("Same name".into()),
                latest,
                count: 9_007_199_254_740_993,
            },
            TurnCount {
                start: None,
                user_id: None,
                session_id: None,
                failed: None,
                delegated: 0,
                space_id: right,
                agent_instance_id: a,
                display_name: Some("Same name".into()),
                latest,
                count: 7,
            },
            TurnCount {
                start: None,
                user_id: None,
                session_id: None,
                failed: None,
                delegated: 0,
                space_id: right,
                agent_instance_id: b,
                display_name: Some("Same name".into()),
                latest,
                count: 7,
            },
        ];
        let mut q: AnalyticsQuery = serde_json::from_value(json!({
            "name":"total", "scope":{"kind":"self","organization_id":a},
            "time":{"since":"2026-01-01T00:00:00Z","until":"2026-01-03T00:00:00Z","timezone":"UTC"},
            "measures":["activity.completed_turns","activity.agents_used"]
        }))
        .unwrap();
        let total = turn_result(&q, &rows, &[right, zero]).unwrap();
        assert_eq!(
            total.rows[0].values[&ConsumptionMeasure::CompletedTurns],
            "9007199254741007"
        );
        assert_eq!(total.rows[0].values[&ConsumptionMeasure::AgentsUsed], "2");
        q.measures = vec![ConsumptionMeasure::CompletedTurns];
        q.group_by = vec![AnalyticsGrouping::Agent];
        q.limit = Some(1);
        let ranked = turn_result(&q, &rows, &[right, zero]).unwrap();
        assert!(ranked.truncated);
        assert_eq!(
            ranked.rows[0].values[&ConsumptionMeasure::CompletedTurns],
            "9007199254741000"
        );
        q.group_by = vec![AnalyticsGrouping::Space];
        let teams = turn_result(&q, &rows, &[right, zero]).unwrap();
        assert!(teams.truncated);
        assert!(
            matches!(teams.rows[0].dimensions, AnalyticsDimensions::Space { space_id } if space_id == right)
        );
        assert_eq!(
            teams.rows[0].values[&ConsumptionMeasure::CompletedTurns],
            "14"
        );
        q.limit = Some(5);
        let empty = turn_result(&q, &[], &[right, zero]).unwrap();
        assert_eq!(empty.rows.len(), 2);
        assert!(
            matches!(empty.rows[0].dimensions, AnalyticsDimensions::Space { space_id } if space_id == right)
        );
        assert_eq!(
            empty.rows[1].values[&ConsumptionMeasure::CompletedTurns],
            "0"
        );
        assert!(turn_result(&q, &rows, &[]).unwrap().rows.is_empty());
    }
    #[test]
    fn delegated_turns_stay_agent_activity_but_form_no_conversation() {
        let caller = Uuid::from_u128(2);
        let callee = Uuid::from_u128(3);
        let mut q: AnalyticsQuery = serde_json::from_value(json!({
            "name":"total", "scope":{"kind":"space","id":Uuid::from_u128(1)},
            "time":{"since":"2026-01-01T00:00:00Z","until":"2026-01-02T00:00:00Z","timezone":"UTC"},
            "measures":["activity.completed_turns","activity.agents_used","activity.observed_conversations",
                "activity.single_turn_conversations","activity.median_turns_per_conversation","activity.single_turn_rate"]
        })).unwrap();
        // One parent conversation of two turns; its callee answered once in a child conversation.
        let rows: Vec<_> = [
            (caller, Some("parent"), 2, 0),
            (callee, Some("child"), 1, 1),
            (callee, None, 1, 1),
        ]
        .into_iter()
        .map(|(agent, session, count, delegated)| TurnCount {
            start: Some(q.time.since),
            user_id: Some("alice".into()),
            session_id: session.map(Into::into),
            failed: Some(0),
            delegated,
            space_id: Uuid::from_u128(1),
            agent_instance_id: agent,
            display_name: None,
            latest: q.time.since,
            count,
        })
        .collect();
        use ConsumptionMeasure::*;
        let v = turn_result(&q, &rows, &[]).unwrap().rows[0].values.clone();
        assert_eq!(v[&CompletedTurns], "4");
        assert_eq!(v[&AgentsUsed], "2");
        // A delegated row without a session leaves conversations complete.
        assert_eq!(v[&ObservedConversations], "1");
        assert_eq!(v[&SingleTurnConversations], "0");
        assert_eq!(v[&MedianTurns], "2");
        assert_eq!(v[&SingleTurnRate], "0");
        q.measures = vec![CompletedTurns];
        q.group_by = vec![AnalyticsGrouping::Agent];
        let ranked = turn_result(&q, &rows, &[]).unwrap();
        let callee_turns = ranked.rows.iter().find_map(|r| match r.dimensions {
            AnalyticsDimensions::Agent {
                agent_instance_id, ..
            } if agent_instance_id == callee => Some(r.values[&CompletedTurns].clone()),
            _ => None,
        });
        assert_eq!(callee_turns.as_deref(), Some("2"));
    }

    #[test]
    fn team_counts_preserve_population_zero_buckets_and_missing_attribution() {
        let q: AnalyticsQuery = serde_json::from_value(json!({
            "name":"total", "scope":{"kind":"space","id":Uuid::from_u128(1)},
            "time":{"since":"2026-01-01T00:00:00Z","until":"2026-01-04T00:00:00Z","timezone":"UTC","bucket":null},
            "measures":["activity.completed_turns","activity.active_users","activity.observed_conversations","activity.failed_turns","activity.single_turn_conversations"]
        })).unwrap();
        let mut rows: Vec<_> = [("alice", "first", 2, 1), ("bob", "second", 1, 0)]
            .into_iter()
            .map(|(user, session, count, failed)| TurnCount {
                start: Some(q.time.since),
                user_id: Some(user.into()),
                session_id: Some(session.into()),
                failed: Some(failed),
                delegated: 0,
                space_id: Uuid::from_u128(1),
                agent_instance_id: Uuid::from_u128(2),
                display_name: None,
                latest: q.time.since,
                count,
            })
            .collect();
        let total = turn_result(&q, &rows, &[]).unwrap();
        let v = &total.rows[0].values;
        assert_eq!(v[&ConsumptionMeasure::CompletedTurns], "3");
        assert_eq!(v[&ConsumptionMeasure::ActiveUsers], "2");
        assert_eq!(v[&ConsumptionMeasure::ObservedConversations], "2");
        assert_eq!(v[&ConsumptionMeasure::FailedTurns], "1");
        assert_eq!(v[&ConsumptionMeasure::SingleTurnConversations], "1");
        rows[0].user_id = None;
        rows[0].session_id = None;
        rows[0].failed = None;
        let missing = turn_result(&q, &rows, &[]).unwrap();
        assert_eq!(
            missing.rows[0].values[&ConsumptionMeasure::CompletedTurns],
            "3"
        );
        assert!(
            !missing.rows[0]
                .values
                .contains_key(&ConsumptionMeasure::ActiveUsers)
        );
        assert!(
            !missing.rows[0]
                .values
                .contains_key(&ConsumptionMeasure::ObservedConversations)
        );
        assert!(
            !missing.rows[0]
                .values
                .contains_key(&ConsumptionMeasure::FailedTurns)
        );
        let empty = turn_result(&q, &[], &[]).unwrap();
        assert!(empty.rows[0].values.values().all(|v| v == "0"));
        let mut series_q = q;
        series_q.group_by = vec![AnalyticsGrouping::Time];
        series_q.measures = vec![ConsumptionMeasure::CompletedTurns];
        let series = turn_result(&series_q, &rows, &[]).unwrap();
        assert_eq!(series.rows.len(), 3);
        assert_eq!(
            series.rows[0].values[&ConsumptionMeasure::CompletedTurns],
            "3"
        );
        assert_eq!(
            series.rows[1].values[&ConsumptionMeasure::CompletedTurns],
            "0"
        );
        assert!(!series.truncated);
    }
}
