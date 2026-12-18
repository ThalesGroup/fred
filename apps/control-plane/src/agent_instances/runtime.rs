// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Canonical configuration and current rights for saved-instance admission.
//! Execution and credential renewal remain the caller runtime's responsibility.

use anyhow::Context;
use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agents::{self, enablement},
    api::AppState,
    auth::CurrentUser,
    authorization::{self, RuntimeCaller},
    domain::{Permission, SpaceKind},
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    model_catalog::instance::{self as models, RequestedReasoningEffort, RuntimeModels},
    onboarding,
};

/// Exact query parameters emitted by the Python OutboundCredentialProvider.
/// Unknown/duplicate parameters are rejected; no placement or configuration input.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeQuery {
    person: Option<String>,
    run: Option<String>,
    agent: Option<String>,
    conversation: Option<String>,
    model_source_id: Option<String>,
    model_upstream_id: Option<String>,
    #[serde(default)]
    reasoning: Option<bool>,
    reasoning_effort: Option<RequestedReasoningEffort>,
    #[serde(default)]
    resume: bool,
}

impl RuntimeQuery {
    fn validate_reasoning(&self) -> AppResult<()> {
        if self.reasoning.is_some() && self.reasoning_effort.is_some() {
            return Err(AppError::Unprocessable(
                "Reasoning and reasoning effort must not be supplied together.".into(),
            ));
        }
        Ok(())
    }

    fn subject<'a>(
        &'a self,
        state: &AppState,
        caller: &'a CurrentUser,
        instance_id: Uuid,
    ) -> AppResult<&'a str> {
        let assertion = authorization::Delegation {
            person: self.person.clone(),
            run: self.run.clone(),
            agent: self.agent.clone(),
        };
        assertion.subject(state, caller)?;
        if let Some(agent) = &self.agent
            && Uuid::parse_str(agent).ok() != Some(instance_id)
        {
            return Err(AppError::problem(
                StatusCode::FORBIDDEN,
                "delegation_target_mismatch",
                "The delegation does not name the requested instance.",
            ));
        }
        let subject = self.person.as_deref().unwrap_or(&caller.uid);
        Ok(subject)
    }
}

fn valid_grant_identifier(value: &str) -> bool {
    (1..=256).contains(&value.chars().count()) && !value.contains(['*', '#'])
}

fn invalid_grant() -> AppError {
    AppError::problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_fields",
        "Expected a complete person/run/agent assertion with plain identifiers.",
    )
}

#[derive(Serialize, ToSchema)]
pub struct RuntimeBinding {
    pub subject_id: String,
    #[schema(required = true)]
    pub run_id: Option<String>,
    #[schema(required = true)]
    pub conversation_id: Option<String>,
    /// Present only when the agent belongs to an ancestor of `space` (a project's
    /// team). The agent runs in `space`, which holds the conversation, its files and
    /// history and gives the context; the agent's own resources, such as its memory,
    /// and its own documents are reached through its space.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_space_id: Option<Uuid>,
    /// Where the agent runs: the conversation's space.
    pub space: RuntimeSpace,
    pub agent: RuntimeAgent,
    pub models: RuntimeModels,
    /// Organization common text fixed at admission. Null uses the runtime default.
    #[schema(required = true)]
    pub platform_prompt: Option<String>,
    /// Business contexts fixed at admission, organization first. Follows the
    /// conversation's space and names every level once one has a context.
    /// Omitted when no level has a context.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub space_contexts: Vec<crate::space_context::SpaceContextSection>,
    /// The acting person's own context, fixed at admission; absent when unset.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_context: Option<String>,
    pub mcp_bindings: Vec<crate::mcp_connections::McpBinding>,
    pub skills: Option<crate::skills::SkillCatalog>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_files: Option<std::collections::BTreeMap<String, String>>,
    /// Present only for trusted delegated or in-process admission.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inference: Option<fred_rust_sdk::inference::InferenceAdmission>,
    /// Single server-reserved cosmetic attempt, only on execution admission.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<TitleAdmission>,
    pub attachments: Vec<RuntimeAttachment>,
    /// The agent's corpus fixed at admission: `space`, plus `agent_space_id` when
    /// set, never a space in between or above. Document publication/lifecycle stays live.
    pub authorized_space_ids: Vec<Uuid>,
    /// Workspace draft contribution right fixed at turn admission.
    pub can_update_workspace: bool,
}

