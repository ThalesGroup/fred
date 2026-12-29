// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A project's process instance. The project reads only its applied revision;
//! its draft is adjusted then applied. Actions are idempotent (one request id per
//! action), checked against the expected state revision, and journaled with a
//! snapshot. Every action requires Write on the project; a checkpoint's process roles
//! record its decision.

use std::collections::{BTreeSet, HashMap};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use fred_business_process::process::{
    self as bp, ActionRefusal, ApplyChange, ProcessDefinition, ProcessScope, ProcessState,
    RefusalKind,
};
use serde_json::json;
use sqlx::{PgConnection, types::Json as SqlJson};
use uuid::Uuid;

use super::*;
use crate::{
    authorization,
    domain::Permission,
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
    roles::SpacePermission,
    spaces,
    user_preferences::{self, Language},
};

pub(crate) mod change;

const JOURNAL_SIZE: i64 = 50;
/// Characters of a comment or of a decision's conditions.
const MAX_TEXT_CHARS: usize = 4000;
/// People listed as taking part in one decision.

#[derive(sqlx::FromRow)]
pub(super) struct InstanceRow {
    source_definition_id: Option<Uuid>,
    source_version: Option<i32>,
    pub(super) applied_yaml: String,
    applied_revision: i32,
    draft_yaml: String,
    draft_revision: i32,
    pub(super) role_assignments: SqlJson<RoleAssignments>,
    pub(super) state: SqlJson<ProcessState>,
    pub(super) state_revision: i32,
    pub(super) folders: SqlJson<ProcessFolders>,
    pub(super) wiki_pages: SqlJson<ProcessWikiPages>,
    /// What the platform writes in the project's content is in this language.
    pub(super) language: Language,
}

macro_rules! select_instance {
    () => {
        "select source_definition_id, source_version, applied_yaml, applied_revision,
    draft_yaml, draft_revision, role_assignments, state, state_revision, folders, wiki_pages,
    language
    from process_instance where space_id = $1"
    };
}

/// The project documents the state points to: its deliverable links.
fn linked_documents(state: &ProcessState) -> Vec<Uuid> {
    state
        .deliverables
        .values()
        .filter_map(|d| d.document_id.as_deref())
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect()
}

/// The project's instance. A link to a document deleted since, or no longer a
/// document of the project, no longer counts: its deliverable reads as not
/// linked, while past decisions and the journal stay as they were.
pub(super) async fn load(
    conn: &mut PgConnection,
    space_id: Uuid,
    lock: bool,
) -> AppResult<InstanceRow> {
    let sql = if lock {
        concat!(select_instance!(), " for update")
    } else {
        select_instance!()
    };
    let mut row: InstanceRow = sqlx::query_as(sql)
        .bind(space_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(AppError::NotFound)?;
    row.state.0.filed = filed(conn, space_id, &row.folders).await?;
    let linked = linked_documents(&row.state);
    if !linked.is_empty() {
        let live: BTreeSet<Uuid> = sqlx::query_scalar(
            "select id from document where id = any($1) and space_id = $2
                and purpose = 'source' and session_id is null and deletion_id is null",
        )
        .bind(&linked)
        .bind(space_id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
        let alive = |id: &Option<String>| {
            id.as_deref()
                .and_then(|id| Uuid::parse_str(id).ok())
                .is_some_and(|id| live.contains(&id))
        };
        row.state
            .0
            .deliverables
            .retain(|_, link| alive(&link.document_id));
    }
    Ok(row)
}

/// The leaves whose deliverables folder holds a live document: their work started,
/// whoever filed it and however (an upload, an agent's copy, a move). A former leaf
/// that got activities keeps its folder and may be listed: its status reads its
/// activities, never this.
async fn filed(
    conn: &mut PgConnection,
    space_id: Uuid,
    folders: &ProcessFolders,
) -> AppResult<BTreeSet<String>> {
    let by_folder: HashMap<Uuid, &str> = folders
        .work
        .iter()
        .filter_map(|(key, f)| Some((f.deliverables_folder_id?, key.as_str())))
        .collect();
    if by_folder.is_empty() {
        return Ok(BTreeSet::new());
    }
    let ids: Vec<Uuid> = by_folder.keys().copied().collect();
    let holding: Vec<Uuid> = sqlx::query_scalar(
        "select distinct folder_id from document where folder_id = any($1) and space_id = $2
            and purpose = 'source' and session_id is null and deletion_id is null",
    )
    .bind(&ids)
    .bind(space_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(holding
        .iter()
        .filter_map(|folder| by_folder.get(folder).map(|key| (*key).to_owned()))
        .collect())
}

/// Whether the project's applied process names this team agent, as a `team_agent`
/// entry or a `team/` reference: removing it from the project would break the process.
pub(crate) async fn process_uses_team_agent(
    conn: &mut PgConnection,
    project_id: Uuid,
    logical_name: &str,
) -> AppResult<bool> {
    let row = match load(conn, project_id, false).await {
        Ok(row) => row,
        Err(AppError::NotFound) => return Ok(false),
        Err(error) => return Err(error),
    };
    let def = applied(&row)?;
    let reference = format!("team/{logical_name}");
    Ok(def
        .agents
        .iter()
        .any(|a| a.team_agent.as_deref() == Some(logical_name))
        || def.agent_refs().iter().any(|(_, r)| *r == reference))
}

/// The person's process roles and whether they own the project: what decides
/// which checkpoint actions are theirs, in the view and on submission alike.
pub(super) async fn person(
    conn: &mut PgConnection,
    row: &InstanceRow,
    uid: &str,
    project: Uuid,
) -> AppResult<(BTreeSet<String>, bool)> {
    let facts = authorization::load_facts(&mut *conn, uid, project).await?;
    let is_owner = authorization::decide(&facts, SpacePermission::Manage).is_ok();
    Ok((roles_of(row, uid), is_owner))
}

/// The process roles a person holds in the instance.
pub(super) fn roles_of(row: &InstanceRow, uid: &str) -> BTreeSet<String> {
    row.role_assignments
        .iter()
        .filter(|(_, members)| members.iter().any(|m| m == uid))
        .map(|(role, _)| role.clone())
        .collect()
}

/// A deliverable of the project's process, or a document it expects the project to
/// bring, that a document is linked to.
#[derive(Clone, Debug, Serialize, Deserialize, ToSchema)]
pub struct FilledDeliverable {
    /// The number of the phase or activity that produces it, e.g. `1.2`: the second
    /// activity of phase 1. None for a checkpoint's deliverable or a document the
    /// project brings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_name: Option<String>,
    /// The checkpoint that produces it, such as its minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_name: Option<String>,
    pub deliverable_key: String,
    pub deliverable_name: String,
}

/// The deliverables of the project's process that each of `documents` is linked to, by
/// document; none outside a project with a process. Deleting such a document leaves them
/// not linked.
pub(crate) async fn filled_by(
    conn: &mut PgConnection,
    space: Uuid,
    documents: &[Uuid],
) -> AppResult<std::collections::HashMap<Uuid, Vec<FilledDeliverable>>> {
    let mut filled = std::collections::HashMap::<Uuid, Vec<FilledDeliverable>>::new();
    let instance: Option<(String, SqlJson<ProcessState>)> =
        sqlx::query_as("select applied_yaml, state from process_instance where space_id = $1")
            .bind(space)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((yaml, state)) = instance else {
        return Ok(filled);
    };
    let links: Vec<(&str, Uuid)> = state
        .deliverables
        .iter()
        .filter_map(|(key, link)| {
            let id = Uuid::parse_str(link.document_id.as_deref()?).ok()?;
            documents.contains(&id).then_some((key.as_str(), id))
        })
        .collect();
    if links.is_empty() {
        return Ok(filled);
    }
    let def = bp::parse_process(&yaml, ProcessScope::Project)
        .valid_definition()
        .cloned()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("stored applied process is invalid")))?;
    let tree = def.tree();
    for (key, document) in links {
        let mut entry = FilledDeliverable {
            activity_number: None,
            activity_name: None,
            checkpoint_name: None,
            deliverable_key: key.to_owned(),
            deliverable_name: tree.document_name(key).to_owned(),
        };
        match tree.producer(key) {
            Some(bp::Producer::Work(item)) => {
                entry.activity_number = Some(item.number());
                entry.activity_name = Some(item.work.name.clone());
            }
            Some(bp::Producer::Checkpoint(checkpoint)) => {
                entry.checkpoint_name = Some(checkpoint.name.clone());
            }
            None => {}
        }
        filled.entry(document).or_default().push(entry);
    }
    Ok(filled)
}

pub(super) fn applied(row: &InstanceRow) -> AppResult<ProcessDefinition> {
    bp::parse_process(&row.applied_yaml, ProcessScope::Project)
        .valid_definition()
        .cloned()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("stored applied process is invalid")))
}

