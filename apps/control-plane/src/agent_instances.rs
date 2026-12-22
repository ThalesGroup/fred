// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Space-scoped instance creation, lifecycle validation and persistence.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::types::Json;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agents::{self, enablement::usable_capability_ids},
    api::AppState,
    authorization,
    domain::{Permission, Space, SpaceKind, SpaceRow},
    error::{AppError, AppResult},
    model_catalog::instance::{self as models, ModelOfferKey, ModelOptions},
};

mod chat_controls;
mod dictation;
pub mod http;
pub mod memory;
pub(crate) mod preparation;
mod runtime;
pub(crate) use runtime::{
    RuntimeSpace, TitleAdmission, person_mcp_bindings, require_executable,
    resolve_person_runtime_binding,
};
pub(crate) mod tuning;

const PAGE_SIZE: usize = 100;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateAgentInstanceRequest {
    pub powerpoint: Option<crate::capability_preparation::FileChange>,
    pub word_template: Option<crate::documents::powerpoint::word::LibraryChange>,
    /// Canonical UUID returned by this space's template catalog.
    pub template_id: Uuid,
    /// Unique within the space, ignoring case. Surrounding whitespace is trimmed.
    #[schema(min_length = 1, max_length = 255)]
    pub display_name: String,
    /// Immutable space-local reference, independent of the mutable display label.
    /// Omitted/null generates "agent-" followed by the new instance UUID's 32 hex digits.
    /// Explicit references are preserved; collisions return 409 agent_name_conflict.
    #[schema(min_length = 1, max_length = 64, pattern = "^[a-z0-9_-]{1,64}$")]
    pub logical_name: Option<String>,
    #[schema(max_length = 500)]
    pub description: Option<String>,
    #[schema(min_length = 1, max_length = 255)]
    pub role: Option<String>,
    #[schema(min_length = 1)]
    pub usage_statement: String,
    /// True when the author reviewed the Engagement text: the agent is created enabled
    /// and the author recorded as its reviewer. Otherwise it is created disabled.
    pub usage_validated: Option<bool>,
    /// Up to 3 suggestions shown under a new conversation's composer.
    /// Each is trimmed, empty entries are dropped, and each keeps at most 200 characters.
    #[schema(max_items = 3)]
    pub starter_prompts: Option<Vec<String>>,
    /// Starter prompts written by the creation assistant from the agent's
    /// instructions. Omitted means on when no starter prompt is given.
    pub starter_prompts_auto: Option<bool>,
    /// All values must match TuningValue before unknown keys are ignored.
    /// Known values must also match the pod's FieldSpecs.
    pub tuning_field_values: Option<BTreeMap<String, TuningValue>>,
    /// Omitted/null inherits template defaults; [] selects no optional capabilities.
    pub capability_ids: Option<Vec<String>>,
    /// Values for capabilities neither manually selected nor required are ignored.
    pub capability_config_values: Option<BTreeMap<String, BTreeMap<String, Value>>>,
    pub recommended_model: Option<ModelOfferKey>,
    /// Omitted/null means no invocation overrides; only the three typed fields are accepted.
    pub model_options: Option<ModelOptions>,
}

#[derive(Deserialize, Serialize, ToSchema)]
#[serde(untagged)]
pub enum TuningScalar {
    String(String),
    #[schema(value_type = f64)]
    Number(serde_json::Number),
    Boolean(bool),
}

#[derive(Deserialize, Serialize, ToSchema)]
#[serde(untagged)]
pub enum TuningValue {
    Scalar(TuningScalar),
    Array(Vec<TuningScalar>),
    Object(BTreeMap<String, TuningScalar>),
}

pub(crate) fn require_instance_space(kind: SpaceKind) -> AppResult<()> {
    if matches!(
        kind,
        SpaceKind::Team | SpaceKind::Project | SpaceKind::Personal
    ) {
        Ok(())
    } else {
        Err(AppError::BadRequest(
            "agent instances require a team, project or personal space".into(),
        ))
    }
}

