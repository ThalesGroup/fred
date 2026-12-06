// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Internal MCP uses the same operations as REST. HTTP identity and space are
//! bound before tool dispatch; no tool can nominate, submit or decide a review.
use super::{
    access::{self, Query},
    store, *,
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

fn transport_config() -> StreamableHttpServerConfig {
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

#[derive(Clone)]
struct Server {
    state: AppState,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ListCases {
    limit: Option<i64>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ReadCase {
    case_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct UpdateCaseReview {
    case_id: Uuid,
    review_id: Uuid,
    request: UpdateReview,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct StartCaseReview {
    case_id: Uuid,
    request: StartReview,
}

fn protocol_error() -> ErrorData {
    ErrorData::internal_error("Internal tool error", None)
}

/// Utoipa is the contract owner for both interfaces. MCP uses JSON Schema local
/// definitions instead of OpenAPI component references; fields are never mirrored.
fn tool<T: ToSchema>(name: &'static str, description: &'static str) -> Result<Tool, ErrorData> {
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

fn decode<T: serde::de::DeserializeOwned>(value: Value) -> AppResult<T> {
    serde_json::from_value(value).map_err(|_| invalid("Invalid tool arguments."))
}
fn json(value: impl Serialize) -> AppResult<Value> {
    serde_json::to_value(value).map_err(|e| AppError::Internal(e.into()))
}

impl Server {
    async fn dispatch(&self, name: &str, args: Value, bound: &Bound) -> AppResult<Value> {
        let permission = if matches!(name, "create_case" | "update_review" | "start_new_review") {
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
            "validate_method" => json(validate_method(&decode::<ValidateMethod>(args)?.method))?,
            "preview_review" => json(preview(&decode::<PreviewRequest>(args)?))?,
            "list_methods" => {
                let _: Empty = decode(args)?;
                serde_json::json!({"result": store::methods(&mut a).await?})
            }
            "list_cases" => {
                let input: ListCases = decode(args)?;
                serde_json::json!({"result": store::cases(&mut a, input.limit.unwrap_or(100)).await?})
            }
            "create_case" => json(store::create(&mut a, decode(args)?).await?)?,
            "read_case" => {
                let input: ReadCase = decode(args)?;
                json(store::detail(&mut a, input.case_id, false).await?)?
            }
            "update_review" => {
                let input: UpdateCaseReview = decode(args)?;
                json(store::update(&mut a, input.case_id, input.review_id, input.request).await?)?
            }
            "start_new_review" => {
                let input: StartCaseReview = decode(args)?;
                json(store::start(&mut a, input.case_id, input.request).await?)?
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
                tool::<ValidateMethod>(
                    "validate_method",
                    "Validate a method definition without publishing it.",
                )?,
                tool::<PreviewRequest>(
                    "preview_review",
                    "Preview review readiness. A preview never records a decision.",
                )?,
                tool::<Empty>(
                    "list_methods",
                    "List valid published procedure methods in the bound space.",
                )?,
                tool::<ListCases>(
                    "list_cases",
                    "List the bound space's shared cases (at most 100).",
                )?,
                tool::<CreateCase>(
                    "create_case",
                    "Create a case from a current published method; reuse request_id on retry.",
                )?,
                tool::<ReadCase>(
                    "read_case",
                    "Read a shared case, its review history and decision.",
                )?,
                tool::<UpdateCaseReview>(
                    "update_review",
                    "Edit a preparing review using its expected revision. Evidence requires shared document IDs and catalogue SHA-256 versions.",
                )?,
                tool::<StartCaseReview>(
                    "start_new_review",
                    "Start a new review, preserve inputs and clear analysis; abandon a previous undecided review.",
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
            Err(error) => {
                // Preserve the existing REST classification across MCP's HTTP
                // 200 tool-error envelope. No SQL or provider detail is exposed.
                let status = error.into_response().status().as_u16();
                CallToolResult::error(vec![ContentBlock::text(
                    serde_json::json!({"status": status}).to_string(),
                )])
            }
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
