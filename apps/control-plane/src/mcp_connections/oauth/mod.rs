// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Personal credentials owned by Control Plane; runtimes receive access tokens only.
mod http;
mod protocol;
mod service;
mod store;
pub(crate) use http::routes;
pub(super) use service::access_token;
pub use store::purge_subject;
pub(crate) use store::{admit, expire, invalidate};

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum OAuthFlow {
    AuthorizationCode,
    IdJag,
}

/// Local attestation binds confidential credentials to the issuer, client and resource.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OAuthClientBinding {
    pub space_id: Uuid,
    pub credential_binding: String,
    pub resource: String,
    pub issuer: String,
    pub client_id: String,
    pub secret_env: String,
}
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkforceClient {
    pub issuer: String,
    pub client_id: String,
    pub secret_env: String,
}
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OAuthSettings {
    /// Absolute Control Plane API base on the frontend origin, including its ingress path.
    pub public_base_url: String,
    #[serde(default)]
    pub clients: Vec<OAuthClientBinding>,
    pub workforce: Option<WorkforceClient>,
}
#[derive(Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct OAuthGrantReference {
    pub grant_id: Uuid,
    pub configuration_id: Uuid,
}
#[derive(Clone, Serialize, Deserialize)]
struct Grant {
    access_token: Option<String>,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_at: chrono::DateTime<chrono::Utc>,
    workforce_id: Option<Uuid>,
}

fn unavailable() -> AppError {
    AppError::problem(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        "mcp_oauth_unavailable",
        "MCP authorization is unavailable.",
    )
}
fn required() -> AppError {
    AppError::problem(
        axum::http::StatusCode::CONFLICT,
        "mcp_oauth_connection_required",
        "Connect your account to use this MCP connection.",
    )
}
fn invalid_grant() -> AppError {
    AppError::problem(
        axum::http::StatusCode::FORBIDDEN,
        "mcp_oauth_invalid_grant",
        "The MCP issuer rejected the grant.",
    )
}
fn denied() -> AppError {
    AppError::problem(
        axum::http::StatusCode::FORBIDDEN,
        "mcp_oauth_denied",
        "MCP authorization was denied.",
    )
}
fn settings(s: &crate::api::AppState) -> AppResult<&OAuthSettings> {
    s.agent_catalog.mcp_oauth.as_ref().ok_or_else(unavailable)
}
impl OAuthSettings {
    pub fn validate(&self) -> anyhow::Result<()> {
        let public = protocol::url(&self.public_base_url, true)
            .map_err(|_| anyhow::anyhow!("Invalid MCP OAuth public base URL"))?;
        let local = public.scheme() == "http";
        anyhow::ensure!(
            !self.public_base_url.contains('?'),
            "MCP OAuth base URL must not have a query"
        );
        let mut names = std::collections::HashSet::new();
        for binding in &self.clients {
            anyhow::ensure!(
                names.insert(&binding.credential_binding) && !binding.credential_binding.is_empty(),
                "Duplicate MCP OAuth binding"
            );
            protocol::url(&binding.resource, local)
                .map_err(|_| anyhow::anyhow!("Invalid MCP OAuth resource"))?;
            validate_client(
                &binding.issuer,
                &binding.client_id,
                &binding.secret_env,
                local,
            )?;
        }
        if let Some(client) = &self.workforce {
            validate_client(&client.issuer, &client.client_id, &client.secret_env, local)?;
        }
        Ok(())
    }
    fn callback_url(&self) -> String {
        format!(
            "{}/mcp-oauth/callback",
            self.public_base_url.trim_end_matches('/')
        )
    }
    fn return_url(&self, path: &str) -> AppResult<String> {
        if !path.starts_with('/')
            || path.starts_with("//")
            || path.contains('\\')
            || path.bytes().any(|b| b <= 32 || b == 127)
            || path.len() > 2048
        {
            return Err(denied());
        }
        let base = protocol::url(&self.public_base_url, true)?;
        Ok(format!("{}{path}", base.origin().ascii_serialization()))
    }
}
fn validate_client(issuer: &str, client: &str, secret: &str, local: bool) -> anyhow::Result<()> {
    protocol::url(issuer, local).map_err(|_| anyhow::anyhow!("Invalid MCP OAuth issuer"))?;
    anyhow::ensure!(
        !client.is_empty() && client.len() <= 256 && !issuer.contains('?'),
        "Invalid MCP OAuth client"
    );
    anyhow::ensure!(
        secret
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
            && secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_'),
        "Invalid MCP OAuth secret reference"
    );
    Ok(())
}
fn secret(name: &str) -> AppResult<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .ok_or_else(unavailable)
}
fn resource_secret(s: &OAuthSettings, connection: &super::Connection) -> AppResult<Option<String>> {
    let super::McpAuthentication::Oauth {
        issuer,
        client_id,
        credential_binding,
        ..
    } = &connection.configuration.authentication
    else {
        return Err(denied());
    };
    credential_binding
        .as_ref()
        .map(|name| {
            let binding = s
                .clients
                .iter()
                .find(|b| {
                    b.space_id == connection.space_id
                        && &b.credential_binding == name
                        && b.resource == connection.configuration.url
                        && &b.issuer == issuer
                        && &b.client_id == client_id
                })
                .ok_or_else(denied)?;
            secret(&binding.secret_env)
        })
        .transpose()
}

pub(super) fn validate_configuration(
    s: &crate::api::AppState,
    organization: Uuid,
    c: &super::McpConfiguration,
) -> AppResult<()> {
    let super::McpAuthentication::Oauth {
        flow,
        issuer,
        client_id,
        credential_binding,
        ..
    } = &c.authentication
    else {
        return Ok(());
    };
    let cfg = settings(s)?;
    if !s.auth.enabled() {
        return Err(denied());
    }
    let public = protocol::url(&cfg.public_base_url, true)?;
    let local = public.scheme() == "http" && c.allow_insecure_http;
    protocol::url(&c.url, local)?;
    protocol::url(issuer, local)?;
    if let Some(name) = credential_binding
        && !cfg.clients.iter().any(|b| {
            b.space_id == organization
                && &b.credential_binding == name
                && b.resource == c.url
                && &b.issuer == issuer
                && &b.client_id == client_id
        })
    {
        return Err(denied());
    }
    if *flow == OAuthFlow::IdJag && (credential_binding.is_none() || cfg.workforce.is_none()) {
        return Err(denied());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