#[derive(Serialize, ToSchema)]
pub struct TitleAdmission {
    pub attempt_id: Uuid,
    pub inference: fred_rust_sdk::inference::InferenceAdmission,
}

#[derive(Serialize, sqlx::FromRow, ToSchema)]
pub struct RuntimeAttachment {
    pub document_id: Uuid,
    pub content_id: Uuid,
    pub name: String,
    pub mime: String,
}

#[derive(Serialize, ToSchema)]
pub struct RuntimeSpace {
    pub id: Uuid,
    pub kind: SpaceKind,
    /// Canonical organization attachment, not inherited document scope for personal spaces.
    #[schema(required = true)]
    pub organization_id: Option<Uuid>,
    #[schema(required = true)]
    pub team_id: Option<Uuid>,
    #[schema(required = true)]
    pub project_id: Option<Uuid>,
}

#[derive(Serialize, ToSchema)]
pub struct RuntimeAgent {
    pub instance_id: Uuid,
    /// Trusted instance display name captured with the admitted execution binding.
    pub display_name: String,
    pub runtime_id: String,
    /// Organization-qualified template identity, distinct from the registry key.
    pub template_id: Uuid,
    pub template_key: String,
    pub configuration_revision: i64,
    pub configuration_updated_at: chrono::DateTime<chrono::Utc>,
    /// Saved tuning with only selected capability envelopes, model offers and invocation options.
    /// No refresh from the catalog; inactive capability settings remain in storage.
    pub configuration: Value,
}

#[derive(utoipa::OpenApi)]
#[openapi(components(schemas(RequestedReasoningEffort)))]
struct RuntimeApi;

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::with_openapi(<RuntimeApi as utoipa::OpenApi>::openapi())
        .routes(utoipa_axum::routes!(resolve_runtime, admit_runtime))
        .routes(utoipa_axum::routes!(agent_profiles))
        .routes(utoipa_axum::routes!(list_callable_agents))
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AgentProfilesRequest {
    /// A configuration's callable agents (at most 20) and the calling agent itself;
    /// empty for every agent callable from the space.
    #[schema(max_items = 21)]
    pub agent_instance_ids: Vec<Uuid>,
}

const PROFILES_LIMIT: usize = 21;

