// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Swift enrollment and partial edits over the complete saved tuning snapshot.

use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
    time::Duration,
};

use anyhow::Context;
use axum::http::{HeaderValue, StatusCode, header};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    agents::{AgentTemplateSummary, PlatformConfig, enablement},
    error::{AppError, AppResult},
    field_values::FieldSpec,
};

use super::{
    AgentInstance, CreateAgentInstanceRequest, TuningValue,
    http::{AgentInstanceStatus, UpdateAgentInstanceRequest},
};

pub(super) fn validate_request(body: &mut CreateAgentInstanceRequest) -> AppResult<()> {
    if body
        .logical_name
        .as_deref()
        .is_some_and(|name| !crate::domain::valid_logical_name(name))
    {
        return Err(AppError::Unprocessable(
            "logical_name must contain 1..64 lowercase ASCII letters, digits, '_' or '-'".into(),
        ));
    }
    validate_metadata(
        Some(&mut body.display_name),
        body.description.as_deref(),
        body.role.as_deref(),
        Some(&body.usage_statement),
    )?;
    if let Some(prompts) = body.starter_prompts.as_mut() {
        normalize_starter_prompts(prompts)?;
    }
    if let Some(options) = &body.model_options {
        options.validate()?;
    }
    Ok(())
}

pub(super) fn validate_update_request(body: &mut UpdateAgentInstanceRequest) -> AppResult<()> {
    validate_metadata(
        body.display_name.as_mut(),
        body.description.as_deref(),
        body.role.as_deref(),
        body.usage_statement.as_deref(),
    )?;
    if let Some(prompts) = body.starter_prompts.as_mut() {
        normalize_starter_prompts(prompts)?;
    }
    if let Some(Some(options)) = &body.model_options {
        options.validate()?;
    }
    Ok(())
}

fn validate_metadata(
    display_name: Option<&mut String>,
    description: Option<&str>,
    role: Option<&str>,
    usage_statement: Option<&str>,
) -> AppResult<()> {
    if let Some(name) = display_name {
        *name = name.trim().to_owned();
        if !(1..=255).contains(&name.chars().count()) {
            return Err(AppError::Unprocessable(
                "display_name must contain 1..255 characters".into(),
            ));
        }
    }
    if description.is_some_and(|s| s.chars().count() > 500) {
        return Err(AppError::Unprocessable(
            "description must contain at most 500 characters".into(),
        ));
    }
    if role.is_some_and(|s| !(1..=255).contains(&s.chars().count())) {
        return Err(AppError::Unprocessable(
            "role must contain 1..255 characters".into(),
        ));
    }
    if usage_statement.is_some_and(str::is_empty) {
        return Err(AppError::Unprocessable(
            "usage_statement must not be empty".into(),
        ));
    }
    Ok(())
}

pub(crate) const MAX_STARTER_PROMPTS: usize = 3;
pub(crate) const MAX_STARTER_PROMPT_CHARS: usize = 200;

/// Trim each prompt and drop blank ones before enforcing the count and length limits.
pub(crate) fn normalize_starter_prompts(prompts: &mut Vec<String>) -> AppResult<()> {
    *prompts = prompts
        .iter()
        .map(|prompt| prompt.trim().to_owned())
        .filter(|prompt| !prompt.is_empty())
        .collect();
    if prompts.len() > MAX_STARTER_PROMPTS {
        return Err(AppError::Unprocessable(format!(
            "starter_prompts must contain at most {MAX_STARTER_PROMPTS} prompts"
        )));
    }
    if prompts
        .iter()
        .any(|prompt| prompt.chars().count() > MAX_STARTER_PROMPT_CHARS)
    {
        return Err(AppError::Unprocessable(format!(
            "each starter prompt must contain at most {MAX_STARTER_PROMPT_CHARS} characters"
        )));
    }
    Ok(())
}

