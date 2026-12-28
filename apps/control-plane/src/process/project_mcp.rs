// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Tools of the `project_process` capability, served as native MCP to any agent
//! that carries it. A call is bound to a conversation of the person it acts for,
//! and the process is the one of the conversation's space: a team agent used in a
//! project works on that project's process. Reading needs Read. Filing a document is
//! a copy saved with the documents service's `save_to_folder` into the deliverables
//! folder of its activity or checkpoint. Linking is proposed as an agent action: the person accepts it
//! on a card, and Control Plane links with their rights (`crate::agent_actions`).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use axum::Router;
use fred_business_process::process::{
    self as bp, ActionKind, CheckpointDecision, CheckpointStatus, ProcessDefinition, ProcessStatus,
    WorkStatus,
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
    project::{self, InstanceRow},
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
/// Phases and activities named in an unknown-work error.
const LISTED_WORK: usize = 60;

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
struct ReadProcessState {
    /// Include the applied YAML for a requested plan edit. Writers only.
    #[serde(default)]
    include_yaml: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ProposeDeliverableLink {
    /// The phase or activity producing the deliverable, by its number, e.g. "1.2", or
    /// its key. Omit it for a checkpoint's deliverable.
    #[schema(max_length = 128)]
    activity: Option<String>,
    /// The key of the checkpoint producing the deliverable, such as its minutes. Omit
    /// it for an activity's deliverable.
    #[schema(max_length = 128)]
    checkpoint: Option<String>,
    /// The key of one of its expected deliverables.
    #[schema(max_length = 128)]
    deliverable: String,
    /// A document of the project, for example a copy saved with save_to_folder.
    document_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ReadProcessElement {
    /// A phase, activity or checkpoint key, a phase or activity number such as "2.1", or
    /// a role key. Write `role:<key>` for a role whose key a phase, activity or
    /// checkpoint also uses.
    #[schema(max_length = 128)]
    key: String,
}

#[derive(Clone, Serialize)]
struct DocumentRef {
    id: Uuid,
    name: String,
}

#[derive(Clone, Serialize)]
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
}

#[derive(Serialize)]
struct InputState {
    key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// False while it cannot be worked from yet: no document linked, or a
    /// deliverable whose phase or activity is not done or whose checkpoint is not decided.
    available: bool,
    /// The number of the phase or activity, or the key of the checkpoint, meant to
    /// produce an unavailable `deliverable:` input.
    #[serde(skip_serializing_if = "Option::is_none")]
    produced_by: Option<String>,
    document: Option<DocumentRef>,
}

/// Another phase or activity, named in passing: what it comes after, what it holds,
/// what a role owns.
#[derive(Serialize)]
struct WorkRef {
    number: String,
    key: String,
    name: String,
    status: WorkStatus,
}

/// A phase or an activity. A leaf (no activities) carries the work: actions, inputs,
/// deliverables and their folder; a parent reads its status from its activities.
#[derive(Serialize)]
struct WorkState {
    number: String,
    key: String,
    name: String,
    /// todo, in_progress (started from its card, or a deliverable linked or filed),
    /// done or skipped; a parent's is read from its activities.
    status: WorkStatus,
    /// For an activity: whether its parent owes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    required: Option<bool>,
    /// For a phase: the phases or checkpoints it comes after. For an activity: the
    /// checkpoints beside it it comes after (the activities are in `after`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    needs: Vec<String>,
    /// Checkpoints it is behind, between phases or between activities, not decided Go
    /// nor Go with conditions. While any is listed it is locked with all the work
    /// below it: nobody can start, finish, skip or reopen it nor link its deliverables
    /// until that decision is taken.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    locked_by: Vec<String>,
    /// For an activity: the activities beside it it is meant to come after, e.g.
    /// "after 2.1". An order to follow, never a lock: it can be done before them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    after: Vec<WorkRef>,
    #[serde(flatten)]
    leaf: Option<LeafState>,
    /// Its own activities, numbered under its number.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    activities: Vec<WorkState>,
    /// The checkpoints between its own activities.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checkpoints: Vec<CheckpointState>,
}

/// What only a leaf has.
#[derive(Serialize)]
struct LeafState {
    /// What the person you act for can do on it now: the buttons they have.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    your_actions: Vec<ActionKind>,
    /// The process lists its inputs: each is owed, available or not. Otherwise its
    /// inputs are every document available to it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    inputs_declared: bool,
    inputs: Vec<InputState>,
    deliverables: Vec<DeliverableState>,
    /// Where its deliverables are filed: save a copy here with save_to_folder.
    deliverables_folder: Option<FolderRef>,
}

/// A decision point between phases or between the activities of a phase or an
/// activity, the only decision the process records. Its committee decides whenever it
/// meets; the work after it stays locked until it is decided Go or Go with conditions;
/// a No-Go stops the process and keeps it locked.
#[derive(Serialize)]
struct CheckpointState {
    key: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// For a checkpoint between activities: the number of the phase or activity whose
    /// activities it stands between.
    #[serde(skip_serializing_if = "Option::is_none")]
    inside: Option<String>,
    /// The work it decides on: phases, or the activities beside it.
    needs: Vec<String>,
    /// pending, go, go_with_conditions or no_go.
    status: CheckpointStatus,
    /// The deciding roles, a committee; none means any project member who can write.
    by: Vec<String>,
    /// The deciding roles' names, as people call them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    by_names: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    criteria: Vec<String>,
    /// Deliverables or expected documents presented to the deciders.
    requires: Vec<String>,
    /// Those of `requires` not linked yet: the committee can still decide.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missing: Vec<String>,
    /// What the decision produces, such as its minutes, with the linked document or none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deliverables: Vec<DeliverableState>,
    /// Where its deliverables are filed: save a copy here with save_to_folder.
    #[serde(skip_serializing_if = "Option::is_none")]
    deliverables_folder: Option<FolderRef>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    comment: Option<String>,
}

#[derive(Serialize)]
struct RoleState {
    key: String,
    name: String,
    /// It decides at a checkpoint.
    decides: bool,
    members: usize,
    /// Whether the person you act for holds this role: its decisions are theirs.
    yours: bool,
}

#[derive(Serialize)]
struct ProcessStateOut {
    state_revision: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    yaml: Option<String>,
    process: String,
    /// running, done or no_go (stopped by a checkpoint's No-Go: the phases after it stay locked).
    status: ProcessStatus,
    current_phase: Option<String>,
    /// Whether the person you act for can file and link documents.
    can_write: bool,
    /// Phase or activity number -> key, in process order.
    numbers: BTreeMap<String, String>,
    roles: Vec<RoleState>,
    phases: Vec<WorkState>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checkpoints: Vec<CheckpointState>,
    /// Documents the project brings, expected by the process.
    expected_documents: Vec<DeliverableState>,
    /// Attachments and produced files of this conversation, that save_to_folder can file.
    conversation_files: Vec<crate::documents::mcp::ConversationFile>,
}

/// One element of the process in full, with what an agent needs to work on it.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Element {
    Phase(WorkElement),
    Activity(WorkElement),
    Checkpoint(CheckpointElement),
    Role(RoleElement),
}

/// Guidance of what holds an element: the process, its phase, the activities above it.
#[derive(Serialize)]
struct Within {
    /// process, phase or activity.
    level: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    number: Option<String>,
    name: String,
    guidance: String,
}

/// A role as an element names it: who owns, contributes or decides, and what it means.
#[derive(Serialize)]
struct RoleBrief {
    key: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    guidance: Option<String>,
    members: usize,
    /// Whether the person you act for holds it.
    yours: bool,
}

#[derive(Serialize)]
struct WorkElement {
    #[serde(flatten)]
    state: WorkState,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// Its know-how, in Markdown: expectations, pitfalls, quality criteria, who does what.
    #[serde(skip_serializing_if = "Option::is_none")]
    guidance: Option<String>,
    /// The guidance of what holds it, the process first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    within: Vec<Within>,
    /// The role in charge.
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<RoleBrief>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    contributors: Vec<RoleBrief>,
    /// Its own activities, by number: read one with this tool for its detail.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<WorkRef>,
    /// The checkpoints it comes after, between phases or between activities, directly
    /// or through the work above it: their decision with its conditions and their
    /// deliverables such as minutes, or pending while they lock it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checkpoints_before: Vec<CheckpointState>,
}

#[derive(Serialize)]
struct CheckpointElement {
    #[serde(flatten)]
    state: CheckpointState,
    /// How the committee prepares and decides, in Markdown.
    #[serde(skip_serializing_if = "Option::is_none")]
    guidance: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    within: Vec<Within>,
    /// The deciding roles.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deciders: Vec<RoleBrief>,
}

#[derive(Serialize)]
struct RoleElement {
    #[serde(flatten)]
    role: RoleBrief,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    within: Vec<Within>,
    /// Phases and activities it owns.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    owns: Vec<WorkRef>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    contributes_to: Vec<WorkRef>,
    /// Checkpoints it decides at.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    decides_at: Vec<String>,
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

/// A phase or an activity designated by number ("1.2") or key; refused with the valid
/// numbers.
fn find_work<'a>(tree: &bp::WorkTree<'a>, designation: &str) -> AppResult<bp::WorkItem<'a>> {
    let wanted = designation.trim();
    let found = tree
        .item(wanted)
        .or_else(|| tree.work().iter().find(|item| item.number() == wanted));
    if let Some(item) = found {
        return Ok(item.clone());
    }
    let listed: Vec<String> = tree
        .work()
        .iter()
        .take(LISTED_WORK)
        .map(|item| {
            format!(
                "{} {} ({})",
                item.number(),
                item.work.key,
                truncate(&item.work.name, 60)
            )
        })
        .collect();
    Err(AppError::Unprocessable(format!(
        "No phase or activity `{}` in this process. Designate one by its number: {}.",
        truncate(wanted, 64),
        listed.join(", ")
    )))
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

/// Discovery and direct calls share the conversation and read-access checks.
async fn project_space(
    conn: &mut sqlx::PgConnection,
    bound: &Conversation,
) -> AppResult<Option<Space>> {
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
    Ok((space.kind == SpaceKind::Project).then_some(space))
}

async fn open(state: &AppState, bound: &Conversation) -> AppResult<Opened> {
    let mut conn = state.pool.acquire().await?;
    let space = project_space(&mut conn, bound)
        .await?
        .ok_or_else(|| AppError::Unprocessable(NO_PROCESS.into()))?;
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
        tracing::warn!(%error, "process decision recorders' names unavailable");
        HashMap::new()
    })
}