/// Shared creation preflight: no SQL transaction survives discovery or capability calls.
pub(crate) async fn prepare_create(
    s: &AppState,
    user: &crate::auth::CurrentUser,
    space_id: Uuid,
    authorization_header: Option<&axum::http::HeaderValue>,
    body: &mut CreateAgentInstanceRequest,
) -> AppResult<(NewAgentInstance, agents::AgentTemplateSummary)> {
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_instance_space(space.kind)?;
    if !authorization::can_use_agent(&s.pool, body.template_id, &space).await? {
        return Err(AppError::NotFound);
    }
    tuning::validate_request(body)?;
    // Discovery and pod validation never retain a SQL connection or transaction.
    let (mut template, default_tuning) = agents::enrollable_template(
        &s.pool,
        &s.agent_catalog,
        space.organization,
        body.template_id,
    )
    .await?;
    agents::enablement::Policy::load_for_space(&s.pool, &space)
        .await?
        .apply_required(&space, &mut template);
    let usable = usable_capability_ids(&s.pool, &space, &template.source_runtime_id).await?;
    let tuning = tuning::enroll(
        &s.agent_catalog,
        authorization_header,
        default_tuning,
        &template,
        &usable,
        body,
        space_id,
    )
    .await?;
    let mut draft_id = if let Some(change) = &body.powerpoint {
        crate::documents::powerpoint::acceptance::preflight(
            s,
            user,
            crate::documents::powerpoint::PowerPointTarget {
                space_id,
                agent: None,
                runtime: &template.source_runtime_id,
                capability: "ppt_builder",
                slot: 0,
            },
            change,
            crate::documents::powerpoint::acceptance::slice(&tuning),
            authorization_header,
        )
        .await?
    } else {
        None
    };
    if let Some(change) = &body.word_template {
        let word_draft = crate::documents::powerpoint::word::preflight(
            s,
            user,
            space_id,
            None,
            &template.source_runtime_id,
            change,
            authorization_header,
        )
        .await?;
        if draft_id.is_some() && word_draft.is_some() && draft_id != word_draft {
            return Err(AppError::Unprocessable(
                "Template receipts belong to different drafts".into(),
            ));
        }
        draft_id = draft_id.or(word_draft);
    }
    Ok((
        NewAgentInstance {
            agent_instance_id: draft_id.unwrap_or_else(Uuid::new_v4),
            space_id,
            template_id: template.template_id,
            source_runtime_id: template.source_runtime_id.clone(),
            source_agent_id: template.source_agent_id.clone(),
            logical_name: body.logical_name.clone(),
            display_name: body.display_name.clone(),
            description: body.description.clone(),
            // Creation is never refused: an agent whose Engagement nobody reviewed waits disabled.
            enabled: body.usage_validated == Some(true),
            created_by: user.uid.clone(),
            tuning,
        },
        template,
    ))
}

