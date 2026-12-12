// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the `project_process` capability, served as native MCP to any agent
//! that carries it. A call is bound to a conversation of the person it acts for,
//! and the process is the one of the conversation's space: a team agent used in a
//! project works on that project's process. Reading needs Read; filing a document
//! needs Write now, as for the person. Linking stays a person's decision: the chat's
//! approval card links with the person's own token through the process actions
//! route, then `propose_deliverable_link` only reports what became of the link.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};
use fred_business_process::process::{
    self as bp, ActionKind, Activity, ActivityStatus, GateType, PhaseStatus, ProcessDefinition,
    ProcessStatus,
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
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    RoleAssignments, corpus,
    project::{self, InstanceRow},
    truncate,
};
use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::{self, Delegation},
    business_process::mcp::{decode, json, protocol_error, tool, tool_error, transport_config},
    domain::{Permission, Space, SpaceKind},
    error::{AppError, AppResult},
    extract::{ApiPath, ApiQuery},
    roles::SpacePermission,
};

/// Names are cut to this many characters in what the model reads.
const NAME_CHARS: usize = 120;
/// Documents listed per `Livrables` folder, and conversation files listed.
const LISTED_PER_FOLDER: usize = 10;
const LISTED_FILES: i64 = 50;
/// Activities named in an unknown-activity error.
const LISTED_ACTIVITIES: usize = 60;

const NO_PROCESS: &str = "There is no business process here: this conversation is not in a \
     project that has one. These tools only work in a project with a process.";