/// Where the project's process stands. The caller has checked the person reads the
/// project; statuses do not depend on who reads them.
pub(crate) async fn progress(
    conn: &mut PgConnection,
    space_id: Uuid,
    space_name: String,
    changed_at: DateTime<Utc>,
) -> AppResult<ProjectProgress> {
    let row = load(conn, space_id, false).await?;
    let def = applied(&row)?;
    let nobody = bp::Actor {
        user: "",
        roles: &BTreeSet::new(),
        is_owner: false,
    };
    let view = bp::derive_view(&def, &row.state, &nobody);
    let status: HashMap<&str, bp::WorkStatus> = view
        .work
        .iter()
        .map(|w| (w.key.as_str(), w.status))
        .collect();
    let status_of = |key: &str| status.get(key).copied().unwrap_or(bp::WorkStatus::Todo);
    let pending: BTreeSet<&str> = view
        .checkpoints
        .iter()
        .filter(|c| c.status == bp::CheckpointStatus::Pending)
        .map(|c| c.key.as_str())
        .collect();
    let tree = def.tree();
    // An optional phase nobody started is not owed: the view does without it too.
    let phase = def.phases.iter().enumerate().find(|(_, p)| {
        let s = status_of(&p.key);
        !s.is_complete() && !(p.optional && s == bp::WorkStatus::Todo)
    });
    let leaves: Vec<&bp::WorkItem<'_>> = tree
        .leaves()
        .filter(|item| !item.is_phase() && phase.is_some_and(|(_, p)| p.key == item.phase.key))
        .collect();
    let activity = leaves
        .iter()
        .find(|item| status_of(&item.work.key) == bp::WorkStatus::InProgress)
        .or_else(|| {
            leaves
                .iter()
                .find(|item| !status_of(&item.work.key).is_complete())
        });
    let held_by = activity
        .map(|item| item.work.key.as_str())
        .or(phase.map(|(_, p)| p.key.as_str()))
        .and_then(|key| view.work.iter().find(|w| w.key == key))
        .and_then(|w| w.locked_by.iter().find(|c| pending.contains(c.as_str())));
    let pending_checkpoint = match (held_by, activity) {
        (Some(key), _) => tree.checkpoint(key),
        (None, Some(_)) => None,
        (None, None) => tree.checkpoints().iter().find(|c| {
            pending.contains(c.checkpoint.key.as_str())
                && c.ancestors.first().map(|w| w.key.as_str()) == phase.map(|(_, p)| p.key.as_str())
        }),
    };
    let leaf_count = tree.leaves().count();
    let leaves_done = tree
        .leaves()
        .filter(|item| status_of(&item.work.key).is_complete())
        .count();
    Ok(ProjectProgress {
        space_id,
        space_name,
        process_name: def.name.clone(),
        status: view.status,
        phase_name: phase.map(|(_, p)| p.name.clone()),
        phase_index: phase.map(|(index, _)| count(index + 1)),
        phase_count: count(def.phases.len()),
        activity_name: activity.map(|item| item.work.name.clone()),
        pending_checkpoint_name: pending_checkpoint.map(|c| c.checkpoint.name.clone()),
        progress: if leaf_count == 0 {
            0.0
        } else {
            leaves_done as f64 / leaf_count as f64
        },
        changed_at,
    })
}

