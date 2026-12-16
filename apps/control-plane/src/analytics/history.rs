// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Native activity aggregates. Runtime owns facts and anonymous daily retention;
//! Control Plane owns scope, visibility and the authorized read snapshot.
use super::models::*;
use crate::{
    auth::CurrentUser,
    error::AppResult,
    sessions::usage::read::{UsageScope, collective_spaces, organization_spaces},
};
use sqlx::PgConnection;
use std::collections::BTreeMap;

#[derive(sqlx::FromRow)]
struct Row {
    dimensions: Option<sqlx::types::Json<serde_json::Value>>,
    values: sqlx::types::Json<BTreeMap<ConsumptionMeasure, String>>,
    lost: bool,
    incomplete: bool,
}

pub(super) async fn read(
    conn: &mut PgConnection,
    scope: &UsageScope<'_>,
    user: &CurrentUser,
    q: &AnalyticsQuery,
) -> AppResult<AnalyticsResult> {
    // A Control Plane-only installation can serve its own journal/catalogue
    // before native runtime migrations exist. Never turn this absence into zero.
    let source_available: bool = sqlx::query_scalar(
        "select to_regclass('runtime.analytics_activity') is not null and to_regclass('runtime.analytics_activity_daily') is not null"
    ).fetch_one(&mut *conn).await?;
    if !source_available {
        return Ok(AnalyticsResult {
            since: q.time.since,
            until: q.time.until,
            timezone: q.time.timezone,
            calendar: q.time.calendar,
            bucket: (q.group_by == [AnalyticsGrouping::Time]).then(|| super::interval(&q.time)),
            measures: q.measures.iter().map(|m| m.metadata()).collect(),
            rows: Vec::new(),
            truncated: false,
            availability: q
                .measures
                .iter()
                .map(|&m| (m, AnalyticsAvailability::UnavailableSource))
                .collect(),
        });
    }
    let (id, subject, team, sql) = match scope {
        UsageScope::Person {
            subject,
            organization,
        } => (
            *organization,
            Some(*subject),
            false,
            concat!(
                "with scoped as (",
                organization_spaces!("$1"),
                ")",
                include_str!("history.sql")
            ),
        ),
        UsageScope::Space { id, team } => (
            *id,
            None,
            *team,
            concat!(
                "with scoped as (",
                collective_spaces!("$1", "$3"),
                ")",
                include_str!("history.sql")
            ),
        ),
    };
    let grouping = match q.group_by.first() {
        None => "total",
        Some(AnalyticsGrouping::Time) => "time",
        Some(AnalyticsGrouping::Agent) => "agent",
        Some(AnalyticsGrouping::Skill) => "skill",
        Some(AnalyticsGrouping::Space) => "space",
        Some(AnalyticsGrouping::Tool) => "tool",
        Some(AnalyticsGrouping::Capability) => "capability",
        _ => return Err(super::invalid("Unsupported activity grouping")),
    };
    let kind = match q.measures[0].reader() {
        ReaderKind::Turns => "turn",
        ReaderKind::Skills => "skill",
        ReaderKind::Tools => "tool",
        _ => return Err(super::invalid("Unsupported activity measure")),
    };
    let members: Vec<uuid::Uuid> = if grouping == "space" {
        crate::authorization::memberships(&mut *conn, &user.uid)
            .await?
            .into_iter()
            .filter(|(space, _)| {
                space.organization_id == id && space.kind != crate::domain::SpaceKind::Organization
            })
            .map(|(space, _)| space.id)
            .collect()
    } else {
        Vec::new()
    };
    let limit = if grouping == "time" {
        super::MAX_POINTS
    } else {
        q.limit.unwrap_or(100)
    };
    let data: Vec<Row> = sqlx::query_as(sql)
        .bind(id)
        .bind(subject)
        .bind(team)
        .bind(q.time.since)
        .bind(q.time.until)
        .bind(q.time.excluded_dates())
        .bind(kind)
        .bind(grouping)
        .bind(super::interval(&q.time).as_str())
        .bind(limit as i64 + 1)
        .bind(members)
        .bind(q.time.counted_days() as i64)
        .bind(if q.time.calendar.exclude_weekends {
            5_i64
        } else {
            7_i64
        })
        .fetch_all(conn)
        .await?;
    let lost = data.first().is_some_and(|r| r.lost);
    let incomplete = data.first().is_some_and(|r| r.incomplete);
    let retained = |m| {
        subject.is_some()
            || matches!(
                m,
                ConsumptionMeasure::ToolAgentsUsed
                    | ConsumptionMeasure::ToolActiveUsers
                    | ConsumptionMeasure::AgentsUsed
                    | ConsumptionMeasure::ActiveUsers
                    | ConsumptionMeasure::ObservedConversations
                    | ConsumptionMeasure::SingleTurnConversations
                    | ConsumptionMeasure::MedianUsageDays
                    | ConsumptionMeasure::MedianDaysPerWeek
                    | ConsumptionMeasure::MeanDailyActive
                    | ConsumptionMeasure::DailyUsageShare
                    | ConsumptionMeasure::MedianTurns
                    | ConsumptionMeasure::SingleTurnRate
            )
    };
    let availability = q
        .measures
        .iter()
        .filter_map(|&m| {
            if incomplete {
                Some((m, AnalyticsAvailability::UnavailableIncompleteActivity))
            } else if retained(m) {
                Some((m, AnalyticsAvailability::RetainedConversations))
            } else if lost {
                Some((m, AnalyticsAvailability::UnavailableAfterPurge))
            } else {
                None
            }
        })
        .collect();
    let truncated = data.iter().filter(|r| r.dimensions.is_some()).count() > limit;
    let rows = data
        .into_iter()
        .filter(|r| r.dimensions.is_some())
        .take(limit)
        .map(|row| {
            Ok(AnalyticsRow {
                dimensions: serde_json::from_value(row.dimensions.map(|d| d.0).unwrap_or_default())
                    .map_err(anyhow::Error::from)?,
                values: row
                    .values
                    .0
                    .into_iter()
                    .filter(|(m, _)| {
                        q.measures.contains(m) && !incomplete && (!lost || retained(*m))
                    })
                    .collect(),
                estimates: BTreeMap::new(),
            })
        })
        .collect::<AppResult<_>>()?;
    Ok(AnalyticsResult {
        since: q.time.since,
        until: q.time.until,
        timezone: q.time.timezone,
        calendar: q.time.calendar,
        bucket: (grouping == "time").then(|| super::interval(&q.time)),
        measures: q.measures.iter().map(|m| m.metadata()).collect(),
        rows,
        truncated,
        availability,
    })
}