const READ_ONLY: &str = "You can read this project's process but not change it: the person you \
     act for is a read-only member here. Tell them what you would file or link so a member who \
     can write does it.";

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
    /// The authenticated caller, whose token must stay current during a copy.
    caller: CurrentUser,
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
        .route_service("/spaces/{space_id}/project-process/mcp", service)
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
    parts.extensions.insert(Bound {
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
struct ReadProcessState {}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct FileDeliverable {
    /// The activity by its number, e.g. "1.2", or its key.
    #[schema(max_length = 128)]
    activity: String,
    /// A project document, an attachment of this conversation or a file produced in it.
    #[serde(default)]
    document_id: Option<Uuid>,
    /// Or the path of a file produced in this conversation.
    #[serde(default)]
    #[schema(max_length = 4096)]
    path: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ProposeDeliverableLink {
    /// The activity by its number, e.g. "1.2", or its key.
    #[schema(max_length = 128)]
    activity: String,
    /// The key of one of the activity's expected deliverables.
    #[schema(max_length = 128)]
    deliverable: String,
    /// A document of the project, for example one filed with file_deliverable.
    document_id: Uuid,
}

#[derive(Serialize)]
struct DocumentRef {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
struct FolderRef {
    id: Uuid,
    path: String,
    /// The first documents it holds, by name.
    documents: Vec<DocumentRef>,
    /// Documents beyond those listed.
    more: usize,
}

#[derive(Serialize)]
struct DeliverableState {
    key: String,
    name: String,
    /// The linked document, or none: "not linked".
    document: Option<DocumentRef>,
    /// Why no document can be linked or unlinked here now, e.g. its phase is decided.
    #[serde(skip_serializing_if = "Option::is_none")]
    link_refused: Option<String>,
}

#[derive(Serialize)]
struct InputState {
    key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// False while no document is linked: the input cannot be worked from yet.
    available: bool,
    /// The number of the activity meant to produce a `deliverable:` input.
    #[serde(skip_serializing_if = "Option::is_none")]
    produced_by: Option<String>,
    document: Option<DocumentRef>,
}

#[derive(Serialize)]
struct ActivityState {
    number: String,
    key: String,
    name: String,
    status: ActivityStatus,
    required: bool,
    /// The role that reviews and validates it.
    #[serde(skip_serializing_if = "Option::is_none")]
    review_by: Option<String>,
    /// The reviewing role's name, as people call it.
    #[serde(skip_serializing_if = "Option::is_none")]
    review_by_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    validated_by: Option<String>,
    inputs: Vec<InputState>,
    deliverables: Vec<DeliverableState>,
    /// Where file_deliverable puts its documents.
    deliverables_folder: Option<FolderRef>,
}

#[derive(Serialize)]
struct GateState {
    #[serde(rename = "type")]
    kind: GateType,
    /// The deciding role; none means any project member who can write.
    by: Option<String>,
    /// The deciding role's name, as people call it.
    #[serde(skip_serializing_if = "Option::is_none")]
    by_name: Option<String>,
    /// Deliverables or expected documents that must be linked before deciding.
    requires: Vec<String>,
}

#[derive(Serialize)]
struct PhaseOut {
    number: String,
    key: String,
    name: String,
    /// Includes the gate decision: validated, go or no_go once decided.
    status: PhaseStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    gate: Option<GateState>,
    activities: Vec<ActivityState>,
}

#[derive(Serialize)]
struct RoleState {
    key: String,
    name: String,
    /// It reviews an activity, decides a gate or completes the process.
    validates: bool,
    members: usize,
}

#[derive(Serialize)]
struct ConversationFile {
    id: Uuid,
    name: String,
    /// `attachment` or `produced`.
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize)]
struct ProcessStateOut {
    process: String,
    status: ProcessStatus,
    current_phase: Option<String>,
    /// Whether the person you act for can file and link documents.
    can_write: bool,
    /// Activity number -> key, in process order.
    numbers: BTreeMap<String, String>,
    roles: Vec<RoleState>,
    phases: Vec<PhaseOut>,
    /// Documents the project brings, expected by the process.
    expected_documents: Vec<DeliverableState>,
    /// Attachments and produced files of this conversation, that file_deliverable can file.
    conversation_files: Vec<ConversationFile>,
}

#[derive(Serialize)]
struct Filed {
    activity: String,
    document: DocumentRef,
    folder: FolderRef,
    note: String,
}

#[derive(Serialize)]
struct LinkOutcome {
    /// `linked`; `refused` when the process takes no link there now, with the
    /// reason; else `not_linked`: the person did not confirm it.
    status: &'static str,
    activity: String,
    deliverable: String,
    document: DocumentRef,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

/// The conversation's project process, as the person sees it now.
struct Opened {
    space: Space,
    row: InstanceRow,
    def: ProcessDefinition,
    can_write: bool,
    roles: BTreeSet<String>,
    is_owner: bool,
}

/// One numbered activity: `phase.activity`, both counted from 1 in YAML order.
struct Numbered<'a> {
    number: String,
    phase_number: usize,
    activity: &'a Activity,
}

fn numbered(def: &ProcessDefinition) -> Vec<Numbered<'_>> {
    def.phases
        .iter()
        .enumerate()
        .flat_map(|(p, phase)| {
            phase
                .activities
                .iter()
                .enumerate()
                .map(move |(a, activity)| Numbered {
                    number: format!("{}.{}", p + 1, a + 1),
                    phase_number: p + 1,
                    activity,
                })
        })
        .collect()
}

/// An activity designated by number ("1.2") or key; refused with the valid numbers.
fn find_activity<'a>(def: &'a ProcessDefinition, designation: &str) -> AppResult<Numbered<'a>> {
    let wanted = designation.trim();
    let all = numbered(def);
    let listed: Vec<String> = all
        .iter()
        .take(LISTED_ACTIVITIES)
        .map(|n| {
            format!(
                "{} {} ({})",
                n.number,
                n.activity.key,
                truncate(&n.activity.name, 60)
            )
        })
        .collect();
    all.into_iter()
        .find(|n| n.number == wanted || n.activity.key == wanted)
        .ok_or_else(|| {
            AppError::Unprocessable(format!(
                "No activity `{}` in this process. Designate an activity by its number: {}.",
                truncate(wanted, 64),
                listed.join(", ")
            ))
        })
}

/// A role's name from its key, as the process defines it.
fn role_name(def: &ProcessDefinition, key: &str) -> Option<String> {
    def.roles
        .iter()
        .find(|r| r.key == key)
        .map(|r| name(&r.name))
}

fn name(text: &str) -> String {
    truncate(text.trim(), NAME_CHARS)
}