/// The live deliverables folders of the process, by leaf key then by checkpoint key,
/// with their path and first documents.
async fn deliverables_folders(
    state: &AppState,
    opened: &Opened,
    mapped: &super::ProcessFolders,
) -> AppResult<(BTreeMap<String, FolderRef>, BTreeMap<String, FolderRef>)> {
    if mapped.work.is_empty() && mapped.checkpoints.is_empty() {
        return Ok((BTreeMap::new(), BTreeMap::new()));
    }
    let mut conn = state.pool.acquire().await?;
    let (folders, _) = corpus::live(
        &mut conn,
        opened.space.id,
        &opened.def,
        mapped,
        &Default::default(),
    )
    .await?;
    let ids: Vec<Uuid> = folders
        .work
        .values()
        .filter_map(|f| f.deliverables_folder_id)
        .chain(folders.checkpoints.values().copied())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    // Its full path, as its cards show it, wherever the folder now sits.
    let paths = crate::db::folder_paths(&mut *conn, opened.space.id, &ids).await?;
    // Counts stay in SQL; only the first ten rows of each relevant folder leave it.
    let rows: Vec<(Uuid, i64, Option<Uuid>, Option<String>)> = sqlx::query_as(
        "select f.id, c.total, d.id, d.name from unnest($1::uuid[]) f(id)
         cross join lateral (
            select count(*) as total from document where folder_id = f.id and space_id = $2
                and purpose = 'source' and session_id is null and deletion_id is null
         ) c
         left join lateral (
            select id, name from document where folder_id = f.id and space_id = $2
                and purpose = 'source' and session_id is null and deletion_id is null
            order by name, id limit $3
         ) d on true order by f.id, d.name, d.id",
    )
    .bind(&ids)
    .bind(opened.space.id)
    .bind(LISTED_PER_FOLDER as i64)
    .fetch_all(&mut *conn)
    .await?;
    let mut held: BTreeMap<Uuid, Vec<DocumentRef>> = BTreeMap::new();
    let mut counts = BTreeMap::new();
    for (folder, total, id, document) in rows {
        counts.insert(folder, total);
        if let (Some(id), Some(document)) = (id, document) {
            held.entry(folder).or_default().push(DocumentRef {
                id,
                name: name(&document),
            });
        }
    }
    let refer = |(key, id): (String, Uuid)| {
        let path = paths.get(&id)?.clone();
        let documents = held.get(&id).map(Vec::as_slice).unwrap_or_default();
        let more =
            (counts.get(&id).copied().unwrap_or_default() as usize).saturating_sub(documents.len());
        Some((
            key,
            FolderRef {
                id,
                path,
                documents: documents.to_vec(),
                more,
            },
        ))
    };
    let work = folders
        .work
        .into_iter()
        .filter_map(|(key, f)| Some((key, f.deliverables_folder_id?)))
        .filter_map(&refer)
        .collect();
    let checkpoints = folders.checkpoints.into_iter().filter_map(refer).collect();
    Ok((work, checkpoints))
}

