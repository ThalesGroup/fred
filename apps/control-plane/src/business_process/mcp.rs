// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Internal MCP uses the same operations as REST. HTTP identity and space are
//! bound before tool dispatch; no tool can manufacture a human decision.
use super::{
    access::{self, Query},
    *,
};
use crate::{
    api::AppState,
    auth::CurrentUser,
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiPath, ApiQuery},
};
use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde_json::{Map, Value};
use std::sync::Arc;

#[derive(Clone)]
struct Bound {
    space: Uuid,
    caller: CurrentUser,
    query: Arc<Query>,
}

pub fn routes(state: AppState) -> Router {
    let server = Server {
        state: state.clone(),
    };
    let service = StreamableHttpService::new(
        move || Ok(server.clone()),
        Arc::new(NeverSessionManager::default()),
        transport_config(),
    );
    Router::new()
        .route_service("/spaces/{space_id}/business-process/mcp", service)
        .route_layer(axum::middleware::from_fn_with_state(state, bind))
}

pub(crate) fn transport_config() -> StreamableHttpServerConfig {
    let mut config = StreamableHttpServerConfig::default()
        .enforce_origin_validation()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(1024 * 1024);
    // The chart and Fred runtimes address this native service by its exact DNS
    // name. Keep rmcp's loopback hosts; this internal endpoint accepts no browser
    // Origin. Never extend the allowlist from request Host/Forwarded values.
    config.allowed_hosts.push("control-plane-backend".into());
    config
}