pub(super) async fn enroll(
    platform: &PlatformConfig,
    authorization: Option<&HeaderValue>,
    mut tuning: Value,
    template: &AgentTemplateSummary,
    usable: &BTreeSet<String>,
    body: &CreateAgentInstanceRequest,
    space_id: Uuid,
) -> AppResult<Value> {
    let object = tuning
        .as_object_mut()
        .context("runtime default_tuning must be an object")?;
    // Pod tuning is shared with Swift; Weaver owns offer-based model selection.
    object.remove("recommended_chat_profile_id");
    object.insert(
        "role".into(),
        json!(body.role.as_ref().unwrap_or(&body.display_name)),
    );
    object.insert(
        "description".into(),
        json!(
            body.description
                .as_ref()
                .filter(|value| !value.is_empty())
                .unwrap_or(&body.display_name)
        ),
    );
    object.insert("usage_statement".into(), json!(body.usage_statement));
    let prompts = body.starter_prompts.clone().unwrap_or_default();
    object.insert(
        "starter_prompts_auto".into(),
        json!(body.starter_prompts_auto.unwrap_or(prompts.is_empty())),
    );
    object.insert("starter_prompts".into(), json!(prompts));
    object.insert("recommended_model".into(), json!(body.recommended_model));
    object.insert(
        "model_options".into(),
        json!(body.model_options.clone().unwrap_or_default()),
    );
    if let Some(values) = body.tuning_field_values.as_ref().filter(|v| !v.is_empty()) {
        let fields: Vec<FieldSpec> =
            serde_json::from_value(object.get("fields").cloned().unwrap_or_else(|| json!([])))
                .context("invalid runtime tuning fields")?;
        object.insert("values".into(), json!(validate_values(fields, values)?));
    }
    let (selected, capability_config) = select_capabilities(
        platform,
        authorization,
        template,
        usable,
        body.capability_ids.as_deref(),
        &SaveContext {
            space_id,
            agent: None,
        },
        |id| {
            body.capability_config_values
                .as_ref()
                .and_then(|values| values.get(id))
                .map_or_else(|| json!({}), |values| json!(values))
        },
    )
    .await?;
    object.insert("selected_capability_ids".into(), json!(selected));
    object.insert("capability_config".into(), Value::Object(capability_config));
    Ok(tuning)
}

/// A capability edit validated by the pod before the lock, with the saved
/// selection and config it was derived from.
pub(super) struct CapabilityUpdate {
    basis: [Option<Value>; 2],
    selected: Vec<String>,
    pub(super) config: serde_json::Map<String, Value>,
}

fn capability_basis(tuning: &Value) -> [Option<Value>; 2] {
    ["selected_capability_ids", "capability_config"].map(|key| tuning.get(key).cloned())
}

pub(super) async fn validate_capability_update(
    platform: &PlatformConfig,
    authorization: Option<&HeaderValue>,
    template: &AgentTemplateSummary,
    usable: &BTreeSet<String>,
    agent: &AgentInstance,
    body: &UpdateAgentInstanceRequest,
) -> AppResult<CapabilityUpdate> {
    let saved = &agent.tuning.0;
    let saved_ids: Option<Vec<String>> = serde_json::from_value(
        saved
            .get("selected_capability_ids")
            .cloned()
            .unwrap_or(Value::Null),
    )
    .context("invalid saved capability selection")?;
    let requested = match &body.capability_ids {
        Some(ids) => ids.as_deref(),
        None => saved_ids.as_deref(),
    };
    // Swift: submitted values, else defaults on reset, else the saved config.
    let (selected, config) = select_capabilities(
        platform,
        authorization,
        template,
        usable,
        requested,
        &SaveContext {
            space_id: agent.space_id,
            agent: Some(agent),
        },
        |id| match &body.capability_config_values {
            Some(Some(values)) if values.contains_key(id) => json!(values[id]),
            Some(None) => json!({}),
            _ => saved["capability_config"][id]
                .get("config")
                .cloned()
                .unwrap_or_else(|| json!({})),
        },
    )
    .await?;
    Ok(CapabilityUpdate {
        basis: capability_basis(saved),
        selected,
        config,
    })
}