/// What both reading tools read once per call: the process as the person sees it, the
/// names of the documents it points to, its deliverables folders and who recorded its
/// decisions.
struct Reading {
    opened: Opened,
    view: bp::ProcessView,
    documents: BTreeMap<Uuid, String>,
    work_folders: BTreeMap<String, FolderRef>,
    checkpoint_folders: BTreeMap<String, FolderRef>,
    people: HashMap<String, String>,
}

impl Reading {
    async fn load(state: &AppState, bound: &Conversation, wanted: Option<&str>) -> AppResult<Self> {
        let opened = open(state, bound).await?;
        let actor = bp::Actor {
            user: &bound.person,
            roles: &opened.roles,
            is_owner: opened.is_owner,
        };
        let view = bp::derive_view(&opened.def, &opened.row.state, &actor);
        let def = &opened.def;
        let tree = def.tree();
        let work = tree.work();
        let checkpoints = tree.checkpoints();
        // A targeted element only renders its own work/checkpoint and preceding checkpoints.
        // Role guidance renders references, with no documents or decision recorders.
        let (work_keys, checkpoint_keys): (BTreeSet<&str>, BTreeSet<&str>) = match wanted {
            None => (
                work.iter().map(|w| w.work.key.as_str()).collect(),
                checkpoints.iter().map(|c| c.key.as_str()).collect(),
            ),
            Some(key) if key.starts_with("role:") => Default::default(),
            Some(key) => {
                if let Some(checkpoint) = tree.checkpoint(key) {
                    (BTreeSet::new(), BTreeSet::from([checkpoint.key.as_str()]))
                } else if let Ok(item) = find_work(&tree, key) {
                    (
                        BTreeSet::from([item.work.key.as_str()]),
                        tree.checkpoints_behind(&item.work.key)
                            .into_iter()
                            .map(|c| c.key.as_str())
                            .collect(),
                    )
                } else {
                    Default::default()
                }
            }
        };
        let input_documents = view
            .work
            .iter()
            .filter(|w| work_keys.contains(w.key.as_str()))
            .flat_map(|w| &w.inputs)
            .filter_map(|input| input.document_id.as_deref());
        let ids: Vec<Uuid> = def
            .expected
            .iter()
            .filter(|_| wanted.is_none())
            .map(|e| e.key.as_str())
            .chain(
                work.iter()
                    .filter(|w| work_keys.contains(w.work.key.as_str()))
                    .flat_map(|w| &w.work.deliverables)
                    .map(|d| d.key.as_str()),
            )
            .chain(
                checkpoints
                    .iter()
                    .filter(|c| checkpoint_keys.contains(c.key.as_str()))
                    .flat_map(|c| &c.deliverables)
                    .map(|d| d.key.as_str()),
            )
            .filter_map(|key| linked(&opened.row.state, key))
            .chain(input_documents.filter_map(|id| Uuid::parse_str(id).ok()))
            .collect();
        let documents = if ids.is_empty() {
            BTreeMap::new()
        } else {
            document_names(state, opened.space.id, &ids).await?
        };
        let people = person_names(
            state,
            view.checkpoints
                .iter()
                .filter(|c| checkpoint_keys.contains(c.key.as_str()))
                .filter_map(|c| c.record.as_ref())
                .map(|r| r.recorded_by.clone())
                .collect(),
        )
        .await;
        let mapped = super::ProcessFolders {
            work: opened
                .row
                .folders
                .work
                .iter()
                .filter(|(k, _)| work_keys.contains(k.as_str()))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            checkpoints: opened
                .row
                .folders
                .checkpoints
                .iter()
                .filter(|(k, _)| checkpoint_keys.contains(k.as_str()))
                .map(|(k, v)| (k.clone(), *v))
                .collect(),
            ..Default::default()
        };
        let (work_folders, checkpoint_folders) =
            deliverables_folders(state, &opened, &mapped).await?;
        Ok(Self {
            opened,
            view,
            documents,
            work_folders,
            checkpoint_folders,
            people,
        })
    }