async fn project(
    s: &AppState,
    user: &CurrentUser,
    id: Uuid,
    permission: Permission,
) -> AppResult<Space> {
    let space = authorization::authorize(&s.pool, &user.uid, id, permission).await?;
    require_kind(&space, SpaceKind::Project)?;
    Ok(space)
}

async fn mutation(
    s: &AppState,
    user: &CurrentUser,
    id: Uuid,
) -> AppResult<(sqlx::Transaction<'static, sqlx::Postgres>, Space)> {
    let (tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Project)?;
    Ok((tx, space))
}

async fn view(s: &AppState, user: &CurrentUser, space: &Space) -> AppResult<ProjectProcess> {
    let mut conn = s.pool.acquire().await?;
    let row = load(&mut conn, space.id, false).await?;
    let def = applied(&row)?;
    let report = bp::parse_process(&row.draft_yaml, ProcessScope::Project);
    let journal: Vec<ProcessEventEntry> = sqlx::query_as(
        "select id, kind, target, comment, actor, at from process_event
             where space_id = $1 order by at desc, id desc limit $2",
    )
    .bind(space.id)
    .bind(JOURNAL_SIZE)
    .fetch_all(&mut *conn)
    .await?;
    let linked = linked_documents(&row.state);
    let linked_documents: Vec<LinkedDocument> = sqlx::query_as(
        "select id, name from document
             where id = any($1) and space_id = $2 and deletion_id is null",
    )
    .bind(&linked)
    .bind(space.id)
    .fetch_all(&mut *conn)
    .await?;
    let (folders, wiki_pages) =
        corpus::live(&mut conn, space.id, &def, &row.folders, &row.wiki_pages).await?;
    let (roles, is_owner) = person(&mut conn, &row, &user.uid, space.id).await?;
    drop(conn);
    let resolved = agents::resolve(&s.pool, &user.uid, space, &def).await?;
    let mut draft_diagnostics = report.diagnostics.clone();
    if let Some(draft) = &report.definition {
        let draft_agents = agents::resolve(&s.pool, &user.uid, space, draft).await?;
        draft_diagnostics.extend(agents::warnings(&row.draft_yaml, &draft_agents));
        draft_diagnostics.extend(unassigned(draft, &row.role_assignments).into_iter().map(
            |role| {
                let index = draft.roles.iter().position(|r| r.key == role).unwrap_or(0);
                bp::warning_at(
                    &row.draft_yaml,
                    &format!("roles[{index}]"),
                    "role_without_member",
                    unassigned_message(role),
                )
            },
        ));
    }
    let actor = bp::Actor {
        user: &user.uid,
        roles: &roles,
        is_owner,
    };
    let view = bp::derive_view(&def, &row.state, &actor);
    Ok(ProjectProcess {
        source_definition_id: row.source_definition_id,
        source_version: row.source_version,
        draft_valid: report.is_valid(),
        draft_differs: row.draft_yaml != row.applied_yaml,
        applied_yaml: row.applied_yaml,
        applied_revision: row.applied_revision,
        draft_yaml: row.draft_yaml,
        draft_revision: row.draft_revision,
        draft_diagnostics,
        role_assignments: row.role_assignments.0,
        state_revision: row.state_revision,
        status: view.status,
        view,
        agents: resolved.into_iter().map(|(_, agent)| agent).collect(),
        journal,
        linked_documents,
        folders,
        wiki_pages,
    })
}

/// Assignees must be project members who can write. A role may stay without a
/// member, even one that decides: its decisions wait for an assignee. Empty
/// lists are dropped.
async fn check_roles(
    conn: &mut PgConnection,
    project: Uuid,
    assignments: &RoleAssignments,
    declared: &BTreeSet<&str>,
) -> AppResult<RoleAssignments> {
    let mut clean = RoleAssignments::new();
    let mut writers = BTreeSet::new();
    for (role, members) in assignments {
        if !declared.contains(role.as_str()) {
            return Err(AppError::Unprocessable(format!(
                "`{role}` is not a role of this process."
            )));
        }
        let members: BTreeSet<&String> = members.iter().collect();
        for member in &members {
            if writers.contains(*member) {
                continue;
            }
            let facts = authorization::load_facts(&mut *conn, member, project).await?;
            if authorization::decide(&facts, SpacePermission::Write).is_err() {
                return Err(AppError::Unprocessable(format!(
                    "`{member}` cannot write in this project and cannot hold a process role."
                )));
            }
            writers.insert((*member).clone());
        }
        if !members.is_empty() {
            clean.insert(role.clone(), members.into_iter().cloned().collect());
        }
    }
    Ok(clean)
}

/// One immutable journal entry; `request_id` makes a decision idempotent.
struct Event<'a> {
    project: Uuid,
    request_id: Uuid,
    kind: &'a str,
    target: Option<&'a str>,
    comment: Option<&'a str>,
    actor: &'a str,
}

