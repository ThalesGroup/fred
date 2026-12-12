// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Plumbing shared by the native MCP services that Control Plane serves to agent
//! runtimes: transport, runtime authentication and binding, tool schemas and results.
//!
//! Each service uses the same operations as its REST routes. The runtime and the
//! person it acts for are authenticated before any tool dispatch, and what a tool may
//! use (space, person, conversation) is bound to the request, never read from the
//! model's arguments. No tool can manufacture a human decision.

use std::sync::Arc;

use axum::{
    Router,
    extract::{Request, State},
    http::request::Parts,
    middleware::Next,
    response::{IntoResponse, Response},
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{CallToolResponse, CallToolResult, ContentBlock, Tool},
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::Delegation,
    error::{AppError, AppResult},
    extract::{ApiPath, ApiQuery},
};

pub(crate) fn transport_config() -> StreamableHttpServerConfig {
    let mut config = StreamableHttpServerConfig::default()
        .enforce_origin_validation()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(1024 * 1024);
    // The chart and Fred runtimes address these native services by their exact DNS
    // name. Keep rmcp's loopback hosts; these internal endpoints accept no browser
    // Origin. Never extend the allowlist from request Host/Forwarded values.
    config.allowed_hosts.push("control-plane-backend".into());
    config
}

/// A stateless native service at `path`; the caller adds its binding layer.
pub(crate) fn service<S>(path: &str, server: S) -> Router
where
    S: ServerHandler + Clone + Send + Sync + 'static,
{
    let service = StreamableHttpService::new(
        move || Ok(server.clone()),
        Arc::new(NeverSessionManager::default()),
        transport_config(),
    );
    Router::new().route_service(path, service)
}

/// Authenticates the runtime and the person it acts for (the delegated subject, or the
/// caller itself), then runs the service with what `bind` derives from them available
/// to its tools. A refusal is answered before any dispatch; replies are never cached.
pub(crate) async fn bind_runtime<B: Clone + Send + Sync + 'static>(
    state: &AppState,
    delegation: &Delegation,
    request: Request,
    next: Next,
    bind: impl FnOnce(CurrentUser, String) -> AppResult<B>,
) -> Response {
    let (mut parts, body) = request.into_parts();
    let caller = match state
        .auth
        .authenticate_runtime(crate::auth::bearer(&parts))
        .await
    {
        Ok(caller) => caller,
        Err(error) => return error.into_response(),
    };
    let bound = delegation
        .subject(state, &caller)
        .map(str::to_owned)
        .and_then(|person| bind(caller, person));
    match bound {
        Ok(bound) => parts.extensions.insert(bound),
        Err(error) => return error.into_response(),
    };
    let mut response = next.run(Request::from_parts(parts, body)).await;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

/// What the binding layer put on the request of this tool call.
pub(crate) fn bound<B: Clone + Send + Sync + 'static>(
    context: &RequestContext<RoleServer>,
) -> Result<B, ErrorData> {
    context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<B>())
        .cloned()
        .ok_or_else(protocol_error)
}

/// The query of a native tool service bound to one conversation.
#[derive(Deserialize)]
pub(crate) struct ConversationQuery {
    #[serde(flatten)]
    delegation: Delegation,
    session_id: Option<Uuid>,
    /// Sent by runtimes for every native service; only the business-process
    /// workspace service reads it.
    #[serde(default)]
    #[allow(dead_code)]
    can_update_workspace: bool,
}

/// A native tool call bound to a conversation of the person the runtime acts for.
/// Tools check that the conversation is theirs, in `space`, before using it.
#[derive(Clone)]
pub(crate) struct Conversation {
    pub space: Uuid,
    pub person: String,
    pub session: Uuid,
    /// The agent named by a delegated call, as the runtime asserted it.
    pub agent: Option<String>,
    /// The authenticated caller, whose token must stay current during a write.
    pub caller: CurrentUser,
}

/// Binds the person and the conversation before dispatch.
pub(crate) async fn bind_conversation(
    State(state): State<AppState>,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<ConversationQuery>,
    request: Request,
    next: Next,
) -> Response {
    let agent = query.delegation.agent.clone();
    bind_runtime(
        &state,
        &query.delegation,
        request,
        next,
        |caller, person| {
            Ok(Conversation {
                space,
                person,
                session: query.session_id.ok_or_else(|| {
                    AppError::Unprocessable("A bound conversation is required.".into())
                })?,
                agent,
                caller,
            })
        },
    )
    .await
}