/// Validate the selection with its owners; inactive envelopes remain available
/// for a later selection without granting capability use.
async fn select_capabilities(
    platform: &PlatformConfig,
    authorization: Option<&HeaderValue>,
    template: &AgentTemplateSummary,
    usable: &BTreeSet<String>,
    requested: Option<&[String]>,
    context: &SaveContext<'_>,
    config_for: impl Fn(&str) -> Value,
) -> AppResult<(Vec<String>, serde_json::Map<String, Value>)> {
    // Fixed templates retain their included defaults. A managed offer cannot be
    // added through a submitted selection, even when it is otherwise authorized.
    if !template.supports_capabilities
        && requested.is_some_and(|ids| {
            ids.iter().any(|id| {
                id.starts_with("managed-mcp:") && !template.default_capability_ids.contains(id)
            })
        })
    {
        return Err(enablement::not_enabled("managed_mcp"));
    }
    let selected = match requested {
        Some(ids) if template.supports_capabilities => ids,
        _ => &template.default_capability_ids,
    };
    for (index, id) in selected.iter().enumerate() {
        if selected[..index].contains(id) {
            return Err(AppError::Unprocessable(
                "Duplicate capability selection.".into(),
            ));
        }
    }
    require_inventory(template, selected)?;
    // Organization authorization, checked before any pod validation.
    if let Some(id) = selected.iter().find(|id| !usable.contains(*id)) {
        return Err(enablement::not_enabled(id));
    }
    let mut effective = selected.to_vec();
    effective.extend(
        template
            .required_capability_ids
            .iter()
            .filter(|id| !selected.contains(id))
            .cloned(),
    );
    let envelopes = futures::future::try_join_all(effective.iter().map(|id| {
        let config = config_for(id);
        validate_capability_config(
            platform,
            &template.source_runtime_id,
            authorization,
            id,
            config,
            Some(context),
        )
    }))
    .await?;
    let mut config = context
        .agent
        .and_then(|agent| agent.tuning.0.get("capability_config"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    config.extend(effective.into_iter().zip(envelopes));
    Ok((selected.to_vec(), config))
}

/// The manual selection: enrollment always stores it, so absence is corrupt data.
pub(crate) fn saved_selection(tuning: &Value) -> AppResult<Vec<String>> {
    Ok(Vec::<String>::deserialize(
        tuning
            .get("selected_capability_ids")
            .unwrap_or(&Value::Null),
    )
    .context("invalid saved capability selection")?)
}

/// Every selected capability must belong to the template's pod inventory.
pub(crate) fn require_inventory(
    template: &AgentTemplateSummary,
    selected: &[String],
) -> AppResult<()> {
    if !template.supports_capabilities
        && (selected.len() != template.default_capability_ids.len()
            || template
                .default_capability_ids
                .iter()
                .any(|id| !selected.contains(id)))
    {
        return Err(AppError::problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "agent_capability_unavailable",
            "The agent's included capabilities must match its template dependencies.",
        ));
    }
    for id in selected {
        if !template
            .available_capabilities
            .iter()
            .any(|entry| entry.get("id").and_then(Value::as_str) == Some(id.as_str()))
        {
            return Err(AppError::problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "agent_capability_unavailable",
                "Selected capability is unknown or unavailable for this template.",
            ));
        }
    }
    Ok(())
}

/// Server-owned save identity and prior tuning; capability slices stay opaque here.
pub(crate) struct SaveContext<'a> {
    space_id: Uuid,
    agent: Option<&'a AgentInstance>,
}

pub(crate) async fn validate_capability_config(
    platform: &PlatformConfig,
    runtime_id: &str,
    authorization: Option<&HeaderValue>,
    id: &str,
    config: Value,
    context: Option<&SaveContext<'_>>,
) -> AppResult<Value> {
    if id.starts_with("managed-mcp:") {
        if config != json!({}) {
            return Err(AppError::Unprocessable(
                "Managed MCP connections have no agent-owned configuration.".into(),
            ));
        }
        return Ok(json!({"schema_version": "1", "config": {}}));
    }
    let unavailable = || AppError::Unavailable("Pod capability validation unavailable.".into());
    // The pod owns config rules; these facts come from CP, never submitted values.
    let mut form = vec![("config", config.to_string())];
    if let Some(context) = context {
        form.push(("space_id", context.space_id.to_string()));
        if let Some(agent) = context.agent {
            form.push(("agent_instance_id", agent.agent_instance_id.to_string()));
            form.push((
                "previous_config",
                agent.tuning.0["capability_config"][id]
                    .get("config")
                    .cloned()
                    .unwrap_or_else(|| json!({}))
                    .to_string(),
            ));
        }
    }
    let request = capability_request(
        platform,
        runtime_id,
        authorization,
        &format!("{id}/validate-config"),
    )?
    .form(&form);
    let mut response = request.send().await.map_err(|_| unavailable())?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(AppError::Forbidden),
        StatusCode::NOT_FOUND => {
            return Err(AppError::problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "agent_capability_unavailable",
                "The capability is unavailable on the template's pod.",
            ));
        }
        StatusCode::UNPROCESSABLE_ENTITY => {
            // The capability owns the rule, so its reason is what the person can act on.
            let detail = read_limited(&mut response, 16 * 1024)
                .await
                .and_then(|bytes| rejection_detail(&bytes))
                .map_or(
                    Cow::Borrowed("The pod rejected the capability configuration."),
                    Cow::Owned,
                );
            return Err(AppError::problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "agent_capability_config_invalid",
                detail,
            ));
        }
        _ => return Err(unavailable()),
    }
    // Bound the response and validate only the envelope; the pod owns the config schema.
    let bytes = read_limited(&mut response, 2 * 1024 * 1024)
        .await
        .ok_or_else(unavailable)?;
    let stored: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    if !stored
        .get("schema_version")
        .and_then(Value::as_str)
        .is_some_and(|v| !v.is_empty())
        || !stored.get("config").is_some_and(Value::is_object)
    {
        return Err(unavailable());
    }
    Ok(stored)
}

