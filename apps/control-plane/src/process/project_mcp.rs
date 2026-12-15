// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the `project_process` capability, served as native MCP to any agent
//! that carries it. A call is bound to a conversation of the person it acts for,
//! and the process is the one of the conversation's space: a team agent used in a
//! project works on that project's process. Reading needs Read. Filing a document is
//! a copy saved with the documents service's `save_to_folder` into the activity's
//! deliverables folder. Linking is proposed as an agent action: the person accepts it
//! on a card, and Control Plane links with their rights (`crate::agent_actions`).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use axum::Router;
use fred_business_process::process::{
    self as bp, ActionKind, ActivityStatus, CheckpointDecision, CheckpointStatus, PhaseStatus,
    ProcessDefinition, ProcessStatus,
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
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    RoleAssignments, corpus,
    project::{self, InstanceRow, Numbered, numbered},
    truncate,
};
use crate::{
    agent_actions::{
        self, ActionRequest, AgentActionFolder, AgentActionLink, AgentActionPreview, Call, Outcome,
        OutcomeDocument, OutcomeLink, Proposal,
    },
    api::AppState,
    authorization,
    domain::{Permission, Space, SpaceKind},
    error::{AppError, AppResult},
    mcp::{Conversation, bind_conversation, bound, decode, json, reply, service, tool},
    roles::SpacePermission,
};

/// Names are cut to this many characters in what the model reads.
const NAME_CHARS: usize = 120;
/// Documents listed per deliverables folder.
const LISTED_PER_FOLDER: usize = 10;
/// Activities named in an unknown-activity error.
const LISTED_ACTIVITIES: usize = 60;

const NO_PROCESS: &str = "There is no business process here: this conversation is not in a \
     project that has one. These tools only work in a project with a process.";
const READ_ONLY: &str = "You can read this project's process but not change it: the person you \
     act for is a read-only member here. Tell them what you would file or link so a member who \
     can write does it.";

