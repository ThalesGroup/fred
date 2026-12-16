// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{OAuthFlow, OAuthGrantReference, denied, service, settings, store};
use crate::{
    api::AppState,
    authorization::{self, Delegation, RuntimeCaller},
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    mcp_connections::{Connection, McpAuthentication},
    onboarding::AdmittedUser,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

const NO_STORE: [(header::HeaderName, &str); 2] = [
    (header::CACHE_CONTROL, "no-store"),
    (header::REFERRER_POLICY, "no-referrer"),
];
pub(crate) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list_mcp_oauth_connections))
        .routes(routes!(
            start_mcp_oauth_connection,
            disconnect_mcp_oauth_connection
        ))
        .routes(routes!(mcp_oauth_callback))
        .routes(routes!(mcp_oauth_credential))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    agent_instance_id: Option<Uuid>,
}
#[derive(Serialize, ToSchema)]
pub struct McpOAuthConnection {
    pub connection_id: Uuid,
    pub display_name: String,
    pub flow: OAuthFlow,
    pub connected: bool,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct McpOAuthStart {
    pub return_path: String,
}
#[derive(Serialize, ToSchema)]
pub struct McpOAuthRedirect {
    pub authorization_url: String,
}
async fn allowed(
    s: &AppState,
    user: &crate::auth::CurrentUser,
    space: Uuid,
    selection: &Selection,
) -> AppResult<Vec<Connection>> {
    if user.is_workload() {
        return Err(denied());
    }
    let connections = if let Some(agent) = selection.agent_instance_id {
        let bindings = crate::agent_instances::person_mcp_bindings(s, user, space, agent).await?;
        let owner = authorization::authorize(&s.pool, &user.uid, space, Permission::Read)
            .await?
            .organization;
        let mut connections = Vec::new();
        for binding in bindings {
            if let crate::mcp_connections::McpBinding::Connection { connection_id, .. } = binding {
                connections.push(super::super::store::get(&s.pool, owner, connection_id).await?);
            }
        }
        connections
    } else {
        authorization::authorize_organization(&s.pool, &user.uid, space, Permission::Manage)
            .await?;
        super::super::store::list(&s.pool, space).await?
    };
    Ok(connections
        .into_iter()
        .filter(|c| {
            matches!(
                c.configuration.authentication,
                McpAuthentication::Oauth { .. }
            )
        })
        .collect())
}
async fn selected(
    s: &AppState,
    user: &crate::auth::CurrentUser,
    space: Uuid,
    selection: &Selection,
    id: Uuid,
) -> AppResult<Connection> {
    allowed(s, user, space, selection)
        .await?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or(crate::error::AppError::NotFound)
}
#[utoipa::path(get,path="/spaces/{space_id}/mcp-oauth/connections",params(("space_id"=Uuid,Path),("agent_instance_id"=Option<Uuid>,Query)),responses((status=200,body=[McpOAuthConnection]),(status=403,body=crate::error::ErrorBody)))]
async fn list_mcp_oauth_connections(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(selection): ApiQuery<Selection>,
) -> AppResult<impl IntoResponse> {
    let mut connections = Vec::new();
    for c in allowed(&s, &user, space, &selection).await? {
        let McpAuthentication::Oauth { flow, .. } = c.configuration.authentication else {
            continue;
        };
        let connected = service::connected(&s, &c, &user.uid).await;
        connections.push(McpOAuthConnection {
            connection_id: c.id,
            display_name: c.display_name,
            flow,
            connected,
        });
    }
    Ok((NO_STORE, Json(connections)))
}
fn cookie(s: &AppState, state: &str, value: &str, expire: bool) -> AppResult<String> {
    let url = super::protocol::url(&settings(s)?.callback_url(), true)?;
    let secure = url.scheme() == "https";
    let prefix = if secure { "__Secure-" } else { "" };
    Ok(format!(
        "{prefix}mcp-oauth-{state}={value}; Path={}; Max-Age={}; HttpOnly; SameSite=Lax{}",
        url.path(),
        if expire { 0 } else { 600 },
        if secure { "; Secure" } else { "" }
    ))
}
#[utoipa::path(post,path="/spaces/{space_id}/mcp-oauth/connections/{connection_id}",params(("space_id"=Uuid,Path),("connection_id"=Uuid,Path),("agent_instance_id"=Option<Uuid>,Query)),request_body=McpOAuthStart,responses((status=200,body=McpOAuthRedirect),(status=403,body=crate::error::ErrorBody)))]
async fn start_mcp_oauth_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(selection): ApiQuery<Selection>,
    ApiJson(body): ApiJson<McpOAuthStart>,
) -> AppResult<Response> {
    let c = selected(&s, &user, space, &selection, id).await?;
    let (authorization_url, state, browser) = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        service::start(&s, &c, &user, &body.return_path),
    )
    .await
    .map_err(|_| super::unavailable())??;
    let cookie = cookie(&s, &state, &browser, false)?;
    Ok((
        NO_STORE,
        [(header::SET_COOKIE, cookie)],
        Json(McpOAuthRedirect { authorization_url }),
    )
        .into_response())
}
#[utoipa::path(delete,path="/spaces/{space_id}/mcp-oauth/connections/{connection_id}",params(("space_id"=Uuid,Path),("connection_id"=Uuid,Path),("agent_instance_id"=Option<Uuid>,Query)),responses((status=204),(status=403,body=crate::error::ErrorBody)))]
async fn disconnect_mcp_oauth_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(selection): ApiQuery<Selection>,
) -> AppResult<impl IntoResponse> {
    let c = selected(&s, &user, space, &selection, id).await?;
    let mut tx = s.pool.begin().await?;
    crate::spaces::lock_organization_id(&mut tx, c.space_id).await?;
    store::disconnect(&mut tx, &c, &user.uid).await?;
    tx.commit().await?;
    Ok((StatusCode::NO_CONTENT, NO_STORE))
}
#[derive(Deserialize)]
struct CallbackQuery {
    state: String,
    code: Option<String>,
    iss: Option<String>,
}
#[utoipa::path(get, path="/mcp-oauth/callback", security(()), params(
    ("state"=String, Query, description="One-use browser-bound callback state"),
    ("code"=Option<String>, Query),
    ("iss"=Option<String>, Query),
    ("error"=Option<String>, Query, description="Provider error code; ignored and never reflected"),
    ("error_description"=Option<String>, Query, description="Ignored; never reflected"),
    ("error_uri"=Option<String>, Query, description="Ignored; never followed or reflected")
), responses((status=303),(status=400,body=crate::error::ErrorBody)))]
async fn mcp_oauth_callback(
    State(s): State<AppState>,
    ApiQuery(query): ApiQuery<CallbackQuery>,
    headers: HeaderMap,
) -> Response {
    if query.state.len() != 43
        || !query
            .state
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return (
            NO_STORE,
            AppError::BadRequest("MCP connection expired.".into()),
        )
            .into_response();
    }
    let Ok(clear) = cookie(&s, &query.state, "", true) else {
        return (
            NO_STORE,
            AppError::BadRequest("MCP connection unavailable.".into()),
        )
            .into_response();
    };
    let name = clear.split('=').next().unwrap_or_default();
    let browser = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|value| {
            value
                .split(';')
                .filter_map(|s| s.trim().split_once('='))
                .find(|(k, _)| *k == name)
                .map(|(_, v)| v)
        });
    let outcome = if let Some(browser) = browser.filter(|s| s.len() == 43) {
        tokio::time::timeout(
            std::time::Duration::from_secs(20),
            service::finish(
                &s,
                &query.state,
                browser,
                query.code.as_deref(),
                query.iss.as_deref(),
            ),
        )
        .await
        .ok()
        .and_then(Result::ok)
    } else {
        None
    };
    match outcome {
        Some(url) => (NO_STORE, [(header::SET_COOKIE, clear)], Redirect::to(&url)).into_response(),
        None => (
            NO_STORE,
            [(header::SET_COOKIE, clear)],
            AppError::BadRequest("MCP connection failed. Close this window and reconnect.".into()),
        )
            .into_response(),
    }
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CredentialRequest {
    grant_id: Uuid,
    configuration_id: Uuid,
    rejected_access_token: Option<String>,
}
#[derive(Serialize, ToSchema)]
struct CredentialReply {
    access_token: String,
    expires_at: chrono::DateTime<chrono::Utc>,
}
#[utoipa::path(post,path="/mcp-oauth/credentials/{connection_id}",params(("connection_id"=Uuid,Path),("person"=String,Query),("run"=String,Query),("agent"=String,Query)),request_body=CredentialRequest,responses((status=200,body=CredentialReply),(status=403,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody)))]
async fn mcp_oauth_credential(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(id): ApiPath<Uuid>,
    ApiQuery(delegation): ApiQuery<Delegation>,
    ApiJson(body): ApiJson<CredentialRequest>,
) -> AppResult<impl IntoResponse> {
    if !caller.is_workload() || delegation.person.is_none() {
        return Err(denied());
    }
    let person = delegation.subject(&s, &caller)?;
    if body
        .rejected_access_token
        .as_ref()
        .is_some_and(|s| s.len() > 32768)
    {
        return Err(denied());
    }
    // This identity is not proof of selection. The trusted workload enforces its
    // immutable admission and local run limits before calling with this reference.
    let owner: Option<Uuid>=sqlx::query_scalar("select organization_id from mcp_oauth_grant where id=$1 and connection_id=$2 and person=$3 and configuration_id=$4")
        .bind(body.grant_id).bind(id).bind(person).bind(body.configuration_id).fetch_optional(&s.pool).await?;
    let c = super::super::store::get(&s.pool, owner.ok_or_else(super::required)?, id).await?;
    let reference = OAuthGrantReference {
        grant_id: body.grant_id,
        configuration_id: body.configuration_id,
    };
    let (access_token, expires_at) = service::access_token(
        &s,
        &c,
        person,
        Some(&reference),
        body.rejected_access_token.as_deref(),
    )
    .await?;
    Ok((
        NO_STORE,
        Json(CredentialReply {
            access_token,
            expires_at,
        }),
    ))
}