/// Ordinary creation and catalogue installation commit through the same validators.
pub(crate) async fn save_created(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user: &crate::auth::CurrentUser,
    space: &crate::domain::Space,
    instance: &NewAgentInstance,
    template: &agents::AgentTemplateSummary,
    powerpoint: Option<&crate::capability_preparation::FileChange>,
    word_template: Option<&crate::documents::powerpoint::word::LibraryChange>,
) -> AppResult<AgentInstance> {
    let space_id = space.id;
    let usable = usable_capability_ids(&mut **tx, space, &instance.source_runtime_id).await?;
    for id in tuning::saved_selection(&instance.tuning)? {
        if !usable.contains(&id) {
            return Err(agents::enablement::not_enabled(&id));
        }
    }
    require_instance_space(space.kind)?;
    if !authorization::can_use_agent(&mut **tx, instance.template_id, space).await? {
        return Err(AppError::NotFound);
    }
    models::validate_write(tx, space, &instance.tuning, true).await?;

    let mut record = create(&mut **tx, instance)
        .await
        .map_err(instance_write_error)?;
    let mut policy = agents::enablement::Policy::load_for_space(&mut **tx, space).await?;
    policy.observe_template(template);
    record.tuning.0["selected_capability_ids"] = serde_json::json!(policy.effective_selection(
        space,
        &record.source_runtime_id,
        &record.source_agent_id,
        &tuning::saved_selection(&record.tuning.0)?
    ));
    crate::documents::powerpoint::acceptance::saved_agent(
        &mut *tx, user, &record, powerpoint, false,
    )
    .await?;
    crate::documents::powerpoint::word::saved_agent(tx, user, &record, word_template).await?;
    let record = get_for_space(&mut **tx, space_id, record.agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(record)
}

fn instance_write_error(error: sqlx::Error) -> AppError {
    if let Some(db) = error
        .as_database_error()
        .filter(|db| db.is_unique_violation())
    {
        let detail = match db.constraint() {
            Some("agent_instance_space_logical_name_key") => {
                "An agent with this logical name already exists in this space."
            }
            Some("uq_agent_instance_space_name") => {
                "An agent with this display name already exists in this space."
            }
            _ => return error.into(),
        };
        return AppError::problem(StatusCode::CONFLICT, "agent_name_conflict", detail);
    }
    error.into()
}

pub struct NewAgentInstance {
    pub agent_instance_id: Uuid,
    pub space_id: Uuid,
    pub template_id: Uuid,
    pub source_runtime_id: String,
    pub source_agent_id: String,
    /// None generates a stable reference from this new instance's UUID.
    pub logical_name: Option<String>,
    pub display_name: String,
    pub description: Option<String>,
    /// True only when the author reviewed the Engagement text in this request.
    pub enabled: bool,
    pub created_by: String,
    /// Complete, already validated Swift tuning, including opaque capability envelopes.
    pub tuning: Value,
}

#[derive(sqlx::FromRow)]
pub struct AgentInstance {
    pub agent_instance_id: Uuid,
    pub space_id: Uuid,
    pub discoverable: bool,
    pub template_id: Uuid,
    pub source_runtime_id: String,
    pub source_agent_id: String,
    pub logical_name: String,
    pub display_name: String,
    pub description: Option<String>,
    pub enabled: bool,
    pub created_by: String,
    pub updated_by: String,
    pub configuration_revision: i64,
    pub preparation_state: String,
    pub preparation_error: Option<String>,
    pub tuning: Json<Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Set for an agent the platform provisions (`process_assistant`); never listed.
    #[sqlx(default)]
    pub platform_role: Option<String>,
    /// Who reviewed the Engagement text; None with a time marks an agent that
    /// predates the review.
    #[sqlx(default)]
    pub usage_validated_by: Option<String>,
    /// None until a person reviews the Engagement: the agent cannot be enabled.
    #[sqlx(default)]
    pub usage_validated_at: Option<DateTime<Utc>>,
}

/// Returns the inserted row in the same statement, including database timestamps.
/// An enabled creation records its author as the Engagement's reviewer.
/// Omitted logical names use the new UUID, never the mutable display label.
/// All logical-name collisions fail through the space-local unique constraint.
pub async fn create<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    instance: &NewAgentInstance,
) -> sqlx::Result<AgentInstance> {
    let logical_name = instance
        .logical_name
        .clone()
        .unwrap_or_else(|| format!("agent-{}", instance.agent_instance_id.simple()));
    sqlx::query_as(
        "with a as (insert into agent_instance (
            agent_instance_id, space_id, template_id, source_runtime_id, source_agent_id,
            display_name, description, enabled, created_by, tuning, logical_name,
            usage_validated_by, usage_validated_at
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
            case when $8 then $9 end, case when $8 then now() end) returning *)
        select a.*, r.* from a, agent_readiness(a.agent_instance_id, a.configuration_revision) r",
    )
    .bind(instance.agent_instance_id)
    .bind(instance.space_id)
    .bind(instance.template_id)
    .bind(&instance.source_runtime_id)
    .bind(&instance.source_agent_id)
    .bind(instance.display_name.trim())
    .bind(&instance.description)
    .bind(instance.enabled)
    .bind(&instance.created_by)
    .bind(Json(&instance.tuning))
    .bind(logical_name)
    .fetch_one(ex)
    .await
}

/// Whether agent `id` has `capability` selected and usable in `space`, the conversation's,
/// as the runtime checks it when it admits a turn there: a native tool service checks it
/// too, so the runtime's tool list is not the only gate.
pub(crate) async fn carries(
    pool: &sqlx::PgPool,
    id: Uuid,
    space: Uuid,
    capability: &str,
) -> AppResult<bool> {
    let instance: Option<(String, Json<Value>)> = sqlx::query_as(
        "select source_runtime_id, tuning from agent_instance
         where agent_instance_id = $1 and enabled",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let Some((runtime, tuning)) = instance else {
        return Ok(false);
    };
    if !tuning::saved_selection(&tuning)?
        .iter()
        .any(|id| id == capability)
    {
        return Ok(false);
    }
    let space = crate::spaces::load(pool, space).await?;
    Ok(usable_capability_ids(pool, &space, &runtime)
        .await?
        .contains(capability))
}

pub async fn get_for_space<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
    agent_instance_id: Uuid,
) -> sqlx::Result<Option<AgentInstance>> {
    sqlx::query_as(
        "select agent_instance_id, space_id, template_id, source_runtime_id, source_agent_id,
            logical_name, display_name, description, discoverable, enabled, created_by, updated_by, tuning, configuration_revision, preparation_state, preparation_error, created_at, updated_at, platform_role,
            usage_validated_by, usage_validated_at
        from agent_instance, agent_readiness(agent_instance_id, configuration_revision)
        where space_id = $1 and agent_instance_id = $2",
    )
    .bind(space_id)
    .bind(agent_instance_id)
    .fetch_optional(ex)
    .await
}

