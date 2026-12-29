// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Business processes (schema 2 YAML). A team edits drafts and publishes immutable
//! versions; a project holds at most one instance: an applied revision, a draft,
//! role assignments, stored facts and an immutable journal. The YAML text is the
//! single source; `fred_business_process::process` reads and validates it.
//! Process roles grant no space right: every action also requires Write now.

mod agents;
mod assistant;
mod assistant_mcp;
mod corpus;
mod project;
mod project_mcp;
mod team;
pub mod upgrade;

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use fred_business_process::process::{
    self as bp, ActionKind, AgentSpec, ApplyPlan, ProcessDiagnostic, ProcessReport, ProcessRole,
    ProcessScope, ProcessStatus, ProcessView, Severity,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub use assistant::{ASSISTANT_CAPABILITY, ASSISTANT_PROMPT, assistant_prompt_revised_at};
pub(crate) use assistant::{configure_turn, is_platform_agent};
pub use assistant_mcp::routes as assistant_mcp_routes;
pub use project::FilledDeliverable;
pub(crate) use project::act;
pub(crate) use project::change;
pub(crate) use project::{filled_by, process_uses_team_agent, progress};
pub use project_mcp::routes as project_mcp_routes;

use crate::{
    api::AppState,
    auth::CurrentUser,
    domain::{Space, SpaceKind},
    error::{AppError, AppResult},
};

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(team::list_processes, team::create_process))
        .routes(routes!(team::get_process, team::archive_process))
        .routes(routes!(team::save_process_draft))
        .routes(routes!(team::publish_process))
        .routes(routes!(team::validate_process))
        .routes(routes!(project::available_processes))
        .routes(routes!(
            project::get_project_process,
            project::associate_process
        ))
        .routes(routes!(project::save_project_process_draft))
        .routes(routes!(project::preview_project_process_apply))
        .routes(routes!(project::apply_project_process))
        .routes(routes!(project::assign_project_process_roles))
        .routes(routes!(project::act_on_project_process))
        .routes(routes!(project::open_activity_page))
        .routes(routes!(assistant::get_process_assistant))
        .routes(routes!(assistant::create_process_conversation))
}

/// Role key -> subjects of project members who hold it.
pub type RoleAssignments = BTreeMap<String, Vec<String>>;