async fn open(state: &AppState, bound: &Bound) -> AppResult<Opened> {
    let mut conn = state.pool.acquire().await?;
    let owned: bool = sqlx::query_scalar(
        "select exists(select 1 from session_metadata where session_id = $1 and space_id = $2
            and user_id = $3 and deletion_id is null)",
    )
    .bind(bound.session)
    .bind(bound.space)
    .bind(&bound.person)
    .fetch_one(&mut *conn)
    .await?;
    if !owned {
        return Err(AppError::NotFound);
    }
    let space =
        authorization::authorize(&mut *conn, &bound.person, bound.space, Permission::Read).await?;
    if space.kind != SpaceKind::Project {
        return Err(AppError::Unprocessable(NO_PROCESS.into()));
    }
    let row = match project::load(&mut conn, space.id, false).await {
        Err(AppError::NotFound) => return Err(AppError::Unprocessable(NO_PROCESS.into())),
        other => other?,
    };
    let def = project::applied(&row)?;
    let facts = authorization::load_facts(&mut *conn, &bound.person, space.id).await?;
    let can_write = authorization::decide(&facts, SpacePermission::Write).is_ok();
    let is_owner = authorization::decide(&facts, SpacePermission::Manage).is_ok();
    let roles = project::roles_of(&row, &bound.person);
    Ok(Opened {
        space,
        row,
        def,
        can_write,
        roles,
        is_owner,
    })
}

fn require_write(opened: &Opened) -> AppResult<()> {
    if opened.can_write {
        Ok(())
    } else {
        Err(AppError::Denied(READ_ONLY.into()))
    }
}

/// Names of live project documents among `ids`.
async fn document_names(
    state: &AppState,
    space: Uuid,
    ids: &[Uuid],
) -> AppResult<BTreeMap<Uuid, String>> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "select id, name from document where id = any($1) and space_id = $2
            and purpose = 'source' and session_id is null and deletion_id is null",
    )
    .bind(ids)
    .bind(space)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows.into_iter().collect())
}

/// The live `Livrables` folders of the process, by activity key, with their path
/// and first documents.
async fn deliverables_folders(
    state: &AppState,
    opened: &Opened,
) -> AppResult<BTreeMap<String, FolderRef>> {
    let mut conn = state.pool.acquire().await?;
    let (folders, _) = corpus::live(
        &mut conn,
        opened.space.id,
        &opened.def,
        &opened.row.folders,
        &opened.row.wiki_pages,
    )
    .await?;
    let ids: Vec<Uuid> = folders
        .activities
        .values()
        .map(|f| f.deliverables_folder_id)
        .collect();
    let paths: Vec<(Uuid, String, String, Option<String>)> = sqlx::query_as(
        "select l.id, l.name, a.name, p.name from folder l
         join folder a on a.id = l.parent_id and a.space_id = l.space_id
         left join folder p on p.id = a.parent_id and p.space_id = a.space_id
         where l.id = any($1) and l.space_id = $2",
    )
    .bind(&ids)
    .bind(opened.space.id)
    .fetch_all(&mut *conn)
    .await?;
    let documents: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
        "select folder_id, id, name from document where folder_id = any($1) and space_id = $2
            and purpose = 'source' and session_id is null and deletion_id is null
         order by name, id",
    )
    .bind(&ids)
    .bind(opened.space.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut held: BTreeMap<Uuid, Vec<DocumentRef>> = BTreeMap::new();
    for (folder, id, document) in documents {
        held.entry(folder).or_default().push(DocumentRef {
            id,
            name: name(&document),
        });
    }
    let paths: BTreeMap<Uuid, String> = paths
        .into_iter()
        .map(|(id, own, activity, phase)| {
            let path = phase
                .into_iter()
                .chain([activity, own])
                .collect::<Vec<_>>()
                .join("/");
            (id, path)
        })
        .collect();
    Ok(folders
        .activities
        .into_iter()
        .filter_map(|(key, f)| {
            let path = paths.get(&f.deliverables_folder_id)?.clone();
            let mut documents = held.remove(&f.deliverables_folder_id).unwrap_or_default();
            let more = documents.len().saturating_sub(LISTED_PER_FOLDER);
            documents.truncate(LISTED_PER_FOLDER);
            Some((
                key,
                FolderRef {
                    id: f.deliverables_folder_id,
                    path,
                    documents,
                    more,
                },
            ))
        })
        .collect())
}