/// An agent that runs in `caller`, a conversation's space: of that space or of one of
/// its ancestors (a project's team, #3799), never of a child or sibling space, in a
/// space the person reads (404 otherwise) and with a template the organization allows.
/// A project reaches only the team agents it added (`project_team_agent`). Returns the
/// agent's own space. The agent row stays share-locked until commit: agent deletion
/// is a concurrent content mutation for the conversation being opened.
pub(crate) async fn callable_instance(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    caller: &Space,
    agent_instance_id: Uuid,
) -> AppResult<(Space, AgentInstance)> {
    find_callable(conn, subject, caller, agent_instance_id, true).await
}

/// The same check for a read-only admission snapshot, which cannot take row locks.
pub(crate) async fn usable_instance(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    caller: &Space,
    agent_instance_id: Uuid,
) -> AppResult<(Space, AgentInstance)> {
    find_callable(conn, subject, caller, agent_instance_id, false).await
}

async fn find_callable(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    caller: &Space,
    agent_instance_id: Uuid,
    lock: bool,
) -> AppResult<(Space, AgentInstance)> {
    let query = if lock {
        "select space_id, platform_role is not null from agent_instance
         where agent_instance_id = $1 and space_id = any($2) for share"
    } else {
        "select space_id, platform_role is not null from agent_instance
         where agent_instance_id = $1 and space_id = any($2)"
    };
    // A disabled agent is found here too: `require_executable` then refuses it with
    // the same 409 in its own space and in the spaces below, which tells the user why.
    let (callee_space, platform): (Uuid, bool) = sqlx::query_as(query)
        .bind(agent_instance_id)
        .bind(&caller.path)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(AppError::NotFound)?;
    // The organization's platform agent serves its teams and projects without
    // reading the organization itself: it holds no content there. Its conversations
    // open only through their own route, so a new session or a delegated call
    // (`lock`) never reaches it.
    if platform && lock {
        return Err(AppError::NotFound);
    }
    let platform = platform
        && callee_space == caller.organization
        && matches!(caller.kind, SpaceKind::Team | SpaceKind::Project);
    let space = if callee_space == caller.id {
        caller.clone()
    } else if platform {
        Space::from(crate::db::space(&mut *conn, callee_space).await?)
    } else if !linked_to_project(conn, caller, agent_instance_id).await? {
        // A project runs only the team agents it added: the same 404 as an unknown agent.
        return Err(AppError::NotFound);
    } else {
        // An ancestor's agent whose space the person cannot read is not callable
        // for them: the same 404 as an unknown agent, which also hides its existence.
        authorization::authorize(&mut *conn, subject, callee_space, Permission::Read)
            .await
            .map_err(|error| match error {
                AppError::Forbidden => AppError::NotFound,
                other => other,
            })?
    };
    if !platform {
        require_instance_space(space.kind)?;
    }
    let instance = get_for_space(&mut *conn, space.id, agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    // The template policy is the organization's, decided for the space it runs in.
    let policy_space = if platform { caller } else { &space };
    if !authorization::can_use_agent(&mut *conn, instance.template_id, policy_space).await? {
        return Err(AppError::NotFound);
    }
    Ok((space, instance))
}

/// Policy filtering happens before pagination: neither a row nor a cursor can
/// disclose an agent whose template is disabled in this organization. This uses
/// the same authoritative policy relation as authorization::can_use_agent.
pub(super) async fn list_by_space<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space: &Space,
    after: Option<&str>,
) -> sqlx::Result<Vec<AgentInstance>> {
    sqlx::query_as(
        concat!("select a.agent_instance_id, a.space_id, a.template_id, a.source_runtime_id, a.source_agent_id,
            a.logical_name, a.display_name, a.description, a.discoverable, a.enabled, a.created_by, a.updated_by,
            a.tuning, a.configuration_revision, r.preparation_state, r.preparation_error, a.created_at, a.updated_at,
            a.usage_validated_by, a.usage_validated_at
        from agent_instance a cross join agent_readiness(a.agent_instance_id, a.configuration_revision) r
        join organization_resource_activation policy
            on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $2 and ", crate::activation_audience_sql!("$1"), "
        where a.space_id = $1 and a.platform_role is null and a.logical_name > coalesce($3, '')
        order by a.logical_name limit $4"),
    )
    .bind(space.id)
    .bind(space.organization)
    .bind(after)
    .bind((PAGE_SIZE + 1) as i64)
    .fetch_all(ex)
    .await
}

/// Enabled instances of the given ancestor spaces, nearest ancestor first.
/// Space kind is not filtered: any ancestor that owns agents cascades down.
/// A project sees only the team agents it added (`project_team_agent`); with
/// `candidates`, only those it has not added yet.
pub(super) async fn list_inherited<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    ancestors: &[Uuid],
    space: &Space,
    candidates: bool,
) -> sqlx::Result<Vec<AgentInstance>> {
    sqlx::query_as(
        concat!("select a.agent_instance_id, a.space_id, a.template_id, a.source_runtime_id, a.source_agent_id,
            a.logical_name, a.display_name, a.description, a.discoverable, a.enabled, a.created_by, a.updated_by,
            a.tuning, a.configuration_revision, r.preparation_state, r.preparation_error, a.created_at, a.updated_at,
            a.usage_validated_by, a.usage_validated_at
        from agent_instance a cross join agent_readiness(a.agent_instance_id, a.configuration_revision) r
        join organization_resource_activation policy
            on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $2 and ", crate::activation_audience_sql!("$3"), "
        where a.space_id = any($1) and a.enabled and a.platform_role is null
            and (not $4 or $5 = exists(select 1 from project_team_agent l
                where l.project_space_id = $3 and l.agent_instance_id = a.agent_instance_id))
        order by array_position($1, a.space_id) desc, a.logical_name limit $6"),
    )
    .bind(ancestors)
    .bind(space.organization)
    .bind(space.id)
    .bind(space.kind == SpaceKind::Project)
    .bind(!candidates)
    .bind(PAGE_SIZE as i64)
    .fetch_all(ex)
    .await
}

/// Whether a project added this agent of its team. Any other space uses its
/// ancestors' agents without a link.
pub(crate) async fn linked_to_project(
    conn: &mut sqlx::PgConnection,
    caller: &Space,
    agent_instance_id: Uuid,
) -> sqlx::Result<bool> {
    if caller.kind != SpaceKind::Project {
        return Ok(true);
    }
    sqlx::query_scalar(
        "select exists(select 1 from project_team_agent
            where project_space_id = $1 and agent_instance_id = $2)",
    )
    .bind(caller.id)
    .bind(agent_instance_id)
    .fetch_one(&mut *conn)
    .await
}

