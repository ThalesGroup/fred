// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the process assistant, served to its runtime as native MCP. A call is
//! bound to one process assistant conversation of the person it acts for, and so
//! to the one draft that conversation edits; editing also needs Write right now.

use std::sync::Arc;

use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};
use fred_business_process::process::{
    self as bp, EditRefusal, ProcessDiagnostic, ProcessOperation, ProcessScope,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{assistant::PLATFORM_ROLE, project, team, truncate};
use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::{self, Delegation},
    business_process::mcp::{decode, json, protocol_error, tool, tool_error, transport_config},
    domain::{Permission, SpaceKind},
    error::{AppError, AppResult},
    extract::{ApiPath, ApiQuery},
};

/// Agents and documents listed to the assistant, at most.
const MAX_LISTED: i64 = 200;

#[derive(Deserialize)]
struct Query {
    #[serde(flatten)]
    delegation: Delegation,
    session_id: Option<Uuid>,
    /// Sent by runtimes for every native process service; unused here.
    #[serde(default)]
    #[allow(dead_code)]
    can_update_workspace: bool,
}

#[derive(Clone)]
struct Bound {
    space: Uuid,
    person: String,
    session: Uuid,
    /// The agent named by a delegated call.
    agent: Option<Uuid>,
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
        .route_service("/spaces/{space_id}/process-assistant/mcp", service)
        .route_layer(axum::middleware::from_fn_with_state(state, bind))
}

