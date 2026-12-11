// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Agents of a process: references resolved against the readable spaces, and
//! the project agents created from the process's specifications at association
//! or application, after a person confirmed them.

use std::collections::{BTreeMap, BTreeSet};

use fred_business_process::process::{self as bp, AgentSpec, ProcessDefinition, ProcessDiagnostic};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{AgentOrigin, ResolvedAgent, truncate};
use crate::{
    agent_instances::{
        self, CreateAgentInstanceRequest, NewAgentInstance, TuningScalar, TuningValue,
    },
    api::AppState,
    auth::CurrentUser,
    authorization,
    domain::{Space, SpaceKind},
    error::{AppError, AppResult},
};

#[derive(sqlx::FromRow)]
struct AgentRow {
    agent_instance_id: Uuid,
    space_id: Uuid,
    logical_name: String,
    display_name: String,
    description: Option<String>,
    role: Option<String>,
    enabled: bool,
}

/// Resolves every agent reference of `def` as seen from `space` by `subject`:
/// `team/` in the team (a project's parent), `project/` in the project,
/// `organization/` in the organization; only spaces the person reads count.
pub(super) async fn resolve(
    pool: &sqlx::PgPool,
    subject: &str,
    space: &Space,
    def: &ProcessDefinition,
) -> AppResult<Vec<(String, ResolvedAgent)>> {
    let team = match space.kind {
        SpaceKind::Team => Some(space.id),
        SpaceKind::Project => space.parent_id,
        _ => None,
    };
    let project = (space.kind == SpaceKind::Project).then_some(space.id);
    let candidates: Vec<Uuid> = [Some(space.organization), team, project]
        .into_iter()
        .flatten()
        .collect();
    let readable = authorization::readable_path(pool, subject, &candidates, None).await?;
    let refs = def.agent_refs();
    let names: Vec<&str> = refs
        .iter()
        .filter_map(|(_, r)| r.split_once('/').map(|(_, n)| n))
        .collect();
    // A template is enabled in an organization exactly when its policy row
    // exists (authorization::agent_default_on): the inner join already drops
    // agents of a disabled template, which then resolve as missing.
    let rows: Vec<AgentRow> = sqlx::query_as(
        "select a.agent_instance_id, a.space_id, a.logical_name, a.display_name, a.description,
                a.tuning->>'role' as role, a.enabled
         from agent_instance a join agent_template_policy policy
             on policy.template_id = a.template_id and policy.organization_id = $3
         where a.space_id = any($1) and a.logical_name = any($2)",
    )
    .bind(&readable)
    .bind(&names)
    .bind(space.organization)
    .fetch_all(pool)
    .await?;
    let mut seen = BTreeSet::new();
    let mut resolved = Vec::new();
    for (path, reference) in refs {
        if !seen.insert(reference.to_owned()) {
            continue;
        }
        let (scope, name) = reference.split_once('/').unwrap_or(("", reference));
        let (origin, owner) = match scope {
            "organization" => (Some(AgentOrigin::Organization), Some(space.organization)),
            "team" => (Some(AgentOrigin::Team), team),
            "project" => (Some(AgentOrigin::Project), project),
            "process" => (Some(AgentOrigin::Process), None),
            _ => (None, None),
        };
        if scope == "process" {
            let spec = def.agents.iter().find(|a| a.key == name);
            resolved.push((
                path,
                ResolvedAgent {
                    reference: reference.to_owned(),
                    agent_instance_id: None,
                    display_name: spec.map(|s| s.name.clone()),
                    description: spec.map(|s| s.mission.clone()),
                    role: None,
                    origin,
                    missing: spec.is_none(),
                },
            ));
            continue;
        }
        let row = owner.and_then(|owner| {
            rows.iter()
                .find(|r| r.space_id == owner && r.logical_name == name && r.enabled)
        });
        resolved.push((
            path,
            ResolvedAgent {
                reference: reference.to_owned(),
                agent_instance_id: row.map(|r| r.agent_instance_id),
                display_name: row.map(|r| r.display_name.clone()),
                description: row.and_then(|r| r.description.clone()),
                role: row
                    .and_then(|r| r.role.clone())
                    .filter(|role| !role.trim().is_empty()),
                origin,
                missing: row.is_none(),
            },
        ));
    }
    Ok(resolved)
}

/// One warning per advised agent unavailable here; the activity stays doable.
pub(super) fn warnings(yaml: &str, resolved: &[(String, ResolvedAgent)]) -> Vec<ProcessDiagnostic> {
    resolved
        .iter()
        .filter(|(_, agent)| agent.missing)
        .map(|(path, agent)| {
            bp::warning_at(
                yaml,
                path,
                "agent_unavailable",
                format!(
                    "Agent `{}` is unknown, disabled or not readable here.",
                    agent.reference
                ),
            )
        })
        .collect()
}