#[derive(Serialize, ToSchema)]
pub struct AgentProfile {
    pub agent_instance_id: Uuid,
    pub display_name: String,
    #[schema(required = true)]
    pub description: Option<String>,
    /// What the agent does, set by its editor; the display name when unset.
    pub role: String,
    pub runtime_id: String,
    /// The agent's own space: the calling space or one of its ancestors.
    pub space_id: Uuid,
    pub space_name: String,
    pub space_kind: SpaceKind,
    /// Catalog names of the connectors the agent reaches: asking it gives indirect use of them.
    /// Always empty on the runtime profiles route, which only describes agents to a model.
    pub connector_names: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct AgentProfileRow {
    agent_instance_id: Uuid,
    display_name: String,
    description: Option<String>,
    role: String,
    runtime_id: String,
    space_id: Uuid,
    space_name: String,
    space_kind: SpaceKind,
    selected: Option<sqlx::types::Json<Vec<String>>>,
}

/// Bound of one callable listing; a space and its ancestors hold far fewer agents.
const CALLABLE_LIMIT: i64 = 200;

/// Enabled, ready agents an agent of `space` may call (#3799): those of its own
/// space and of the ancestor spaces the person reads, never of a child or sibling
/// space. The calling space comes first, then its ancestors from the nearest.
/// A project calls only the team agents it added.
/// Ancestors come from `Space.path`, so an organization level needs no change here.
/// `connectors` loads the organization's connector catalog to fill `connector_names`.
pub(crate) async fn callable_profiles(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    space: &crate::domain::Space,
    ids: Option<&[Uuid]>,
    connectors: bool,
) -> AppResult<Vec<AgentProfile>> {
    let readable = authorization::readable_path(&mut *conn, subject, &space.path, None).await?;
    let mut rows: Vec<AgentProfileRow> = sqlx::query_as(
        "select a.agent_instance_id, a.display_name, a.description,
            coalesce(a.tuning ->> 'role', a.display_name) as role,
            a.source_runtime_id as runtime_id, s.id as space_id, s.name as space_name,
            s.kind as space_kind, a.tuning -> 'selected_capability_ids' as selected
         from agent_instance a join space s on s.id = a.space_id
         join agent_template_policy policy
            on policy.template_id = a.template_id and policy.organization_id = $2
         where a.space_id = any($1) and s.deletion_id is null
            and ($3::uuid[] is null or a.agent_instance_id = any($3))
            and a.enabled and a.platform_role is null
            and (select preparation_state from agent_readiness(a.agent_instance_id, a.configuration_revision)) = 'ready'
            and (a.space_id = $5 or not $6 or exists(select 1 from project_team_agent l
                where l.project_space_id = $5 and l.agent_instance_id = a.agent_instance_id))
         order by array_position($1, s.id) desc, a.display_name, a.agent_instance_id
         limit $4",
    )
    .bind(&readable)
    .bind(space.organization)
    .bind(ids)
    .bind(CALLABLE_LIMIT)
    .bind(space.id)
    .bind(space.kind == SpaceKind::Project)
    .fetch_all(&mut *conn)
    .await?;
    let policy = enablement::Policy::load_for_space(&mut *conn, space).await?;
    let candidate_ids = rows
        .iter()
        .map(|row| row.agent_instance_id)
        .collect::<Vec<_>>();
    let readiness = crate::capability_preparation::effective_readiness(
        conn,
        &policy,
        Some(space),
        &candidate_ids,
    )
    .await?;
    rows.retain(|row| {
        readiness
            .get(&row.agent_instance_id)
            .is_none_or(|(state, _)| state == "ready")
    });
    let offers = if connectors {
        agents::catalog::capabilities(
            &mut *conn,
            crate::mcp_connections::SOURCE_ID,
            space.organization,
        )
        .await?
    } else {
        Vec::new()
    };
    Ok(rows
        .into_iter()
        .map(|row| {
            let selected = row.selected.map(|ids| ids.0).unwrap_or_default();
            AgentProfile {
                connector_names: offers
                    .iter()
                    .filter(|offer| selected.contains(&offer.capability_id))
                    .filter_map(|offer| offer.descriptor.get("name")?.as_str().map(str::to_owned))
                    .collect(),
                agent_instance_id: row.agent_instance_id,
                display_name: row.display_name,
                description: row.description,
                role: row.role,
                runtime_id: row.runtime_id,
                space_id: row.space_id,
                space_name: row.space_name,
                space_kind: row.space_kind,
            }
        })
        .collect())
}

/// Current names and descriptions of the requested agents callable from a space,
/// for a runtime acting for a person: only enabled, ready agents that person can use,
/// of this space or a readable ancestor. Agent delegation (#3799) describes its
/// callable agents with them at turn start.
#[utoipa::path(post, path = "/spaces/{space_id}/agent-instances/profiles",
    params(("space_id" = Uuid, Path), ("person" = String, Query), ("run" = String, Query),
        ("agent" = String, Query)),
    request_body = AgentProfilesRequest,
    responses((status = 200, body = [AgentProfile]),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody))) ]
async fn agent_profiles(
    State(state): State<AppState>,
    authorization::DecisionUser(subject): authorization::DecisionUser,
    ApiPath(space_id): ApiPath<Uuid>,
    crate::extract::ApiJson(body): crate::extract::ApiJson<AgentProfilesRequest>,
) -> AppResult<impl IntoResponse> {
    if body.agent_instance_ids.len() > PROFILES_LIMIT {
        return Err(AppError::Unprocessable(format!(
            "At most {PROFILES_LIMIT} agents can be described at once."
        )));
    }
    let space = authorization::authorize(&state.pool, &subject, space_id, Permission::Read).await?;
    super::require_instance_space(space.kind)?;
    let mut conn = state.pool.acquire().await?;
    // No ids: every agent callable from this space, as the delegation default.
    let ids = (!body.agent_instance_ids.is_empty()).then_some(body.agent_instance_ids.as_slice());
    let profiles = callable_profiles(&mut conn, &subject, &space, ids, false)
    .await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(profiles)))
}

/// The agents an agent of this space may be configured to call, and that a person
/// may mention in its conversations: this space's and its readable ancestors'
/// enabled, ready agents, this space first. At most 200.
#[utoipa::path(get, path = "/spaces/{space_id}/agent-instances/callable",
    params(("space_id" = Uuid, Path)),
    responses((status = 200, body = [AgentProfile]),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody))) ]