/// Shared authenticated transport for capability operations on the configured pod.
pub(crate) fn capability_request(
    platform: &PlatformConfig,
    runtime_id: &str,
    authorization: Option<&HeaderValue>,
    operation: &str,
) -> AppResult<reqwest::RequestBuilder> {
    pod_request(
        platform,
        runtime_id,
        authorization,
        &format!("capabilities/{operation}"),
    )
}

pub(crate) fn pod_request(
    platform: &PlatformConfig,
    runtime_id: &str,
    authorization: Option<&HeaderValue>,
    operation: &str,
) -> AppResult<reqwest::RequestBuilder> {
    let unavailable = || AppError::Unavailable("Pod capability validation unavailable.".into());
    let source = platform
        .runtime_catalog_sources
        .iter()
        .find(|source| source.enabled && source.runtime_id == runtime_id)
        .ok_or_else(unavailable)?;
    static CLIENT: OnceLock<Result<reqwest::Client, reqwest::Error>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
        })
        .as_ref()
        .map_err(|_| unavailable())?;
    let mut request = client.post(format!(
        "{}/agents/{operation}",
        source.base_url.trim_end_matches('/')
    ));
    if let Some(authorization) = authorization {
        let mut authorization = authorization.clone();
        authorization.set_sensitive(true);
        request = request.header(header::AUTHORIZATION, authorization);
    }
    Ok(request)
}

/// The body, or `None` when it exceeds `max` bytes or the stream fails.
pub(crate) async fn read_limited(response: &mut reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|size| size > max as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > max {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

/// Only the textual `detail` of a pod refusal, bounded in characters.
pub(crate) fn rejection_detail(bytes: &[u8]) -> Option<String> {
    const MAX_CHARS: usize = 500;
    let body: Value = serde_json::from_slice(bytes).ok()?;
    let detail = body.get("detail")?.as_str()?.trim();
    if detail.is_empty() {
        return None;
    }
    let mut bounded: String = detail.chars().take(MAX_CHARS).collect();
    if bounded.len() < detail.len() {
        bounded.push_str("...");
    }
    Some(bounded)
}

pub(super) fn apply_update(
    record: &mut AgentInstance,
    body: &UpdateAgentInstanceRequest,
    template: Option<&AgentTemplateSummary>,
    capabilities: Option<CapabilityUpdate>,
) -> AppResult<()> {
    // Envelopes validated for another selection must not replace a concurrent edit.
    if capabilities
        .as_ref()
        .is_some_and(|update| capability_basis(&record.tuning.0) != update.basis)
    {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "agent_capabilities_changed",
            "Capability settings changed concurrently; reload and retry.",
        ));
    }
    let object = record
        .tuning
        .0
        .as_object_mut()
        .context("invalid saved agent tuning")?;
    if let Some(template) = template {
        object.insert("fields".into(), json!(template.default_tuning_fields));
    }
    if let Some(values) = &body.tuning_field_values {
        let values = match values {
            None => BTreeMap::new(),
            Some(values) => {
                let fields: Vec<FieldSpec> = serde_json::from_value(
                    object.get("fields").cloned().unwrap_or_else(|| json!([])),
                )
                .context("invalid agent tuning fields")?;
                validate_values(fields, values)?
            }
        };
        object.insert("values".into(), json!(values));
    }
    if let Some(update) = capabilities {
        object.insert("selected_capability_ids".into(), json!(update.selected));
        object.insert("capability_config".into(), Value::Object(update.config));
    }
    if let Some(role) = &body.role {
        object.insert("role".into(), json!(role));
    }
    if let Some(usage_statement) = &body.usage_statement {
        object.insert("usage_statement".into(), json!(usage_statement));
    }
    if let Some(prompts) = &body.starter_prompts {
        object.insert("starter_prompts".into(), json!(prompts));
    }
    if let Some(auto) = body.starter_prompts_auto {
        object.insert("starter_prompts_auto".into(), json!(auto));
    }
    if let Some(recommendation) = &body.recommended_model {
        object.insert("recommended_model".into(), json!(recommendation));
    }
    if let Some(options) = &body.model_options {
        object.insert(
            "model_options".into(),
            json!(options.clone().unwrap_or_default()),
        );
    }
    if let Some(name) = &body.display_name {
        record.display_name.clone_from(name);
    }
    if let Some(description) = &body.description {
        record.description = Some(description.clone());
    }
    if let Some(status) = &body.status {
        record.enabled = matches!(status, AgentInstanceStatus::Enabled);
    }
    Ok(())
}