async fn bind(
    State(state): State<AppState>,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<Query>,
    request: Request,
    next: Next,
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
    if let Err(error) = query.delegation.subject(&state, &caller) {
        return error.into_response();
    }
    parts.extensions.insert(Bound {
        space,
        caller,
        query: Arc::new(query),
    });
    let mut response = next.run(Request::from_parts(parts, body)).await;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

/// The query of a native tool service bound to one conversation.
#[derive(Deserialize)]
pub(crate) struct ConversationQuery {
    #[serde(flatten)]
    delegation: crate::authorization::Delegation,
    session_id: Option<Uuid>,
    /// Sent by runtimes for every native process service; unused here.
    #[serde(default)]
    #[allow(dead_code)]
    can_update_workspace: bool,
}

/// A native tool call bound to a conversation of the person the runtime acts for. Tools
/// check that the conversation is theirs, in `space`, before using it.
#[derive(Clone)]
pub(crate) struct Conversation {
    pub space: Uuid,
    pub person: String,
    pub session: Uuid,
    /// The authenticated caller, whose token must stay current during a copy.
    pub caller: CurrentUser,
}

/// Authenticates the runtime and binds the person and conversation before dispatch.
pub(crate) async fn bind_conversation(
    State(state): State<AppState>,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<ConversationQuery>,
    request: Request,
    next: Next,
) -> Response {
    let (mut parts, body) = request.into_parts();
    let caller: CurrentUser = match state
        .auth
        .authenticate_runtime(crate::auth::bearer(&parts))
        .await
    {
        Ok(caller) => caller,
        Err(error) => return error.into_response(),
    };
    let person = match query.delegation.subject(&state, &caller) {
        Ok(person) => person.to_owned(),
        Err(error) => return error.into_response(),
    };
    let Some(session) = query.session_id else {
        return AppError::Unprocessable("A bound conversation is required.".into()).into_response();
    };
    parts.extensions.insert(Conversation {
        space,
        person,
        session,
        caller,
    });
    let mut response = next.run(Request::from_parts(parts, body)).await;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

#[derive(Clone)]
struct Server {
    state: AppState,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ResolveEvidence {
    document_ids: Vec<Uuid>,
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
        .map_err(|error| invalid(format!("Invalid tool arguments at {error}")))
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

impl Server {
    async fn dispatch(&self, name: &str, args: Value, bound: &Bound) -> AppResult<Value> {
        let permission = if name == "update_workspace" {
            Permission::Write
        } else {
            Permission::Read
        };
        let mut a = access::open(
            &self.state,
            &bound.caller,
            &bound.query,
            bound.space,
            permission,
            false,
        )
        .await?;
        let result = match name {
            "resolve_evidence" => {
                let input: ResolveEvidence = decode(args)?;
                serde_json::json!({"result":workspace_store::resolve_sources(&mut a,&input.document_ids).await?})
            }
            "validate_workspace" => json(
                workspace_store::preview(
                    &mut a,
                    &decode::<WorkspaceDefinitionInput>(args)?.definition,
                )
                .await?
                .validation,
            )?,
            "preview_workspace" => json(
                workspace_store::preview(
                    &mut a,
                    &decode::<WorkspaceDefinitionInput>(args)?.definition,
                )
                .await?,
            )?,
            "list_workspace_definitions" => {
                let _: Empty = decode(args)?;
                serde_json::json!({"result":workspace_store::definitions(&mut a).await?})
            }
            "read_workspace" => {
                let _: Empty = decode(args)?;
                serde_json::json!({"result":workspace_store::detail(&mut a,false).await?})
            }
            "update_workspace" => {
                json(workspace_store::update(&mut a, decode(args)?, true).await?)?
            }
            _ => return Err(AppError::NotFound),
        };
        a.tx.commit().await?;
        Ok(result)
    }
}

impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult {
            tools: vec![
                tool::<ResolveEvidence>(
                    "resolve_evidence",
                    "Resolve up to 100 accessible Resources documents or currently published Wiki file copies to their actual UUID, name, space and SHA-256 version. Wiki copies are framework sources only, never workspace evidence. Obtain copy IDs from wiki_list_pages after human Wiki publication; private attachments and proposals are excluded. Missing entries are unavailable.",
                )?,
                tool::<WorkspaceDefinitionInput>(
                    "validate_workspace",
                    "Validate a declarative workspace framework and report source availability; this does not certify interpretation.",
                )?,
                tool::<WorkspaceDefinitionInput>(
                    "preview_workspace",
                    "Preview framework folders, Wiki projections, questions and source binding before human adoption.",
                )?,
                tool::<Empty>(
                    "list_workspace_definitions",
                    "List accessible published workspace framework procedures.",
                )?,
                tool::<Empty>(
                    "read_workspace",
                    "Read the project's adopted framework, current facts, guidance and authenticated decisions.",
                )?,
                tool::<UpdateWorkspace>(
                    "update_workspace",
                    "Save workspace draft contributions at the expected revision. Human context selection, responsibility assignments, adopted answers, validated evidence and decisions cannot be changed.",
                )?,
            ],
            ..Default::default()
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let bound = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|parts| parts.extensions.get::<Bound>())
            .cloned()
            .ok_or_else(protocol_error)?;
        let args = Value::Object(request.arguments.unwrap_or_default());
        let result = match self.dispatch(&request.name, args, &bound).await {
            Ok(value) => CallToolResult::structured(value),
            Err(error) => tool_error(error),
        };
        Ok(result.into())
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    fn workspace_arguments(view: &str) -> Value {
        serde_json::json!({"definition": {
            "schema_version":1,"id":"test","version":1,"title":"Test",
            "sources":[],"contexts":[],"roles":[],"case_fields":[],"documents":[],
            "guidance":[],"questions":[],
            "workspace":{"origin":"proposal","references":[],"folders":[],"pages":[{
                "id":"review","title":"Review","sections":[{"id":"result","title":"Result","view":view}]
            }]}
        }})
    }

    #[test]
    fn invalid_arguments_identify_the_field_and_expected_value() {
        let error = decode::<WorkspaceDefinitionInput>(workspace_arguments("decision"))
            .err()
            .unwrap();
        let envelope = serde_json::to_value(tool_error(error)).unwrap();
        assert_eq!(envelope["isError"], true);
        let body: Value =
            serde_json::from_str(envelope["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["status"], 422);
        let message = body["message"].as_str().unwrap();
        assert!(
            message.contains("definition.workspace.pages[0].sections[0].view"),
            "{message}"
        );
        assert!(message.contains("unknown variant `decision`"), "{message}");
        assert!(message.contains("`decisions`"), "{message}");
        assert!(decode::<WorkspaceDefinitionInput>(workspace_arguments("decisions")).is_ok());
        let error = decode::<ResolveEvidence>(serde_json::json!({"document_ids":["not-a-uuid"]}))
            .err()
            .unwrap();
        assert!(error.to_string().contains("document_ids[0]"));
    }

    #[test]
    fn text_and_view_remain_a_localized_business_validation_error() {
        let mut args = workspace_arguments("decisions");
        args["definition"]["workspace"]["pages"][0]["sections"][0]["text"] =
            Value::String("Notes".into());
        let input = decode::<WorkspaceDefinitionInput>(args).unwrap();
        let validation = validate_workspace(&input.definition);
        assert!(
            validation
                .errors
                .iter()
                .any(|issue| issue.code == "invalid_section"
                    && issue.path == "workspace.pages[0].sections[0]"
                    && issue.message.contains("exactly one of text or view"))
        );
    }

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
        let service = StreamableHttpService::new(
            || Ok(Handshake),
            Arc::new(NeverSessionManager::default()),
            transport_config(),
        );
        let mut request = Request::post("/mcp")
            .header("host", host)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream");
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        let request = request.body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"host-check","version":"1"}}}"#)).unwrap();
        Router::new()
            .route_service("/mcp", service)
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
