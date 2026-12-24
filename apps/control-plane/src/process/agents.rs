// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Agents of a process: references resolved against the readable spaces, and
//! the project agents created from the process's specifications at association
//! or application, after a person confirmed them.

use std::collections::{BTreeMap, BTreeSet};

use fred_business_process::process::{self as bp, AgentSpec, ProcessDefinition, ProcessDiagnostic};
use futures::StreamExt;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{AgentOrigin, ResolvedAgent, truncate};
use crate::{
    agent_instances::{
        self, CreateAgentInstanceRequest, NewAgentInstance, TuningScalar, TuningValue,
    },
    agents::{AgentDraftRequest, AgentDraftResult},
    api::AppState,
    auth::CurrentUser,
    authorization,
    domain::{Space, SpaceKind},
    error::{AppError, AppResult},
    user_preferences::Language,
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
    /// Created disabled (by a process) and never validated: its Engagement
    /// review is still due.
    awaiting_validation: bool,
    linked: bool,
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
        .chain(def.agents.iter().filter_map(|a| a.team_agent.as_deref()))
        .collect();
    // Filter activation and its audience before resolving agent references.
    let rows: Vec<AgentRow> = sqlx::query_as(
        concat!("select a.agent_instance_id, a.space_id, a.logical_name, a.display_name, a.description,
                a.tuning->>'role' as role, a.enabled,
                (not a.enabled and a.usage_validated_at is null) as awaiting_validation,
                ($4::uuid is null or a.space_id = $4 or a.space_id = $3 or exists(
                    select 1 from project_team_agent l
                    where l.project_space_id = $4 and l.agent_instance_id = a.agent_instance_id)) as linked
         from agent_instance a join organization_resource_activation policy
             on policy.template_runtime_id = a.source_runtime_id and policy.template_source_agent_id = a.source_agent_id and policy.organization_id = $3 and ", crate::activation_audience_sql!("$5"), "
         where a.space_id = any($1) and a.logical_name = any($2) and a.platform_role is null"),
    )
    .bind(&readable)
    .bind(&names)
    .bind(space.organization)
    .bind(project)
    .bind(space.id)
    .fetch_all(pool)
    .await?;
    let mut seen = BTreeSet::new();
    let mut resolved = Vec::new();
    for (path, reference) in refs {
        if !seen.insert(reference.to_owned()) {
            continue;
        }
        let (mut scope, mut name) = reference.split_once('/').unwrap_or(("", reference));
        // An entry naming an existing team agent resolves as that agent.
        if let Some(team_agent) = (scope == "process")
            .then(|| def.agents.iter().find(|a| a.key == name))
            .flatten()
            .and_then(|a| a.team_agent.as_deref())
        {
            (scope, name) = ("team", team_agent);
        }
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
                    space_id: None,
                    display_name: spec.map(|s| s.name.clone()),
                    description: spec.map(|s| s.mission.clone()),
                    role: None,
                    origin,
                    missing: spec.is_none(),
                    awaiting_validation: false,
                },
            ));
            continue;
        }
        // Parent-team agents require selection; organization agents are inherited.
        // Keep the Engagement review visible even before that link exists.
        let row = owner.and_then(|owner| {
            rows.iter().find(|r| {
                r.space_id == owner
                    && r.logical_name == name
                    && (r.enabled || r.awaiting_validation)
            })
        });
        let awaiting_validation = row.is_some_and(|r| !r.enabled);
        resolved.push((
            path,
            ResolvedAgent {
                reference: reference.to_owned(),
                agent_instance_id: row.map(|r| r.agent_instance_id),
                space_id: row.map(|r| r.space_id),
                display_name: row.map(|r| r.display_name.clone()),
                description: row.and_then(|r| r.description.clone()),
                role: row
                    .and_then(|r| r.role.clone())
                    .filter(|role| !role.trim().is_empty()),
                origin,
                missing: row.is_none_or(|r| !r.enabled || !r.linked),
                awaiting_validation,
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
                if agent.awaiting_validation {
                    format!(
                        "Agent `{}` exists but its Engagement must be validated on its page before it can serve.",
                        agent.reference
                    )
                } else if agent.agent_instance_id.is_some() {
                    format!(
                        "Agent `{}` is not added to this project. Add it from the project Agents page.",
                        agent.reference
                    )
                } else {
                    format!(
                        "Agent `{}` is unknown, disabled or not readable here.",
                        agent.reference
                    )
                },
            )
        })
        .collect()
}

