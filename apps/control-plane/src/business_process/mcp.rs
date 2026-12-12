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
    mcp::{bind_runtime, bound, decode, json, reply, service, tool},
};
use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, ListToolsResult, PaginatedRequestParams,
        ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
struct Bound {
    space: Uuid,
    caller: CurrentUser,
    query: Arc<Query>,
}

pub fn routes(state: AppState) -> Router {
    service(
        "/spaces/{space_id}/business-process/mcp",
        Server {
            state: state.clone(),
        },
    )
    .route_layer(axum::middleware::from_fn_with_state(state, bind))
}

async fn bind(
    State(state): State<AppState>,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<Query>,
    request: Request,
    next: Next,
) -> Response {
    let query = Arc::new(query);
    let bound = query.clone();
    bind_runtime(&state, &query.delegation, request, next, |caller, _| {
        Ok(Bound {
            space,
            caller,
            query: bound,
        })
    })
    .await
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
        let bound: Bound = bound(&context)?;
        let args = Value::Object(request.arguments.unwrap_or_default());
        Ok(reply(self.dispatch(&request.name, args, &bound).await))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::tool_error;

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
}