async fn read_state(state: &AppState, bound: &Bound) -> AppResult<ProcessStateOut> {
    let opened = open(state, bound).await?;
    let def = &opened.def;
    let process_state = &opened.row.state;
    let actor = bp::Actor {
        user: &bound.person,
        roles: &opened.roles,
        is_owner: opened.is_owner,
    };
    let view = bp::derive_view(def, process_state, &actor);
    // The same check that refuses a link on submission.
    let link_refused: BTreeMap<&str, String> = view
        .deliverables
        .iter()
        .filter(|d| d.link_denied.is_some())
        .filter_map(|d| {
            let request = bp::ProcessAction {
                action: ActionKind::LinkDeliverable,
                target: Some(d.key.clone()),
                comment: None,
                document_id: None,
            };
            let refusal = bp::check_action(def, process_state, &request).err()?;
            Some((d.key.as_str(), refusal.message))
        })
        .collect();
    let linked = |key: &str| {
        process_state
            .deliverables
            .get(key)
            .and_then(|d| d.document_id.as_deref())
            .and_then(|id| Uuid::parse_str(id).ok())
    };
    let input_documents = numbered(def).into_iter().flat_map(|n| {
        n.activity
            .inputs
            .iter()
            .filter_map(|input| input.strip_prefix("document:"))
            .filter_map(|id| Uuid::parse_str(id).ok())
            .collect::<Vec<_>>()
    });
    let ids: Vec<Uuid> = def
        .expected
        .iter()
        .map(|e| e.key.as_str())
        .chain(
            def.activities()
                .flat_map(|(_, a)| a.deliverables.iter().map(|d| d.key.as_str())),
        )
        .filter_map(linked)
        .chain(input_documents)
        .collect();
    let names = document_names(state, opened.space.id, &ids).await?;
    let document = |id: Option<Uuid>| {
        id.and_then(|id| names.get(&id).map(|n| DocumentRef { id, name: name(n) }))
    };
    let deliverable_names: BTreeMap<&str, &str> = def
        .expected
        .iter()
        .map(|e| (e.key.as_str(), e.name.as_str()))
        .chain(def.activities().flat_map(|(_, a)| {
            a.deliverables
                .iter()
                .map(|d| (d.key.as_str(), d.name.as_str()))
        }))
        .collect();
    let mut folders = deliverables_folders(state, &opened).await?;
    let statuses: BTreeMap<&str, (ActivityStatus, Option<&String>)> = view
        .phases
        .iter()
        .flat_map(|p| p.activities.iter())
        .map(|a| (a.key.as_str(), (a.status, a.validated_by.as_ref())))
        .collect();
    let mut phases: Vec<PhaseOut> = def
        .phases
        .iter()
        .zip(&view.phases)
        .enumerate()
        .map(|(index, (phase, phase_view))| PhaseOut {
            number: (index + 1).to_string(),
            key: phase.key.clone(),
            name: name(&phase.name),
            status: phase_view.status,
            gate: phase.gate.as_ref().map(|gate| GateState {
                kind: gate.kind,
                by: gate.by.clone(),
                by_name: gate.by.as_deref().and_then(|key| role_name(def, key)),
                requires: gate.requires.clone(),
            }),
            activities: Vec::new(),
        })
        .collect();
    let producers: BTreeMap<&str, String> = numbered(def)
        .into_iter()
        .flat_map(|n| {
            n.activity
                .deliverables
                .iter()
                .map(move |d| (d.key.as_str(), n.number.clone()))
        })
        .collect();
    for n in numbered(def) {
        let activity = n.activity;
        let (status, validated_by) = statuses
            .get(activity.key.as_str())
            .copied()
            .unwrap_or((ActivityStatus::Todo, None));
        let state = ActivityState {
            number: n.number,
            key: activity.key.clone(),
            name: name(&activity.name),
            status,
            required: activity.required,
            review_by: activity.review_by.clone(),
            review_by_name: activity
                .review_by
                .as_deref()
                .and_then(|key| role_name(def, key)),
            validated_by: validated_by.cloned(),
            inputs: activity
                .inputs
                .iter()
                .map(|input| {
                    let (document, name, produced_by) = match input.strip_prefix("document:") {
                        Some(id) => (document(Uuid::parse_str(id).ok()), None, None),
                        // `expected:x` and `deliverable:x` share the link stored under `x`.
                        None => {
                            let (kind, key) = input.split_once(':').unwrap_or(("", input));
                            (
                                document(linked(key)),
                                deliverable_names.get(key).map(|n| name(n)),
                                (kind == "deliverable")
                                    .then(|| producers.get(key).cloned())
                                    .flatten(),
                            )
                        }
                    };
                    InputState {
                        key: input.clone(),
                        name,
                        available: document.is_some(),
                        produced_by,
                        document,
                    }
                })
                .collect(),
            deliverables: activity
                .deliverables
                .iter()
                .map(|d| DeliverableState {
                    key: d.key.clone(),
                    name: name(&d.name),
                    document: document(linked(&d.key)),
                    link_refused: link_refused.get(d.key.as_str()).cloned(),
                })
                .collect(),
            deliverables_folder: folders.remove(&activity.key),
        };
        phases[n.phase_number - 1].activities.push(state);
    }
    let validating = def.validating_roles();
    let roles: &RoleAssignments = &opened.row.role_assignments;
    let files: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "select id, name, purpose, parent_path from document where space_id = $1
            and session_id = $2 and deletion_id is null and purpose in ('source', 'output')
         order by created_at desc, id limit $3",
    )
    .bind(opened.space.id)
    .bind(bound.session)
    .bind(LISTED_FILES)
    .fetch_all(&state.pool)
    .await?;
    Ok(ProcessStateOut {
        process: name(&def.name),
        status: view.status,
        current_phase: view.current_phase.clone(),
        can_write: opened.can_write,
        numbers: numbered(def)
            .into_iter()
            .map(|n| (n.number, n.activity.key.clone()))
            .collect(),
        roles: def
            .roles
            .iter()
            .map(|role| RoleState {
                key: role.key.clone(),
                name: name(&role.name),
                validates: validating.contains(role.key.as_str()),
                members: roles.get(&role.key).map_or(0, Vec::len),
            })
            .collect(),
        phases,
        expected_documents: def
            .expected
            .iter()
            .map(|e| DeliverableState {
                key: e.key.clone(),
                name: name(&e.name),
                document: document(linked(&e.key)),
                link_refused: link_refused.get(e.key.as_str()).cloned(),
            })
            .collect(),
        conversation_files: files
            .into_iter()
            .map(|(id, file, purpose, parent)| ConversationFile {
                id,
                kind: if purpose == "output" {
                    "produced"
                } else {
                    "attachment"
                },
                path: (purpose == "output").then(|| {
                    if parent.is_empty() {
                        file.clone()
                    } else {
                        format!("{parent}/{file}")
                    }
                }),
                name: name(&file),
            })
            .collect(),
    })
}