    fn def(&self) -> &ProcessDefinition {
        &self.opened.def
    }

    fn document(&self, id: Option<Uuid>) -> Option<DocumentRef> {
        id.and_then(|id| {
            self.documents
                .get(&id)
                .map(|n| DocumentRef { id, name: name(n) })
        })
    }

    fn deliverables(&self, deliverables: &[bp::Deliverable]) -> Vec<DeliverableState> {
        deliverables
            .iter()
            .map(|d| DeliverableState {
                key: d.key.clone(),
                name: name(&d.name),
                document: self.document(linked(&self.opened.row.state, &d.key)),
            })
            .collect()
    }

    /// Every process action also requires writing in the project: a reader has none.
    fn yours(&self, actions: &[ActionKind]) -> Vec<ActionKind> {
        if self.opened.can_write {
            actions.to_vec()
        } else {
            Vec::new()
        }
    }

    fn work_view(&self, key: &str) -> Option<&bp::WorkView> {
        self.view.work.iter().find(|w| w.key == key)
    }

    fn status(&self, key: &str) -> WorkStatus {
        self.work_view(key).map_or(WorkStatus::Todo, |w| w.status)
    }

    fn work_ref(&self, number: String, work: &bp::Work) -> WorkRef {
        WorkRef {
            number,
            key: work.key.clone(),
            name: name(&work.name),
            status: self.status(&work.key),
        }
    }

    fn inputs(&self, tree: &bp::WorkTree<'_>, view: &bp::WorkView) -> Vec<InputState> {
        let def = self.def();
        view.inputs
            .iter()
            .map(|input| {
                let document = self.document(
                    input
                        .document_id
                        .as_deref()
                        .and_then(|id| Uuid::parse_str(id).ok()),
                );
                let (kind, key) = input
                    .reference
                    .split_once(':')
                    .unwrap_or(("", &input.reference));
                let known = kind != "document"
                    && (def.expected.iter().any(|e| e.key == key) || tree.producer(key).is_some());
                // Unavailable, a deliverable says which work is meant to produce it.
                let available = input.available && document.is_some();
                let produced_by = (kind == "deliverable" && !available)
                    .then(|| tree.producer(key))
                    .flatten()
                    .map(|producer| match producer {
                        bp::Producer::Work(item) => item.number(),
                        bp::Producer::Checkpoint(checkpoint) => checkpoint.key.clone(),
                    });
                InputState {
                    key: input.reference.clone(),
                    name: known.then(|| name(tree.document_name(key))),
                    available,
                    produced_by,
                    document,
                }
            })
            .collect()
    }

    /// A phase or an activity, with its activities below it when `nested`.
    fn work_state(
        &self,
        tree: &bp::WorkTree<'_>,
        item: &bp::WorkItem<'_>,
        nested: bool,
    ) -> WorkState {
        let def = self.def();
        let view = self.work_view(&item.work.key);
        let phase = def.phase(&item.work.key).filter(|_| item.is_phase());
        let leaf = item.work.is_leaf().then(|| LeafState {
            your_actions: view.map(|w| self.yours(&w.actions)).unwrap_or_default(),
            inputs_declared: !item.work.inputs.is_empty(),
            inputs: view.map(|w| self.inputs(tree, w)).unwrap_or_default(),
            deliverables: self.deliverables(&item.work.deliverables),
            deliverables_folder: self.work_folders.get(&item.work.key).cloned(),
        });
        let (activities, checkpoints) = if nested {
            (
                item.work
                    .activities
                    .iter()
                    .filter_map(|child| tree.item(&child.key))
                    .map(|child| self.work_state(tree, child, true))
                    .collect(),
                item.work
                    .checkpoints
                    .iter()
                    .filter_map(|c| tree.checkpoint(&c.key))
                    .map(|c| self.checkpoint_state(tree, c))
                    .collect(),
            )
        } else {
            (Vec::new(), Vec::new())
        };
        WorkState {
            number: item.number(),
            key: item.work.key.clone(),
            name: name(&item.work.name),
            status: self.status(&item.work.key),
            required: item.parent().and_then(|parent| {
                parent
                    .activities
                    .iter()
                    .find(|a| a.key == item.work.key)
                    .map(|a| a.required)
            }),
            needs: match (phase, item.parent()) {
                (Some(phase), _) => phase.needs.clone(),
                (None, Some(parent)) => item
                    .work
                    .needs
                    .iter()
                    .filter(|need| parent.checkpoints.iter().any(|c| &c.key == *need))
                    .cloned()
                    .collect(),
                (None, None) => Vec::new(),
            },
            locked_by: view.map(|v| v.locked_by.clone()).unwrap_or_default(),
            after: item
                .after()
                .into_iter()
                .map(|(number, work)| self.work_ref(number, work))
                .collect(),
            leaf,
            activities,
            checkpoints,
        }
    }