async fn journal(
    conn: &mut PgConnection,
    event: Event<'_>,
    snapshot: serde_json::Value,
) -> AppResult<()> {
    let Event {
        project,
        request_id,
        kind,
        target,
        comment,
        actor,
    } = event;
    sqlx::query(
        "insert into process_event(id, space_id, request_id, kind, target, comment, actor, snapshot)
         values ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::new_v4())
    .bind(project)
    .bind(request_id)
    .bind(kind)
    .bind(target)
    .bind(comment)
    .bind(actor)
    .bind(snapshot)
    .execute(conn)
    .await?;
    Ok(())
}

#[utoipa::path(operation_id = "process_available", get, path = "/spaces/{space_id}/process/available",
    params(("space_id" = Uuid, Path)), responses(
    (status = 200, body = [AvailableProcess]), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn available_processes(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<AvailableProcess>>> {
    // A team lists its own processes, for a project about to be created in it.
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    let teams = if space.kind == SpaceKind::Team {
        vec![space.id]
    } else {
        require_kind(&space, SpaceKind::Project)?;
        readable_teams(&s, &user, &space).await?
    };
    let rows: Vec<(Uuid, Uuid, String, i32, String, String, String)> = sqlx::query_as(
        "select d.id, d.space_id, s.name, v.version, v.yaml, v.key, v.name
         from process_definition d join space s on s.id = d.space_id
         join lateral (select version, yaml, key, name from process_version
             where definition_id = d.id order by version desc limit 1) v on true
         where d.space_id = any($1) and d.archived_at is null
         order by v.name, d.id",
    )
    .bind(&teams)
    .fetch_all(&s.pool)
    .await?;
    let items = rows
        .into_iter()
        .filter_map(
            |(definition_id, team_id, team_name, version, yaml, key, name)| {
                let report = bp::parse_process(&yaml, ProcessScope::Team);
                let def = report.definition?;
                Some(AvailableProcess {
                    definition_id,
                    team_id,
                    team_name,
                    version,
                    key,
                    name,
                    description: def.description.clone(),
                    deciding_roles: def
                        .deciding_roles()
                        .into_iter()
                        .map(str::to_owned)
                        .collect(),
                    phases_count: count(def.phases.len()),
                    roles: def.roles,
                    agents: def.agents,
                    yaml,
                })
            },
        )
        .collect();
    Ok(Json(items))
}

/// Ancestor teams the person reads directly: placement is not a grant.
async fn readable_teams(s: &AppState, user: &CurrentUser, space: &Space) -> AppResult<Vec<Uuid>> {
    let ancestors = &space.path[..space.path.len().saturating_sub(1)];
    Ok(
        authorization::readable_path(&s.pool, &user.uid, ancestors, Some(&[SpaceKind::Team]))
            .await?,
    )
}

#[utoipa::path(operation_id = "process_get_project", get, path = "/spaces/{space_id}/process",
    params(("space_id" = Uuid, Path)), responses(
    (status = 200, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn get_project_process(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<ProjectProcess>> {
    let space = project(&s, &user, space_id, Permission::Read).await?;
    Ok(Json(view(&s, &user, &space).await?))
}

#[utoipa::path(operation_id = "process_associate", post, path = "/spaces/{space_id}/process",
    params(("space_id" = Uuid, Path)), request_body = AssociateProcessRequest, responses(
    (status = 201, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
    (status = 503, body = crate::error::ErrorBody)))]
pub(super) async fn associate_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(space_id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<AssociateProcessRequest>,
) -> AppResult<(StatusCode, Json<ProjectProcess>)> {
    let user = person.token();
    let space = project(&s, user, space_id, Permission::Write).await?;
    let (yaml, source) = match body.source {
        ProcessSource {
            definition_id: Some(definition_id),
            version: Some(version),
            yaml: None,
        } => {
            let teams = readable_teams(&s, user, &space).await?;
            let yaml: String = sqlx::query_scalar(
                "select v.yaml from process_version v join process_definition d on d.id = v.definition_id
                 where v.definition_id = $1 and v.version = $2 and d.archived_at is null
                     and d.space_id = any($3)",
            )
            .bind(definition_id)
            .bind(version)
            .bind(&teams)
            .fetch_optional(&s.pool)
            .await?
            .ok_or(AppError::NotFound)?;
            (yaml, Some((definition_id, version)))
        }
        ProcessSource {
            definition_id: None,
            version: None,
            yaml: Some(yaml),
        } => (yaml, None),
        _ => {
            return Err(AppError::Unprocessable(
                "Give either definition_id and version, or yaml.".into(),
            ));
        }
    };
    let report = parse(&yaml, ProcessScope::Project)?;
    let def = report.valid_definition().ok_or_else(|| invalid(&report))?;
    let specs = agents::requested(def, &body.create_agents)?;
    let exists: bool =
        sqlx::query_scalar("select exists(select 1 from process_instance where space_id = $1)")
            .bind(space.id)
            .fetch_one(&s.pool)
            .await?;
    if exists {
        return Err(AppError::Conflict(
            "This project already has a process.".into(),
        ));
    }
    // The first application fixes the process's language: the one of this person.
    let language = user_preferences::person_language(&s.pool, &user.uid, &headers).await?;
    let prepared = agents::prepare(&s, user, &space, &headers, language, def, &specs).await?;
    let (mut tx, space) = mutation(&s, user, space_id).await?;
    let declared: BTreeSet<&str> = def.roles.iter().map(|r| r.key.as_str()).collect();
    let roles = check_roles(&mut tx, space.id, &body.role_assignments, &declared).await?;
    let created = agents::save(&mut tx, user, &space, &prepared).await?;
    let team_agents = agents::link_team_agents(&mut tx, &user.uid, &space, def).await?;
    let yaml = agents::rewrite(&yaml, def, &created, &team_agents)?;
    let rewritten = bp::parse_process(&yaml, ProcessScope::Project);
    let final_def = rewritten
        .valid_definition()
        .ok_or_else(|| invalid(&rewritten))?;
    let state = ProcessState::default();
    let status = bp::process_status(final_def, &state);
    let inserted = sqlx::query(
        "insert into process_instance(space_id, source_definition_id, source_version, applied_yaml,
            draft_yaml, role_assignments, state, status, created_by, language)
         values ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9) on conflict (space_id) do nothing",
    )
    .bind(space.id)
    .bind(source.map(|(id, _)| id))
    .bind(source.map(|(_, version)| version))
    .bind(&yaml)
    .bind(SqlJson(&roles))
    .bind(SqlJson(&state))
    .bind(status.as_str())
    .bind(&user.uid)
    .bind(language)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This project already has a process.".into(),
        ));
    }
    let folders =
        corpus::folders(&mut tx, space.id, language, final_def, &Default::default()).await?;
    let pages = corpus::pages(
        &mut tx,
        space.id,
        &user.uid,
        final_def,
        &Default::default(),
        &[],
    )
    .await?;
    corpus::store(&mut tx, space.id, Some(&folders), &pages).await?;
    journal(
        &mut tx,
        Event {
            project: space.id,
            request_id: Uuid::new_v4(),
            kind: "associated",
            target: None,
            comment: None,
            actor: &user.uid,
        },
        json!({
            "source": source.map(|(id, version)| json!({"definition_id": id, "version": version})),
            "role_assignments": roles,
            "agents_created": created,
            "team_agents_added": team_agents,
        }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view(&s, user, &space).await?)))
}