pub(crate) fn protocol_error() -> ErrorData {
    ErrorData::internal_error("Internal tool error", None)
}

/// Utoipa is the contract owner for both interfaces. MCP uses JSON Schema local
/// definitions instead of OpenAPI component references; fields are never mirrored.
pub(crate) fn tool<T: ToSchema>(
    name: &'static str,
    description: &'static str,
) -> Result<Tool, ErrorData> {
    let mut value = serde_json::to_value(T::schema()).map_err(|_| protocol_error())?;
    let mut definitions = Vec::new();
    T::schemas(&mut definitions);
    let defs: Map<String, Value> = definitions
        .into_iter()
        .map(|(name, schema)| serde_json::to_value(schema).map(|value| (name, value)))
        .collect::<Result<_, _>>()
        .map_err(|_| protocol_error())?;
    let object = value.as_object_mut().ok_or_else(protocol_error)?;
    if !defs.is_empty() {
        object.insert("$defs".into(), Value::Object(defs));
    }
    fn references(value: &mut Value) {
        match value {
            Value::Object(object) => {
                for (key, value) in object {
                    if key == "$ref" {
                        if let Some(reference) = value
                            .as_str()
                            .and_then(|s| s.strip_prefix("#/components/schemas/"))
                        {
                            *value = Value::String(format!("#/$defs/{reference}"));
                        }
                    } else {
                        references(value);
                    }
                }
            }
            Value::Array(values) => {
                for value in values {
                    references(value);
                }
            }
            _ => {}
        }
    }
    references(&mut value);
    let Value::Object(schema) = value else {
        return Err(protocol_error());
    };
    Ok(Tool::new(name, description, schema))
}

pub(crate) fn decode<T: serde::de::DeserializeOwned>(value: Value) -> AppResult<T> {
    serde_path_to_error::deserialize(value)
        .map_err(|error| AppError::Unprocessable(format!("Invalid tool arguments at {error}")))
}

pub(crate) fn json(value: impl Serialize) -> AppResult<Value> {
    serde_json::to_value(value).map_err(|e| AppError::Internal(e.into()))
}

pub(crate) fn tool_error(error: AppError) -> CallToolResult {
    // Use REST's public detail and classification, never the internal error chain.
    let message = error.client_message();
    let status = error.into_response().status().as_u16();
    CallToolResult::error(vec![ContentBlock::text(
        serde_json::json!({"status": status, "message": message}).to_string(),
    )])
}

/// A tool's outcome as the model reads it: its structured result, or REST's error.
pub(crate) fn reply(result: AppResult<Value>) -> CallToolResponse {
    match result {
        Ok(value) => CallToolResult::structured(value),
        Err(error) => tool_error(error),
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    #[test]
    fn internal_tool_errors_never_expose_their_cause() {
        let result = serde_json::to_value(tool_error(AppError::Internal(anyhow::anyhow!(
            "private database details"
        ))))
        .unwrap();
        let body: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"status":500,"message":"internal error"})
        );
    }

    #[derive(Clone)]
    struct Handshake;
    impl ServerHandler for Handshake {}

    // Exercise the HTTP transport, not just the allowlist's contents. This is
    // independent of authentication, which remains in the outer bind middleware.
    async fn initialize(host: &str, origin: Option<&str>) -> StatusCode {
        let mut request = Request::post("/mcp")
            .header("host", host)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream");
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        let request = request.body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"host-check","version":"1"}}}"#)).unwrap();
        service("/mcp", Handshake)
            .oneshot(request)
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn native_mcp_accepts_service_and_loopback_hosts_only() {
        for host in [
            "control-plane-backend:8222",
            "localhost:8222",
            "127.0.0.1:8222",
            "[::1]:8222",
        ] {
            assert_eq!(initialize(host, None).await, StatusCode::OK, "{host}");
        }
        for host in [
            "attacker.example",
            "control-plane-backend.attacker.example",
            "0.0.0.0:8222",
        ] {
            assert_eq!(
                initialize(host, None).await,
                StatusCode::FORBIDDEN,
                "{host}"
            );
        }
        assert_eq!(
            initialize(
                "control-plane-backend:8222",
                Some("https://attacker.example")
            )
            .await,
            StatusCode::FORBIDDEN
        );
    }
}