    fn checkpoint_state(
        &self,
        tree: &bp::WorkTree<'_>,
        checkpoint: &bp::CheckpointItem<'_>,
    ) -> CheckpointState {
        let def = self.def();
        let process_state = &self.opened.row.state;
        let view = self
            .view
            .checkpoints
            .iter()
            .find(|c| c.key == checkpoint.key);
        let person = |id: &String| self.people.get(id).cloned().unwrap_or_else(|| id.clone());
        CheckpointState {
            key: checkpoint.key.clone(),
            name: name(&checkpoint.name),
            description: checkpoint.description.clone(),
            inside: checkpoint
                .parent()
                .and_then(|parent| tree.item(&parent.key))
                .map(bp::WorkItem::number),
            needs: checkpoint.needs.clone(),
            status: view.map_or(CheckpointStatus::Pending, |v| v.status),
            by: checkpoint.by.clone(),
            by_names: checkpoint
                .by
                .iter()
                .filter_map(|key| role_name(def, key))
                .collect(),
            criteria: checkpoint.criteria.clone(),
            requires: checkpoint.requires.clone(),
            missing: view.map(|v| v.missing.clone()).unwrap_or_default(),
            deliverables: self.deliverables(&checkpoint.deliverables),
            deliverables_folder: self.checkpoint_folders.get(&checkpoint.key).cloned(),
            decision: view.and_then(|v| v.record.as_ref()).and_then(|record| {
                Some(DecisionState {
                    outcome: process_state.checkpoints.get(&checkpoint.key)?.decision,
                    decided_on: record.decided_on.clone(),
                    recorded_by: person(&record.recorded_by),
                    conditions: record.conditions.clone(),
                    comment: record.comment.clone(),
                })
            }),
            your_actions: view.map(|v| self.yours(&v.actions)).unwrap_or_default(),
        }
    }

    fn role_brief(&self, role: &bp::ProcessRole) -> RoleBrief {
        RoleBrief {
            key: role.key.clone(),
            name: name(&role.name),
            description: role.description.clone(),
            guidance: role.guidance.clone(),
            members: self
                .opened
                .row
                .role_assignments
                .get(&role.key)
                .map_or(0, Vec::len),
            yours: self.opened.roles.contains(&role.key),
        }
    }

    fn roles(&self, keys: &[String]) -> Vec<RoleBrief> {
        keys.iter()
            .filter_map(|key| self.def().role(key))
            .map(|role| self.role_brief(role))
            .collect()
    }

    /// The process's guidance, when it has some.
    fn process_guidance(&self) -> Vec<Within> {
        let def = self.def();
        def.guidance
            .iter()
            .map(|guidance| Within {
                level: "process",
                number: None,
                name: name(&def.name),
                guidance: guidance.clone(),
            })
            .collect()
    }

    /// The process's guidance, then that of each work above an element, its phase
    /// first.
    fn within(&self, tree: &bp::WorkTree<'_>, ancestors: &[&bp::Work]) -> Vec<Within> {
        let mut within = self.process_guidance();
        for (depth, ancestor) in ancestors.iter().enumerate() {
            if let Some(guidance) = &ancestor.guidance {
                within.push(Within {
                    level: if depth == 0 { "phase" } else { "activity" },
                    number: tree.item(&ancestor.key).map(bp::WorkItem::number),
                    name: name(&ancestor.name),
                    guidance: guidance.clone(),
                });
            }
        }
        within
    }

    fn work_element(&self, tree: &bp::WorkTree<'_>, item: &bp::WorkItem<'_>) -> Element {
        let def = self.def();
        let within = self.within(tree, &item.ancestors);
        let children = item
            .work
            .activities
            .iter()
            .filter_map(|child| tree.item(&child.key))
            .map(|child| self.work_ref(child.number(), child.work))
            .collect();
        let element = WorkElement {
            state: self.work_state(tree, item, false),
            description: item.work.description.clone(),
            guidance: item.work.guidance.clone(),
            within,
            owner: item
                .work
                .owner
                .as_deref()
                .and_then(|key| def.role(key))
                .map(|role| self.role_brief(role)),
            contributors: self.roles(&item.work.contributors),
            children,
            checkpoints_before: tree
                .checkpoints_behind(&item.work.key)
                .into_iter()
                .map(|c| self.checkpoint_state(tree, c))
                .collect(),
        };
        if item.is_phase() {
            Element::Phase(element)
        } else {
            Element::Activity(element)
        }
    }