/// A produced file's path as the conversation stores it: relative, without the
/// workspace's `outputs/<conversation>/` prefix the agent may have used.
fn produced_path(path: &str, session: Uuid) -> String {
    let path = path.trim().trim_start_matches('/');
    let prefix = format!("outputs/{session}/");
    path.strip_prefix(&prefix).unwrap_or(path).to_owned()
}

async fn file(state: &AppState, bound: &Bound, input: FileDeliverable) -> AppResult<Filed> {
    let opened = open(state, bound).await?;
    let target = find_activity(&opened.def, &input.activity)?;
    require_write(&opened)?;
    let number = target.number.clone();
    let key = target.activity.key.clone();
    let mut folders = deliverables_folders(state, &opened).await?;
    let folder = folders.remove(&key).ok_or_else(|| {
        AppError::Unprocessable(format!(
            "The Livrables folder of activity {number} no longer exists; a member can recreate it by applying the process again."
        ))
    })?;
    let (document_id, path) = match (input.document_id, input.path) {
        (Some(id), None) => (Some(id), None),
        (None, Some(path)) => (None, Some(produced_path(&path, bound.session))),
        _ => {
            return Err(AppError::Unprocessable(
                "Give either document_id or path.".into(),
            ));
        }
    };
    // A project document, or an attachment or produced file of this conversation.
    let source: Option<Uuid> = sqlx::query_scalar(
        "select d.id
         from document d join document_content c on c.id = d.current_content_id
         where d.space_id = $1 and d.deletion_id is null
           and c.published_at is not null and c.cleaned_at is null
           and ((d.session_id is null and d.purpose = 'source')
             or (d.session_id = $2 and d.purpose in ('source', 'output')))
           and ($3::uuid is null or d.id = $3)
           and ($4::text is null or (d.purpose = 'output' and (case when d.parent_path = ''
               then d.name else d.parent_path || '/' || d.name end) = $4))
         limit 1",
    )
    .bind(opened.space.id)
    .bind(bound.session)
    .bind(document_id)
    .bind(path)
    .fetch_optional(&state.pool)
    .await?;
    let source = source.ok_or_else(|| {
        AppError::Unprocessable(
            "No such document here: give a project document, an attachment of this conversation or a file produced in it (read_process_state lists them).".into(),
        )
    })?;
    let storage = state
        .content
        .as_deref()
        .ok_or_else(crate::documents::unavailable)?;
    let processing = state
        .processing
        .as_deref()
        .filter(|processing| processing.config.enabled);
    // The shared folder copy, recording this conversation and its agent.
    let (_, receipt) = Box::pin(storage.copy_to_folder(
        &bound.person,
        &bound.caller,
        Uuid::new_v4(),
        folder.id,
        &crate::documents::models::DocumentCopy {
            source_document_id: source,
            session_id: Some(bound.session),
            name: None,
            profile: processing.map(|_| crate::processing::models::Profile::Fast),
        },
        processing,
    ))
    .await?;
    let copy = receipt
        .document_id
        .ok_or_else(crate::documents::unavailable)?;
    Ok(Filed {
        activity: number,
        document: DocumentRef {
            id: copy,
            name: receipt.name,
        },
        folder: FolderRef {
            documents: Vec::new(),
            more: 0,
            ..folder
        },
        note: format!(
            "Filed as a copy; the source stays where it was. It is not linked to a deliverable: \
             to link it, call propose_deliverable_link with document_id {copy} (this copy, \
             never the source)."
        ),
    })
}