pub(super) struct PreparedAgent {
    key: String,
    instance: NewAgentInstance,
    template: crate::agents::AgentTemplateSummary,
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

/// Requested keys must be specified by the process; team agent entries are skipped.
pub(super) fn requested<'d>(
    def: &'d ProcessDefinition,
    keys: &[String],
) -> AppResult<Vec<&'d AgentSpec>> {
    let mut specs = Vec::new();
    for key in keys.iter().collect::<BTreeSet<_>>() {
        let spec = def.agents.iter().find(|a| &a.key == key).ok_or_else(|| {
            AppError::Unprocessable(format!("`{key}` is not an agent of this process."))
        })?;
        // An existing team agent is added to the project, never created.
        if spec.team_agent.is_none() {
            specs.push(spec);
        }
    }
    Ok(specs)
}

/// The created agent's Engagement text (`usage_statement`). It is what the
/// organization's information security team reads to assess the agent: its
/// uses, typical users, data and risks. Only facts the process gives are stated;
/// what it cannot tell (data sensitivity, recipients, impact) is left for the
/// creator to confirm, never guessed or understated. In the process's language.
fn usage_statement(spec: &AgentSpec, process: &str, project: &str, language: Language) -> String {
    let mission = spec.mission.trim();
    let purpose = if mission.is_empty() {
        spec.name.trim()
    } else {
        mission
    };
    let lines = if language == Language::Fr {
        [
            format!("Finalité : {purpose}"),
            format!(
                "Contexte : agent créé par le processus « {process} » dans le projet « {project} »."
            ),
            "Utilisateurs : les membres du projet, dans le cadre de ce processus.".into(),
            "Données exploitées : ce que les membres du projet lui transmettent dans ses \
             conversations (messages, fichiers joints) et les sources activées pour lui dans \
             le projet."
                .into(),
            "Productions : des réponses dans ses conversations, destinées aux membres du projet."
                .into(),
            "Risques et impact : une production erronée ou incomplète peut fausser le travail \
             et les décisions du processus ; des données du projet peuvent apparaître dans ses \
             réponses ; les membres peuvent s'y fier sans vérifier."
                .into(),
            "Garde-fous : une personne du projet vérifie les productions avant de les utiliser \
             ou de les transmettre."
                .into(),
            "À confirmer par le créateur : la sensibilité des données, les destinataires des \
             productions hors du projet et l'impact d'une erreur pour l'organisation."
                .into(),
        ]
    } else {
        [
            format!("Purpose: {purpose}"),
            format!(
                "Context: agent created by the process \"{process}\" in the project \"{project}\"."
            ),
            "Users: the project's members, as part of this process.".into(),
            "Data used: what the project's members send in its conversations (messages, \
             attached files) and the sources enabled for it in the project."
                .into(),
            "Outputs: answers in its conversations, for the project's members.".into(),
            "Risks and impact: a wrong or incomplete output can distort the process's work and \
             decisions; project data can appear in its answers; members can rely on it \
             without checking."
                .into(),
            "Safeguards: a person in the project checks the outputs before using or sending \
             them."
                .into(),
            "To be confirmed by the creator: the data's sensitivity, who receives the outputs \
             outside the project, and the impact of an error for the organization."
                .into(),
        ]
    };
    lines.join("\n")
}