#[derive(Serialize, ToSchema)]
pub struct ProcessSummary {
    pub id: Uuid,
    /// From the last valid draft.
    #[schema(required = true)]
    pub key: Option<String>,
    pub name: String,
    #[schema(required = true)]
    pub description: Option<String>,
    #[schema(required = true)]
    pub latest_version: Option<i32>,
    pub draft_valid: bool,
    /// The draft text differs from the latest published version (true before any).
    pub draft_changed_since_publish: bool,
    pub phases_count: u32,
    /// Distinct agents advised by activities.
    pub agents_count: u32,
    /// Projects associated with one of its versions.
    pub projects_count: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateProcessRequest {
    /// Omitted: an empty draft.
    #[schema(max_length = 100000)]
    pub yaml: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessVersionSummary {
    pub version: i32,
    pub published_at: DateTime<Utc>,
    pub published_by: String,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessDetail {
    pub id: Uuid,
    #[schema(required = true)]
    pub key: Option<String>,
    pub name: String,
    #[schema(required = true)]
    pub description: Option<String>,
    pub draft_yaml: String,
    pub draft_revision: i32,
    pub draft_valid: bool,
    /// Validation of the draft, plus a warning per advised agent unavailable here.
    pub diagnostics: Vec<ProcessDiagnostic>,
    /// Newest first.
    pub versions: Vec<ProcessVersionSummary>,
    #[schema(required = true)]
    pub published_yaml: Option<String>,
    /// Agents advised by the draft, resolved in the team.
    pub agents: Vec<ResolvedAgent>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveProcessDraftRequest {
    #[schema(max_length = 100000)]
    pub yaml: String,
    /// The revision this text was based on; a stale one returns 409.
    pub base_revision: i32,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessDraftSaved {
    pub draft_revision: i32,
    pub draft_valid: bool,
    pub diagnostics: Vec<ProcessDiagnostic>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PublishProcessRequest {
    pub base_revision: i32,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ValidateProcessRequest {
    #[schema(max_length = 100000)]
    pub yaml: String,
    pub scope: ProcessScope,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessValidation {
    pub valid: bool,
    pub diagnostics: Vec<ProcessDiagnostic>,
}

#[derive(Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentOrigin {
    Organization,
    Team,
    Project,
    /// Specified by the process, created in the project when it is applied.
    Process,
}

#[derive(Serialize, ToSchema)]
pub struct ResolvedAgent {
    /// As written in the YAML, e.g. `team/analyste-ao`.
    pub reference: String,
    #[schema(required = true)]
    pub agent_instance_id: Option<Uuid>,
    /// The space holding the agent, whose Agents page shows it.
    #[schema(required = true)]
    pub space_id: Option<Uuid>,
    #[schema(required = true)]
    pub display_name: Option<String>,
    #[schema(required = true)]
    pub description: Option<String>,
    /// The agent's short role line, as on its card; none for an agent still to create.
    #[schema(required = true)]
    pub role: Option<String>,
    #[schema(required = true)]
    pub origin: Option<AgentOrigin>,
    /// Not usable here now (unknown, disabled, unreadable or awaiting its
    /// Engagement review); the activity stays doable without it.
    pub missing: bool,
    /// The agent exists but waits, disabled, for its Engagement to be
    /// validated; `missing` is also true and the id points to its page.
    pub awaiting_validation: bool,
}

#[derive(Serialize, ToSchema)]
pub struct AvailableProcess {
    pub definition_id: Uuid,
    pub team_id: Uuid,
    pub team_name: String,
    /// Latest published version.
    pub version: i32,
    pub key: String,
    pub name: String,
    #[schema(required = true)]
    pub description: Option<String>,
    pub roles: Vec<ProcessRole>,
    /// Roles that decide at a checkpoint; one left without a member waits for an assignee.
    pub deciding_roles: Vec<String>,
    pub phases_count: u32,
    /// Agents the process specifies, proposed for creation in the project.
    pub agents: Vec<AgentSpec>,
    pub yaml: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcessSource {
    /// A published team version: give `definition_id` and `version`.
    pub definition_id: Option<Uuid>,
    pub version: Option<i32>,
    /// Or the project's own process text, valid in project scope.
    #[schema(max_length = 100000)]
    pub yaml: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AssociateProcessRequest {
    pub source: ProcessSource,
    #[serde(default)]
    #[schema(value_type = std::collections::HashMap<String, Vec<String>>)]
    pub role_assignments: RoleAssignments,
    /// Keys of `agents` to create as project agents; the others are dropped.
    #[serde(default)]
    pub create_agents: Vec<String>,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct ProcessEventEntry {
    pub id: Uuid,
    pub kind: String,
    #[schema(required = true)]
    pub target: Option<String>,
    #[schema(required = true)]
    pub comment: Option<String>,
    pub actor: String,
    pub at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct ProjectProcess {
    #[schema(required = true)]
    pub source_definition_id: Option<Uuid>,
    #[schema(required = true)]
    pub source_version: Option<i32>,
    pub applied_yaml: String,
    pub applied_revision: i32,
    pub draft_yaml: String,
    pub draft_revision: i32,
    pub draft_valid: bool,
    /// Validation of the draft, plus warnings for unavailable agents and deciding
    /// roles without a member.
    pub draft_diagnostics: Vec<ProcessDiagnostic>,
    /// The draft text differs from the applied revision.
    pub draft_differs: bool,
    #[schema(value_type = std::collections::HashMap<String, Vec<String>>)]
    pub role_assignments: RoleAssignments,
    pub state_revision: i32,
    pub status: ProcessStatus,
    /// Statuses derived from the applied revision and the stored facts.
    pub view: ProcessView,
    /// Agents advised by the applied revision.
    pub agents: Vec<ResolvedAgent>,
    /// Latest 50 events, newest first.
    pub journal: Vec<ProcessEventEntry>,
    /// Names of the documents linked to deliverables that still exist here.
    pub linked_documents: Vec<LinkedDocument>,
    /// The process's Resources folders that still exist, by phase or activity key and
    /// by checkpoint key.
    pub folders: ProcessFolders,
    /// The process's Wiki pages that still exist, by phase or activity key.
    pub wiki_pages: ProcessWikiPages,
}

/// Where a project's process stands: its most upstream current work, read from the
/// same derived view as `ProjectProcess`.
#[derive(Serialize, ToSchema)]
pub struct ProjectProgress {
    /// The project; its process page is the project's overview.
    pub space_id: Uuid,
    pub space_name: String,
    pub process_name: String,
    pub status: ProcessStatus,
    /// The first phase owed, in process order, neither done nor skipped; none once
    /// every phase is.
    #[schema(required = true)]
    pub phase_name: Option<String>,
    /// Its position in the process, from 1.
    #[schema(required = true)]
    pub phase_index: Option<u32>,
    pub phase_count: u32,
    /// In that phase, the first activity in progress, else the first neither done nor
    /// skipped; none for a phase without activities.
    #[schema(required = true)]
    pub activity_name: Option<String>,
    /// The first undecided checkpoint holding that work, else, with no activity
    /// left, the first undecided one of that phase (between phases once none is left).
    #[schema(required = true)]
    pub pending_checkpoint_name: Option<String>,
    /// Leaves (activities, and phases without any) done or skipped, from 0 to 1.
    pub progress: f64,
    /// The project's latest process event.
    pub changed_at: DateTime<Utc>,
}

/// Resources folders laid out for the process: a folder per phase and activity,
/// numbered and nested as the work is (`1 Phase/1.2 Activity/1.2.1 Activity`), and in
/// each leaf (a phase or an activity without activities) an inputs and a deliverables
/// folder named in the process's language (`Entrants`, `Livrables` or `Inputs`,
/// `Deliverables`); for each checkpoint that has deliverables, `Décisions/Checkpoint`
/// (`Decisions`) holding them.
#[derive(Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ProcessFolders {
    /// Phase or activity key -> its folders; keys are unique across the process.
    #[serde(default)]
    pub work: BTreeMap<String, WorkFolders>,
    /// The folder holding the checkpoints' folders, once one has deliverables.
    #[serde(default)]
    #[schema(required = true)]
    pub decisions_folder_id: Option<Uuid>,
    /// Checkpoint key -> the folder of its deliverables.
    #[serde(default)]
    pub checkpoints: BTreeMap<String, Uuid>,
}

// Stored, a leaf that got activities keeps its inputs and deliverables folders with
// their documents, so nothing filed there is orphaned; `corpus::live` serves them as
// None while it is a parent, and they serve again if it becomes a leaf once more.
#[derive(Clone, Serialize, Deserialize, ToSchema)]
pub struct WorkFolders {
    pub folder_id: Uuid,
    /// A leaf's inputs folder: `Entrants` or `Inputs`. None for a parent.
    #[serde(default)]
    #[schema(required = true)]
    pub inputs_folder_id: Option<Uuid>,
    /// A leaf's deliverables folder: `Livrables` or `Deliverables`. None for a parent.
    #[serde(default)]
    #[schema(required = true)]
    pub deliverables_folder_id: Option<Uuid>,
}

/// Wiki pages laid out for the process: a page named after it, a child page per
/// phase, and below it a page per activity once started or opened, under its parent's.
#[derive(Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ProcessWikiPages {
    #[serde(default)]
    #[schema(required = true)]
    pub root_page_id: Option<Uuid>,
    /// Phase or activity key -> its page.
    #[serde(default)]
    pub work: BTreeMap<String, Uuid>,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct LinkedDocument {
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessApplyPreview {
    pub draft_revision: i32,
    pub state_revision: i32,
    pub plan: ApplyPlan,
    /// What the application does to the project's Resources folders and Wiki pages.
    pub corpus: ProcessCorpusPlan,
}

/// Folders and Wiki pages an application would create or rename; a removed phase
/// or activity whose folder loses its number counts as a rename.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessCorpusPlan {
    pub folders_created: u32,
    pub folders_renamed: u32,
    pub pages_created: u32,
    pub pages_renamed: u32,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ApplyProcessRequest {
    pub base_revision: i32,
    /// Revision and visible consequences accepted from the preview; stale input returns 409.
    pub expected_state_revision: i32,
    pub expected_plan: ApplyPlan,
    pub expected_corpus: ProcessCorpusPlan,
    /// Keys of `agents` to create as project agents; the others are dropped.
    #[serde(default)]
    pub create_agents: Vec<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AssignProcessRolesRequest {
    /// Replace holders of the supplied roles only; omitted roles stay unchanged.
    /// An empty list clears that role. Holders must be project writers.
    #[schema(value_type = std::collections::HashMap<String, Vec<String>>)]
    pub role_assignments: RoleAssignments,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcessActionRequest {
    /// Idempotency key: a retry with the same id returns the current process.
    pub request_id: Uuid,
    pub action: ActionKind,
    /// Leaf (an activity, or a phase without activities), checkpoint or deliverable key.
    pub target: Option<String>,
    /// Required for `decide_no_go` and `reopen_checkpoint`.
    #[schema(max_length = 4000)]
    pub comment: Option<String>,
    /// For `link_deliverable`, a document of this project; omitted removes the link.
    pub document_id: Option<Uuid>,
    /// Required for `decide_go`, `decide_go_with_conditions` and `decide_no_go`.
    pub decision: Option<CheckpointDecisionRequest>,
    pub expected_state_revision: i32,
}

/// A checkpoint's decision, recorded by one person on behalf of its committee.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CheckpointDecisionRequest {
    /// The day the committee decided; never after today.
    pub decided_on: chrono::NaiveDate,
    /// Required for `decide_go_with_conditions`.
    #[schema(max_length = 4000)]
    pub conditions: Option<String>,
}

fn require_kind(space: &Space, kind: SpaceKind) -> AppResult<()> {
    if space.kind == kind {
        Ok(())
    } else {
        Err(AppError::BadRequest(match kind {
            SpaceKind::Team => "processes are edited in a team".into(),
            _ => "a process instance belongs to a project".into(),
        }))
    }
}

/// The text is bounded before parsing, as the database column is.
fn check_yaml(yaml: &str) -> AppResult<()> {
    if yaml.chars().count() > bp::MAX_TOTAL_CHARS || yaml.contains('\0') {
        return Err(AppError::Unprocessable(format!(
            "A process holds at most {} characters and no NUL.",
            bp::MAX_TOTAL_CHARS
        )));
    }
    Ok(())
}

fn parse(yaml: &str, scope: ProcessScope) -> AppResult<ProcessReport> {
    check_yaml(yaml)?;
    Ok(bp::parse_process(yaml, scope))
}

/// 422 listing the first blocking errors.
fn invalid(report: &ProcessReport) -> AppError {
    let errors: Vec<String> = report
        .diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Error)
        .take(5)
        .map(|d| format!("{}: {}", d.path, d.message))
        .collect();
    AppError::Unprocessable(format!("The process is invalid. {}", errors.join(" ")))
}

fn truncate(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}