async fn propose(
    state: &AppState,
    bound: &Bound,
    input: ProposeDeliverableLink,
) -> AppResult<LinkOutcome> {
    let opened = open(state, bound).await?;
    let target = find_activity(&opened.def, &input.activity)?;
    let deliverable = target
        .activity
        .deliverables
        .iter()
        .find(|d| d.key == input.deliverable.trim())
        .ok_or_else(|| {
            let expected: Vec<String> = target
                .activity
                .deliverables
                .iter()
                .map(|d| format!("{} ({})", d.key, truncate(&d.name, 60)))
                .collect();
            AppError::Unprocessable(if expected.is_empty() {
                format!("Activity {} expects no deliverable.", target.number)
            } else {
                format!(
                    "Activity {} has no deliverable `{}`. Its deliverables: {}.",
                    target.number,
                    truncate(input.deliverable.trim(), 64),
                    expected.join(", ")
                )
            })
        })?;
    require_write(&opened)?;
    let names = document_names(state, opened.space.id, &[input.document_id]).await?;
    let document = DocumentRef {
        id: input.document_id,
        name: names.get(&input.document_id).map(|n| name(n)).ok_or_else(|| {
            AppError::Unprocessable(
                "This is not a document of the project: file it first with file_deliverable, then propose the document it returns.".into(),
            )
        })?,
    };
    let current = opened
        .row
        .state
        .deliverables
        .get(&deliverable.key)
        .and_then(|d| d.document_id.as_deref())
        .and_then(|id| Uuid::parse_str(id).ok());
    let (status, message) = if current == Some(input.document_id) {
        ("linked", None)
    } else {
        // The state may refuse the link by itself: say why, rather than blame the person.
        let request = bp::ProcessAction {
            action: ActionKind::LinkDeliverable,
            target: Some(deliverable.key.clone()),
            comment: None,
            document_id: Some(input.document_id.to_string()),
        };
        match bp::check_action(&opened.def, &opened.row.state, &request) {
            Err(refusal) => (
                "refused",
                Some(format!("{} Nothing changed.", refusal.message)),
            ),
            Ok(()) => (
                "not_linked",
                Some(
                    "Nothing is linked: the person did not confirm it. Do not propose it again \
                     unless they ask; if the process may have changed, call read_process_state first."
                        .into(),
                ),
            ),
        }
    };
    Ok(LinkOutcome {
        status,
        activity: target.number,
        deliverable: deliverable.key.clone(),
        document,
        message,
    })
}