/// Adds an enabled agent of the project's own team that the person reads and the
/// organization allows; adding it again changes nothing. Runs under the project's
/// mutation guard, like an agent creation.
pub(crate) async fn link_to_project(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    project: &Space,
    agent_instance_id: Uuid,
) -> AppResult<()> {
    let team = require_project(project)?;
    if authorization::readable_path(&mut *conn, subject, &[team], None)
        .await?
        .is_empty()
    {
        return Err(AppError::NotFound);
    }
    let inserted = sqlx::query(
        concat!("insert into project_team_agent (project_space_id, team_space_id, agent_instance_id)
         select $1, a.space_id, a.agent_instance_id
         from agent_instance a join organization_resource_activation policy
            on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $4 and ", crate::activation_audience_sql!("$1"), "
         where a.agent_instance_id = $3 and a.space_id = $2 and a.enabled and a.platform_role is null
         on conflict do nothing"),
    )
    .bind(project.id)
    .bind(team)
    .bind(agent_instance_id)
    .bind(project.organization)
    .execute(&mut *conn)
    .await?;
    if inserted.rows_affected() == 0 && !linked_to_project(conn, project, agent_instance_id).await?
    {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Removes the project's link; the agent itself stays in its team.
pub(crate) async fn unlink_from_project(
    conn: &mut sqlx::PgConnection,
    project: &Space,
    agent_instance_id: Uuid,
) -> AppResult<()> {
    require_project(project)?;
    let logical_name: Option<String> = sqlx::query_scalar(
        "select a.logical_name from project_team_agent l
         join agent_instance a on a.agent_instance_id = l.agent_instance_id
         where l.project_space_id = $1 and l.agent_instance_id = $2",
    )
    .bind(project.id)
    .bind(agent_instance_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(logical_name) = logical_name else {
        return Err(AppError::NotFound);
    };
    // The project's process opens this agent: removing it would break its activities.
    if crate::process::process_uses_team_agent(&mut *conn, project.id, &logical_name).await? {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "team_agent_used_by_process",
            "The project's process uses this agent; it cannot be removed from the project.",
        ));
    }
    let deleted = sqlx::query(
        "delete from project_team_agent where project_space_id = $1 and agent_instance_id = $2",
    )
    .bind(project.id)
    .bind(agent_instance_id)
    .execute(&mut *conn)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Logical names among `logical_names` of the enabled agents of the project's
/// team that the organization allows, as `link_to_project` would add them: none
/// when `subject` does not read the team, whose agents stay unknown to them.
pub(crate) async fn team_agent_names(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    project: &Space,
    logical_names: &[&str],
) -> sqlx::Result<Vec<String>> {
    let Some(team) = project
        .parent_id
        .filter(|_| project.kind == SpaceKind::Project)
    else {
        return Ok(Vec::new());
    };
    if authorization::readable_path(&mut *conn, subject, &[team], None)
        .await?
        .is_empty()
    {
        return Ok(Vec::new());
    }
    sqlx::query_scalar(
        concat!("select a.logical_name from agent_instance a join organization_resource_activation policy
            on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $3 and ", crate::activation_audience_sql!("$4"), "
         where a.space_id = $1 and a.logical_name = any($2) and a.enabled
            and a.platform_role is null"),
    )
    .bind(team)
    .bind(logical_names)
    .bind(project.organization)
    .bind(project.id)
    .fetch_all(&mut *conn)
    .await
}

/// Adds the team agents a project's process names, so the process can open them.
/// The caller holds the project's mutation guard with the right to write there;
/// like adding them by hand, `subject` must read the team and the agents must be
/// enabled. Returns the names added or already there.
pub(crate) async fn link_named_to_project(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    project: &Space,
    logical_names: &[&str],
) -> AppResult<Vec<String>> {
    if logical_names.is_empty() {
        return Ok(Vec::new());
    }
    let found = team_agent_names(conn, subject, project, logical_names).await?;
    let Some(team) = project.parent_id.filter(|_| !found.is_empty()) else {
        return Ok(found);
    };
    sqlx::query(
        "insert into project_team_agent (project_space_id, team_space_id, agent_instance_id)
         select $1, a.space_id, a.agent_instance_id from agent_instance a
         where a.space_id = $2 and a.logical_name = any($3)
         on conflict do nothing",
    )
    .bind(project.id)
    .bind(team)
    .bind(&found)
    .execute(&mut *conn)
    .await?;
    Ok(found)
}

/// A project's direct parent team; only projects add team agents.
fn require_project(space: &Space) -> AppResult<Uuid> {
    match (space.kind, space.parent_id) {
        (SpaceKind::Project, Some(team)) => Ok(team),
        _ => Err(AppError::BadRequest(
            "team agents are added to projects only".into(),
        )),
    }
}

/// A live instance's saved capability selection, with its space.
pub struct SelectingInstance {
    pub agent_instance_id: Uuid,
    pub display_name: String,
    pub source_runtime_id: String,
    pub selected: Vec<String>,
    pub space: Space,
}

#[derive(sqlx::FromRow)]
struct SelectingRow {
    agent_instance_id: Uuid,
    display_name: String,
    source_runtime_id: String,
    selected: Json<Vec<String>>,
    #[sqlx(flatten)]
    space: SpaceRow,
}

/// Instances of the organization's live spaces that select a capability.
/// Bounded by `space_organization`, then the `space_id` prefix of the name index.
pub async fn selecting_in_organization<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    organization_id: Uuid,
) -> sqlx::Result<Vec<SelectingInstance>> {
    let rows: Vec<SelectingRow> = sqlx::query_as(
        "select a.agent_instance_id, a.display_name, a.source_runtime_id,
            a.tuning -> 'selected_capability_ids' as selected,
            s.id, s.kind, s.name, s.description, s.personal_owner, s.parent_id, s.organization_id
        from space s join agent_instance a on a.space_id = s.id
        where s.organization_id = $1 and s.deletion_id is null
            and a.tuning -> 'selected_capability_ids' <> '[]'::jsonb
        order by s.name, a.display_name",
    )
    .bind(organization_id)
    .fetch_all(ex)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| SelectingInstance {
            agent_instance_id: row.agent_instance_id,
            display_name: row.display_name,
            source_runtime_id: row.source_runtime_id,
            selected: row.selected.0,
            space: row.space.into(),
        })
        .collect())
}

/// Writes only editable data; a no-op keeps both update attribution and timestamp.
/// Callers must reread and patch under the existing space mutation lock.
/// The database trigger owns update timestamps and no-op attribution; this
/// statement owns the execution revision used to reject stale conversations.
/// Starter prompts never reach a turn, so their edits keep the revision.
pub async fn update<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    instance: &AgentInstance,
    updated_by: &str,
) -> sqlx::Result<AgentInstance> {
    sqlx::query_as(
        "with a as (update agent_instance set
            display_name = $3, description = $4, enabled = $5, tuning = $6,
            configuration_revision = case when
                (display_name, description, enabled, tuning - 'starter_prompts' - 'starter_prompts_auto')
                is distinct from ($3, $4, $5, $6::jsonb - 'starter_prompts' - 'starter_prompts_auto')
                then configuration_revision + 1 else configuration_revision end,
            updated_by = $7, discoverable = $8,
            usage_validated_by = $9, usage_validated_at = $10
        where space_id = $1 and agent_instance_id = $2 returning *)
        select a.*, r.* from a, agent_readiness(a.agent_instance_id, a.configuration_revision) r",
    )
    .bind(instance.space_id)
    .bind(instance.agent_instance_id)
    .bind(&instance.display_name)
    .bind(&instance.description)
    .bind(instance.enabled)
    .bind(&instance.tuning)
    .bind(updated_by)
    .bind(instance.discoverable)
    .bind(&instance.usage_validated_by)
    .bind(instance.usage_validated_at)
    .fetch_one(ex)
    .await
}

