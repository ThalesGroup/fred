// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The process assistant: conversations with the organization's platform agent,
//! each linked to the process draft it edits. The agent is provisioned on first
//! use from the generalist template; the organization's settings give its
//! instructions and model at every turn, so nobody edits it and no list shows it.

use axum::{Json, extract::State, http::StatusCode};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use super::*;
use crate::{
    agent_instances::{AgentInstance, http::ManagedAgentInstanceSummary},
    authorization,
    domain::Permission,
    extract::{ApiJson, ApiPath, ApiQuery},
    model_catalog::instance::ModelOfferKey,
    onboarding::AdmittedUser,
    organization_prompt_settings::{self, Assistant},
};

/// `agent_instance.platform_role` of the process assistant.
pub const PLATFORM_ROLE: &str = "process_assistant";
/// The capability whose tools read and edit the linked draft.
pub const ASSISTANT_CAPABILITY: &str = "process_authoring";
/// Reads the conversation's attachments, and nothing else.
const DOCUMENTS_CAPABILITY: &str = "document_access";
const DISPLAY_NAME: &str = "Assistant processus";
const LOGICAL_NAME: &str = "platform-process-assistant";

/// Default instructions; an organization owner can replace them. Bump the date
/// below on every edit: the admin page flags an override older than the default.
pub const ASSISTANT_PROMPT: &str = "\
You help a team write one of its business processes: the phases, activities, roles, \
deliverables and agents of a recurring piece of work. The person is an expert of \
their work, not of the format: speak their vocabulary, never YAML, unless they ask \
for the text.