#[utoipa::path(operation_id = "process_save_project_draft", put, path = "/spaces/{space_id}/process/draft",
    params(("space_id" = Uuid, Path)), request_body = SaveProcessDraftRequest, responses(
    (status = 200, body = ProcessDraftSaved), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn save_project_process_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<SaveProcessDraftRequest>,
) -> AppResult<Json<ProcessDraftSaved>> {
    let report = parse(&body.yaml, ProcessScope::Project)?;
    let (mut tx, space) = mutation(&s, &user, space_id).await?;
    let draft_revision = write_draft(&mut tx, space.id, body.base_revision, &body.yaml).await?;
    tx.commit().await?;
    Ok(Json(ProcessDraftSaved {
        draft_revision,
        draft_valid: report.is_valid(),
        diagnostics: report.diagnostics,
    }))
}

/// Saves the project's draft on top of `base_revision`; returns the new revision.
/// A stale base is a conflict. Shared by the editor and the process assistant.
pub(super) async fn write_draft(
    tx: &mut PgConnection,
    space_id: Uuid,
    base_revision: i32,
    yaml: &str,
) -> AppResult<i32> {
    let revision: Option<i32> = sqlx::query_scalar(
        "update process_instance set draft_yaml = $3, draft_revision = draft_revision + 1,
            updated_at = clock_timestamp()
         where space_id = $1 and draft_revision = $2 returning draft_revision",
    )
    .bind(space_id)
    .bind(base_revision)
    .bind(yaml)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(draft_revision) = revision else {
        load(tx, space_id, false).await?;
        return Err(AppError::Conflict(
            "The draft changed since this revision.".into(),
        ));
    };
    Ok(draft_revision)
}

/// The plan of an application; a deciding role left without a member is listed
/// for confirmation, never refused: its decisions wait for an assignee.
fn plan(
    applied: &ProcessDefinition,
    draft: &ProcessDefinition,
    row: &InstanceRow,
) -> bp::ApplyPlan {
    let mut plan = bp::diff_for_apply(applied, draft, &row.state);
    plan.to_confirm.extend(
        unassigned(draft, &row.role_assignments)
            .into_iter()
            .map(|role| ApplyChange {
                rule: "role_without_member".into(),
                target: role.into(),
                message: unassigned_message(role),
            }),
    );
    plan
}

/// Deciding roles of `def` that no project member holds.
fn unassigned<'a>(def: &'a ProcessDefinition, roles: &RoleAssignments) -> Vec<&'a str> {
    def.deciding_roles()
        .into_iter()
        .filter(|role| !roles.contains_key(*role))
        .collect()
}

fn unassigned_message(role: &str) -> String {
    format!("Role `{role}` decides at a checkpoint but has no member: its decisions wait for one.")
}

#[utoipa::path(operation_id = "process_preview_apply", post, path = "/spaces/{space_id}/process/apply/preview",
    params(("space_id" = Uuid, Path)), responses(
    (status = 200, body = ProcessApplyPreview), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn preview_project_process_apply(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<ProcessApplyPreview>> {
    let (mut tx, space) =
        spaces::governance_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Project)?;
    let row = load(&mut tx, space.id, true).await?;
    let report = parse(&row.draft_yaml, ProcessScope::Project)?;
    let draft = report.valid_definition().ok_or_else(|| invalid(&report))?;
    let original = applied(&row)?;
    let preview = apply_preview(&mut tx, &user.uid, &space, &row, &original, draft).await?;
    Ok(Json(preview))
}

/// Recompute the same visible consequences under the mutation's organization lock.
async fn apply_preview(
    conn: &mut PgConnection,
    uid: &str,
    space: &Space,
    row: &InstanceRow,
    original: &ProcessDefinition,
    draft: &ProcessDefinition,
) -> AppResult<ProcessApplyPreview> {
    let corpus = corpus::preview(
        conn,
        space.id,
        uid,
        row.language,
        draft,
        &row.folders,
        &row.wiki_pages,
    )
    .await?;
    let mut plan = plan(original, draft, row);
    for agent in agents::missing_team_agents(conn, uid, space, draft).await? {
        plan.direct
            .retain(|c| !(c.rule == "team_agent_added" && c.target == agent.key));
        plan.team_agents.retain(|a| a.key != agent.key);
        plan.to_confirm.push(ApplyChange {
            rule: "team_agent_unavailable".into(),
            target: agent.key.clone(),
            message: format!(
                "Team agent `{}` cannot be added: it is not an enabled agent of a team you read. `{}` is removed from the process.",
                agent.team_agent.as_deref().unwrap_or_default(),
                agent.name
            ),
        });
    }
    Ok(ProcessApplyPreview {
        draft_revision: row.draft_revision,
        state_revision: row.state_revision,
        plan,
        corpus,
    })
}

#[utoipa::path(operation_id = "process_apply", post, path = "/spaces/{space_id}/process/apply",
    params(("space_id" = Uuid, Path)), request_body = ApplyProcessRequest, responses(
    (status = 200, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
    (status = 503, body = crate::error::ErrorBody)))]