/// The agent's Engagement text, which the organization's security team reads.
fn engagement_text(tuning: &Value) -> Option<&str> {
    tuning.get("usage_statement").and_then(Value::as_str)
}

/// Engagement review rules for an edit: only an agent whose Engagement a person
/// reviewed can be enabled. A changed text clears the review and disables the agent
/// unless the same request reviews it again. The stamp holds the caller and the
/// server time, never client values; reviewing an unchanged, reviewed text keeps it.
/// A review that lifts the gate enables the agent, unless the request disables it.
pub(crate) fn review_engagement(
    instance: &mut AgentInstance,
    previous_text: Option<&str>,
    validated: Option<bool>,
    status: Option<&http::AgentInstanceStatus>,
    reviewer: &str,
    now: DateTime<Utc>,
) -> AppResult<()> {
    let enable = matches!(status, Some(http::AgentInstanceStatus::Enabled));
    let was_reviewed = instance.usage_validated_at.is_some();
    let changed = engagement_text(&instance.tuning.0) != previous_text;
    match validated {
        Some(true) if changed || instance.usage_validated_at.is_none() => {
            instance.usage_validated_by = Some(reviewer.to_owned());
            instance.usage_validated_at = Some(now);
        }
        Some(true) => {}
        Some(false) => {
            instance.usage_validated_by = None;
            instance.usage_validated_at = None;
        }
        None if changed => {
            instance.usage_validated_by = None;
            instance.usage_validated_at = None;
        }
        None => {}
    }
    if instance.usage_validated_at.is_none() {
        if enable {
            return Err(AppError::problem(
                StatusCode::CONFLICT,
                "agent_engagement_not_validated",
                "Review and validate the agent's Engagement before enabling it.",
            ));
        }
        instance.enabled = false;
    } else if !was_reviewed && !matches!(status, Some(http::AgentInstanceStatus::Disabled)) {
        instance.enabled = true;
    }
    Ok(())
}