async fn bind(
    State(state): State<AppState>,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<Query>,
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
    let agent = match query.delegation.agent.as_deref().map(Uuid::parse_str) {
        None => None,
        Some(Ok(agent)) => Some(agent),
        Some(Err(_)) => {
            return AppError::Unprocessable("Invalid bound agent.".into()).into_response();
        }
    };
    parts.extensions.insert(Bound {
        space,
        person,
        session,
        agent,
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
struct ReadProcess {}

/// Give `operations`, or `yaml` only when the draft is empty.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct EditProcess {
    /// The `revision` read_process returned; a newer draft refuses the edit.
    base_revision: i32,
    /// Applied in order, all or nothing; at most 100.
    #[serde(default)]
    operations: Option<Vec<ProcessOperation>>,
    /// The whole process text, accepted only on an empty draft.
    #[serde(default)]
    #[schema(max_length = 100000)]
    yaml: Option<String>,
}

#[derive(Serialize)]
struct ListedAgent {
    /// What an activity's `agent` writes.
    reference: String,
    /// What an `agents` entry's `team_agent` writes, for a team agent.
    #[serde(skip_serializing_if = "Option::is_none")]
    logical_name: Option<String>,
    name: String,
    description: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ListedDocument {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
struct ProcessRead {
    scope: ProcessScope,
    revision: i32,
    yaml: String,
    valid: bool,
    diagnostics: Vec<ProcessDiagnostic>,
    /// Agents an activity can name here.
    agents: Vec<ListedAgent>,
    /// The project's documents, for `document:<id>` inputs; empty in a team.
    documents: Vec<ListedDocument>,
    format_reference: &'static str,
}

#[derive(Serialize)]
struct ProcessEdited {
    revision: i32,
    valid: bool,
    /// Every remaining error and warning, with its path and the closest valid values.
    diagnostics: Vec<ProcessDiagnostic>,
    /// What the edit changed; the conversation shows it to the person.
    changes: bp::DraftChanges,
}

/// The draft a conversation edits, with its space.
struct Linked {
    tx: Transaction<'static, Postgres>,
    space: crate::domain::Space,
    definition: Option<Uuid>,
}

impl Linked {
    fn scope(&self) -> ProcessScope {
        if self.definition.is_some() {
            ProcessScope::Team
        } else {
            ProcessScope::Project
        }
    }

    /// Current text and revision, locked when about to be replaced.
    async fn draft(&mut self, lock: bool) -> AppResult<(String, i32)> {
        let sql = match (self.definition.is_some(), lock) {
            (true, false) => {
                "select draft_yaml, draft_revision from process_definition
                 where id = $1 and space_id = $2 and archived_at is null"
            }
            (true, true) => {
                "select draft_yaml, draft_revision from process_definition
                 where id = $1 and space_id = $2 and archived_at is null for update"
            }
            (false, false) => {
                "select draft_yaml, draft_revision from process_instance
                 where $1::uuid is null and space_id = $2"
            }
            (false, true) => {
                "select draft_yaml, draft_revision from process_instance
                 where $1::uuid is null and space_id = $2 for update"
            }
        };
        sqlx::query_as(sql)
            .bind(self.definition)
            .bind(self.space.id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(AppError::NotFound)
    }
}

/// Opens the conversation's draft for its person, with Write on its space now.
async fn open(state: &AppState, bound: &Bound) -> AppResult<Linked> {
    let mut tx = state.pool.begin().await?;
    let link: Option<(Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "select c.definition_id, c.project_space_id from process_conversation c
         join session_metadata m on m.session_id = c.session_id
         join agent_instance a on a.agent_instance_id = m.agent_instance_id
         where c.session_id = $1 and m.space_id = $2 and m.user_id = $3
           and m.deletion_id is null and a.platform_role = $4
           and ($5::uuid is null or a.agent_instance_id = $5)
         for share of m",
    )
    .bind(bound.session)
    .bind(bound.space)
    .bind(&bound.person)
    .bind(PLATFORM_ROLE)
    .bind(bound.agent)
    .fetch_optional(&mut *tx)
    .await?;
    let (definition, _) = link.ok_or(AppError::NotFound)?;
    let space =
        authorization::authorize(&mut *tx, &bound.person, bound.space, Permission::Write).await?;
    crate::lifecycle::store::require_active(&mut *tx, space.id).await?;
    Ok(Linked {
        tx,
        space,
        definition,
    })
}

/// Enabled agents of the team, and of the project in a project, as an activity
/// names them. A project lists its team's agents only to a person who reads
/// the team: placement is not a grant.
async fn agents(
    conn: &mut PgConnection,
    person: &str,
    space: &crate::domain::Space,
) -> AppResult<Vec<ListedAgent>> {
    let spaces: Vec<Uuid> = match (space.kind, space.parent_id) {
        (SpaceKind::Project, Some(team)) => {
            authorization::readable_path(&mut *conn, person, &[team], None)
                .await?
                .into_iter()
                .chain([space.id])
                .collect()
        }
        _ => vec![space.id],
    };
    let rows: Vec<(SpaceKind, String, String, Option<String>)> = sqlx::query_as(
        "select s.kind, a.logical_name, a.display_name, coalesce(a.tuning->>'role', a.description)
         from agent_instance a join space s on s.id = a.space_id
         join agent_template_policy policy
             on policy.template_id = a.template_id and policy.organization_id = $2
         where a.space_id = any($1) and a.enabled and a.platform_role is null
         order by array_position($1, a.space_id), a.logical_name limit $3",
    )
    .bind(&spaces)
    .bind(space.organization)
    .bind(MAX_LISTED)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(kind, logical, name, description)| ListedAgent {
            logical_name: (kind != SpaceKind::Project).then(|| logical.clone()),
            reference: format!(
                "{}/{logical}",
                if kind == SpaceKind::Project {
                    "project"
                } else {
                    "team"
                }
            ),
            name,
            description: description.map(|d| truncate(&d, 200)),
        })
        .collect())
}

fn refused(refusal: EditRefusal) -> AppResult<Value> {
    Err(AppError::Unprocessable(
        serde_json::to_string(&refusal).map_err(|e| AppError::Internal(e.into()))?,
    ))
}

impl Server {
    async fn dispatch(&self, name: &str, args: Value, bound: &Bound) -> AppResult<Value> {
        match name {
            "read_process" => {
                let _: ReadProcess = decode(args)?;
                let mut linked = open(&self.state, bound).await?;
                let (yaml, revision) = linked.draft(false).await?;
                let report = bp::parse_process(&yaml, linked.scope());
                let agents = agents(&mut linked.tx, &bound.person, &linked.space).await?;
                let documents: Vec<ListedDocument> = if linked.definition.is_none() {
                    sqlx::query_as(
                        "select id, name from document where space_id = $1 and purpose = 'source'
                         and session_id is null and deletion_id is null order by name limit $2",
                    )
                    .bind(linked.space.id)
                    .bind(MAX_LISTED)
                    .fetch_all(&mut *linked.tx)
                    .await?
                } else {
                    Vec::new()
                };
                linked.tx.commit().await?;
                json(ProcessRead {
                    scope: if linked.definition.is_some() {
                        ProcessScope::Team
                    } else {
                        ProcessScope::Project
                    },
                    revision,
                    valid: report.is_valid(),
                    diagnostics: report.diagnostics,
                    yaml,
                    agents,
                    documents,
                    format_reference: bp::FORMAT_REFERENCE,
                })
            }
            "edit_process" => {
                let input: EditProcess = decode(args)?;
                let mut linked = open(&self.state, bound).await?;
                let (current, revision) = linked.draft(true).await?;
                if revision != input.base_revision {
                    return Err(AppError::Conflict(format!(
                        "The draft is now at revision {revision}: call read_process and redo the change on the new text."
                    )));
                }
                let scope = linked.scope();
                let outcome = match (input.operations, input.yaml) {
                    (Some(operations), None) => bp::apply_operations(&current, scope, &operations),
                    (None, Some(yaml)) => bp::write_whole(&current, &yaml, scope),
                    _ => {
                        return Err(AppError::Unprocessable(
                            "Give either operations or yaml.".into(),
                        ));
                    }
                };
                let outcome = match outcome {
                    Ok(outcome) => outcome,
                    Err(refusal) => return refused(refusal),
                };
                let draft_revision = match linked.definition {
                    Some(id) => {
                        team::write_draft(
                            &mut linked.tx,
                            linked.space.id,
                            id,
                            revision,
                            &outcome.yaml,
                            &outcome.report,
                            &bound.person,
                        )
                        .await?
                    }
                    None => {
                        project::write_draft(
                            &mut linked.tx,
                            linked.space.id,
                            revision,
                            &outcome.yaml,
                        )
                        .await?
                    }
                };
                linked.tx.commit().await?;
                json(ProcessEdited {
                    revision: draft_revision,
                    valid: outcome.report.is_valid(),
                    diagnostics: outcome.report.diagnostics,
                    changes: outcome.changes,
                })
            }
            _ => Err(AppError::NotFound),
        }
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
                tool::<ReadProcess>(
                    "read_process",
                    "Read the process draft this conversation edits: its YAML text and revision, its errors and warnings, the agents its activities can name, the project's documents, and the format reference with the edit operations.",
                )?,
                tool::<EditProcess>(
                    "edit_process",
                    "Save a change to the draft at base_revision: targeted operations (set, add, remove, move) on key paths, or a whole text on an empty draft. Refused only when the text cannot be read, a path names nothing or a key is unknown (with the closest valid names). Otherwise saved, returning every remaining error and warning.",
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
mod tests {
    use super::*;

    #[test]
    fn edit_arguments_are_strict_and_located() {
        let ok: EditProcess = decode(serde_json::json!({
            "base_revision": 3,
            "operations": [{"op": "set", "path": "name", "value": "Offre"}]
        }))
        .unwrap();
        assert_eq!(ok.base_revision, 3);
        let error = decode::<EditProcess>(serde_json::json!({
            "base_revision": 3,
            "operations": [{"op": "rename", "path": "name"}]
        }))
        .err()
        .unwrap();
        assert!(error.to_string().contains("operations[0]"), "{error}");
        assert!(
            decode::<EditProcess>(serde_json::json!({"base_revision": 1, "extra": 1})).is_err()
        );
    }

    #[test]
    fn a_refusal_reaches_the_model_with_its_rule_and_suggestions() {
        let refusal = bp::apply_operations(
            "schema: 2\nkey: a\nname: A\nroles: []\nphases: []\n",
            ProcessScope::Team,
            &[serde_json::from_value(
                serde_json::json!({"op": "set", "path": "phasse", "value": []}),
            )
            .unwrap()],
        )
        .err()
        .unwrap();
        let result = serde_json::to_value(tool_error(refused(refusal).err().unwrap())).unwrap();
        assert_eq!(result["isError"], true);
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("unknown_key"), "{text}");
        assert!(text.contains("phases"), "{text}");
    }

    #[test]
    fn tools_publish_their_argument_schemas() {
        let read = tool::<ReadProcess>("read_process", "r").unwrap();
        let edit = tool::<EditProcess>("edit_process", "e").unwrap();
        assert_eq!(read.name, "read_process");
        let schema = serde_json::to_value(&edit.input_schema).unwrap();
        assert!(
            schema["properties"]["base_revision"].is_object(),
            "{schema}"
        );
        assert!(schema["properties"]["operations"].is_object(), "{schema}");
    }
}