pub(super) async fn apply_project_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(space_id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<ApplyProcessRequest>,
) -> AppResult<Json<ProjectProcess>> {
    let user = person.token();
    let space = project(&s, user, space_id, Permission::Write).await?;
    let row = load(&mut *s.pool.acquire().await?, space.id, false).await?;
    if row.draft_revision != body.base_revision
        || row.state_revision != body.expected_state_revision
    {
        return Err(AppError::Conflict(
            "The process changed since the preview; refresh and review it again.".into(),
        ));
    }
    let report = parse(&row.draft_yaml, ProcessScope::Project)?;
    let draft = report.valid_definition().ok_or_else(|| invalid(&report))?;
    let specs = agents::requested(draft, &body.create_agents)?;
    // Agent preparation calls the pod: no transaction is open meanwhile. Agents are
    // written in the process's language, fixed at its first application.
    let prepared = agents::prepare(&s, user, &space, &headers, row.language, draft, &specs).await?;
    // Corpus writes use the same organization lock: no document, folder or Wiki
    // change can alter the accepted consequences between this check and commit.
    let (mut tx, space) =
        spaces::governance_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Project)?;
    let current = load(&mut tx, space.id, true).await?;
    if current.draft_revision != row.draft_revision
        || current.state_revision != row.state_revision
        || current.role_assignments.0 != row.role_assignments.0
    {
        return Err(AppError::Conflict(
            "The process changed during the application; review it again.".into(),
        ));
    }
    let original = applied(&current)?;
    let preview = apply_preview(&mut tx, &user.uid, &space, &current, &original, draft).await?;
    if preview.plan != body.expected_plan || preview.corpus != body.expected_corpus {
        return Err(AppError::Conflict(
            "The application changed since the preview; refresh and review it again.".into(),
        ));
    }
    apply_reviewed(
        &mut tx,
        user,
        &space,
        &current,
        draft,
        preview.plan,
        &prepared,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(view(&s, user, &space).await?))
}

/// Write the reviewed plan, its content and journal in the caller's transaction.
async fn apply_reviewed(
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    user: &CurrentUser,
    space: &Space,
    current: &InstanceRow,
    draft: &ProcessDefinition,
    changes: bp::ApplyPlan,
    prepared: &[agents::PreparedAgent],
) -> AppResult<()> {
    let created = agents::save(tx, user, space, prepared).await?;
    let team_agents = agents::link_team_agents(tx, &user.uid, space, draft).await?;
    let yaml = agents::rewrite(&current.draft_yaml, draft, &created, &team_agents)?;
    let rewritten = bp::parse_process(&yaml, ProcessScope::Project);
    let final_def = rewritten
        .valid_definition()
        .ok_or_else(|| invalid(&rewritten))?;
    let state = bp::reconcile_state(final_def, &current.state);
    let status = bp::process_status(final_def, &state);
    sqlx::query(
        "update process_instance set applied_yaml = $2, draft_yaml = $2,
            applied_revision = applied_revision + 1, draft_revision = draft_revision + 1,
            state = $3, state_revision = state_revision + 1, status = $4,
            updated_at = clock_timestamp()
         where space_id = $1",
    )
    .bind(space.id)
    .bind(&yaml)
    .bind(SqlJson(&state))
    .bind(status.as_str())
    .execute(&mut **tx)
    .await?;
    let folders =
        corpus::folders(tx, space.id, current.language, final_def, &current.folders).await?;
    let pages = corpus::pages(tx, space.id, &user.uid, final_def, &current.wiki_pages, &[]).await?;
    corpus::store(tx, space.id, Some(&folders), &pages).await?;
    journal(
        tx,
        Event {
            project: space.id,
            request_id: Uuid::new_v4(),
            kind: "applied",
            target: None,
            comment: None,
            actor: &user.uid,
        },
        json!({"changes": changes, "agents_created": created, "team_agents_added": team_agents}),
    )
    .await
}