    fn role_element(&self, tree: &bp::WorkTree<'_>, role: &bp::ProcessRole) -> Element {
        let def = self.def();
        let refs = |pick: &dyn Fn(&bp::Work) -> bool| {
            tree.work()
                .iter()
                .filter(|item| pick(item.work))
                .map(|item| self.work_ref(item.number(), item.work))
                .collect::<Vec<_>>()
        };
        Element::Role(RoleElement {
            role: self.role_brief(role),
            within: self.process_guidance(),
            owns: refs(&|w| w.owner.as_deref() == Some(role.key.as_str())),
            contributes_to: refs(&|w| w.contributors.contains(&role.key)),
            decides_at: def
                .all_checkpoints()
                .into_iter()
                .filter(|c| c.by.contains(&role.key))
                .map(|c| c.key.clone())
                .collect(),
        })
    }
}

fn linked(state: &bp::ProcessState, key: &str) -> Option<Uuid> {
    state
        .deliverables
        .get(key)
        .and_then(|d| d.document_id.as_deref())
        .and_then(|id| Uuid::parse_str(id).ok())
}

async fn read_state(
    state: &AppState,
    bound: &Conversation,
    input: ReadProcessState,
) -> AppResult<ProcessStateOut> {
    let reading = Reading::load(state, bound, None).await?;
    let def = reading.def();
    let tree = def.tree();
    let work = tree.work();
    let deciding = def.deciding_roles();
    let roles: &RoleAssignments = &reading.opened.row.role_assignments;
    Ok(ProcessStateOut {
        state_revision: reading.opened.row.state_revision,
        yaml: if input.include_yaml {
            require_write(&reading.opened)?;
            Some(reading.opened.row.applied_yaml.clone())
        } else {
            None
        },
        process: name(&def.name),
        status: reading.view.status,
        current_phase: reading.view.current_phase.clone(),
        can_write: reading.opened.can_write,
        numbers: work
            .iter()
            .map(|item| (item.number(), item.work.key.clone()))
            .collect(),
        roles: def
            .roles
            .iter()
            .map(|role| RoleState {
                key: role.key.clone(),
                name: name(&role.name),
                decides: deciding.contains(role.key.as_str()),
                members: roles.get(&role.key).map_or(0, Vec::len),
                yours: reading.opened.roles.contains(&role.key),
            })
            .collect(),
        phases: work
            .iter()
            .filter(|item| item.is_phase())
            .map(|item| reading.work_state(&tree, item, true))
            .collect(),
        checkpoints: tree
            .checkpoints()
            .iter()
            .filter(|c| !c.is_nested())
            .map(|c| reading.checkpoint_state(&tree, c))
            .collect(),
        expected_documents: def
            .expected
            .iter()
            .map(|e| DeliverableState {
                key: e.key.clone(),
                name: name(&e.name),
                document: reading.document(linked(&reading.opened.row.state, &e.key)),
            })
            .collect(),
        conversation_files: crate::documents::mcp::conversation_files(
            &state.pool,
            reading.opened.space.id,
            bound.session,
        )
        .await?,
    })
}

/// One phase, activity, checkpoint or role in full; refused with what can be read.
async fn read_element(
    state: &AppState,
    bound: &Conversation,
    input: ReadProcessElement,
) -> AppResult<Element> {
    let wanted = input.key.trim();
    let reading = Reading::load(state, bound, Some(wanted)).await?;
    let def = reading.def();
    let tree = def.tree();
    if let Some(role) = wanted.strip_prefix("role:") {
        return def
            .role(role.trim())
            .map(|role| reading.role_element(&tree, role))
            .ok_or_else(|| unknown_element(&tree, role));
    }
    if let Some(checkpoint) = tree.checkpoint(wanted) {
        let element = CheckpointElement {
            state: reading.checkpoint_state(&tree, checkpoint),
            guidance: checkpoint.guidance.clone(),
            within: reading.within(&tree, &checkpoint.ancestors),
            deciders: reading.roles(&checkpoint.by),
        };
        return Ok(Element::Checkpoint(element));
    }
    if let Ok(item) = find_work(&tree, wanted) {
        return Ok(reading.work_element(&tree, &item));
    }
    def.role(wanted)
        .map(|role| reading.role_element(&tree, role))
        .ok_or_else(|| unknown_element(&tree, wanted))
}

fn unknown_element(tree: &bp::WorkTree<'_>, wanted: &str) -> AppError {
    let def = tree.definition();
    let work: Vec<String> = tree
        .work()
        .iter()
        .take(LISTED_WORK)
        .map(|item| format!("{} {}", item.number(), item.work.key))
        .collect();
    let checkpoints: Vec<&str> = def
        .all_checkpoints()
        .iter()
        .map(|c| c.key.as_str())
        .collect();
    let roles: Vec<&str> = def.roles.iter().map(|r| r.key.as_str()).collect();
    AppError::Unprocessable(format!(
        "No element `{}` in this process. Phases and activities: {}. Checkpoints: {}. Roles: {}.",
        truncate(wanted, 64),
        work.join(", "),
        checkpoints.join(", "),
        roles.join(", ")
    ))
}