pub(super) struct PreparedAgent {
    key: String,
    instance: NewAgentInstance,
}

/// Unique within `taken`, ignoring case, with a numeric suffix if needed.
fn unique(base: &str, taken: &BTreeSet<String>, max: usize, separator: &str) -> String {
    let base = truncate(base, max);
    if !taken.contains(&base.to_lowercase()) {
        return base;
    }
    (2..)
        .map(|n| {
            let suffix = format!("{separator}{n}");
            format!(
                "{}{suffix}",
                truncate(&base, max.saturating_sub(suffix.chars().count()))
            )
        })
        .find(|candidate| !taken.contains(&candidate.to_lowercase()))
        .unwrap_or(base)
}

/// Requested keys must be specified by the process.
pub(super) fn requested<'d>(
    def: &'d ProcessDefinition,
    keys: &[String],
) -> AppResult<Vec<&'d AgentSpec>> {
    let mut specs = Vec::new();
    for key in keys.iter().collect::<BTreeSet<_>>() {
        let spec = def.agents.iter().find(|a| &a.key == key).ok_or_else(|| {
            AppError::Unprocessable(format!("`{key}` is not an agent of this process."))
        })?;
        specs.push(spec);
    }
    Ok(specs)
}

/// Template discovery and pod validation, outside any SQL transaction.
pub(super) async fn prepare(
    s: &AppState,
    user: &CurrentUser,
    project: &Space,
    authorization_header: Option<&axum::http::HeaderValue>,
    specs: &[&AgentSpec],
) -> AppResult<Vec<PreparedAgent>> {
    if specs.is_empty() {
        return Ok(Vec::new());
    }
    let (template_id, prompt_key) =
        crate::agents::process_agent_template(&s.pool, &s.agent_catalog, project).await?;
    let existing: Vec<(String, String)> = sqlx::query_as(
        "select lower(logical_name), lower(display_name) from agent_instance where space_id = $1",
    )
    .bind(project.id)
    .fetch_all(&s.pool)
    .await?;
    let mut logical: BTreeSet<String> = existing.iter().map(|(l, _)| l.clone()).collect();
    let mut display: BTreeSet<String> = existing.into_iter().map(|(_, d)| d).collect();
    let mut prepared = Vec::new();
    for spec in specs {
        let logical_name = unique(&spec.key, &logical, 64, "-");
        let display_name = unique(spec.name.trim(), &display, 255, " ");
        logical.insert(logical_name.to_lowercase());
        display.insert(display_name.to_lowercase());
        let instructions = spec
            .instructions
            .clone()
            .unwrap_or_else(|| spec.mission.clone());
        let mut body = CreateAgentInstanceRequest {
            powerpoint: None,
            word_template: None,
            template_id,
            display_name,
            logical_name: Some(logical_name),
            description: Some(truncate(&spec.mission, 500)),
            role: None,
            usage_statement: spec.mission.clone(),
            starter_prompts: None,
            starter_prompts_auto: Some(false),
            tuning_field_values: Some(BTreeMap::from([(
                prompt_key.clone(),
                TuningValue::Scalar(TuningScalar::String(instructions)),
            )])),
            capability_ids: None,
            capability_config_values: None,
            recommended_model: None,
            model_options: None,
        };
        let instance =
            agent_instances::prepare_create(s, user, project.id, authorization_header, &mut body)
                .await?;
        prepared.push(PreparedAgent {
            key: spec.key.clone(),
            instance,
        });
    }
    Ok(prepared)
}

/// Saves the prepared agents in the caller's transaction; returns key -> logical name.
pub(super) async fn save(
    tx: &mut Transaction<'static, Postgres>,
    user: &CurrentUser,
    project: &Space,
    prepared: &[PreparedAgent],
) -> AppResult<BTreeMap<String, String>> {
    let mut created = BTreeMap::new();
    for agent in prepared {
        let record =
            agent_instances::save_created(tx, user, project, &agent.instance, None, None).await?;
        created.insert(agent.key.clone(), record.logical_name);
    }
    Ok(created)
}

/// Rewrites `process/<key>` references once agents exist, dropping refused ones.
pub(super) fn rewrite(
    yaml: &str,
    def: &ProcessDefinition,
    created: &BTreeMap<String, String>,
) -> AppResult<String> {
    let dropped: BTreeSet<String> = def
        .agents
        .iter()
        .map(|a| a.key.clone())
        .filter(|k| !created.contains_key(k))
        .collect();
    if created.is_empty() && dropped.is_empty() {
        return Ok(yaml.to_owned());
    }
    bp::rewrite_agents(yaml, created, &dropped)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("process agent rewrite failed: {e}")))
}