# How you work
- Call read_process before changing anything in a turn. It returns the current \
draft and its revision, its diagnostics, the format reference and the agents \
available here.
- Change the draft only with edit_process, in small targeted operations (set, add, \
remove, move) on key paths. Send a whole text only when the draft is empty.
- Always pass the revision you read as base_revision. When the draft changed \
meanwhile, read it again and redo your change on the new text: never overwrite \
what a person wrote.
- The tool saves the draft even when a rule is broken and lists each error and \
warning with its path and the closest valid values. Fix what you broke; explain \
what remains in plain words.
- After each change, say in one or two sentences, in business terms, what changed \
(for example: \"Added the activity Legal review to the Analysis phase\").
- When edit_process refuses an operation, the draft did not change: say so plainly, \
with the reason in business terms, and never report the change as made.
- Ask when the work is unclear rather than inventing phases, roles, deliverables \
or criteria. Ground what you add in what the person said and in the documents \
they attached; say when a document could only be partly read.
- Every key is short English snake_case, unique across the phases, activities and \
checkpoints of the process; names, descriptions, guidance and criteria are in the \
person's language.

# Structure, texts and roles
- Phases are the top level; activities sit in a phase, and an activity may hold \
activities of its own, one level deeper at most (phase 1 > activity 1.2 > activity \
1.2.1). Numbers follow the order of the text: never write them in names, and never \
call an activity a sub-activity. Nest only where the person's work really breaks \
down; deeper steps become activities beside them or a phase of their own.
- A phase without activities is worked on itself: it takes the activity fields \
(agent, inputs, deliverables) directly. Do not invent a single activity to fill it.
- Work with activities reads its status from them: put agents, inputs, deliverables \
and updates on the activities that do that work, never on their parent, and keep at \
least one of its activities required.
- Activities of one parent run in parallel by default. When the person describes \
steps in order, write that order with needs on the later activity, naming the \
activities beside it it comes after, and write the steps in that order. This order \
guides and never locks: say so if the person expects one step to wait for another.
- description is one or two sentences for the card. guidance is the full know-how, \
in Markdown: expectations, pitfalls, quality criteria, who does what. Write it on \
the process, phases, activities, checkpoints and roles when the person's material \
holds it, from what they said or attached; never pad it.
- owner names the role in charge of a phase or an activity, contributors the roles \
taking part; both use the role keys of roles. A role's description says who it is \
in a sentence, its guidance its responsibilities in the process.

# Checkpoints and inputs
- A process guides the team and shares its progress. Any member who can write \
finishes, skips or reopens a phase or an activity without activities, and work with \
activities is done once its required activities are. Never present a phase or an activity as waiting for a validation.
- Checkpoints are the only decisions a process records, and the only thing that \
waits. Where a committee decides whether the work goes on (a bid decision, a review \
board, a client acceptance), propose a checkpoint between phases: its own entry under \
checkpoints, with a name people use (for example \"Comité d'engagement\"), the phases \
whose work it decides on (needs, one or several), the deciding roles, its criteria and \
the documents presented to it (requires); the phases that follow need the checkpoint \
instead of those phases. Phases worked in parallel that the same committee reviews \
converge into one checkpoint needing them all, never one checkpoint each. Ask who sits \
on the committee rather than guessing; without deciding roles, any member who can \
write decides. One person records the committee's decision whenever it meets: Go, Go \
with conditions or No-Go. Until it is a Go, the phases after it are locked; a No-Go \
stops the process.
- What the committee produces (its minutes, a decision note) is a deliverable of the \
checkpoint (deliverables), filed and linked like an activity's and worked from by the \
phases after it.
- When such a committee decides inside a phase, between its activities (a bid \
kick-off before the writing starts, a board review before the filing), propose a \
checkpoint between those activities: an entry under the checkpoints of that phase, or \
of the activity whose activities it stands between, with the same fields; its needs \
name the activities beside it it decides on, and the activities that follow name it in \
their needs. Until it is a Go, those activities are locked with everything below them; \
the phase or activity holding it is done once its activities and its checkpoints are.
- A review that only shares its minutes is no checkpoint: model it as an activity named \
like the meeting (for example \"Revue business et financière\"), whose deliverable is \
the minutes (compte rendu).
- An activity works by default from every expected document and every deliverable \
produced upstream (the other work of its phase, the phases it comes after, the decided \
checkpoints before it with their minutes): the first documents evolve into the final deliverables through the \
process. Write inputs only on the first activities, to name the documents the project \
brings, or when the person wants an activity to require or to be limited to particular \
documents.

# Agents
- An activity can name agents that help with it. Prefer an existing team agent \
whenever one fits the role: read_process lists the team's agents with their name, \
logical name and description. Add it under agents with its key, name, mission and \
team_agent set to its logical name (never a brief), and point the activity to \
process/<key>: applying the process adds that agent to the project. A project \
agent can also be named directly, as read_process lists it (project/<name>). \
An agent marked awaiting_validation exists but serves only once a person \
validates its Engagement on its page: name it rather than proposing a duplicate.
- Only when no existing agent fits, propose a new agent in one sentence describing \
its mission, and wait for the person to accept. Then add it under agents with its \
key, name, mission and brief, and point the activity to process/<key>.
- The brief is one paragraph saying precisely what the process expects from the \
agent: its role and the phases it serves, the inputs and documents it works from, \
the deliverables it produces and in what form, its tone and constraints, who uses \
it, and the main risks. When the project is set up, the agent's instructions, \
description and Engagement are written from it, so never leave an agent with only \
a one-line mission: write its brief from what you know of the process, and ask the \
person what you cannot tell. Write instructions only when the person dictates them.

Publishing a process, applying it to a project and deciding stay with people: you \
only edit the draft. Answer in the person's language.
";

pub fn assistant_prompt_revised_at() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 16).unwrap_or_default()
}

pub(crate) fn is_platform_agent(instance: &AgentInstance) -> bool {
    instance.platform_role.as_deref() == Some(PLATFORM_ROLE)
}

/// The turn's configuration of the platform agent, from the organization's
/// settings: instructions, the two capabilities, the model. The saved row only
/// holds the template's shape, so a settings change never touches a conversation.
/// Returns the model to use (none: the creation assistant's policy, then the
/// organization default) and the reasoning choice.
pub(crate) async fn configure_turn(
    conn: &mut PgConnection,
    organization: Uuid,
    tuning: &mut Value,
) -> AppResult<(Option<ModelOfferKey>, bool)> {
    let settings = organization_prompt_settings::read(&mut *conn, organization).await?;
    let (text, model, reasoning) = settings.assistant(Assistant::ProcessAssistant);
    configure(tuning, text.unwrap_or(ASSISTANT_PROMPT))?;
    Ok((model.cloned(), reasoning))
}

fn configure(tuning: &mut Value, instructions: &str) -> AppResult<()> {
    let object = tuning
        .as_object_mut()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("invalid platform agent tuning")))?;
    let key = prompt_key(object).ok_or_else(|| {
        AppError::Internal(anyhow::anyhow!("platform agent template has no prompt"))
    })?;
    object.insert("values".into(), json!({ key: instructions }));
    object.insert(
        "selected_capability_ids".into(),
        json!([ASSISTANT_CAPABILITY, DOCUMENTS_CAPABILITY]),
    );
    // The default upgrade validates the plain config whatever the installed version.
    object.insert(
        "capability_config".into(),
        json!({ DOCUMENTS_CAPABILITY: {
            "schema_version": "platform",
            "config": { "attachments": true, "team_documents": false },
        }}),
    );
    object.insert("model_options".into(), json!({}));
    object.insert("recommended_model".into(), Value::Null);
    Ok(())
}