/// The capabilities a process agent works with when the organization offers them here:
/// its project's process, and the document folders it files deliverables in, by
/// saving a copy into the activity's deliverables folder (arc42 §3.7).
const PROCESS_TOOLS: [&str; 2] = ["project_process", "document_organization"];

/// At most this many agents are drafted at once: each draft is one model call.
const CONCURRENT_DRAFTS: usize = 3;

/// What the creation assistant reads to write one agent: the spec's brief (or its
/// mission) and the process context. Bounded by the assistant's 4000 characters.
fn draft_input(spec: &AgentSpec, def: &ProcessDefinition, project: &str) -> String {
    let reference = format!("process/{}", spec.key);
    let mut work = Vec::new();
    let tree = def.tree();
    for item in tree.leaves() {
        let serves = match &item.work.agent {
            Some(bp::AgentRefs::One(one)) => one == &reference,
            Some(bp::AgentRefs::Many(many)) => many.iter().any(|r| r == &reference),
            None => false,
        };
        if !serves {
            continue;
        }
        // Its place: the phase, the activities above it, then its own number and name.
        let place: Vec<&str> = item
            .ancestors
            .iter()
            .map(|w| w.name.trim())
            .chain([item.work.name.trim()])
            .collect();
        let deliverables: Vec<&str> = item
            .work
            .deliverables
            .iter()
            .map(|d| d.name.trim())
            .collect();
        let line = format!("- {} {}", item.number(), place.join(" / "));
        work.push(if deliverables.is_empty() {
            line
        } else {
            format!("{line} (deliverables: {})", deliverables.join(", "))
        });
    }
    let brief = spec
        .brief
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .unwrap_or(spec.mission.trim());
    let mut lines = vec![
        brief.to_owned(),
        String::new(),
        format!(
            "Context: the agent \"{}\" ({}) is created by the business process \"{}\" in \
             the project \"{project}\", a project space where the project's members use it.",
            spec.name.trim(),
            spec.mission.trim(),
            def.name.trim(),
        ),
    ];
    if let Some(description) = def.description.as_deref().map(str::trim) {
        lines.push(format!("Process: {description}"));
    }
    if !work.is_empty() {
        lines.push("It works in these activities:".into());
        lines.extend(work);
    }
    if !def.expected.is_empty() {
        let documents: Vec<&str> = def.expected.iter().map(|d| d.name.trim()).collect();
        lines.push(format!(
            "Documents the project brings: {}.",
            documents.join(", ")
        ));
    }
    if let Some(knowledge) = spec.knowledge.as_deref().map(str::trim) {
        lines.push(format!("Knowledge it relies on: {knowledge}"));
    }
    if !spec.skills.is_empty() {
        lines.push(format!(
            "Skills the process asks for: {}.",
            spec.skills.join(", ")
        ));
    }
    truncate(&lines.join("\n"), 4000)
}

/// The creation request for one spec. An explicit `instructions` wins over the
/// drafted ones; without a draft, the mission is the prompt and the Engagement is
/// the generated text. The agent waits disabled: nobody reviewed its Engagement.
fn creation_request(
    spec: &AgentSpec,
    draft: Option<&AgentDraftResult>,
    generated_usage: String,
    template_id: Uuid,
    prompt_key: &str,
    display_name: String,
    logical_name: String,
) -> CreateAgentInstanceRequest {
    let drafted =
        |text: Option<&String>| text.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    let instructions = spec
        .instructions
        .clone()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| draft.and_then(|d| drafted(Some(&d.system_prompt))))
        .unwrap_or_else(|| spec.mission.clone());
    let description = draft
        .and_then(|d| drafted(d.description.as_ref()))
        .unwrap_or_else(|| spec.mission.clone());
    CreateAgentInstanceRequest {
        powerpoint: None,
        word_template: None,
        template_id,
        display_name,
        logical_name: Some(logical_name),
        description: Some(truncate(&description, 500)),
        role: draft.and_then(|d| drafted(d.role.as_ref())),
        usage_statement: draft
            .and_then(|d| drafted(d.usage_statement.as_ref()))
            .unwrap_or(generated_usage),
        // Nobody has reviewed the Engagement yet: the agent waits disabled.
        usage_validated: None,
        starter_prompts: None,
        starter_prompts_auto: Some(false),
        tuning_field_values: Some(BTreeMap::from([(
            prompt_key.to_owned(),
            TuningValue::Scalar(TuningScalar::String(instructions)),
        )])),
        capability_ids: draft
            .map(|d| d.capability_ids.clone())
            .filter(|ids| !ids.is_empty()),
        capability_config_values: None,
        recommended_model: None,
        model_options: None,
    }
}