pub fn routes(state: AppState) -> Router {
    service(
        "/spaces/{space_id}/project-process/mcp",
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
struct ReadProcessState {}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ProposeDeliverableLink {
    /// The activity by its number, e.g. "1.2", or its key.
    #[schema(max_length = 128)]
    activity: String,
    /// The key of one of the activity's expected deliverables.
    #[schema(max_length = 128)]
    deliverable: String,
    /// A document of the project, for example a copy saved with save_to_folder.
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
    /// False while it cannot be worked from yet: no document linked, or a
    /// deliverable whose activity is not validated.
    available: bool,
    /// The number of the activity meant to produce an unavailable `deliverable:` input.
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
    /// What the person you act for can do on it now: the buttons they have.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    your_actions: Vec<ActionKind>,
    /// The process lists this activity's inputs: each is owed, available or not.
    /// Otherwise its inputs are every document available to it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    inputs_declared: bool,
    inputs: Vec<InputState>,
    deliverables: Vec<DeliverableState>,
    /// Where the activity's deliverables are filed: save a copy here with save_to_folder.
    deliverables_folder: Option<FolderRef>,
}

/// A decision point between phases: it opens once the phases it needs are done; the
/// phases needing it start after a Go or a Go with conditions; a No-Go stops the process.
#[derive(Serialize)]
struct CheckpointState {
    key: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// The phases whose work it decides on.
    needs: Vec<String>,
    /// locked (a phase it needs is not done), ready, go, go_with_conditions or no_go.
    status: CheckpointStatus,
    /// The deciding roles, a committee; none means any project member who can write.
    by: Vec<String>,
    /// The deciding roles' names, as people call them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    by_names: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    criteria: Vec<String>,
    /// Deliverables or expected documents presented to the deciders: linked before a Go.
    requires: Vec<String>,
    /// The decision recorded on behalf of the committee, while it stands.
    #[serde(skip_serializing_if = "Option::is_none")]
    decision: Option<DecisionState>,
    /// What the person you act for can do on it now, such as recording the decision.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    your_actions: Vec<ActionKind>,
}

#[derive(Serialize)]
struct DecisionState {
    outcome: CheckpointDecision,
    /// The day the committee decided.
    decided_on: String,
    /// Who recorded it, by name when known.
    recorded_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    conditions: Option<String>,
    /// Who took part, by name when known.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    participants: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    comment: Option<String>,
    /// The project document holding the minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    minutes: Option<DocumentRef>,
}

#[derive(Serialize)]
struct PhaseOut {
    number: String,
    key: String,
    name: String,
    /// locked, ready, in_progress, validated or skipped.
    status: PhaseStatus,
    /// Phases or checkpoints it waits for.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    needs: Vec<String>,
    /// What the person you act for can do on the phase now, such as validating it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    your_actions: Vec<ActionKind>,
    activities: Vec<ActivityState>,
}

#[derive(Serialize)]
struct RoleState {
    key: String,
    name: String,
    /// It reviews an activity, decides at a checkpoint or completes the process.
    validates: bool,
    members: usize,
    /// Whether the person you act for holds this role: its validations and decisions are theirs.
    yours: bool,
}

#[derive(Serialize)]
struct ProcessStateOut {
    process: String,
    status: ProcessStatus,
    current_phase: Option<String>,
    /// Whether the person you act for can file and link documents.
    can_write: bool,
    /// What the person you act for can do on the whole process now, such as completing it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    your_actions: Vec<ActionKind>,
    /// Activity number -> key, in process order.
    numbers: BTreeMap<String, String>,
    roles: Vec<RoleState>,
    phases: Vec<PhaseOut>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checkpoints: Vec<CheckpointState>,
    /// Documents the project brings, expected by the process.
    expected_documents: Vec<DeliverableState>,
    /// Attachments and produced files of this conversation, that save_to_folder can file.
    conversation_files: Vec<crate::documents::mcp::ConversationFile>,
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

async fn open(state: &AppState, bound: &Conversation) -> AppResult<Opened> {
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

/// Display names of people, as the organization's directory knows them; none when it
/// cannot be read, so the state still answers.
async fn person_names(state: &AppState, people: BTreeSet<String>) -> HashMap<String, String> {
    if people.is_empty() {
        return HashMap::new();
    }
    let names = async {
        crate::api::organization_directory(state)?
            .display_names(people)
            .await
    };
    names.await.unwrap_or_else(|error| {
        tracing::warn!(%error, "process decision participants' names unavailable");
        HashMap::new()
    })
}

/// The live deliverables folders of the process, by activity key, with their path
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

async fn read_state(state: &AppState, bound: &Conversation) -> AppResult<ProcessStateOut> {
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
                decision: None,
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
    let input_documents = view
        .phases
        .iter()
        .flat_map(|p| &p.activities)
        .flat_map(|a| &a.inputs)
        .filter_map(|input| input.document_id.as_deref());
    let minutes = view
        .checkpoints
        .iter()
        .filter_map(|c| c.record.as_ref()?.minutes_document_id.as_deref());
    let ids: Vec<Uuid> = def
        .expected
        .iter()
        .map(|e| e.key.as_str())
        .chain(
            def.activities()
                .flat_map(|(_, a)| a.deliverables.iter().map(|d| d.key.as_str())),
        )
        .filter_map(linked)
        .chain(
            input_documents
                .chain(minutes)
                .filter_map(|id| Uuid::parse_str(id).ok()),
        )
        .collect();
    let names = document_names(state, opened.space.id, &ids).await?;
    // People named in decisions, by name when the directory knows them.
    let people: BTreeSet<String> = view
        .checkpoints
        .iter()
        .filter_map(|c| c.record.as_ref())
        .flat_map(|r| r.participants.iter().chain([&r.recorded_by]))
        .cloned()
        .collect();
    let people = person_names(state, people).await;
    let person = |id: &String| people.get(id).cloned().unwrap_or_else(|| id.clone());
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
    // Every process action also requires writing in the project: a reader has none.
    let yours = |actions: &[ActionKind]| {
        if opened.can_write {
            actions.to_vec()
        } else {
            Vec::new()
        }
    };
    let activity_views: BTreeMap<&str, &bp::ActivityView> = view
        .phases
        .iter()
        .flat_map(|p| p.activities.iter())
        .map(|a| (a.key.as_str(), a))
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
            needs: phase.needs.clone(),
            your_actions: yours(&phase_view.actions),
            activities: Vec::new(),
        })
        .collect();
    let checkpoints: Vec<CheckpointState> = def
        .checkpoints
        .iter()
        .zip(&view.checkpoints)
        .map(|(checkpoint, checkpoint_view)| CheckpointState {
            key: checkpoint.key.clone(),
            name: name(&checkpoint.name),
            description: checkpoint.description.clone(),
            needs: checkpoint.needs.clone(),
            status: checkpoint_view.status,
            by: checkpoint.by.clone(),
            by_names: checkpoint
                .by
                .iter()
                .filter_map(|key| role_name(def, key))
                .collect(),
            criteria: checkpoint.criteria.clone(),
            requires: checkpoint.requires.clone(),
            decision: checkpoint_view.record.as_ref().and_then(|record| {
                Some(DecisionState {
                    outcome: process_state.checkpoints.get(&checkpoint.key)?.decision,
                    decided_on: record.decided_on.clone(),
                    recorded_by: person(&record.recorded_by),
                    conditions: record.conditions.clone(),
                    participants: record.participants.iter().map(person).collect(),
                    comment: record.comment.clone(),
                    minutes: document(
                        record
                            .minutes_document_id
                            .as_deref()
                            .and_then(|id| Uuid::parse_str(id).ok()),
                    ),
                })
            }),
            your_actions: yours(&checkpoint_view.actions),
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
        let activity_view = activity_views.get(activity.key.as_str());
        let state = ActivityState {
            number: n.number,
            key: activity.key.clone(),
            name: name(&activity.name),
            status: activity_view.map_or(ActivityStatus::Todo, |a| a.status),
            required: activity.required,
            review_by: activity.review_by.clone(),
            review_by_name: activity
                .review_by
                .as_deref()
                .and_then(|key| role_name(def, key)),
            validated_by: activity_view.and_then(|a| a.validated_by.clone()),
            your_actions: activity_view.map(|a| yours(&a.actions)).unwrap_or_default(),
            inputs_declared: !activity.inputs.is_empty(),
            inputs: activity_view
                .map(|a| a.inputs.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|input| {
                    let document = document(
                        input
                            .document_id
                            .as_deref()
                            .and_then(|id| Uuid::parse_str(id).ok()),
                    );
                    let (kind, key) = input
                        .reference
                        .split_once(':')
                        .unwrap_or(("", &input.reference));
                    let name = (kind != "document")
                        .then(|| deliverable_names.get(key).map(|n| name(n)))
                        .flatten();
                    // Unavailable, a deliverable says which activity is meant to produce it.
                    let available = input.available && document.is_some();
                    let produced_by = (kind == "deliverable" && !available)
                        .then(|| producers.get(key).cloned())
                        .flatten();
                    InputState {
                        key: input.reference.clone(),
                        name,
                        available,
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
    Ok(ProcessStateOut {
        process: name(&def.name),
        status: view.status,
        current_phase: view.current_phase.clone(),
        can_write: opened.can_write,
        your_actions: yours(&view.actions),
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
                yours: opened.roles.contains(&role.key),
            })
            .collect(),
        phases,
        checkpoints,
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
        conversation_files: crate::documents::mcp::conversation_files(
            &state.pool,
            opened.space.id,
            bound.session,
        )
        .await?,
    })
}

/// Validates a link with the person's rights and proposes it to them; a link already
/// there is done, and one the process refuses now is an error that says why.
async fn propose(
    state: &AppState,
    bound: &Conversation,
    input: ProposeDeliverableLink,
) -> AppResult<Proposal> {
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
    let found: Option<(String, Option<Uuid>)> = sqlx::query_as(
        "select name, folder_id from document where id = $1 and space_id = $2
            and purpose = 'source' and session_id is null and deletion_id is null",
    )
    .bind(input.document_id)
    .bind(opened.space.id)
    .fetch_optional(&state.pool)
    .await?;
    let (document, folder) = found.ok_or_else(|| {
        AppError::Unprocessable(
            "This is not a document of the project: save a copy into the activity's deliverables folder with save_to_folder first, then propose the document it returns.".into(),
        )
    })?;
    let current = opened
        .row
        .state
        .deliverables
        .get(&deliverable.key)
        .and_then(|d| d.document_id.as_deref())
        .and_then(|id| Uuid::parse_str(id).ok());
    if current == Some(input.document_id) {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            link: Some(OutcomeLink {
                activity: target.number,
                deliverable: deliverable.key.clone(),
                document: OutcomeDocument {
                    id: input.document_id,
                    name: name(&document),
                },
            }),
            note: Some(
                "This document was already linked to this deliverable: nothing changed.".into(),
            ),
            ..Outcome::default()
        }));
    }
    let request = bp::ProcessAction {
        action: ActionKind::LinkDeliverable,
        target: Some(deliverable.key.clone()),
        comment: None,
        document_id: Some(input.document_id.to_string()),
        decision: None,
    };
    bp::check_action(&opened.def, &opened.row.state, &request).map_err(project::refusal)?;
    let path = crate::db::folder_path(&state.pool, opened.space.id, folder).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::LinkDeliverable {
            deliverable_key: deliverable.key.clone(),
            document_id: input.document_id,
        },
        AgentActionPreview {
            link: Some(AgentActionLink {
                activity_number: target.number,
                activity_name: name(&target.activity.name),
                deliverable_key: deliverable.key.clone(),
                deliverable_name: name(&deliverable.name),
            }),
            ..AgentActionPreview::new(
                (&opened.space).into(),
                AgentActionFolder { id: folder, path },
                document,
            )
        },
    ))))
}