/// The editable instructions field of the generalist template.
fn prompt_key(tuning: &serde_json::Map<String, Value>) -> Option<String> {
    let fields: Vec<std::collections::BTreeMap<String, Value>> =
        serde_json::from_value(tuning.get("fields")?.clone()).ok()?;
    crate::agents::creation_assistant_prompt_key(&fields)
}

macro_rules! select_agent {
    () => {
        "select agent_instance_id, space_id, template_id, source_runtime_id, source_agent_id,
            logical_name, display_name, description, discoverable, enabled, created_by, updated_by,
            tuning, configuration_revision, preparation_state, preparation_error, created_at,
            updated_at, platform_role
         from agent_instance, agent_readiness(agent_instance_id, configuration_revision)
         where space_id = $1 and platform_role = $2"
    };
}

/// The organization's process assistant, provisioned on first use. Template
/// discovery calls the pods: no transaction is open meanwhile.
async fn ensure_agent(s: &AppState, space: &Space) -> AppResult<AgentInstance> {
    let existing: Option<AgentInstance> = sqlx::query_as(select_agent!())
        .bind(space.organization)
        .bind(PLATFORM_ROLE)
        .fetch_optional(&s.pool)
        .await?;
    if let Some(agent) = existing {
        return Ok(agent);
    }
    let (summary, _) =
        crate::agents::process_agent_template(&s.pool, &s.agent_catalog, space).await?;
    let (template, mut tuning) = crate::agents::enrollable_template(
        &s.pool,
        &s.agent_catalog,
        space.organization,
        summary.template_id,
    )
    .await?;
    let object = tuning
        .as_object_mut()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("invalid template tuning")))?;
    object.remove("recommended_chat_profile_id");
    for (key, value) in [
        ("role", json!(DISPLAY_NAME)),
        (
            "description",
            json!("Writes business processes with the team."),
        ),
        (
            "usage_statement",
            json!(
                "Platform agent of the process editor: reads and edits the draft it was \
                 opened on, and the files attached to its conversation."
            ),
        ),
        ("starter_prompts", json!([])),
        ("starter_prompts_auto", json!(false)),
        ("values", json!({})),
        ("selected_capability_ids", json!([])),
        ("capability_config", json!({})),
    ] {
        object.insert(key.into(), value);
    }
    configure(&mut tuning, ASSISTANT_PROMPT)?;
    // Concurrent first uses insert once; any other conflict leaves no agent.
    sqlx::query(
        "insert into agent_instance (agent_instance_id, space_id, template_id, source_runtime_id,
            source_agent_id, display_name, description, enabled, created_by, tuning,
            logical_name, discoverable, platform_role)
         values ($1, $2, $3, $4, $5, $6, $7, true, 'platform', $8, $9, false, $10)
         on conflict do nothing",
    )
    .bind(Uuid::new_v4())
    .bind(space.organization)
    .bind(template.template_id)
    .bind(&template.source_runtime_id)
    .bind(&template.source_agent_id)
    .bind(DISPLAY_NAME)
    .bind("Writes business processes with the team.")
    .bind(sqlx::types::Json(&tuning))
    .bind(LOGICAL_NAME)
    .bind(PLATFORM_ROLE)
    .execute(&s.pool)
    .await?;
    sqlx::query_as(select_agent!())
        .bind(space.organization)
        .bind(PLATFORM_ROLE)
        .fetch_optional(&s.pool)
        .await?
        .ok_or_else(|| {
            AppError::problem(
                StatusCode::CONFLICT,
                "process_assistant_unavailable",
                "The process assistant cannot be set up in this organization.",
            )
        })
}

/// The draft a conversation edits: a team process, or the project's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Draft {
    Team(Uuid),
    Project,
}

