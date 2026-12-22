// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the process assistant, served to its runtime as native MCP. A call is
//! bound to one process assistant conversation of the person it acts for, and so
//! to the one draft that conversation edits; editing also needs Write right now.

use axum::Router;
use fred_business_process::process::{
    self as bp, EditRefusal, ProcessDiagnostic, ProcessOperation, ProcessScope,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, ListToolsResult, PaginatedRequestParams,
        ServerCapabilities, ServerConfig,
    },
    service::RequestContext,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{assistant::PLATFORM_ROLE, project, team, truncate};
use crate::{
    api::AppState,
    authorization,
    domain::{Permission, SpaceKind},
    error::{AppError, AppResult},
    mcp::{Conversation, bind_conversation, bound, decode, json, reply, service, tool},
};

/// Agents and documents listed to the assistant, at most.
const MAX_LISTED: i64 = 200;

pub fn routes(state: AppState) -> Router {
    service(
        "/spaces/{space_id}/process-assistant/mcp",
        Server {
            state: state.clone(),
        },
    )
    .route_layer(axum::middleware::from_fn_with_state(
        state,
        bind_conversation,
    ))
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
    /// Exists but waits, disabled, for its Engagement to be validated on its
    /// page; it serves once validated.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    awaiting_validation: bool,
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
    /// Every phase, activity and checkpoint with the number people see, its name
    /// and the path an edit names it by.
    outline: Vec<bp::OutlineEntry>,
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
    /// What the edit changed, and the references it fixed; the conversation shows
    /// the changes to the person.
    changes: bp::DraftChanges,
    /// The outline after the edit: numbers follow the new order.
    outline: Vec<bp::OutlineEntry>,
}

fn outline(report: &bp::ProcessReport) -> Vec<bp::OutlineEntry> {
    report
        .definition
        .as_ref()
        .map(bp::outline)
        .unwrap_or_default()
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
async fn open(state: &AppState, bound: &Conversation) -> AppResult<Linked> {
    let agent = match bound.agent.as_deref().map(Uuid::parse_str).transpose() {
        Ok(agent) => agent,
        Err(_) => return Err(AppError::Unprocessable("Invalid bound agent.".into())),
    };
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
    .bind(agent)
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
    let rows: Vec<(SpaceKind, String, String, Option<String>, bool)> = sqlx::query_as(
        concat!("select s.kind, a.logical_name, a.display_name, coalesce(a.tuning->>'role', a.description),
                not a.enabled
         from agent_instance a join space s on s.id = a.space_id
         join organization_resource_activation policy
             on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $2 and ", crate::activation_audience_sql!("$4"), "
         where a.space_id = any($1) and a.platform_role is null
           and (a.enabled or a.usage_validated_at is null)
         order by array_position($1, a.space_id), a.logical_name limit $3"),
    )
    .bind(&spaces)
    .bind(space.organization)
    .bind(MAX_LISTED)
    .bind(space.id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(kind, logical, name, description, awaiting_validation)| ListedAgent {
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
                awaiting_validation,
            },
        )
        .collect())
}

fn refused(refusal: EditRefusal) -> AppResult<Value> {
    Err(AppError::Unprocessable(
        serde_json::to_string(&refusal).map_err(|e| AppError::Internal(e.into()))?,
    ))
}

impl Server {
    async fn dispatch(&self, name: &str, args: Value, bound: &Conversation) -> AppResult<Value> {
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
                    outline: outline(&report),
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
                    outline: outline(&outcome.report),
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
                    "Read the process draft this conversation edits: its outline (every phase and activity with the number people see, such as phase 3 or activity 3.1, every checkpoint, each with its name and the key path to edit it by), its YAML text and revision, its errors and warnings, the agents its activities can name, the project's documents, and the format reference with the edit operations.",
                )?,
                tool::<EditProcess>(
                    "edit_process",
                    "Save a change to the draft at base_revision: targeted operations (set, add, remove, move, and add_checkpoint after X before Y for a checkpoint between two phases or activities) on key paths, or a whole text on an empty draft. Refused only when the text cannot be read, a path names nothing or a key is unknown (with the closest valid names). Otherwise saved, returning every remaining error and warning, the changes with the references an edit fixed, and the new outline.",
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
        let bound: Conversation = bound(&context)?;
        let args = Value::Object(request.arguments.unwrap_or_default());
        Ok(reply(self.dispatch(&request.name, args, &bound).await))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::tool_error;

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