async fn list_callable_agents(
    State(state): State<AppState>,
    crate::onboarding::AdmittedUser(user): crate::onboarding::AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<impl IntoResponse> {
    let space =
        authorization::authorize(&state.pool, &user.uid, space_id, Permission::Read).await?;
    super::require_instance_space(space.kind)?;
    let mut conn = state.pool.acquire().await?;
    let profiles = callable_profiles(&mut conn, &user.uid, &space, None, true).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(profiles)))
}

#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/runtime",
    params(
        ("space_id" = Uuid, Path),
        ("agent_instance_id" = Uuid, Path),
        ("person" = Option<String>, Query, description = "Canonical person; only a trusted delegated call may supply this assertion."),
        ("run" = Option<String>, Query, description = "Run identifier; required together with person and agent."),
        ("agent" = Option<String>, Query, description = "Delegated agent instance UUID; must match agent_instance_id."),
        ("conversation" = Option<String>, Query, description = "Registered conversation; checked before loading history."),
        ("model_source_id" = Option<String>, Query, description = "Requested source; never authority."),
        ("model_upstream_id" = Option<String>, Query, description = "Requested model; supply with source."),
        ("reasoning" = Option<bool>, Query, description = "Requested reasoning subject to policy."),
        ("reasoning_effort" = Option<RequestedReasoningEffort>, Query, description = "Explicit effort supported by the admitted offer, or none to disable reasoning. Exclusive with reasoning; unsupported effort returns 409.")
    ),
    responses(
        (status = 200, body = RuntimeBinding),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn resolve_runtime(
    State(state): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, instance_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<RuntimeQuery>,
) -> AppResult<impl IntoResponse> {
    let private = query.person.is_some() && state.auth.accepts_runtime_delegation(&caller);
    let binding = resolve_runtime_binding(
        &state,
        &caller,
        space_id,
        instance_id,
        &query,
        private,
        None,
    )
    .await?;
    // Current configuration and rights only; this response is no authorization lease.
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(binding)))
}

use crate::prompts::usage::PromptUsesRequest;

/// A trusted runtime admits an actual execution; read-only resolution never claims a title.
#[utoipa::path(post, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/runtime",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path),
        ("person" = String, Query), ("run" = String, Query), ("agent" = String, Query),
        ("conversation" = Option<String>, Query), ("model_source_id" = Option<String>, Query),
        ("model_upstream_id" = Option<String>, Query), ("reasoning" = Option<bool>, Query),
        ("reasoning_effort" = Option<RequestedReasoningEffort>, Query, description = "Explicit effort supported by the admitted offer, or none to disable reasoning. Exclusive with reasoning; unsupported effort returns 409."),
        ("resume" = Option<bool>, Query)),
    request_body=Option<PromptUsesRequest>,
    responses((status = 200, body = RuntimeBinding),
        (status = 400, body = crate::error::ErrorBody), (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody), (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody), (status = 503, body = crate::error::ErrorBody))) ]