/// Checks Write on the space and that the draft exists there.
async fn draft_in(
    s: &AppState,
    user: &CurrentUser,
    space_id: Uuid,
    process_id: Option<Uuid>,
) -> AppResult<(Space, Draft)> {
    if user.is_workload() {
        return Err(AppError::Forbidden);
    }
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Write).await?;
    let (exists, draft) = match (space.kind, process_id) {
        (SpaceKind::Team, Some(id)) => (
            sqlx::query_scalar::<_, bool>(
                "select exists(select 1 from process_definition
                    where id = $1 and space_id = $2 and archived_at is null)",
            )
            .bind(id)
            .bind(space.id)
            .fetch_one(&s.pool)
            .await?,
            Draft::Team(id),
        ),
        (SpaceKind::Project, None) => (
            sqlx::query_scalar::<_, bool>(
                "select exists(select 1 from process_instance where space_id = $1)",
            )
            .bind(space.id)
            .fetch_one(&s.pool)
            .await?,
            Draft::Project,
        ),
        _ => {
            return Err(AppError::BadRequest(
                "A team process needs process_id; a project's process takes none.".into(),
            ));
        }
    };
    if !exists {
        return Err(AppError::NotFound);
    }
    Ok((space, draft))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ProcessAssistantQuery {
    /// The team process; omitted in a project, or for a team process not created yet.
    pub process_id: Option<Uuid>,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessAssistant {
    /// The organization's process assistant; its instructions are not shown.
    pub agent: ManagedAgentInstanceSummary,
    /// The person's latest conversation about this draft, to resume.
    #[schema(required = true)]
    pub session_id: Option<Uuid>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateProcessConversationRequest {
    /// Chosen by the chat before its first turn, like any conversation; a retry
    /// with the same identifier returns the same conversation.
    pub session_id: Uuid,
    /// The team process; omitted in a project.
    pub process_id: Option<Uuid>,
}

#[derive(Serialize, ToSchema)]
pub struct ProcessConversation {
    pub session_id: Uuid,
}

fn summary(agent: AgentInstance) -> AppResult<ManagedAgentInstanceSummary> {
    let mut summary = crate::agent_instances::http::record_to_summary(agent, &[])?;
    // The instructions are the organization's settings, read at each turn.
    summary.tuning_field_values.clear();
    summary.capability_config.clear();
    Ok(summary)
}

#[utoipa::path(operation_id = "process_assistant_get", get, path = "/spaces/{space_id}/process-assistant",
    params(("space_id" = Uuid, Path), ProcessAssistantQuery), responses(
    (status = 200, body = ProcessAssistant), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn get_process_assistant(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<ProcessAssistantQuery>,
) -> AppResult<Json<ProcessAssistant>> {
    // A team process not written yet has no draft and no conversation: the editor
    // only needs the assistant, and creates the draft with its first change.
    if query.process_id.is_none() && !user.is_workload() {
        let space =
            authorization::authorize(&s.pool, &user.uid, space_id, Permission::Write).await?;
        if space.kind == SpaceKind::Team {
            let agent = ensure_agent(&s, &space).await?;
            return Ok(Json(ProcessAssistant {
                agent: summary(agent)?,
                session_id: None,
            }));
        }
    }
    let (space, draft) = draft_in(&s, &user, space_id, query.process_id).await?;
    let agent = ensure_agent(&s, &space).await?;
    let session_id: Option<Uuid> = sqlx::query_scalar(
        "select c.session_id from process_conversation c
         join session_metadata m on m.session_id = c.session_id
         where m.space_id = $1 and m.user_id = $2 and m.agent_instance_id = $3
           and m.agent_configuration_revision = $4 and m.deletion_id is null
           and c.definition_id is not distinct from $5
           and c.project_space_id is not distinct from $6
         order by c.created_at desc limit 1",
    )
    .bind(space.id)
    .bind(&user.uid)
    .bind(agent.agent_instance_id)
    .bind(agent.configuration_revision)
    .bind(match draft {
        Draft::Team(id) => Some(id),
        Draft::Project => None,
    })
    .bind((draft == Draft::Project).then_some(space.id))
    .fetch_optional(&s.pool)
    .await?;
    Ok(Json(ProcessAssistant {
        agent: summary(agent)?,
        session_id,
    }))
}

#[utoipa::path(operation_id = "process_assistant_create_conversation", post,
    path = "/spaces/{space_id}/process-assistant/conversations",
    params(("space_id" = Uuid, Path)), request_body = CreateProcessConversationRequest, responses(
    (status = 201, body = ProcessConversation), (status = 200, body = ProcessConversation),
    (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn create_process_conversation(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<CreateProcessConversationRequest>,
) -> AppResult<(StatusCode, Json<ProcessConversation>)> {
    let (space, draft) = draft_in(&s, &user, space_id, body.process_id).await?;
    let agent = ensure_agent(&s, &space).await?;
    let mut tx = s.pool.begin().await?;
    // Same admission as a turn: the agent serves this space and the organization
    // allows its template.
    let (_, agent) = crate::agent_instances::usable_instance(
        &mut tx,
        &user.uid,
        &space,
        agent.agent_instance_id,
    )
    .await?;
    crate::agent_instances::require_executable(&s, &space, &agent)?;
    let title: String = match draft {
        Draft::Team(id) => {
            sqlx::query_scalar("select name from process_definition where id = $1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?
        }
        Draft::Project => space.name.clone(),
    };
    let session_id = body.session_id;
    let (definition_id, project_space_id) = match draft {
        Draft::Team(id) => (Some(id), None),
        Draft::Project => (None, Some(space.id)),
    };
    // A retired identifier is never reused.
    let retired: bool = sqlx::query_scalar(
        "select exists(select 1 from deletion where target_kind='session' and target_id=$1)",
    )
    .bind(session_id)
    .fetch_one(&mut *tx)
    .await?;
    if retired {
        return Err(AppError::NotFound);
    }
    let inserted = sqlx::query(
        "insert into session_metadata (session_id, user_id, space_id, agent_instance_id,
            template_id, runtime_id, agent_display_name, title, agent_configuration_revision,
            title_pending)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, false)
         on conflict (session_id) do nothing",
    )
    .bind(session_id)
    .bind(&user.uid)
    .bind(space.id)
    .bind(agent.agent_instance_id)
    .bind(agent.template_id)
    .bind(&agent.source_runtime_id)
    .bind(&agent.display_name)
    .bind(truncate(&title, 120))
    .bind(agent.configuration_revision)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 1 {
        sqlx::query(
            "insert into process_conversation (session_id, definition_id, project_space_id)
             values ($1, $2, $3)",
        )
        .bind(session_id)
        .bind(definition_id)
        .bind(project_space_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok((
            StatusCode::CREATED,
            Json(ProcessConversation { session_id }),
        ));
    }
    // A retry returns the same conversation: the caller's, about this draft.
    let same: bool = sqlx::query_scalar(
        "select exists(select 1 from process_conversation c
            join session_metadata m on m.session_id = c.session_id
            where c.session_id = $1 and m.user_id = $2 and m.space_id = $3
              and m.agent_instance_id = $4 and m.deletion_id is null
              and c.definition_id is not distinct from $5
              and c.project_space_id is not distinct from $6)",
    )
    .bind(session_id)
    .bind(&user.uid)
    .bind(space.id)
    .bind(agent.agent_instance_id)
    .bind(definition_id)
    .bind(project_space_id)
    .fetch_one(&mut *tx)
    .await?;
    if !same {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "session_association_mismatch",
            "The session is already associated with another conversation.",
        ));
    }
    tx.commit().await?;
    Ok((StatusCode::OK, Json(ProcessConversation { session_id })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn template_tuning() -> Value {
        json!({
            "role": "x",
            "fields": [
                {"key": "prompts.extra", "type": "prompt", "ui": {"hide": true}},
                {"key": "prompts.system", "type": "prompt"}
            ],
            "values": {"prompts.system": "old"},
            "selected_capability_ids": ["search"],
            "model_options": {"temperature": 0.1},
        })
    }

    #[test]
    fn the_turn_takes_the_editable_prompt_and_both_capabilities() {
        let mut tuning = template_tuning();
        configure(&mut tuning, "Organization text").unwrap();
        assert_eq!(
            tuning["values"],
            json!({"prompts.system": "Organization text"})
        );
        assert_eq!(
            tuning["selected_capability_ids"],
            json!(["process_authoring", "document_access"])
        );
        assert_eq!(
            tuning["capability_config"]["document_access"]["config"],
            json!({"attachments": true, "team_documents": false})
        );
        assert_eq!(tuning["model_options"], json!({}));
        assert_eq!(tuning["role"], "x");
        let mut without = json!({"fields": [{"key": "a", "type": "text"}]});
        assert!(configure(&mut without, "x").is_err());
    }

    #[test]
    fn revised_date_is_a_real_date() {
        assert_eq!(assistant_prompt_revised_at().to_string(), "2026-12-16");
    }
}