#[utoipa::path(operation_id = "process_assign_roles", put, path = "/spaces/{space_id}/process/roles",
    params(("space_id" = Uuid, Path)), request_body = AssignProcessRolesRequest, responses(
    (status = 200, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn assign_project_process_roles(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<AssignProcessRolesRequest>,
) -> AppResult<Json<ProjectProcess>> {
    let user = person.token();
    let (mut tx, space) = mutation(&s, user, space_id).await?;
    let row = load(&mut tx, space.id, true).await?;
    let def = applied(&row)?;
    let draft = bp::parse_process(&row.draft_yaml, ProcessScope::Project).definition;
    // Roles of the draft may be assigned before it is applied.
    let declared: BTreeSet<&str> = def
        .roles
        .iter()
        .chain(draft.iter().flat_map(|d| d.roles.iter()))
        .map(|r| r.key.as_str())
        .collect();
    let updates = check_roles(&mut tx, space.id, &body.role_assignments, &declared).await?;
    // Merge into the locked row: omitted roles keep their holders; an explicit
    // empty list clears only that role. Distinct role edits cannot erase each other.
    let mut roles = row.role_assignments.0;
    roles.retain(|role, _| !body.role_assignments.contains_key(role));
    roles.extend(updates);
    sqlx::query(
        "update process_instance set role_assignments = $2, state_revision = state_revision + 1, updated_at = clock_timestamp()
         where space_id = $1",
    )
    .bind(space.id)
    .bind(SqlJson(&roles))
    .execute(&mut *tx)
    .await?;
    journal(
        &mut tx,
        Event {
            project: space.id,
            request_id: Uuid::new_v4(),
            kind: "roles_assigned",
            target: None,
            comment: None,
            actor: &user.uid,
        },
        json!({"role_assignments": roles}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(view(&s, user, &space).await?))
}

pub(super) fn refusal(error: ActionRefusal) -> AppError {
    match error.kind {
        RefusalKind::NotFound => AppError::Unprocessable(error.message),
        RefusalKind::Forbidden => AppError::problem(
            StatusCode::FORBIDDEN,
            "process_role_required",
            error.message,
        ),
        RefusalKind::Conflict => AppError::Conflict(error.message),
        RefusalKind::Invalid => AppError::Unprocessable(error.message),
    }
}

#[utoipa::path(operation_id = "process_act", post, path = "/spaces/{space_id}/process/actions",
    params(("space_id" = Uuid, Path)), request_body = ProcessActionRequest, responses(
    (status = 200, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn act_on_project_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<ProcessActionRequest>,
) -> AppResult<Json<ProjectProcess>> {
    let user = person.token();
    let request = checked_action(
        body.action,
        body.target,
        body.comment,
        body.document_id,
        body.decision,
    )?;
    let expected = Some(body.expected_state_revision);
    let space = act(
        &s,
        &person,
        space_id,
        body.request_id,
        &request,
        expected,
        (),
    )
    .await?;
    Ok(Json(view(&s, user, &space).await?))
}

fn checked_action(
    action: ActionKind,
    target: Option<String>,
    comment: Option<String>,
    document_id: Option<Uuid>,
    decision: Option<CheckpointDecisionRequest>,
) -> AppResult<bp::ProcessAction> {
    let text = |value: Option<&str>, what: &str| -> AppResult<Option<String>> {
        let value = value.map(str::trim).filter(|v| !v.is_empty());
        if value.is_some_and(|v| v.chars().count() > MAX_TEXT_CHARS) {
            return Err(AppError::Unprocessable(format!(
                "{what} holds at most {MAX_TEXT_CHARS} characters."
            )));
        }
        Ok(value.map(str::to_owned))
    };
    let comment = text(comment.as_deref(), "A comment")?;
    let decision = decision
        .map(|decision| -> AppResult<bp::DecisionDetails> {
            // A day ahead leaves room for the time zones of the people recording.
            let latest = chrono::Utc::now().date_naive() + chrono::Days::new(1);
            if decision.decided_on > latest {
                return Err(AppError::Unprocessable(
                    "A decision is recorded once taken: its day cannot be in the future.".into(),
                ));
            }
            Ok(bp::DecisionDetails {
                decided_on: decision.decided_on.format("%Y-%m-%d").to_string(),
                conditions: text(decision.conditions.as_deref(), "Conditions")?,
            })
        })
        .transpose()?;
    Ok(bp::ProcessAction {
        action,
        target,
        comment,
        document_id: document_id.map(|id| id.to_string()),
        decision,
    })
}

/// One action of `person` on project `space_id`'s process, in its own transaction with
/// Write on the space, `join` included.
pub(crate) async fn act(
    s: &AppState,
    person: &crate::authorization::HumanActor,
    space_id: Uuid,
    request_id: Uuid,
    request: &bp::ProcessAction,
    expected_revision: Option<i32>,
    mut join: impl crate::spaces::Join<()>,
) -> AppResult<Space> {
    let (mut tx, space) = mutation(s, person.token(), space_id).await?;
    join.begin(&mut tx).await?;
    act_in_transaction(
        &mut tx,
        &space,
        person,
        request_id,
        request,
        expected_revision,
    )
    .await?;
    let joined = join.written(&mut tx, &()).await?;
    tx.commit().await?;
    crate::spaces::Joined::committed(joined);
    Ok(space)
}

/// One action of `person` on the project's process, in the transaction that holds the
/// organization lock with Write on `space`; it locks the instance and journals the
/// action. An action already journaled under `request_id` is not applied twice. The
/// route checks the state revision the person saw; an agent action, decided on the card
/// of its preview, is checked against the current state instead.
async fn act_in_transaction(
    tx: &mut PgConnection,
    space: &Space,
    person: &crate::authorization::HumanActor,
    request_id: Uuid,
    request: &bp::ProcessAction,
    expected_revision: Option<i32>,
) -> AppResult<()> {
    let row = load(&mut *tx, space.id, true).await?;
    let kind = request.event_kind();
    let earlier: Option<(String, Option<String>)> = sqlx::query_as(
        "select kind, target from process_event where space_id = $1 and request_id = $2",
    )
    .bind(space.id)
    .bind(request_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((earlier_kind, earlier_target)) = earlier {
        // A retried decision changes nothing; a reused id is a conflict.
        if earlier_kind != kind || earlier_target != request.target {
            return Err(AppError::Conflict(
                "This request id was used for another action.".into(),
            ));
        }
        return Ok(());
    }
    if expected_revision.is_some_and(|revision| revision != row.state_revision) {
        return Err(AppError::Conflict(
            "The process changed since this revision.".into(),
        ));
    }
    let def = applied(&row)?;
    let document = request
        .document_id
        .as_deref()
        .map(|id| {
            Uuid::parse_str(id).map_err(|_| AppError::Unprocessable("Invalid document id.".into()))
        })
        .transpose()?;
    if let Some(document) = document {
        let found: bool = sqlx::query_scalar(
            "select exists(select 1 from document where id = $1 and space_id = $2
                and purpose = 'source' and session_id is null and deletion_id is null)",
        )
        .bind(document)
        .bind(space.id)
        .fetch_one(&mut *tx)
        .await?;
        if !found {
            return Err(AppError::Unprocessable(
                "The document is not a document of this project.".into(),
            ));
        }
    }
    let user = person.token();
    let (roles, is_owner) = self::person(&mut *tx, &row, &user.uid, space.id).await?;
    let actor = bp::Actor {
        user: &user.uid,
        roles: &roles,
        is_owner,
    };
    let state = bp::apply_action(&def, &row.state, request, &actor).map_err(refusal)?;
    let status = bp::process_status(&def, &state);
    sqlx::query(
        "update process_instance set state = $2, state_revision = state_revision + 1, status = $3,
            updated_at = clock_timestamp()
         where space_id = $1",
    )
    .bind(space.id)
    .bind(SqlJson(&state))
    .bind(status.as_str())
    .execute(&mut *tx)
    .await?;
    // A leaf in progress gets its Wiki page, however it started: from its card, with a
    // link, or with a document filed in its deliverables folder since.
    let tree = def.tree();
    let started: Vec<&str> = tree
        .leaves()
        .filter(|item| {
            bp::work_status(&state, item.work) == bp::WorkStatus::InProgress
                && !row.wiki_pages.work.contains_key(&item.work.key)
        })
        .map(|item| item.work.key.as_str())
        .collect();
    let mut pages = row.wiki_pages.0.clone();
    if !started.is_empty() {
        pages = corpus::pages(&mut *tx, space.id, &user.uid, &def, &pages, &started).await?;
    }
    let target_key = request.target.as_deref().unwrap_or_default();
    // A leaf's finish and reopening go on its page; a checkpoint's decision and its
    // cancellation on the pages of the phases it decides on.
    let mut follow_ups: Vec<(&str, corpus::FollowUp<'_>)> = Vec::new();
    match request.action {
        ActionKind::FinishActivity => follow_ups.push((target_key, corpus::FollowUp::Finished)),
        ActionKind::ReopenActivity => follow_ups.push((target_key, corpus::FollowUp::Reopened)),
        ActionKind::DecideGo | ActionKind::DecideGoWithConditions | ActionKind::DecideNoGo => {
            if let (Some(checkpoint), Some(decided)) = (
                def.checkpoint(target_key),
                state.checkpoints.get(target_key),
            ) {
                for phase in &checkpoint.needs {
                    follow_ups.push((
                        phase.as_str(),
                        corpus::FollowUp::Decided {
                            checkpoint,
                            action: request.action,
                            record: &decided.record,
                        },
                    ));
                }
            }
        }
        ActionKind::ReopenCheckpoint => {
            if let Some(checkpoint) = def.checkpoint(target_key) {
                for phase in &checkpoint.needs {
                    follow_ups.push((
                        phase.as_str(),
                        corpus::FollowUp::Cancelled(&checkpoint.name),
                    ));
                }
            }
        }
        _ => {}
    }
    if !started.is_empty() || !follow_ups.is_empty() {
        for (page, event) in follow_ups {
            pages = corpus::follow_up(
                &mut *tx,
                space.id,
                &user.uid,
                &display_name(user),
                row.language,
                &def,
                &state,
                &pages,
                page,
                event,
            )
            .await?;
        }
        corpus::store(&mut *tx, space.id, None, &pages).await?;
    }
    let target = request.target.as_deref().map(|t| truncate(t, 64));
    journal(
        &mut *tx,
        Event {
            project: space.id,
            request_id,
            kind,
            target: target.as_deref(),
            comment: request.comment.as_deref(),
            actor: &user.uid,
        },
        json!({
            "state": state,
            "document_id": document,
            "roles": roles,
        }),
    )
    .await?;
    Ok(())
}

/// "First Last" from the person's token, else their username.
fn display_name(user: &CurrentUser) -> String {
    let full = [user.first_name.as_deref(), user.last_name.as_deref()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if full.is_empty() {
        user.username.clone()
    } else {
        full
    }
}

#[utoipa::path(operation_id = "process_open_activity_page", post,
    path = "/spaces/{space_id}/process/activities/{activity_key}/page",
    params(("space_id" = Uuid, Path), ("activity_key" = String, Path)), responses(
    (status = 200, body = ProjectProcess), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
/// Creates the Wiki page of a phase or an activity under its parent's page, once, with
/// the pages above it; a leaf's is also created when it starts. A phase's page always
/// exists.
pub(super) async fn open_activity_page(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath((space_id, activity_key)): ApiPath<(Uuid, String)>,
) -> AppResult<Json<ProjectProcess>> {
    let user = person.token();
    let (mut tx, space) = mutation(&s, user, space_id).await?;
    let row = load(&mut tx, space.id, true).await?;
    let def = applied(&row)?;
    if def.tree().item(&activity_key).is_none() {
        return Err(AppError::NotFound);
    }
    let pages = corpus::pages(
        &mut tx,
        space.id,
        &user.uid,
        &def,
        &row.wiki_pages,
        &[activity_key.as_str()],
    )
    .await?;
    corpus::store(&mut tx, space.id, None, &pages).await?;
    tx.commit().await?;
    Ok(Json(view(&s, user, &space).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refusals_map_to_statuses() {
        let status = |kind| {
            axum::response::IntoResponse::into_response(refusal(ActionRefusal {
                kind,
                message: "x".into(),
                denial: None,
            }))
            .status()
        };
        assert_eq!(status(RefusalKind::Forbidden), StatusCode::FORBIDDEN);
        assert_eq!(status(RefusalKind::Conflict), StatusCode::CONFLICT);
        assert_eq!(
            status(RefusalKind::Invalid),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