/// The drafted selection, else the template's defaults, plus the process tools usable
/// here; none when the project process itself is not usable.
fn with_process_tools(
    drafted: Option<Vec<String>>,
    defaults: &[String],
    usable: &BTreeSet<String>,
) -> Option<Vec<String>> {
    if !usable.contains(PROCESS_TOOLS[0]) {
        return drafted;
    }
    let mut ids = drafted.unwrap_or_else(|| defaults.to_vec());
    for tool in PROCESS_TOOLS {
        if usable.contains(tool) && !ids.iter().any(|id| id == tool) {
            ids.push(tool.into());
        }
    }
    Some(ids)
}

/// One agent drafted by the creation assistant; None when it fails or is not set up.
async fn draft(
    s: &AppState,
    subject: &str,
    project: Uuid,
    template_id: Uuid,
    headers: &axum::http::HeaderMap,
    key: String,
    input: AgentDraftRequest,
) -> Option<AgentDraftResult> {
    crate::agents::draft_agent(s, subject, project, template_id, headers, input)
        .await
        .inspect_err(|error| {
            tracing::warn!(agent = %key, %error, "process agent created without the creation assistant");
        })
        .ok()
}

/// Drafting, template discovery and pod validation, outside any SQL transaction.
/// Each agent is written by the organization's creation assistant from its brief;
/// a failed or unavailable assistant never blocks the creation: the agent then gets
/// its mission as instructions and the generated Engagement text. Agents are
/// written in the process's `language`, like its folders and Wiki follow-up.
pub(super) async fn prepare(
    s: &AppState,
    user: &CurrentUser,
    project: &Space,
    headers: &axum::http::HeaderMap,
    language: Language,
    def: &ProcessDefinition,
    specs: &[&AgentSpec],
) -> AppResult<Vec<PreparedAgent>> {
    let authorization_header = headers.get(axum::http::header::AUTHORIZATION);
    if specs.is_empty() {
        return Ok(Vec::new());
    }
    let (template, prompt_key) =
        crate::agents::process_agent_template(&s.pool, &s.agent_catalog, project).await?;
    let template_id = template.template_id;
    // Every agent the process creates works on it, with what the organization offers here.
    let usable = if template.supports_capabilities {
        crate::agents::enablement::usable_capability_ids(
            &s.pool,
            project,
            &template.source_runtime_id,
        )
        .await?
    } else {
        BTreeSet::new()
    };
    let inputs: Vec<(String, AgentDraftRequest)> = specs
        .iter()
        .map(|spec| {
            (
                spec.key.clone(),
                AgentDraftRequest::from_description(
                    draft_input(spec, def, project.name.trim()),
                    language.code(),
                    Some(truncate(spec.name.trim(), 200)),
                ),
            )
        })
        .collect();
    let subject = user.uid.as_str();
    let drafts: Vec<Option<AgentDraftResult>> = futures::stream::iter(inputs)
        .map(|(key, input)| draft(s, subject, project.id, template_id, headers, key, input))
        .buffered(CONCURRENT_DRAFTS)
        .collect()
        .await;
    let existing: Vec<(String, String)> = sqlx::query_as(
        "select lower(logical_name), lower(display_name) from agent_instance where space_id = $1",
    )
    .bind(project.id)
    .fetch_all(&s.pool)
    .await?;
    let mut logical: BTreeSet<String> = existing.iter().map(|(l, _)| l.clone()).collect();
    let mut display: BTreeSet<String> = existing.into_iter().map(|(_, d)| d).collect();
    let mut prepared = Vec::new();
    for (spec, draft) in specs.iter().zip(&drafts) {
        let logical_name = unique(&spec.key, &logical, 64, "-");
        let display_name = unique(spec.name.trim(), &display, 255, " ");
        logical.insert(logical_name.to_lowercase());
        display.insert(display_name.to_lowercase());
        let generated = usage_statement(spec, def.name.trim(), project.name.trim(), language);
        let request = |draft| {
            let mut body = creation_request(
                spec,
                draft,
                generated.clone(),
                template_id,
                &prompt_key,
                display_name.clone(),
                logical_name.clone(),
            );
            body.capability_ids = with_process_tools(
                body.capability_ids.take(),
                &template.default_capability_ids,
                &usable,
            );
            body
        };
        let mut body = request(draft.as_ref());
        let (instance, template) = match agent_instances::prepare_create(
            s,
            user,
            project.id,
            authorization_header,
            &mut body,
        )
        .await
        {
            Ok(prepared) => prepared,
            // The drafted skills or role may not fit this space: the deterministic
            // agent is created instead.
            Err(error) if draft.is_some() => {
                tracing::warn!(agent = %spec.key, %error, "drafted process agent refused; created without the draft");
                let mut body = request(None);
                agent_instances::prepare_create(
                    s,
                    user,
                    project.id,
                    authorization_header,
                    &mut body,
                )
                .await?
            }
            Err(error) => return Err(error),
        };
        prepared.push(PreparedAgent {
            key: spec.key.clone(),
            instance,
            template,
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
        let record = agent_instances::save_created(
            tx,
            user,
            project,
            &agent.instance,
            &agent.template,
            None,
            None,
        )
        .await?;
        created.insert(agent.key.clone(), record.logical_name);
    }
    Ok(created)
}

/// Adds to the project the team agents `def` names, as `team_agent` entries or
/// `team/` references, in the caller's transaction (idempotent). Applying the
/// process already requires the right to add them. Returns key -> team logical
/// name for the entries whose agent exists in the project's team; the others
/// are dropped by `rewrite`, as the preview warned.
pub(super) async fn link_team_agents(
    tx: &mut Transaction<'static, Postgres>,
    subject: &str,
    project: &Space,
    def: &ProcessDefinition,
) -> AppResult<BTreeMap<String, String>> {
    let mut names: BTreeSet<&str> = def
        .agents
        .iter()
        .filter_map(|a| a.team_agent.as_deref())
        .collect();
    names.extend(
        def.agent_refs()
            .into_iter()
            .filter_map(|(_, r)| r.strip_prefix("team/")),
    );
    let names: Vec<&str> = names.into_iter().collect();
    let linked = agent_instances::link_named_to_project(tx, subject, project, &names).await?;
    Ok(def
        .agents
        .iter()
        .filter_map(|a| {
            let name = a.team_agent.as_ref()?;
            linked.contains(name).then(|| (a.key.clone(), name.clone()))
        })
        .collect())
}

/// Team agents named by `team_agent` entries that the project's team lacks, or
/// that `subject` cannot add: the application drops them.
pub(super) async fn missing_team_agents<'d>(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    project: &Space,
    def: &'d ProcessDefinition,
) -> AppResult<Vec<&'d AgentSpec>> {
    let names: Vec<&str> = def
        .agents
        .iter()
        .filter_map(|a| a.team_agent.as_deref())
        .collect();
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let found = agent_instances::team_agent_names(conn, subject, project, &names).await?;
    Ok(def
        .agents
        .iter()
        .filter(|a| a.team_agent.as_ref().is_some_and(|n| !found.contains(n)))
        .collect())
}

