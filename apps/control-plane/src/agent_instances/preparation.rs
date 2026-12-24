// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Browser routing and a public projection of the common inference decision.
//! Informative only: runtime admission observes a fresh snapshot.

use axum::{
    Json,
    extract::{NestedPath, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agents::{self, PlatformConfig, enablement},
    api::AppState,
    authorization,
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiPath, ApiQuery},
    model_catalog::{
        ModelMetadata,
        instance::{
            self as models, ModelDiagnostic, ModelOfferKey, ModelOptions, ModelPreparationError,
            RequestedReasoningEffort, RuntimeModels,
        },
    },
    onboarding::{self, AdmittedUser},
    sessions,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreparationQuery {
    session_id: Option<String>,
    model_source_id: Option<String>,
    model_upstream_id: Option<String>,
    #[serde(default)]
    reasoning: Option<bool>,
    reasoning_effort: Option<RequestedReasoningEffort>,
}

impl PreparationQuery {
    fn model_choice(&self) -> AppResult<Option<ModelOfferKey>> {
        match (&self.model_source_id, &self.model_upstream_id) {
            (None, None) => Ok(None),
            (Some(source_id), Some(upstream_model_id)) => Ok(Some(ModelOfferKey {
                source_id: source_id.clone(),
                upstream_model_id: upstream_model_id.clone(),
            })),
            _ => Err(AppError::Unprocessable(
                "Model source and upstream identifiers must be supplied together.".into(),
            )),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct PreparationModelOffer {
    pub key: ModelOfferKey,
    /// Display name of the catalogue supplying this model.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
    pub permitted: bool,
    pub candidate: bool,
    pub selectable: bool,
    /// The available offer supports the reasoning control.
    pub reasoning_enabled: bool,
    /// Effective explicit levels, weakest first; an empty list disables the control.
    pub reasoning_efforts: Vec<fred_rust_sdk::inference::ReasoningEffort>,
    pub reasoning_default_on: bool,
    /// This selectable offer has no reported usage. Choosing it attempts the requested use.
    #[schema(required = false)]
    pub unverified_usage: bool,
    pub diagnostics: Vec<ModelDiagnostic>,
    #[schema(required = true)]
    pub metadata: Option<ModelMetadata>,
}

#[derive(Serialize, ToSchema)]
pub struct PreparationModels {
    #[schema(required = true)]
    pub recommendation: Option<ModelOfferKey>,
    #[schema(required = true)]
    pub default: Option<ModelOfferKey>,
    #[schema(required = true)]
    pub fallback: Option<ModelOfferKey>,
    pub options: ModelOptions,
    pub offers: Vec<PreparationModelOffer>,
}

impl From<RuntimeModels> for PreparationModels {
    fn from(models: RuntimeModels) -> Self {
        Self {
            recommendation: models.recommendation,
            default: models.default,
            fallback: models.policy.fallback,
            options: models.options,
            offers: models
                .offers
                .into_iter()
                .map(|offer| {
                    let reasoning_efforts = offer.reasoning_efforts();
                    let reasoning_enabled = !reasoning_efforts.is_empty();
                    PreparationModelOffer {
                        reasoning_enabled,
                        reasoning_efforts,
                        reasoning_default_on: reasoning_enabled
                            && models.reasoning_default_on.contains(&offer.key),
                        key: offer.key,
                        source_name: offer.source_name,
                        permitted: offer.permitted,
                        candidate: offer.candidate,
                        selectable: offer.selectable,
                        unverified_usage: offer.uses.is_some_and(|uses| uses.unverified),
                        diagnostics: offer.diagnostics,
                        metadata: offer.metadata,
                    }
                })
                .collect(),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub struct ChatControlDescriptor {
    pub capability_id: String,
    pub widget: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<std::collections::BTreeMap<String, serde_json::Value>>,
}

#[derive(Serialize, ToSchema)]
pub struct ExecutionPreparation {
    pub agent_configuration_revision: i64,
    pub agent_instance_id: Uuid,
    pub space_id: Uuid,
    pub runtime_id: String,
    pub execution_transport: ExecutionTransport,
    #[schema(required = true)]
    pub execute_url: Option<String>,
    pub execute_stream_url: String,
    /// RFC 6570 Level 1 template; null when this runtime has no durable history.
    #[schema(required = true)]
    pub messages_url_template: Option<String>,
    pub supports_streaming: bool,
    /// Durable resume support advertised by the owning runtime; false when absent.
    pub supports_hitl: bool,
    pub supports_ui_parts: bool,
    /// Dictation routes to the organization's permitted transcription model for this space.
    pub dictation_available: bool,
    #[schema(required = true)]
    pub max_chat_input_chars: Option<u64>,
    pub chat_controls: Vec<ChatControlDescriptor>,
    pub models: PreparationModels,
    pub skills: Option<crate::skills::SkillCatalog>,
    pub skill_detail_url_template: Option<String>,
    /// Echo of the requested choice; binds this diagnostic to the current composer selection.
    #[schema(required = true)]
    pub model_choice: Option<ModelOfferKey>,
    /// A readable preparation may be blocked; callers must check before sending a turn.
    #[schema(required = true)]
    pub model_error: Option<ModelPreparationError>,
    #[schema(required = true)]
    pub inference: Option<fred_rust_sdk::inference::InferenceSelection>,
    /// Browser-reachable router of each selected capability that ships one.
    pub capability_base_urls: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionTransport {
    Sse,
}

pub(crate) fn public_base<'a>(config: &'a PlatformConfig, runtime_id: &str) -> Option<&'a str> {
    config
        .runtime_catalog_sources
        .iter()
        .find(|source| source.runtime_id == runtime_id && source.enabled)
        .and_then(|source| source.public_base_url.as_deref())
        .map(|base| base.trim_end_matches('/'))
}

// The pod validated the saved envelopes; only the current inventory is rechecked.
fn require_available_capabilities(
    tuning: &Value,
    template: &agents::AgentTemplateSummary,
) -> AppResult<Vec<String>> {
    let selected = super::tuning::saved_selection(tuning)?;
    super::tuning::require_inventory(template, &selected)?;
    Ok(selected)
}

fn capability_base_urls(
    template: &agents::AgentTemplateSummary,
    selected: &[String],
    base: &str,
) -> std::collections::BTreeMap<String, String> {
    template
        .available_capabilities
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?;
            entry.get("route_base_url")?;
            selected
                .iter()
                .any(|chosen| chosen == id)
                .then(|| (id.to_owned(), format!("{base}/capabilities/{id}")))
        })
        .collect()
}

pub(super) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new().routes(utoipa_axum::routes!(prepare_execution))
}

#[utoipa::path(post, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}/prepare-execution",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path),
        ("session_id" = Option<String>, Query, description = "Registered conversation to verify before routing."),
        ("model_source_id" = Option<String>, Query, description = "Requested model source; supply together with model_upstream_id."),
        ("model_upstream_id" = Option<String>, Query, description = "Requested upstream model; never an authorization."),
        ("reasoning" = Option<bool>, Query, description = "Requested reasoning, exclusive with reasoning_effort."),
        ("reasoning_effort" = Option<RequestedReasoningEffort>, Query, description = "Explicit effort for the selected offer, or none to disable reasoning. Exclusive with reasoning. An unsupported level is reported in model_error.")),
    responses((status = 200, body = ExecutionPreparation),
        (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
        (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody))) ]
async fn prepare_execution(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, instance_id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<PreparationQuery>,
    headers: HeaderMap,
    nesting: Result<NestedPath, axum::extract::rejection::NestedPathRejection>,
) -> AppResult<impl IntoResponse> {
    super::runtime::validate_reasoning(query.reasoning, query.reasoning_effort)?;
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    // An agent of this space or of a readable ancestor, run here (see `callable_instance`).
    let (_, initial) = {
        let mut conn = s.pool.acquire().await?;
        super::usable_instance(&mut conn, &user.uid, &space, instance_id).await?
    };
    let embedded =
        crate::embedded_agent::serves(&initial.source_runtime_id, &initial.source_agent_id);
    // The embedded executor uses this router's configured mount, never a browser
    // authority or a new catalog-source/deployment setting. Unnested tests use "".
    let base = if embedded {
        Some(nesting.as_ref().map_or("", |path| path.as_str()))
    } else {
        public_base(&s.agent_catalog, &initial.source_runtime_id)
    }
    .ok_or_else(|| {
        AppError::problem(
            StatusCode::CONFLICT,
            "agent_public_route_unavailable",
            "No approved public route is configured for this runtime.",
        )
    })?;
    // Discovery supplies current template support/input policy, never destinations.
    // It runs outside SQL and has the existing timeout and no-redirect policy.
    let template = agents::editable_template(
        &s.pool,
        &s.agent_catalog,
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
    })?;
    if !embedded && !matches!(template.category.as_str(), "react" | "deep" | "graph") {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "agent_execution_not_connected",
            "This execution family is not connected to managed Weaver chat.",
        ));
    }
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let (_, mut current) = super::usable_instance(&mut tx, &user.uid, &space, instance_id).await?;
    if let Some(session_id) = &query.session_id {
        sessions::require_association(&mut tx, &user.uid, session_id, space_id, &current).await?;
    }
    let mut policy = enablement::Policy::load_for_space(&mut *tx, &space).await?;
    policy.observe_template(&template);
    let platform = crate::process::is_platform_agent(&current);
    // The platform agent's instructions, capabilities and model are the
    // organization's settings of this turn; its capabilities are never offers.
    let (selected, platform_model) = if platform {
        let model =
            crate::process::configure_turn(&mut tx, space.organization, &mut current.tuning.0)
                .await?;
        (
            super::tuning::saved_selection(&current.tuning.0)?,
            Some(model),
        )
    } else {
        let selected = policy.effective_selection(
            &space,
            &current.source_runtime_id,
            &current.source_agent_id,
            &require_available_capabilities(&current.tuning.0, &template)?,
        );
        super::tuning::require_inventory(&template, &selected)?;
        (selected, None)
    };
    let mut readiness = crate::capability_preparation::effective_readiness(
        &mut tx,
        &policy,
        Some(&space),
        &[current.agent_instance_id],
    )
    .await?;
    (current.preparation_state, current.preparation_error) = readiness
        .remove(&current.agent_instance_id)
        .unwrap_or_else(|| ("ready".into(), None));
    super::require_executable(&s, &space, &current)?;
    if !platform {
        enablement::require_usable(&policy, &space, &current.source_runtime_id, &selected)?;
    }
    let supports_skills = !platform && super::supports_skills(&template);
    let skills = if supports_skills {
        Some(
            crate::skills::resolve(&mut tx, &user.uid, &space, false)
                .await?
                .catalog,
        )
    } else {
        None
    };
    let models = models::resolve_for_space(&mut tx, &space, &current.tuning.0).await?;
    // The organization chooses the process assistant's model, not the person.
    let (model_choice, reasoning, effort) = match platform_model {
        Some((model, reasoning)) => (
            model.or_else(|| models.policy.creation_assistant.clone()),
            Some(reasoning),
            None,
        ),
        None => (
            query.model_choice()?,
            query.reasoning,
            query.reasoning_effort,
        ),
    };
    let decision = models::decide(&models, model_choice.as_ref(), reasoning, effort);
    let (inference, model_error) = match decision {
        Ok(selection) => (Some(selection), None),
        Err(error) => (None, Some(error)),
    };
    let dictation_available = models::decide_transcription(&models).is_some();
    tx.commit().await?;
    onboarding::require_accepted(&s.pool, s.onboarding.gcu_version.as_deref(), &user.uid).await?;
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    if !authorization::can_use_agent(&s.pool, current.template_id, &space).await? {
        return Err(AppError::NotFound);
    }
    let models: PreparationModels = models.into();
    let mut chat_controls = super::chat_controls::resolve(
        &s.agent_catalog,
        &template,
        &current.tuning.0,
        &selected,
        headers.get(header::AUTHORIZATION),
    )
    .await;
    let platform_control = |widget: &str, default: bool| ChatControlDescriptor {
        capability_id: "platform".into(),
        widget: widget.into(),
        params: Some(std::collections::BTreeMap::from([(
            "default".into(),
            serde_json::json!(default),
        )])),
    };
    if models.offers.iter().any(|offer| offer.reasoning_enabled) {
        chat_controls.push(platform_control(
            "reasoning_toggle",
            models.offers.iter().any(|offer| {
                Some(&offer.key) == inference.as_ref().map(|selection| &selection.key)
                    && offer.reasoning_default_on
            }),
        ));
    }
    // A question needs the HITL resume path; without it no control is sent and
    // the runtime does not mount ask_user.
    let supports_hitl = !embedded && template.supports_hitl;
    if supports_hitl {
        chat_controls.push(platform_control("ask_user_toggle", true));
    }
    let result = ExecutionPreparation {
        agent_configuration_revision: current.configuration_revision,
        agent_instance_id: instance_id,
        space_id,
        runtime_id: current.source_runtime_id,
        execution_transport: ExecutionTransport::Sse,
        execute_url: (!embedded).then(|| format!("{base}/agents/execute")),
        execute_stream_url: format!("{base}/agents/execute/stream"),
        messages_url_template: Some(format!("{base}/agents/sessions/{{session_id}}/messages")),
        supports_streaming: true,
        supports_hitl,
        supports_ui_parts: !embedded,
        dictation_available,
        max_chat_input_chars: template.max_chat_input_chars,
        chat_controls,
        models,
        skills,
        skill_detail_url_template: supports_skills.then(|| {
            format!(
                "{}/spaces/{space_id}/skills/scope/{{skill_id}}",
                nesting.as_ref().map_or("", |p| p.as_str())
            )
        }),
        model_choice,
        model_error,
        inference,
        capability_base_urls: capability_base_urls(&template, &selected, base),
    };
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preparation_accepts_an_effort_or_a_boolean_and_preserves_absence() {
        let parse = |params: &str| {
            axum::extract::Query::<PreparationQuery>::try_from_uri(
                &format!("/prepare-execution?{params}").parse().unwrap(),
            )
        };
        for (params, reasoning, effort) in [
            ("", None, None),
            ("reasoning=true", Some(true), None),
            (
                "reasoning_effort=none",
                None,
                Some(RequestedReasoningEffort::None),
            ),
            (
                "reasoning_effort=medium",
                None,
                Some(RequestedReasoningEffort::Medium),
            ),
            (
                "reasoning_effort=max",
                None,
                Some(RequestedReasoningEffort::Max),
            ),
        ] {
            let query = parse(params).unwrap().0;
            assert_eq!(
                (query.reasoning, query.reasoning_effort),
                (reasoning, effort)
            );
        }
        let both = parse("reasoning=false&reasoning_effort=none").unwrap().0;
        assert!(
            super::super::runtime::validate_reasoning(both.reasoning, both.reasoning_effort)
                .is_err()
        );
        assert!(parse("reasoning_effort=provider-specific").is_err());
    }

    #[test]
    fn exposes_routes_of_selected_capabilities_only() {
        let entry = |id: &str, url: Option<&str>| {
            let mut entry = std::collections::BTreeMap::from([("id".to_owned(), json!(id))]);
            if let Some(url) = url {
                entry.insert("route_base_url".to_owned(), json!(url));
            }
            entry
        };
        let template = agents::AgentTemplateSummary {
            template_id: Uuid::nil(),
            source_runtime_id: "pod".into(),
            source_agent_id: "custom".into(),
            display_name: "Custom".into(),
            description: String::new(),
            description_by_lang: None,
            category: "react".into(),
            tags: vec![],
            capabilities: vec![],
            team_instantiable: true,
            status: agents::AgentTemplateStatus::Available,
            public_version: None,
            creation_assistant_prompt_key: None,
            default_tuning_fields: vec![],
            max_chat_input_chars: None,
            available_capabilities: vec![
                entry("viewer", Some("/pod/capabilities/viewer")),
                entry("other", Some("/pod/capabilities/other")),
                entry("search", None),
            ],
            supports_capabilities: true,
            required_capability_ids: Vec::new(),
            supports_managed_mcp: false,
            supports_hitl: false,
            supports_conversation_fork: false,
            default_capability_ids: vec![],
        };
        let urls =
            capability_base_urls(&template, &["viewer".into(), "search".into()], "/approved");
        assert_eq!(
            urls,
            std::collections::BTreeMap::from([(
                "viewer".to_owned(),
                "/approved/capabilities/viewer".to_owned()
            )])
        );
    }

    #[test]
    fn admits_only_selections_from_the_template_inventory() {
        let mut template = agents::AgentTemplateSummary {
            template_id: Uuid::nil(),
            source_runtime_id: "pod".into(),
            source_agent_id: "custom".into(),
            display_name: "Custom".into(),
            description: String::new(),
            description_by_lang: None,
            category: "react".into(),
            tags: vec![],
            capabilities: vec![],
            team_instantiable: true,
            status: agents::AgentTemplateStatus::Available,
            public_version: None,
            creation_assistant_prompt_key: None,
            default_tuning_fields: vec![],
            max_chat_input_chars: None,
            available_capabilities: vec![std::collections::BTreeMap::from([(
                "id".into(),
                json!("search"),
            )])],
            supports_capabilities: true,
            required_capability_ids: Vec::new(),
            supports_managed_mcp: false,
            supports_hitl: false,
            supports_conversation_fork: false,
            default_capability_ids: vec!["other".into()],
        };
        let saved = |ids: Value| json!({"selected_capability_ids": ids});
        assert!(require_available_capabilities(&saved(json!(["search"])), &template).is_ok());
        assert!(require_available_capabilities(&saved(json!([])), &template).is_ok());
        assert!(matches!(
            require_available_capabilities(&saved(json!(["other"])), &template),
            Err(AppError::Problem {
                code: "agent_capability_unavailable",
                ..
            })
        ));
        // The selection is always materialized; its absence is never the template default.
        assert!(require_available_capabilities(&saved(Value::Null), &template).is_err());
        template.available_capabilities.clear();
        assert!(require_available_capabilities(&saved(json!(["search"])), &template).is_err());
    }
}
