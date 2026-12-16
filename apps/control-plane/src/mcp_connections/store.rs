// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{Connection, McpBinding, SOURCE_ID};
use crate::{
    agents::AgentTemplateSummary,
    error::{AppError, AppResult},
};
use serde_json::Value;
use sqlx::{PgConnection, types::Json};
use std::collections::BTreeMap;
use uuid::Uuid;

/// The configuration and, when its current configuration has been tested, the observation.
const CONNECTION: &str = "select c.*,case when o.state<>'not_observed' then c.revision end as observation_revision,
    coalesce(o.state,'not_observed') as observation_state,o.error_code,o.observed_by,o.checked_at,o.last_success_at,
    coalesce(o.observed_tools,'[]') as observed_tools
    from mcp_connection c left join mcp_connection_observation o on o.connection_id=c.id";

pub(super) async fn get<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
    id: Uuid,
) -> AppResult<Connection> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{CONNECTION} where c.id=$1 and c.space_id=$2"
    )))
    .bind(id)
    .bind(space_id)
    .fetch_optional(ex)
    .await?
    .ok_or(AppError::NotFound)
}

pub(super) async fn list<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
) -> AppResult<Vec<Connection>> {
    Ok(sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{CONNECTION} where c.space_id=$1 order by c.logical_name"
    )))
    .bind(space_id)
    .fetch_all(ex)
    .await?)
}

pub(super) async fn update_offer(conn: &mut PgConnection, value: &Connection) -> AppResult<()> {
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised,connection_id)
        values($1,$2,'1',$3,$4,$5) on conflict(source_id,capability_id) do update set
        descriptor=excluded.descriptor, advertised=excluded.advertised")
        .bind(SOURCE_ID).bind(value.capability_id()).bind(value.descriptor())
        .bind(value.available()).bind(value.id).execute(conn).await?;
    Ok(())
}

/// Read the offer projection maintained in the same transaction as each connection
/// mutation. Template pickers never need observed/published tool contracts.
pub(crate) async fn available_offers<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
) -> AppResult<Vec<BTreeMap<String, Value>>> {
    let rows: Vec<Json<BTreeMap<String, Value>>> = sqlx::query_scalar(
        "select o.descriptor from capability_offer o join mcp_connection c on c.id=o.connection_id join space s on s.id=c.space_id where o.source_id=$1 and c.space_id=$2 and s.deletion_id is null and o.advertised order by o.capability_id")
        .bind(SOURCE_ID).bind(space_id).fetch_all(ex).await?;
    Ok(rows.into_iter().map(|row| row.0).collect())
}

/// One request can share this lightweight projection across all its templates.
/// Final admission still checks the selected connections in its SQL snapshot.
pub(crate) fn extend_template(
    template: &mut AgentTemplateSummary,
    offers: &[BTreeMap<String, Value>],
) {
    if template.supports_managed_mcp && template.supports_capabilities {
        template.available_capabilities.extend_from_slice(offers);
    }
}

/// Resolve in the admission snapshot. Caller has checked the same selection's
/// organization/local policy. Network discovery never occurs in this transaction.
pub(crate) async fn bindings(
    conn: &mut PgConnection,
    space_id: Uuid,
    credentials: &[super::McpCredentialBinding],
    selected: &[String],
    knowledge_flow_url: Option<&str>,
    private_person: Option<&str>,
) -> AppResult<Vec<McpBinding>> {
    let mut result = Vec::new();
    if selected.iter().any(|id| id == super::TABULAR_CAPABILITY_ID) {
        result.push(McpBinding::KnowledgeFlowTabular {
            url: super::tabular_endpoint(knowledge_flow_url).map_err(|_| {
                AppError::Unavailable("Knowledge Flow Tabular is not configured.".into())
            })?,
        });
    }
    for id in selected.iter().filter(|id| id.starts_with("managed-mcp:")) {
        let key = id
            .strip_prefix("managed-mcp:")
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or_else(|| crate::agents::enablement::not_enabled(id))?;
        let connection = get(&mut *conn, space_id, key).await?;
        if !connection.available()
            || connection
                .configuration
                .validate(space_id, credentials)
                .is_err()
        {
            return Err(crate::agents::enablement::not_enabled(id));
        }
        let oauth_grant = if matches!(
            connection.configuration.authentication,
            super::McpAuthentication::Oauth { .. }
        ) {
            if let Some(person) = private_person {
                super::oauth::admit(conn, &connection, person).await?
            } else {
                None
            }
        } else {
            None
        };
        result.push(McpBinding::Connection {
            oauth_grant,
            connection_id: key,
            capability_id: id.clone(),
            revision: connection.revision,
            display_name: connection.display_name,
            configuration: Box::new(connection.configuration.0),
            tools: connection.published_tools.0,
        });
    }
    Ok(result)
}