pub(crate) fn require_revision(expected: i64, current: i64) -> crate::error::AppResult<()> {
    if expected != current {
        return Err(crate::error::AppError::problem(
            axum::http::StatusCode::CONFLICT,
            "agent_configuration_changed",
            "This agent has changed since this conversation started. Start a new conversation to use its new configuration.",
        ));
    }
    Ok(())
}

pub async fn delete<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space_id: Uuid,
    agent_instance_id: Uuid,
) -> sqlx::Result<bool> {
    let result =
        // The database also retires PowerPoint files and marks agent preparations obsolete.
        sqlx::query("delete from agent_instance where space_id = $1 and agent_instance_id = $2")
            .bind(space_id)
            .bind(agent_instance_id)
            .execute(ex)
            .await?;
    Ok(result.rows_affected() > 0)
}

/// Preparation and admission expose skills only to the connected execution families.
fn supports_skills(template: &agents::AgentTemplateSummary) -> bool {
    !crate::embedded_agent::serves(&template.source_runtime_id, &template.source_agent_id)
        && matches!(template.category.as_str(), "react" | "deep")
}

/// Refresh only the execution-facing state, preserving manual settings and packages.
pub(crate) async fn refresh_readiness(
    conn: &mut sqlx::PgConnection,
    space: &Space,
    records: &mut [AgentInstance],
    template: Option<&agents::AgentTemplateSummary>,
) -> AppResult<()> {
    let mut policy = agents::enablement::Policy::load_for_space(&mut *conn, space).await?;
    if let Some(template) = template {
        policy.observe_template(template);
    }
    let ids = records
        .iter()
        .map(|record| record.agent_instance_id)
        .collect::<Vec<_>>();
    let mut readiness =
        crate::capability_preparation::effective_readiness(conn, &policy, Some(space), &ids)
            .await?;
    for record in records {
        (record.preparation_state, record.preparation_error) = readiness
            .remove(&record.agent_instance_id)
            .unwrap_or_else(|| ("ready".into(), None));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::http::AgentInstanceStatus;
    use super::*;

    fn agent(text: &str, enabled: bool, reviewer: Option<&str>) -> AgentInstance {
        let now = Utc::now();
        AgentInstance {
            agent_instance_id: Uuid::new_v4(),
            space_id: Uuid::new_v4(),
            discoverable: false,
            template_id: Uuid::new_v4(),
            source_runtime_id: "pod".into(),
            source_agent_id: "agent".into(),
            logical_name: "agent".into(),
            display_name: "Agent".into(),
            description: None,
            enabled,
            created_by: "alice".into(),
            updated_by: "alice".into(),
            configuration_revision: 1,
            preparation_state: "ready".into(),
            preparation_error: None,
            tuning: Json(serde_json::json!({"usage_statement": text})),
            created_at: now,
            updated_at: now,
            platform_role: None,
            usage_validated_by: reviewer.map(str::to_owned),
            usage_validated_at: reviewer.map(|_| now),
        }
    }

    #[test]
    fn enabling_requires_a_review() {
        let mut unreviewed = agent("Use", false, None);
        let refused = review_engagement(
            &mut unreviewed,
            Some("Use"),
            None,
            Some(&AgentInstanceStatus::Enabled),
            "bob",
            Utc::now(),
        );
        assert!(matches!(
            refused,
            Err(AppError::Problem {
                code: "agent_engagement_not_validated",
                ..
            })
        ));
        let now = Utc::now();
        review_engagement(
            &mut unreviewed,
            Some("Use"),
            Some(true),
            Some(&AgentInstanceStatus::Enabled),
            "bob",
            now,
        )
        .unwrap();
        assert_eq!(unreviewed.usage_validated_by.as_deref(), Some("bob"));
        assert_eq!(unreviewed.usage_validated_at, Some(now));
    }

    #[test]
    fn a_changed_text_needs_a_new_review() {
        let mut changed = agent("New", true, Some("bob"));
        review_engagement(&mut changed, Some("Old"), None, None, "alice", Utc::now()).unwrap();
        assert!(!changed.enabled);
        assert!(changed.usage_validated_at.is_none() && changed.usage_validated_by.is_none());

        let mut reviewed = agent("New", true, Some("bob"));
        review_engagement(
            &mut reviewed,
            Some("Old"),
            Some(true),
            None,
            "alice",
            Utc::now(),
        )
        .unwrap();
        assert!(reviewed.enabled);
        assert_eq!(reviewed.usage_validated_by.as_deref(), Some("alice"));
    }

    #[test]
    fn an_unchanged_review_and_a_legacy_one_are_kept() {
        let mut same = agent("Use", true, Some("bob"));
        let stamped = same.usage_validated_at;
        review_engagement(
            &mut same,
            Some("Use"),
            Some(true),
            None,
            "alice",
            Utc::now(),
        )
        .unwrap();
        assert_eq!(same.usage_validated_by.as_deref(), Some("bob"));
        assert_eq!(same.usage_validated_at, stamped);

        let mut legacy = agent("Use", true, None);
        legacy.usage_validated_at = Some(Utc::now());
        review_engagement(
            &mut legacy,
            Some("Use"),
            None,
            Some(&AgentInstanceStatus::Enabled),
            "alice",
            Utc::now(),
        )
        .unwrap();
        assert!(legacy.enabled && legacy.usage_validated_by.is_none());

        review_engagement(
            &mut legacy,
            Some("Use"),
            Some(false),
            None,
            "alice",
            Utc::now(),
        )
        .unwrap();
        assert!(!legacy.enabled && legacy.usage_validated_at.is_none());
    }

    #[test]
    fn a_first_review_enables_the_agent_unless_the_request_disables_it() {
        let mut waiting = agent("Use", false, None);
        review_engagement(
            &mut waiting,
            Some("Use"),
            Some(true),
            None,
            "bob",
            Utc::now(),
        )
        .unwrap();
        assert!(waiting.enabled);

        let mut kept_off = agent("Use", false, None);
        review_engagement(
            &mut kept_off,
            Some("Use"),
            Some(true),
            Some(&AgentInstanceStatus::Disabled),
            "bob",
            Utc::now(),
        )
        .unwrap();
        assert!(!kept_off.enabled);

        // An agent already reviewed and switched off by hand stays off.
        let mut off = agent("Use", false, Some("bob"));
        review_engagement(&mut off, Some("Use"), Some(true), None, "alice", Utc::now()).unwrap();
        assert!(!off.enabled);
    }
}