impl Server {
    async fn dispatch(&self, name: &str, args: Value, bound: &Bound) -> AppResult<Value> {
        match name {
            "read_process_state" => {
                let _: ReadProcessState = decode(args)?;
                json(read_state(&self.state, bound).await?)
            }
            "file_deliverable" => json(file(&self.state, bound, decode(args)?).await?),
            "propose_deliverable_link" => json(propose(&self.state, bound, decode(args)?).await?),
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
                tool::<ReadProcessState>(
                    "read_process_state",
                    "Read the business process of this conversation's project: phases and activities with their numbers (activity 1.2 is the second activity of phase 1), statuses and gates, roles that validate, expected deliverables with their linked document or none, each activity's inputs (the documents it works from, whether each is available, the activity meant to produce it, and the project document linked to it, to read by its id), each activity's Livrables folder, and the files of this conversation. Designate activities by number.",
                )?,
                tool::<FileDeliverable>(
                    "file_deliverable",
                    "Put a copy of a document into the Livrables folder of an activity, designated by its number (e.g. \"1.2\") or key. The source is a project document, an attachment of this conversation or a file produced in it (document_id), or a produced file's path. Returns where the copy landed. It does not link the document to a deliverable.",
                )?,
                tool::<ProposeDeliverableLink>(
                    "propose_deliverable_link",
                    "Ask the person to link a project document to an expected deliverable of an activity, designated by its number (e.g. \"1.1\") or key. The person confirms or refuses in the conversation; the tool then reports whether the link exists. Call read_process_state first.",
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
        let result = match Box::pin(self.dispatch(&request.name, args, &bound)).await {
            Ok(value) => CallToolResult::structured(value),
            Err(error) => tool_error(error),
        };
        Ok(result.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROCESS: &str = "schema: 2\nkey: offer\nname: Offre\nroles:\n  - key: lead\n    name: Lead\nphases:\n  - key: analysis\n    name: Analyse\n    activities:\n      - key: read_rfp\n        name: Lire le DCE\n        deliverables:\n          - key: summary\n            name: Synthèse\n      - key: risks\n        name: Risques\n  - key: answer\n    name: Réponse\n    activities:\n      - key: write\n        name: Rédiger\n";

    fn definition() -> ProcessDefinition {
        bp::parse_process(PROCESS, bp::ProcessScope::Project)
            .valid_definition()
            .cloned()
            .unwrap()
    }

    #[test]
    fn activities_are_numbered_in_yaml_order() {
        let def = definition();
        let numbers: Vec<(String, &str)> = numbered(&def)
            .into_iter()
            .map(|n| (n.number, n.activity.key.as_str()))
            .collect();
        assert_eq!(
            numbers,
            [
                ("1.1".to_owned(), "read_rfp"),
                ("1.2".to_owned(), "risks"),
                ("2.1".to_owned(), "write")
            ]
        );
        assert_eq!(find_activity(&def, " 1.2 ").unwrap().activity.key, "risks");
        assert_eq!(find_activity(&def, "write").unwrap().number, "2.1");
    }

    #[test]
    fn an_unknown_activity_lists_the_valid_numbers() {
        let def = definition();
        let message = find_activity(&def, "3.1").err().unwrap().client_message();
        assert!(message.contains("No activity `3.1`"), "{message}");
        assert!(message.contains("1.1 read_rfp (Lire le DCE)"), "{message}");
        assert!(message.contains("2.1 write (Rédiger)"), "{message}");
    }

    #[test]
    fn produced_paths_drop_the_workspace_prefix() {
        let session = Uuid::nil();
        assert_eq!(
            produced_path(&format!("/outputs/{session}/report/a.docx"), session),
            "report/a.docx"
        );
        assert_eq!(produced_path("a.docx", session), "a.docx");
    }

    #[test]
    fn tools_publish_strict_argument_schemas() {
        let schema = serde_json::to_value(
            tool::<FileDeliverable>("file_deliverable", "f")
                .unwrap()
                .input_schema,
        )
        .unwrap();
        assert!(schema["properties"]["activity"].is_object(), "{schema}");
        assert!(
            decode::<ProposeDeliverableLink>(serde_json::json!({
                "activity": "1.1", "deliverable": "summary", "document_id": Uuid::nil(), "x": 1
            }))
            .is_err()
        );
    }
}