/// Rewrites `process/<key>` references once agents exist (`created` project agents,
/// `team` added team agents, both key -> logical name), dropping the others.
pub(super) fn rewrite(
    yaml: &str,
    def: &ProcessDefinition,
    created: &BTreeMap<String, String>,
    team: &BTreeMap<String, String>,
) -> AppResult<String> {
    let references: BTreeMap<String, String> = created
        .iter()
        .map(|(key, name)| (key.clone(), format!("project/{name}")))
        .chain(
            team.iter()
                .map(|(key, name)| (key.clone(), format!("team/{name}"))),
        )
        .collect();
    let dropped: BTreeSet<String> = def
        .agents
        .iter()
        .map(|a| a.key.clone())
        .filter(|k| !references.contains_key(k))
        .collect();
    if references.is_empty() && dropped.is_empty() {
        return Ok(yaml.to_owned());
    }
    bp::rewrite_agents(yaml, &references, &dropped)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("process agent rewrite failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(mission: &str) -> AgentSpec {
        AgentSpec {
            key: "analyst".into(),
            name: "Analyste".into(),
            mission: mission.into(),
            brief: None,
            team_agent: None,
            instructions: None,
            skills: Vec::new(),
            knowledge: None,
        }
    }

    #[test]
    fn usage_statement_states_facts_and_leaves_the_rest_to_confirm() {
        let text = usage_statement(
            &spec(" Vérifier le CCAP. "),
            "Offre",
            "Projet A",
            Language::Fr,
        );
        assert!(text.starts_with("Finalité : Vérifier le CCAP.\n"));
        assert!(text.contains("« Offre » dans le projet « Projet A »"));
        assert!(text.contains("Utilisateurs : les membres du projet"));
        assert!(text.contains("Risques et impact :"));
        assert!(text.contains("À confirmer par le créateur :"));
        let english = usage_statement(&spec("  "), "Bid", "Project A", Language::En);
        // A blank mission still yields a valid, non-empty purpose.
        assert!(english.starts_with("Purpose: Analyste\n"));
        assert!(english.contains("To be confirmed by the creator:"));
    }

    fn drafted() -> AgentDraftResult {
        AgentDraftResult {
            name: Some("Analyste".into()),
            role: Some("Analyste des risques".into()),
            description: Some("Relit le CCAP et signale les risques.".into()),
            usage_statement: Some("Finalité : relire le CCAP.".into()),
            system_prompt: "Tu relis le CCAP point par point.".into(),
            capability_ids: vec!["team_wiki".into()],
        }
    }

    fn instructions(body: &CreateAgentInstanceRequest) -> &str {
        match body
            .tuning_field_values
            .as_ref()
            .unwrap()
            .get("prompts.system")
        {
            Some(TuningValue::Scalar(TuningScalar::String(text))) => text,
            _ => panic!("no instructions"),
        }
    }

    fn request(spec: &AgentSpec, draft: Option<&AgentDraftResult>) -> CreateAgentInstanceRequest {
        creation_request(
            spec,
            draft,
            "generated".into(),
            Uuid::nil(),
            "prompts.system",
            "Analyste".into(),
            "analyst".into(),
        )
    }

    #[test]
    fn a_draft_writes_the_agent_and_explicit_instructions_win() {
        let draft = drafted();
        let body = request(&spec("Vérifier le CCAP."), Some(&draft));
        assert_eq!(instructions(&body), "Tu relis le CCAP point par point.");
        assert_eq!(
            body.description.as_deref(),
            Some("Relit le CCAP et signale les risques.")
        );
        assert_eq!(body.usage_statement, "Finalité : relire le CCAP.");
        assert_eq!(body.role.as_deref(), Some("Analyste des risques"));
        assert_eq!(body.capability_ids, Some(vec!["team_wiki".to_owned()]));
        assert_eq!(body.usage_validated, None);

        let mut explicit = spec("Vérifier le CCAP.");
        explicit.instructions = Some("Consignes écrites par l'auteur.".into());
        let body = request(&explicit, Some(&draft));
        assert_eq!(instructions(&body), "Consignes écrites par l'auteur.");
        // The rest of the draft still applies.
        assert_eq!(body.usage_statement, "Finalité : relire le CCAP.");
    }

    #[test]
    fn without_a_draft_the_agent_is_the_deterministic_one() {
        let body = request(&spec("Vérifier le CCAP."), None);
        assert_eq!(instructions(&body), "Vérifier le CCAP.");
        assert_eq!(body.description.as_deref(), Some("Vérifier le CCAP."));
        assert_eq!(body.usage_statement, "generated");
        assert_eq!(body.role, None);
        assert_eq!(body.capability_ids, None);
        assert_eq!(body.usage_validated, None);

        // A draft with blank texts falls back field by field.
        let mut blank = drafted();
        blank.system_prompt = "  ".into();
        blank.usage_statement = Some(" ".into());
        blank.capability_ids.clear();
        let body = request(&spec("Vérifier le CCAP."), Some(&blank));
        assert_eq!(instructions(&body), "Vérifier le CCAP.");
        assert_eq!(body.usage_statement, "generated");
        assert_eq!(body.capability_ids, None);
    }

    #[test]
    fn process_agents_get_the_process_tools_offered_here() {
        let defaults = vec!["document_access".to_owned()];
        let usable = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect();
        let all = usable(&["project_process", "document_organization", "team_wiki"]);
        let ids = |list: &[&str]| Some(list.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>());
        assert_eq!(
            with_process_tools(ids(&["team_wiki"]), &defaults, &all),
            ids(&["team_wiki", "project_process", "document_organization"])
        );
        assert_eq!(
            with_process_tools(None, &defaults, &all),
            ids(&[
                "document_access",
                "project_process",
                "document_organization"
            ])
        );
        // Document folders disabled by the organization: the process tools only.
        assert_eq!(
            with_process_tools(None, &defaults, &usable(&["project_process"])),
            ids(&["document_access", "project_process"])
        );
        // The process not offered here: the selection is left as drafted.
        assert_eq!(
            with_process_tools(None, &defaults, &usable(&["document_organization"])),
            None
        );
    }

    #[test]
    fn the_draft_input_carries_the_brief_and_the_process_context() {
        let def = bp::parse_process(
            "schema: 2\nkey: bid\nname: Réponse à appel d'offres\nroles:\n  - { key: lead, name: Chef }\nexpected:\n  - { key: dce, name: DCE }\nagents:\n  - key: analyst\n    name: Analyste\n    mission: Vérifier le CCAP.\n    brief: Relit le CCAP en qualification et rend une note de risques.\nphases:\n  - key: qualification\n    name: Qualification\n    activities:\n      - key: read\n        name: Lire le CCAP\n        agent: process/analyst\n        deliverables: [{ key: note, name: Note de risques }]\n",
            bp::ProcessScope::Project,
        )
        .definition
        .unwrap();
        let input = draft_input(&def.agents[0], &def, "Projet A");
        assert!(input.starts_with("Relit le CCAP en qualification et rend une note de risques.\n"));
        assert!(input.contains("\"Réponse à appel d'offres\" in the project \"Projet A\""));
        assert!(
            input.contains("- 1.1 Qualification / Lire le CCAP (deliverables: Note de risques)")
        );
        assert!(input.contains("Documents the project brings: DCE."));
        // Without a brief, the mission is what the assistant reads.
        let mut plain = def.agents[0].clone();
        plain.brief = None;
        assert!(draft_input(&plain, &def, "Projet A").starts_with("Vérifier le CCAP.\n"));
    }
}