impl Server {
    async fn dispatch(
        &self,
        name: &str,
        args: Value,
        bound: &Conversation,
        meta: &serde_json::Map<String, Value>,
    ) -> AppResult<Value> {
        match name {
            "read_process_state" => {
                let _: ReadProcessState = decode(args)?;
                json(read_state(&self.state, bound).await?)
            }
            "propose_deliverable_link" => {
                let call = Call::new(bound, meta, name, &args)?;
                agent_actions::propose(&self.state, &call, async {
                    propose(&self.state, bound, decode(args)?).await
                })
                .await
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
                tool::<ReadProcessState>(
                    "read_process_state",
                    "Read the business process of this conversation's project: phases and activities with their numbers (activity 1.2 is the second activity of phase 1), statuses, the checkpoint closing a phase (its committee's roles, criteria, required deliverables and recorded decision), roles that validate and those the person you act for holds, what that person can do now on each activity, phase and the process (your_actions), expected deliverables with their linked document or none, each activity's inputs (the documents it works from: the ones the process declares, available or not, else every validated document upstream; each with the project document to read by its id), each activity's deliverables folder, and the files of this conversation. Designate activities by number.",
                )?,
                agent_actions::proposing(tool::<ProposeDeliverableLink>(
                    "propose_deliverable_link",
                    "Link a project document to an expected deliverable of an activity, designated by its number (e.g. \"1.1\") or key. The person accepts or refuses it on a card first; the result says what they decided. Call read_process_state first.",
                )?),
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
        // rmcp moves the request's `_meta` into the context.
        let args = Value::Object(request.arguments.unwrap_or_default());
        Ok(reply(
            Box::pin(self.dispatch(&request.name, args, &bound, &context.meta.0.0)).await,
        ))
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
    fn tools_publish_strict_argument_schemas() {
        let schema = serde_json::to_value(
            tool::<ProposeDeliverableLink>("propose_deliverable_link", "f")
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