/// Checks a link with the person's rights and proposes it to them; a link already
/// there is done, and one the process refuses now is an error that says why.
async fn propose(
    state: &AppState,
    bound: &Conversation,
    input: ProposeDeliverableLink,
) -> AppResult<Proposal> {
    let opened = open(state, bound).await?;
    let tree = opened.def.tree();
    let producer = match (input.activity.as_deref(), input.checkpoint.as_deref()) {
        (Some(work), None) => Designated::Work(find_work(&tree, work)?),
        (None, Some(checkpoint)) => {
            Designated::Checkpoint(find_checkpoint(&opened.def, checkpoint)?)
        }
        _ => {
            return Err(AppError::Unprocessable(
                "Designate the phase or activity (by its number or key) or the checkpoint (by its key) that produces the deliverable: one of them.".into(),
            ));
        }
    };
    if let Designated::Work(target) = &producer
        && !target.work.is_leaf()
    {
        return Err(AppError::Unprocessable(format!(
            "{} has activities: designate the activity that produces the deliverable, by its number or key.",
            producer.said()
        )));
    }
    let wanted = input.deliverable.trim();
    let deliverable = producer
        .deliverables()
        .iter()
        .find(|d| d.key == wanted)
        .ok_or_else(|| {
            let expected: Vec<String> = producer
                .deliverables()
                .iter()
                .map(|d| format!("{} ({})", d.key, truncate(&d.name, 60)))
                .collect();
            AppError::Unprocessable(if expected.is_empty() {
                format!("{} expects no deliverable.", producer.said())
            } else {
                format!(
                    "{} has no deliverable `{}`. Its deliverables: {}.",
                    producer.said(),
                    truncate(wanted, 64),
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
            "This is not a document of the project: save a copy into the deliverables folder with save_to_folder first, then propose the document it returns.".into(),
        )
    })?;
    let current = opened
        .row
        .state
        .deliverables
        .get(&deliverable.key)
        .and_then(|d| d.document_id.as_deref())
        .and_then(|id| Uuid::parse_str(id).ok());
    // A link replaces the document linked so far: the card names it, as a person
    // would unlink it first. A document deleted since names nothing.
    let replaces = match current {
        Some(id) if id != input.document_id => document_names(state, opened.space.id, &[id])
            .await?
            .remove(&id),
        _ => None,
    };
    let link = match &producer {
        Designated::Work(target) => AgentActionLink {
            activity_number: Some(target.number()),
            activity_name: Some(name(&target.work.name)),
            checkpoint_name: None,
            deliverable_key: deliverable.key.clone(),
            deliverable_name: name(&deliverable.name),
            replaces,
        },
        Designated::Checkpoint(checkpoint) => AgentActionLink {
            activity_number: None,
            activity_name: None,
            checkpoint_name: Some(name(&checkpoint.name)),
            deliverable_key: deliverable.key.clone(),
            deliverable_name: name(&deliverable.name),
            replaces,
        },
    };
    if current == Some(input.document_id) {
        return Ok(Proposal::AlreadyDone(Outcome {
            status: "done",
            link: Some(OutcomeLink {
                producer: producer.designation(),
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
    // Work locked by a checkpoint refuses the link now, saying which decision it waits for.
    bp::check_action(&opened.def, &opened.row.state, &request).map_err(project::refusal)?;
    let path = crate::db::folder_path(&state.pool, opened.space.id, folder).await?;
    Ok(Proposal::Action(Box::new((
        ActionRequest::LinkDeliverable {
            deliverable_key: deliverable.key.clone(),
            document_id: input.document_id,
            expected_document_id: current,
        },
        AgentActionPreview {
            link: Some(link),
            ..AgentActionPreview::new(
                (&opened.space).into(),
                AgentActionFolder { id: folder, path },
                document,
            )
        },
    ))))
}

/// What a link proposal designates as producing the deliverable.
enum Designated<'a> {
    Work(bp::WorkItem<'a>),
    Checkpoint(&'a bp::Checkpoint),
}

impl Designated<'_> {
    fn deliverables(&self) -> &[bp::Deliverable] {
        match self {
            Self::Work(target) => &target.work.deliverables,
            Self::Checkpoint(checkpoint) => &checkpoint.deliverables,
        }
    }

    /// As an outcome names it: the work's number or the checkpoint's name.
    fn designation(&self) -> String {
        match self {
            Self::Work(target) => target.number(),
            Self::Checkpoint(checkpoint) => name(&checkpoint.name),
        }
    }

    fn said(&self) -> String {
        match self {
            Self::Work(target) => format!("{} {}", kind(target), target.number()),
            Self::Checkpoint(checkpoint) => format!("Checkpoint `{}`", checkpoint.key),
        }
    }
}

fn kind(item: &bp::WorkItem<'_>) -> &'static str {
    if item.is_phase() { "Phase" } else { "Activity" }
}

/// A checkpoint designated by its key; refused with the valid keys.
fn find_checkpoint<'a>(def: &'a ProcessDefinition, key: &str) -> AppResult<&'a bp::Checkpoint> {
    let wanted = key.trim();
    def.checkpoint(wanted).ok_or_else(|| {
        let listed: Vec<String> = def
            .all_checkpoints()
            .iter()
            .map(|c| format!("{} ({})", c.key, truncate(&c.name, 60)))
            .collect();
        AppError::Unprocessable(if listed.is_empty() {
            "This process has no checkpoint.".into()
        } else {
            format!(
                "No checkpoint `{}` in this process. Its checkpoints: {}.",
                truncate(wanted, 64),
                listed.join(", ")
            )
        })
    })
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
            "read_process_state" => json(read_state(&self.state, bound, decode(args)?).await?),
            "read_process_element" => json(read_element(&self.state, bound, decode(args)?).await?),
            "propose_process_change" => {
                let call = Call::new(bound, meta, name, &args)?;
                agent_actions::propose(&self.state, &call, async {
                    let opened = open(&self.state, bound).await?;
                    require_write(&opened)?;
                    project::change::propose(
                        &self.state,
                        &opened.space,
                        &bound.person,
                        decode(args)?,
                    )
                    .await
                })
                .await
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
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let bound: Conversation = bound(&context)?;
        // Resolve applicability once at discovery, without loading process state
        // or adding an authority refresh to each model call. Errors are not absence.
        let available: AppResult<bool> = async {
            let mut conn = self.state.pool.acquire().await?;
            let Some(space) = project_space(&mut conn, &bound).await? else {
                return Ok(false);
            };
            Ok(sqlx::query_scalar(
                "select exists(select 1 from process_instance where space_id = $1)",
            )
            .bind(space.id)
            .fetch_one(&mut *conn)
            .await?)
        }
        .await;
        if !available.map_err(|error| ErrorData::internal_error(error.client_message(), None))? {
            return Ok(ListToolsResult::default());
        }
        Ok(ListToolsResult {
            tools: vec![
                tool::<ReadProcessState>(
                    "read_process_state",
                    "Read the business process of this conversation's project, in short: phases and their activities, nested up to two levels, with their numbers (activity 1.2 is the second activity of phase 1, activity 1.2.1 the first below it) and statuses; for an activity, the activities beside it it is meant to come after (after, an order to follow, never a lock); the phases and activities locked with all the work below them by a checkpoint not decided Go yet (locked_by); the checkpoints between phases, and inside each phase or activity those between its activities (their committee's roles, criteria, presented deliverables still missing, own deliverables such as minutes with their folder, and recorded decision); roles that decide and those the person you act for holds; what that person can do now on each phase or activity without activities and each checkpoint (your_actions); expected deliverables with their linked document or none; for each phase or activity without activities, its inputs (the documents it works from: the ones the process declares, available or not, else every document produced upstream; each with the project document to read by its id), deliverables and deliverables folder (deliverables_folder: where its deliverables are saved); and the files of this conversation. Holds no guidance: read an element with read_process_element for its know-how. Designate phases and activities by number.",
                )?,
                tool::<ReadProcessElement>(
                    "read_process_element",
                    "Read one element of the process in full: a phase or an activity (by number or key), a checkpoint or a role (by key). Returns its description and guidance (the know-how: expectations, pitfalls, quality criteria, who does what), the guidance of the process and of the phase and activities that hold it, the description and guidance of its owner, contributor or deciding roles, and its number, status, inputs, deliverables, deliverables_folder (where its deliverables are saved) and activities; for a phase or an activity, the checkpoints it comes after with their decision, conditions and minutes (checkpoints_before); for a checkpoint between activities, the phase or activity it stands in (inside). Call it before working on an activity, and whenever the person mentions a phase, activity, checkpoint or role of the process.",
                )?,
                agent_actions::proposing(tool::<ProposeDeliverableLink>(
                    "propose_deliverable_link",
                    "Link a project document to an expected deliverable of a phase or activity without activities, designated by its number (e.g. \"1.1\") or key, or of a checkpoint, designated by its key (such as its minutes). The person accepts or refuses it on a card first; the result says what they decided. A phase or an activity locked by a checkpoint not decided Go refuses it and says which. Call read_process_state first.",
                )?),
                agent_actions::proposing(tool::<project::change::Change>(
                    "propose_process_change",
                    "Propose one atomic change for explicit human acceptance. Read state_revision first. For YAML edits read_process_state(include_yaml=true), then use operations (set, add, remove, move with key paths such as phases.scope.activities.gc01.name). actions use stable keys: finish_activity or reopen_activity, up to 20. A committee decision must be alone: decide_go, decide_go_with_conditions or decide_no_go with decision.decided_on (YYYY-MM-DD), decision.conditions for conditional Go and comment for No-Go. Never invent a decision.",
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
    fn work_is_designated_by_number_or_key() {
        let def = definition();
        let tree = def.tree();
        assert_eq!(find_work(&tree, " 1.2 ").unwrap().work.key, "risks");
        assert_eq!(find_work(&tree, "write").unwrap().number(), "2.1");
        assert_eq!(find_work(&tree, "2").unwrap().work.key, "answer");
    }

    #[test]
    fn unknown_work_lists_the_valid_numbers() {
        let def = definition();
        let tree = def.tree();
        let message = find_work(&tree, "3.1").err().unwrap().client_message();
        assert!(message.contains("No phase or activity `3.1`"), "{message}");
        assert!(message.contains("1.1 read_rfp (Lire le DCE)"), "{message}");
        assert!(message.contains("2.1 write (Rédiger)"), "{message}");
        let message = unknown_element(&tree, "nope").client_message();
        assert!(message.contains("Roles: lead."), "{message}");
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
        assert!(decode::<ReadProcessElement>(serde_json::json!({"key": "1.1"})).is_ok());
        assert!(decode::<ReadProcessElement>(serde_json::json!({"id": "1.1"})).is_err());
    }
}