async fn admit_runtime(
    State(state): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath((space_id, instance_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<RuntimeQuery>,
    body: Option<ApiJson<Option<PromptUsesRequest>>>,
) -> AppResult<impl IntoResponse> {
    if query.person.is_none() || !state.auth.accepts_runtime_delegation(&caller) {
        return Err(AppError::Forbidden);
    }
    let uses = body
        .and_then(|ApiJson(body)| body)
        .unwrap_or_default()
        .prompt_uses;
    if query.resume && !uses.is_empty() {
        return Err(AppError::Unprocessable(
            "A resumed turn cannot consume prompt insertions.".into(),
        ));
    }
    let binding = resolve_runtime_binding(
        &state,
        &caller,
        space_id,
        instance_id,
        &query,
        true,
        Some(!query.resume),
    )
    .await?;
    if let Some(session) = query
        .conversation
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
    {
        crate::prompts::usage::record_admitted_insertions(
            &state.pool,
            &binding.subject_id,
            space_id,
            session,
            &uses,
        )
        .await;
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(binding)))
}

/// In-process admission for the authenticated person, without HTTP delegation.
pub(crate) async fn resolve_person_runtime_binding(
    state: &AppState,
    caller: &CurrentUser,
    space_id: Uuid,
    instance_id: Uuid,
    session_id: Option<Uuid>,
    choice: Option<&models::ModelOfferKey>,
    reasoning: bool,
) -> AppResult<RuntimeBinding> {
    let query = RuntimeQuery {
        person: None,
        run: None,
        agent: None,
        conversation: session_id.map(|id| id.to_string()),
        model_source_id: choice.map(|k| k.source_id.clone()),
        model_upstream_id: choice.map(|k| k.upstream_model_id.clone()),
        reasoning: Some(reasoning),
        reasoning_effort: None,
        resume: false,
    };
    resolve_runtime_binding(
        state,
        caller,
        space_id,
        instance_id,
        &query,
        true,
        Some(true),
    )
    .await
}

/// Same public resolution used by chat preparation, without exposing private grants.
pub(crate) async fn person_mcp_bindings(
    state: &AppState,
    caller: &CurrentUser,
    space: Uuid,
    agent: Uuid,
) -> AppResult<Vec<crate::mcp_connections::McpBinding>> {
    let query = RuntimeQuery {
        person: None,
        run: None,
        agent: None,
        conversation: None,
        model_source_id: None,
        model_upstream_id: None,
        reasoning: None,
        reasoning_effort: None,
        resume: false,
    };
    Ok(
        resolve_runtime_binding(state, caller, space, agent, &query, false, None)
            .await?
            .mcp_bindings,
    )
}

/// Resolve from an authenticated caller; query assertions still require validation.
#[tracing::instrument(target = "fred.telemetry", name = "control_plane.resolve_runtime", skip_all, fields(user_id = tracing::field::Empty))]
async fn resolve_runtime_binding(
    state: &AppState,
    caller: &CurrentUser,
    space_id: Uuid,
    instance_id: Uuid,
    query: &RuntimeQuery,
    private: bool,
    title_attempt: Option<bool>,
) -> AppResult<RuntimeBinding> {
    query.validate_reasoning()?;
    let subject = query.subject(state, caller, instance_id)?;
    if query
        .conversation
        .as_deref()
        .is_some_and(|id| !valid_grant_identifier(id))
    {
        return Err(invalid_grant());
    }
    tracing::Span::current().record("user_id", subject);
    onboarding::require_accepted(
        &state.pool,
        state.onboarding.gcu_version.as_deref(),
        subject,
    )
    .await?;
    // `space` is where the agent runs and the conversation lives; the agent belongs to
    // it or to a readable ancestor (a project's team), checked by `callable_instance`.
    let space = authorization::authorize(&state.pool, subject, space_id, Permission::Read).await?;
    super::require_instance_space(space.kind)?;
    let (_, initial) = {
        let mut conn = state.pool.acquire().await?;
        super::usable_instance(&mut conn, subject, &space, instance_id).await?
    };
    let template =
        if !crate::embedded_agent::serves(&initial.source_runtime_id, &initial.source_agent_id) {
            Some(
                agents::editable_template(
                    &state.pool,
                    &state.agent_catalog,
                    space.organization,
                    &initial.source_runtime_id,
                    &initial.source_agent_id,
                )
                .await?
                .ok_or_else(|| {
                    AppError::problem(
                        StatusCode::CONFLICT,
                        "agent_template_unavailable",
                        "The configured runtime no longer advertises this template.",
                    )
                })?,
            )
        } else {
            None
        };
    let mut tx = state.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, subject, space_id, Permission::Read).await?;
    let (agent_space, mut record) =
        super::usable_instance(&mut tx, subject, &space, instance_id).await?;
    // The organization's process assistant holds nothing in the organization: it
    // works in the conversation's space only, and only in its own conversations.
    let platform = crate::process::is_platform_agent(&record);
    if platform && query.conversation.is_none() {
        return Err(AppError::Forbidden);
    }
    // An agent reaches the space it runs in and its own space, nothing in between
    // or above: a team agent run in a project reads the project and its team, never
    // the organization; a project agent reads its project only. Ancestor first.
    let reached: &[Uuid] = if platform {
        &[space.id]
    } else {
        &[agent_space.id, space.id]
    };
    let authorized_space_ids =
        authorization::readable_path(&mut *tx, subject, reached, None).await?;
    let attachments = if let Some(conversation) = &query.conversation {
        crate::sessions::require_association(&mut tx, subject, conversation, space_id, &record)
            .await?;
        sqlx::query_as::<_, RuntimeAttachment>(
            "select d.id as document_id, d.current_content_id as content_id, d.name, d.mime from document_current d
             join generation g on g.id = d.published_generation
             where d.session_id = $1 and d.space_id = $2
             and d.deletion_id is null and d.retrievable and not d.retrievable_pending
             order by d.created_at, d.id",
        )
        .bind(Uuid::parse_str(conversation).map_err(|_| invalid_grant())?)
        .bind(space_id)
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };
    // The platform agent's instructions, capabilities and model are the
    // organization's settings of this turn; its capabilities are never offers.
    let platform_model = if platform {
        Some(
            crate::process::configure_turn(&mut tx, space.organization, &mut record.tuning.0)
                .await?,
        )
    } else {
        None
    };
    // Organization revocation is observed here, at the next turn, never during one.
    let mut policy = enablement::Policy::load_for_space(&mut *tx, &space).await?;
    if let Some(template) = &template {
        policy.observe_template(template);
    }
    let selected = if platform {
        super::tuning::saved_selection(&record.tuning.0)?
    } else {
        enablement::require_usable(
            &policy,
            &space,
            &record.source_runtime_id,
            &super::tuning::saved_selection(&record.tuning.0)?,
        )?;
        let selected = policy.effective_selection(
            &space,
            &record.source_runtime_id,
            &record.source_agent_id,
            &super::tuning::saved_selection(&record.tuning.0)?,
        );
        if let Some(template) = &template {
            super::tuning::require_inventory(template, &selected)?;
        }
        selected
    };
    let mut readiness = crate::capability_preparation::effective_readiness(
        &mut tx,
        &policy,
        Some(&space),
        &[record.agent_instance_id],
    )
    .await?;
    (record.preparation_state, record.preparation_error) = readiness
        .remove(&record.agent_instance_id)
        .unwrap_or_else(|| ("ready".into(), None));
    require_executable(state, &space, &record)?;
    record.tuning.0["selected_capability_ids"] = serde_json::json!(selected);
    // Readers can use the capability; only admitted editors can contribute drafts.
    // Retain this right for the turn, without tool-time membership refreshes.
    let can_update_workspace = if private && selected.iter().any(|id| id == "business_process") {
        // The native catalogue reads published Wiki procedures. Selecting its
        // capability cannot bypass the existing Wiki enablement policy.
        if !policy.any_usable(&space, "team_wiki") {
            return Err(enablement::not_enabled("team_wiki"));
        }
        let facts = authorization::load_facts(&mut *tx, subject, space_id).await?;
        authorization::decide(&facts, crate::roles::SpacePermission::Write).is_ok()
    } else {
        false
    };
    if selected.iter().any(|id| {
        id.starts_with("managed-mcp:") || id == crate::mcp_connections::TABULAR_CAPABILITY_ID
    }) {
        template
            .as_ref()
            .filter(|t| t.supports_managed_mcp)
            .ok_or_else(|| enablement::not_enabled("managed_mcp"))?;
    }
    let mcp_bindings = crate::mcp_connections::bindings(
        &mut tx,
        space.organization,
        &state.agent_catalog.mcp_credentials,
        &selected,
        state.agent_catalog.knowledge_flow_url.as_deref(),
        private.then_some(subject),
    )
    .await?;
    let (skills, skill_files) =
        if !platform && template.as_ref().is_some_and(super::supports_skills) {
            let snapshot = crate::skills::resolve(&mut tx, subject, &space, private).await?;
            (Some(snapshot.catalog), private.then_some(snapshot.files))
        } else {
            (None, None)
        };
    record
        .tuning
        .0
        .as_object()
        .context("invalid saved agent tuning")?;
    // Dormant settings belong to editing, never to the admitted runtime context.
    if let Some(config) = record
        .tuning
        .0
        .get_mut("capability_config")
        .and_then(Value::as_object_mut)
    {
        config.retain(|id, _| selected.contains(id));
    }
    if let Some(template) = &template {
        let config = record
            .tuning
            .0
            .as_object_mut()
            .context("invalid saved agent tuning")?
            .entry("capability_config")
            .or_insert_with(|| serde_json::json!({}))
            .as_object_mut()
            .context("invalid saved capability configuration")?;
        for entry in &template.available_capabilities {
            if let Some(id) = entry.get("id").and_then(Value::as_str)
                && selected.iter().any(|selected| selected == id)
                && !config.contains_key(id)
                && entry
                    .get("supports_default_activation")
                    .and_then(Value::as_bool)
                    == Some(true)
            {
                let version = entry
                    .get("version")
                    .and_then(Value::as_str)
                    .context("required capability has no owner schema version")?;
                config.insert(
                    id.to_owned(),
                    serde_json::json!({"schema_version":version,"config":{}}),
                );
            }
        }
    }
    crate::capability_preparation::bind_result(&mut tx, &mut record, space.organization).await?;
    let models = models::resolve_for_space(&mut tx, &space, &record.tuning.0).await?;
    let platform_prompt = crate::organization_prompt_settings::read(&mut *tx, space.organization)
        .await?
        .common_text;
    // The business context is the running space's: a team agent run in a project gets
    // the organization, team and project contexts.
    let space_contexts = crate::space_context::read_chain(&mut *tx, &space).await?;
    let user_context = crate::user_context::read(&mut *tx, subject).await?;
    let choice = match (&query.model_source_id, &query.model_upstream_id) {
        (None, None) => None,
        (Some(source_id), Some(upstream_model_id)) => Some(models::ModelOfferKey {
            source_id: source_id.clone(),
            upstream_model_id: upstream_model_id.clone(),
        }),
        _ => {
            return Err(AppError::Unprocessable(
                "Model source and upstream identifiers must be supplied together.".into(),
            ));
        }
    };
    let inference = if private {
        let selection = match &platform_model {
            Some((model, reasoning)) => models::decide(
                &models,
                model.as_ref().or(models.policy.creation_assistant.as_ref()),
                *reasoning,
                None,
            )?,
            None => models::decide(
                &models,
                choice.as_ref(),
                query.reasoning,
                query.reasoning_effort,
            )?,
        };
        Some(models::admit(&mut tx, space.organization, selection).await?)
    } else {
        None
    };
    let title_inference = if title_attempt == Some(true) {
        if let Some(selection) = inference
            .as_ref()
            .and_then(|main| models::decide_title(&models, &main.selection))
        {
            match models::admit(&mut tx, space.organization, selection).await {
                Ok(admission) => Some(admission),
                Err(_) => {
                    tracing::warn!(
                        event = "session_title",
                        outcome = "skipped",
                        reason = "admission_unavailable"
                    );
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    tx.commit().await?;
    // Recheck authority after reading; the response still grants no continuing lease.
    onboarding::require_accepted(
        &state.pool,
        state.onboarding.gcu_version.as_deref(),
        subject,
    )
    .await?;
    let execution_permission = if can_update_workspace {
        Permission::Write
    } else {
        Permission::Read
    };
    let space =
        authorization::authorize(&state.pool, subject, space_id, execution_permission).await?;
    let policy_space = if platform {
        &space
    } else {
        authorization::authorize(&state.pool, subject, agent_space.id, Permission::Read).await?;
        &agent_space
    };
    if !authorization::can_use_agent(&state.pool, record.template_id, policy_space).await? {
        return Err(AppError::NotFound);
    }
    let title = if title_attempt.is_some() {
        if let Some(session) = query
            .conversation
            .as_deref()
            .and_then(|id| Uuid::parse_str(id).ok())
        {
            match crate::sessions::title::claim(
                &state.pool,
                subject,
                space.id,
                session,
                instance_id,
                title_inference.is_some(),
            )
            .await
            {
                Ok(attempt) => {
                    attempt
                        .zip(title_inference)
                        .map(|(attempt_id, inference)| TitleAdmission {
                            attempt_id,
                            inference,
                        })
                }
                Err(_) => {
                    tracing::warn!(
                        event = "session_title",
                        outcome = "skipped",
                        reason = "claim_failed"
                    );
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    Ok(RuntimeBinding {
        platform_prompt,
        space_contexts,
        user_context,
        mcp_bindings,
        skills,
        skill_files,
        title,
        models,
        inference,
        attachments,
        authorized_space_ids,
        can_update_workspace,
        subject_id: subject.to_owned(),
        run_id: query.run.clone(),
        conversation_id: query.conversation.clone(),
        agent_space_id: (agent_space.id != space.id).then_some(agent_space.id),
        space: RuntimeSpace {
            id: space.id,
            kind: space.kind,
            organization_id: Some(space.organization),
            team_id: match space.kind {
                SpaceKind::Team => Some(space.id),
                SpaceKind::Project => space.parent_id,
                _ => None,
            },
            project_id: (space.kind == SpaceKind::Project).then_some(space.id),
        },
        agent: RuntimeAgent {
            instance_id: record.agent_instance_id,
            display_name: record.display_name,
            runtime_id: record.source_runtime_id,
            template_id: record.template_id,
            template_key: record.source_agent_id,
            configuration_revision: record.configuration_revision,
            configuration_updated_at: record.updated_at,
            configuration: record.tuning.0,
        },
    })
}

/// Shared saved-instance admission facts; no network calls or alternate policy.
pub(crate) fn require_executable(
    state: &AppState,
    space: &crate::domain::Space,
    record: &super::AgentInstance,
) -> AppResult<()> {
    if record.template_id
        != agents::template_id(
            space.organization,
            &record.source_runtime_id,
            &record.source_agent_id,
        )
    {
        return Err(anyhow::anyhow!("inconsistent saved agent template provenance").into());
    }

    if record.source_runtime_id != fred_rust_agent::DEFINITION.provider
        && !state
            .agent_catalog
            .runtime_catalog_sources
            .iter()
            .any(|source| source.runtime_id == record.source_runtime_id && source.enabled)
    {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "agent_runtime_unavailable",
            "The configured agent runtime is unavailable.",
        ));
    }

    if !record.enabled {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "agent_instance_disabled",
            "The agent instance is disabled.",
        ));
    }
    if record.preparation_state != "ready" {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            if record.preparation_state == "failed" {
                "agent_capability_failed"
            } else {
                "agent_capability_pending"
            },
            record
                .preparation_error
                .clone()
                .unwrap_or_else(|| "PowerPoint template preparation is in progress".into()),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, routing::get};
    use tower::ServiceExt;

    #[test]
    fn explicit_effort_schema_is_resolvable_on_both_runtime_routes() {
        let spec = serde_json::to_value(routes().into_openapi()).unwrap();
        assert_eq!(
            spec["components"]["schemas"]["RequestedReasoningEffort"]["enum"],
            serde_json::json!(["none", "low", "medium", "high"])
        );
        for method in ["get", "post"] {
            let parameters =
                spec["paths"]["/spaces/{space_id}/agent-instances/{agent_instance_id}/runtime"]
                    [method]["parameters"]
                    .as_array()
                    .unwrap();
            let effort = parameters
                .iter()
                .find(|p| p["name"] == "reasoning_effort")
                .unwrap();
            assert!(
                effort["schema"]
                    .to_string()
                    .contains("#/components/schemas/RequestedReasoningEffort")
            );
        }
    }

    #[tokio::test]
    async fn runtime_query_rejects_conflicting_and_invalid_efforts() {
        async fn validate(ApiQuery(query): ApiQuery<RuntimeQuery>) -> AppResult<()> {
            query.validate_reasoning()
        }
        let app = Router::new().route("/runtime", get(validate).post(validate));
        for method in ["GET", "POST"] {
            for (query, status) in [
                (
                    "reasoning=true&reasoning_effort=medium",
                    StatusCode::UNPROCESSABLE_ENTITY,
                ),
                (
                    "reasoning=false&reasoning_effort=none",
                    StatusCode::UNPROCESSABLE_ENTITY,
                ),
                ("reasoning_effort=none", StatusCode::OK),
                ("reasoning_effort=low", StatusCode::OK),
                ("reasoning_effort=medium", StatusCode::OK),
                ("reasoning_effort=high", StatusCode::OK),
                ("reasoning=true", StatusCode::OK),
            ] {
                let response = app
                    .clone()
                    .oneshot(
                        axum::http::Request::builder()
                            .method(method)
                            .uri(format!("/runtime?{query}"))
                            .body(axum::body::Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), status, "{method} {query}");
            }
        }
        assert!(
            serde_json::from_value::<RuntimeQuery>(
                serde_json::json!({"reasoning_effort": "minimal"})
            )
            .is_err()
        );
    }
}
