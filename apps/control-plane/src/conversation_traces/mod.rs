// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Organization diagnostic inventory. Execution admission remains owned by the
//! resolver; trace ingestion only checks immutable session/runtime provenance.
//!
//! Capture is opt-in per organization. Diagnostic access and owner consent do not
//! change execution authority or the existing lifecycle erasure boundary.
mod consent;
mod ingest;
mod inspect;
pub mod models;
mod policy;
mod stop;

use crate::{
    api::AppState,
    authorization,
    authorization::RuntimeCaller,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::AdmittedUser,
    roles::SpacePermission,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use chrono::{DateTime, Utc};
use models::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

#[derive(utoipa::OpenApi)]
#[openapi(components(schemas(TraceCatalogSort, TraceConsentFilter, TraceMaskedKind)))]
struct TraceApi;

pub fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::with_openapi(<TraceApi as utoipa::OpenApi>::openapi())
        .merge(policy::routes())
        .merge(ingest::routes())
        .merge(consent::routes())
        .merge(inspect::routes())
        .merge(stop::routes())
        .layer(axum::middleware::from_fn(
            |request: axum::extract::Request, next: axum::middleware::Next| async {
                let mut response = next.run(request).await;
                response.headers_mut().insert(
                    header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("no-store"),
                );
                response
            },
        ))
}

#[derive(Clone, sqlx::FromRow)]
struct Conversation {
    session_id: Uuid,
    user_id: String,
    space_id: Uuid,
    organization_id: Uuid,
    runtime_id: String,
    agent_display_name: String,
    title: Option<String>,
}
async fn conversation(pool: &PgPool, session: Uuid) -> AppResult<Conversation> {
    sqlx::query_as("select m.session_id,m.user_id,m.space_id,s.organization_id,m.runtime_id,
        m.agent_display_name,m.title from session_metadata m
        join space s on s.id=m.space_id join space o on o.id=s.organization_id
        where m.session_id=$1 and m.deletion_id is null and s.deletion_id is null and o.deletion_id is null")
        .bind(session).fetch_optional(pool).await?.ok_or(AppError::NotFound)
}
async fn observer(s: &AppState, actor: &str, organization: Uuid) -> AppResult<()> {
    authorization::authorize_organization(
        &s.pool,
        actor,
        organization,
        SpacePermission::ObserveOrganization,
    )
    .await?;
    Ok(())
}

/// Boundary inspection requires an entry in the existing diagnostic catalogue.
async fn require_visible<'e>(ex: impl sqlx::PgExecutor<'e>, session: Uuid) -> AppResult<()> {
    let visible: bool = sqlx::query_scalar(
        "select exists(
            select 1 from conversation_trace
            where session_id=$1 and not retired and expires_at>clock_timestamp()
        ) or exists(
            select 1 from conversation_trace_consent
            where session_id=$1 and cutoff is not null and expires_at>clock_timestamp()
        )",
    )
    .bind(session)
    .fetch_one(ex)
    .await?;
    if visible {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}
fn wire<T: Serialize>(value: T) -> AppResult<Value> {
    serde_json::to_value(value).map_err(|e| AppError::Internal(e.into()))
}
fn decode<T: serde::de::DeserializeOwned>(value: Value) -> AppResult<T> {
    serde_json::from_value(value).map_err(|e| AppError::Internal(e.into()))
}
fn valid_id(value: &str, length: usize) -> bool {
    !value.is_empty()
        && !matches!(value, "." | "..")
        && value.len() <= length
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}
fn conflict() -> AppError {
    AppError::Conflict("trace_capture_no_longer_writable".into())
}

#[derive(Clone, sqlx::FromRow)]
struct Consent {
    version: Uuid,
    cutoff: Option<Value>,
    title: Option<String>,
    incidents: Value,
}
async fn consent(pool: &PgPool, session: Uuid) -> AppResult<Option<Consent>> {
    Ok(sqlx::query_as(
        "select version,case when expires_at>clock_timestamp() then cutoff end as cutoff,title,case when expires_at>clock_timestamp() then incidents else '[]'::jsonb end as incidents from conversation_trace_consent where session_id=$1",
    )
    .bind(session)
    .fetch_optional(pool)
    .await?)
}
fn grant(c: Option<&Consent>) -> AppResult<Option<TraceConsentGrant>> {
    c.filter(|c| c.cutoff.is_some())
        .map(|c| {
            Ok(TraceConsentGrant {
                grant_id: c.version.to_string(),
                cutoff: decode(c.cutoff.clone().unwrap_or(Value::Null))?,
            })
        })
        .transpose()
}
fn covers(c: Option<&Consent>, exchange: &str, rank: i64) -> bool {
    c.and_then(|c| c.cutoff.as_ref()).is_some_and(|cutoff| {
        cutoff["exchange_id"].as_str() == Some(exchange)
            || cutoff["first_rank"].as_i64().is_some_and(|end| rank < end)
    })
}

static HTTP: std::sync::LazyLock<Result<reqwest::Client, reqwest::Error>> =
    std::sync::LazyLock::new(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(3))
            .timeout(std::time::Duration::from_secs(15))
            .build()
    });
async fn runtime_read(
    s: &AppState,
    c: &Conversation,
    headers: &HeaderMap,
    suffix: &str,
    params: &[(&str, String)],
) -> AppResult<Value> {
    let source = s
        .agent_catalog
        .runtime_catalog_sources
        .iter()
        .find(|v| v.enabled && v.runtime_id == c.runtime_id)
        .ok_or_else(|| AppError::Unavailable("Trace runtime unavailable".into()))?;
    let authorization = headers
        .get(header::AUTHORIZATION)
        .ok_or(AppError::Forbidden)?;
    let client = HTTP
        .as_ref()
        .map_err(|_| AppError::Unavailable("Trace runtime unavailable".into()))?;
    let url = format!(
        "{}/agents/sessions/{}/{}",
        source.base_url.trim_end_matches('/'),
        c.session_id,
        suffix
    );
    let mut response = client
        .get(url)
        .header(header::AUTHORIZATION, authorization)
        .query(params)
        .send()
        .await
        .map_err(|_| AppError::Unavailable("Trace runtime unavailable".into()))?;
    if response.status() == StatusCode::FORBIDDEN || response.status() == StatusCode::UNAUTHORIZED {
        return Err(AppError::Forbidden);
    }
    if !response.status().is_success() {
        return Err(AppError::Unavailable("Trace evidence unavailable".into()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| AppError::Unavailable("Trace evidence unavailable".into()))?
    {
        if body.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err(AppError::Unprocessable("Trace response too large".into()));
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body)
        .map_err(|_| AppError::Unavailable("Invalid trace response".into()))
}

#[cfg(test)]
mod tests;