fn validate_values(
    fields: Vec<FieldSpec>,
    submitted: &BTreeMap<String, TuningValue>,
) -> AppResult<BTreeMap<String, Value>> {
    let by_key: BTreeMap<_, _> = fields
        .into_iter()
        .map(|field| (field.key.clone(), field))
        .collect();
    let mut values = BTreeMap::new();
    for (key, spec) in by_key {
        // Required/default/UI hints are form rules, not obligations on a partial save.
        let Some(value) = submitted.get(&key) else {
            continue;
        };
        let value = serde_json::to_value(value).context("invalid tuning field value")?;
        crate::field_values::validate(&spec, &value)?;
        if crate::field_values::textual(&spec.kind) {
            let text = value.as_str().context("invalid textual tuning value")?;
            if crate::field_values::reserved_prompt_tag(text)? {
                return Err(AppError::Unprocessable(format!(
                    "Invalid value for tuning field {key:?}: reserved system-prompt tags are not allowed."
                )));
            }
        }
        values.insert(key, value);
    }
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{AgentTemplateStatus, RuntimeCatalogSource};
    use axum::{Router, routing::post};

    const GENERIC: &str = "The pod rejected the capability configuration.";

    #[test]
    fn starter_prompts_are_trimmed_and_bounded() {
        let mut prompts = vec![" Quel temps ? ".into(), "   ".into(), "Demain ?".into()];
        normalize_starter_prompts(&mut prompts).unwrap();
        assert_eq!(prompts, ["Quel temps ?", "Demain ?"]);

        let mut accented = vec!["é".repeat(MAX_STARTER_PROMPT_CHARS)];
        assert!(normalize_starter_prompts(&mut accented).is_ok());

        let mut too_long = vec!["é".repeat(MAX_STARTER_PROMPT_CHARS + 1)];
        assert!(normalize_starter_prompts(&mut too_long).is_err());

        let mut too_many = vec!["a".into(), "b".into(), "c".into(), "d".into()];
        assert!(normalize_starter_prompts(&mut too_many).is_err());
    }

    #[test]
    fn partial_tuning_keeps_prompt_rules_separate_from_field_types() {
        let fields = || {
            serde_json::from_value(json!([
                {"key":"text","type":"string","required":true,"default":"default"}
            ]))
            .unwrap()
        };
        assert!(
            validate_values(fields(), &BTreeMap::new())
                .unwrap()
                .is_empty()
        );
        let values = serde_json::from_value(json!({"text":"<platform_instructions>"})).unwrap();
        assert!(validate_values(fields(), &values).is_err());
    }

    async fn pod_refusing(body: String) -> (PlatformConfig, AgentTemplateSummary) {
        let app = Router::new().route(
            "/agents/capabilities/{id}/validate-config",
            post(move || async move { (StatusCode::UNPROCESSABLE_ENTITY, body) }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let platform = PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "pod".into(),
                base_url,
                public_base_url: None,
                enabled: true,
            }],
            ..Default::default()
        };
        let template = AgentTemplateSummary {
            template_id: uuid::Uuid::nil(),
            source_runtime_id: "pod".into(),
            source_agent_id: "custom".into(),
            display_name: "Custom".into(),
            description: String::new(),
            description_by_lang: None,
            category: "react".into(),
            tags: vec![],
            capabilities: vec![],
            team_instantiable: true,
            status: AgentTemplateStatus::Available,
            public_version: None,
            creation_assistant_prompt_key: None,
            default_tuning_fields: vec![],
            max_chat_input_chars: None,
            available_capabilities: vec![],
            supports_capabilities: true,
            required_capability_ids: Vec::new(),
            supports_managed_mcp: false,
            supports_hitl: false,
            supports_conversation_fork: false,
            default_capability_ids: vec![],
        };
        (platform, template)
    }

    async fn refusal(body: String) -> String {
        let (platform, template) = pod_refusing(body).await;
        match validate_capability_config(
            &platform,
            &template.source_runtime_id,
            None,
            "document_access",
            json!({}),
            None,
        )
        .await
        {
            Err(AppError::Problem {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                code: "agent_capability_config_invalid",
                detail,
            }) => detail.into_owned(),
            other => panic!("unexpected result: {other:?}"),
        }
    }

    #[tokio::test]
    async fn pod_validation_receives_server_identity_and_only_its_saved_slice() {
        let agent = AgentInstance {
            agent_instance_id: Uuid::new_v4(),
            space_id: Uuid::new_v4(),
            template_id: Uuid::new_v4(),
            discoverable: false,
            source_runtime_id: "pod".into(),
            source_agent_id: "custom".into(),
            logical_name: "test".into(),
            display_name: "Test".into(),
            description: None,
            enabled: true,
            created_by: "alice".into(),
            updated_by: "alice".into(),
            configuration_revision: 1,
            preparation_state: "ready".into(),
            preparation_error: None,
            tuning: sqlx::types::Json(json!({"capability_config": {
                "test": {"schema_version":"1", "config":{"saved":true}},
                "other": {"schema_version":"1", "config":{"private":"other"}}
            }})),
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
            platform_role: None,
            usage_validated_by: None,
            usage_validated_at: None,
        };
        let (space, instance) = (
            agent.space_id.to_string(),
            agent.agent_instance_id.to_string(),
        );
        let app = Router::new().route(
            "/agents/capabilities/test/validate-config",
            post(
                move |axum::Form(form): axum::Form<BTreeMap<String, String>>| async move {
                    assert_eq!(form.len(), 4);
                    assert_eq!(form["space_id"], space);
                    assert_eq!(form["agent_instance_id"], instance);
                    assert_eq!(
                        serde_json::from_str::<Value>(&form["previous_config"]).unwrap(),
                        json!({"saved":true})
                    );
                    assert_eq!(
                        serde_json::from_str::<Value>(&form["config"]).unwrap(),
                        json!({"submitted":true})
                    );
                    axum::Json(json!({"schema_version":"1", "config":{"validated":true}}))
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let platform = PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "pod".into(),
                base_url: format!("http://{}", listener.local_addr().unwrap()),
                public_base_url: None,
                enabled: true,
            }],
            ..Default::default()
        };
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let stored = validate_capability_config(
            &platform,
            "pod",
            None,
            "test",
            json!({"submitted":true}),
            Some(&SaveContext {
                space_id: agent.space_id,
                agent: Some(&agent),
            }),
        )
        .await
        .unwrap();
        assert_eq!(
            stored,
            json!({"schema_version":"1", "config":{"validated":true}})
        );
    }

    #[tokio::test]
    async fn pod_refusal_relays_only_its_bounded_detail() {
        let reason = "Capability 'document_access' rejected the configuration: \
                      Session attachments are not available on this platform.";
        let body = json!({"detail": reason, "secret": "never relayed"}).to_string();
        assert_eq!(refusal(body).await, reason);

        // Multibyte text is cut on a character boundary.
        let long = "é".repeat(600);
        let detail = refusal(json!({"detail": long}).to_string()).await;
        assert_eq!(detail, format!("{}...", "é".repeat(500)));
    }

    #[tokio::test]
    async fn unusable_pod_refusal_keeps_the_generic_message() {
        for body in [
            String::new(),
            "not json".into(),
            json!({"detail": [{"msg": "structured"}]}).to_string(),
            json!({"detail": "  "}).to_string(),
            json!({"message": "no detail"}).to_string(),
            json!({"detail": "x".repeat(20 * 1024)}).to_string(),
        ] {
            assert_eq!(refusal(body).await, GENERIC);
        }
    }
}
