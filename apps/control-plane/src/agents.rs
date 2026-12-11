// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Embedded and live runtime template discovery, with pod-scoped catalog storage.

pub mod catalog;
mod creation_assistant;
pub(crate) use creation_assistant::prompt_key as creation_assistant_prompt_key;
pub(crate) use creation_assistant::{AgentDraftRequest, AgentDraftResult, draft_agent};
pub mod enablement;
mod inventory;
mod local_policy;

use std::{collections::BTreeMap, time::Duration};

use anyhow::{Context, Result, ensure};
use futures::{StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    authorization,
    domain::{Permission, SpaceKind},
    error::{AppError, AppResult},
    spaces,
};

const READ_CONCURRENCY: usize = 8;
const NATIVE_RUNTIME_ID: &str = fred_rust_agent::DEFINITION.provider;

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PlatformConfig {
    #[serde(default)]
    pub capability_preparation: crate::capability_preparation::Config,
    /// Optional server-owned KF base URL; enables Ralph's fixed document search tool.
    #[serde(default)]
    pub knowledge_flow_url: Option<String>,
    #[serde(default)]
    pub model_sources: Vec<crate::model_catalog::config::ModelSource>,
    /// Where each source's inference runs, for the energy and carbon estimates. A source
    /// without one is estimated with the catalog's default footprint, flagged as fallback.
    #[serde(default)]
    #[schema(max_items = 64)]
    pub model_footprints: Vec<crate::analytics::factors::ModelFootprint>,
    #[serde(default)]
    pub inference_credentials: Vec<fred_rust_sdk::inference::InferenceCredentialBinding>,
    #[serde(default)]
    pub mcp_credentials: Vec<crate::mcp_connections::McpCredentialBinding>,
    #[serde(default)]
    pub mcp_oauth: Option<crate::mcp_connections::oauth::OAuthSettings>,
    #[serde(default)]
    #[schema(max_items = 64)]
    pub organization_models: Vec<crate::model_catalog::initialization::OrganizationModels>,
    #[serde(default)]
    pub runtime_catalog_sources: Vec<RuntimeCatalogSource>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RuntimeCatalogSource {
    pub runtime_id: String,
    pub base_url: String,
    /// Platform-approved browser ingress path; never inferred from the internal URL.
    /// Omit to leave browser execution/history routing unavailable.
    #[serde(default)]
    pub public_base_url: Option<String>,
    #[serde(default = "crate::config::yes")]
    pub enabled: bool,
}

impl PlatformConfig {
    pub fn validate(&self) -> Result<()> {
        if let Some(url) = &self.knowledge_flow_url {
            crate::embedded_agent::kf_search::endpoint(url)?;
        }
        crate::mcp_connections::validate_credentials(&self.mcp_credentials)?;
        if let Some(oauth) = &self.mcp_oauth {
            oauth.validate()?;
        }
        crate::model_catalog::config::validate_sources(&self.model_sources)?;
        crate::analytics::factors::validate_footprints(
            &self.model_footprints,
            self.model_sources.iter().map(|s| s.source_id.as_str()),
        )?;
        crate::model_catalog::initialization::validate(&self.organization_models)?;
        let mut bindings = std::collections::HashSet::new();
        for binding in &self.inference_credentials {
            binding.validate()?;
            ensure!(
                bindings.insert(&binding.credential_binding),
                "Duplicate inference credential binding"
            );
        }
        let mut ids = std::collections::HashSet::new();
        for source in &self.runtime_catalog_sources {
            let id = &source.runtime_id;
            ensure!(
                !id.is_empty() && id.trim() == id,
                "runtime_id {id:?} must be nonblank, without surrounding spaces"
            );
            ensure!(
                id != NATIVE_RUNTIME_ID
                    && id != crate::mcp_connections::SOURCE_ID
                    && id != crate::applications::SOURCE_ID,
                "runtime_id {id} is reserved; external sources cannot use it"
            );
            ensure!(ids.insert(id), "runtime_id {id} is duplicated");
            if let Some(base) = &source.public_base_url {
                // Only canonical same-origin paths: no authority, encoded traversal,
                // query, fragment or browser URL-parser normalization ambiguity.
                ensure!(
                    base.starts_with('/')
                        && base.len() > 1
                        && base.split('/').skip(1).all(|part| !part.is_empty()
                            && part != "."
                            && part != ".."
                            && part.bytes().all(|c| c.is_ascii_alphanumeric()
                                || matches!(c, b'-' | b'_' | b'.' | b'~'))),
                    "runtime {id} public_base_url must be a canonical ingress-relative path"
                );
            }
            // Messages name the source, never base_url, which may carry credentials.
            let url = reqwest::Url::parse(&source.base_url)
                .with_context(|| format!("runtime {id} base_url must be an HTTP(S) URL"))?;
            ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "runtime {id} base_url must be HTTP(S), without credentials, query or fragment"
            );
        }
        let mut worker_identities = std::collections::HashMap::new();
        for (runtime, worker) in self.capability_preparation.workers.iter() {
            ensure!(
                self.runtime_catalog_sources
                    .iter()
                    .any(|source| &source.runtime_id == runtime),
                "Preparation worker requires a configured logical pod"
            );
            ensure!(
                !runtime.is_empty()
                    && runtime != NATIVE_RUNTIME_ID
                    && runtime.len() <= 64
                    && runtime
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
                "Invalid preparation runtime identity"
            );
            ensure!(
                !worker.client_id.is_empty()
                    && !worker.issuer.is_empty()
                    && !worker.audience.is_empty(),
                "Preparation workload identity is incomplete"
            );
            ensure!(
                worker_identities
                    .insert(
                        (worker.issuer.trim_end_matches('/'), &worker.client_id),
                        runtime
                    )
                    .is_none_or(|previous| previous == runtime),
                "Preparation workers on different logical pods require separate workload identities"
            );
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize, ToSchema)]
pub struct RuntimeTemplate {
    pub template_agent_id: String,
    pub title: String,
    pub description: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_version: Option<String>,
    // Keep tuning, capabilities and future runtime metadata without a second SDK model.
    #[serde(flatten)]
    pub metadata: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RuntimeCatalog {
    pub runtime_id: String,
    pub templates: Vec<RuntimeTemplate>,
}

fn native_catalog() -> RuntimeCatalog {
    let definition = fred_rust_agent::DEFINITION;
    RuntimeCatalog {
        runtime_id: NATIVE_RUNTIME_ID.into(),
        templates: vec![RuntimeTemplate {
            template_agent_id: definition.id.into(),
            title: definition.title.into(),
            description: definition.description.into(),
            // At most one fixed document search and two LLM calls; no saved history.
            kind: "static".into(),
            public_version: Some(definition.version.into()),
            metadata: BTreeMap::from([
                ("team_instantiable".into(), serde_json::Value::Bool(true)),
                ("default_tuning".into(), serde_json::json!({"fields": []})),
                // Four UTF-8 bytes per scalar fit the embedded byte limit.
                ("max_chat_input_chars".into(), serde_json::json!(16_384)),
                (
                    "supports_capabilities".into(),
                    serde_json::Value::Bool(false),
                ),
            ]),
        }],
    }
}

/// Export through the native configuration owner, without a pod transport.
pub(crate) fn export_native_tuning(
    runtime_id: &str,
    agent_id: &str,
    values: &serde_json::Value,
) -> Option<AppResult<serde_json::Value>> {
    if runtime_id != NATIVE_RUNTIME_ID {
        return None;
    }
    Some((|| {
        let template = native_catalog()
            .templates
            .into_iter()
            .find(|template| template.template_agent_id == agent_id)
            .ok_or(AppError::NotFound)?;
        let fields = template.metadata["default_tuning"]["fields"]
            .as_array()
            .context("invalid native tuning fields")?;
        let values = values
            .as_object()
            .ok_or_else(|| AppError::Unprocessable("Invalid native tuning values.".into()))?;
        let mut exported = serde_json::Map::new();
        for (key, value) in values {
            let field = fields
                .iter()
                .find(|field| field["key"].as_str() == Some(key));
            match field.and_then(|field| field["scope_private"].as_bool()) {
                Some(false) => {
                    exported.insert(key.clone(), value.clone());
                }
                Some(true) => {}
                None => {
                    return Err(AppError::Unprocessable(
                        "Unknown or unclassified native tuning field.".into(),
                    ));
                }
            }
        }
        Ok(serde_json::json!({"values": exported}))
    })())
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentCapabilityKind {
    Agent,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentScopePolicy {
    AdminGated,
}

/// The existing admin row's identity and organization default, without invented instance health.
#[derive(Debug, Serialize, ToSchema)]
pub struct AgentEnablement {
    pub id: Uuid,
    pub runtime_id: String,
    pub source_id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub public_version: Option<String>,
    pub icon: String,
    pub kind: AgentCapabilityKind,
    pub team_scope: AgentScopePolicy,
    pub default_on: bool,
    pub default_capability_ids: Vec<String>,
}

/// Form-facing projection of a permitted runtime template, not execution readiness.
#[derive(Serialize, ToSchema)]
pub struct AgentTemplateSummary {
    pub template_id: Uuid,
    pub source_runtime_id: String,
    pub source_agent_id: String,
    pub display_name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description_by_lang: Option<BTreeMap<String, String>>,
    pub category: String,
    pub tags: Vec<String>,
    pub capabilities: Vec<String>,
    pub team_instantiable: bool,
    pub status: AgentTemplateStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_version: Option<String>,
    /// Pod-owned FieldSpecs, including localized defaults and UI hints, unchanged.
    pub default_tuning_fields: Vec<BTreeMap<String, serde_json::Value>>,
    /// Editable destination for a creation draft; absent when the template is ineligible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creation_assistant_prompt_key: Option<String>,
    /// Current pod input limit, absent when not advertised.
    pub max_chat_input_chars: Option<u64>,
    /// Native and compatible managed offers, including configuration descriptors.
    pub available_capabilities: Vec<BTreeMap<String, serde_json::Value>>,
    pub supports_capabilities: bool,
    /// Organization-required native tools for this template in the current space.
    pub required_capability_ids: Vec<String>,
    pub supports_managed_mcp: bool,
    /// Owning pod advertises durable, single-use human-interrupt resume support.
    pub supports_hitl: bool,
    /// Complete conversation preparation, including independent files and resource copies.
    pub supports_conversation_fork: bool,
    pub default_capability_ids: Vec<String>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentTemplateStatus {
    Available,
    DependencyUnavailable,
}

#[derive(Default, Deserialize)]
struct TemplateTuning {
    #[serde(default)]
    fields: Vec<BTreeMap<String, serde_json::Value>>,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Deserialize)]
struct TemplateFormMetadata {
    description_by_lang: Option<BTreeMap<String, String>>,
    #[serde(default)]
    default_tuning: TemplateTuning,
    max_chat_input_chars: Option<u64>,
    #[serde(default)]
    available_capabilities: Vec<BTreeMap<String, serde_json::Value>>,
    #[serde(default = "crate::config::yes")]
    supports_capabilities: bool,
    #[serde(default)]
    supports_hitl: bool,
    #[serde(default)]
    supports_conversation_fork: bool,
    #[serde(default)]
    supports_managed_mcp: bool,
    #[serde(default)]
    default_capability_ids: Vec<String>,
    #[serde(default = "crate::config::yes")]
    public: bool,
    #[serde(default = "crate::config::yes")]
    team_instantiable: bool,
}

fn template_summary(
    id: Uuid,
    runtime: String,
    template: &RuntimeTemplate,
) -> Result<Option<AgentTemplateSummary>> {
    let mut metadata: TemplateFormMetadata =
        serde_json::from_value(serde_json::to_value(&template.metadata)?)
            .context("invalid runtime template form metadata")?;
    if !metadata.public || !metadata.team_instantiable {
        return Ok(None);
    }
    ensure!(
        metadata
            .default_capability_ids
            .iter()
            .all(|id| !id.starts_with("managed-mcp:")),
        "a pod cannot preselect centrally managed MCP offers"
    );
    // Preserve Swift's product-application quarantine without capability ReBAC.
    let mut quarantined = std::collections::BTreeSet::new();
    for entry in &metadata.available_capabilities {
        let id = entry
            .get("id")
            .and_then(serde_json::Value::as_str)
            .context("runtime capability descriptor has no string id")?;
        anyhow::ensure!(
            !id.starts_with("managed-mcp:"),
            "reserved managed MCP offer identity in pod template"
        );
        // The process assistant's capability serves the platform agent only.
        if id.starts_with("app__")
            || id == crate::process::ASSISTANT_CAPABILITY
            || entry.get("kind").and_then(serde_json::Value::as_str) == Some("app")
        {
            quarantined.insert(id.to_owned());
        }
    }
    metadata.available_capabilities.retain(|entry| {
        entry
            .get("id")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|id| !quarantined.contains(id))
    });
    metadata
        .default_capability_ids
        .retain(|id| !id.is_empty() && !id.starts_with("app__") && !quarantined.contains(id));
    Ok(Some(AgentTemplateSummary {
        template_id: id,
        source_runtime_id: runtime,
        source_agent_id: template.template_agent_id.clone(),
        display_name: template.title.clone(),
        description: template.description.clone(),
        description_by_lang: metadata.description_by_lang,
        capabilities: vec![template.kind.clone()],
        category: template.kind.clone(),
        tags: metadata.default_tuning.tags,
        team_instantiable: true,
        status: AgentTemplateStatus::Available,
        public_version: template.public_version.clone(),
        creation_assistant_prompt_key: creation_assistant::prompt_key(
            &metadata.default_tuning.fields,
        ),
        default_tuning_fields: metadata.default_tuning.fields,
        max_chat_input_chars: metadata.max_chat_input_chars.filter(|limit| *limit > 0),
        available_capabilities: metadata.available_capabilities,
        supports_capabilities: metadata.supports_capabilities,
        required_capability_ids: Vec::new(),
        supports_managed_mcp: metadata.supports_managed_mcp
            && matches!(template.kind.as_str(), "react" | "deep" | "graph"),
        supports_hitl: metadata.supports_hitl,
        supports_conversation_fork: metadata.supports_conversation_fork,
        default_capability_ids: metadata.default_capability_ids,
    }))
}

/// Resolve only configured, catalog-visible templates; keep the complete pod tuning.
pub(crate) async fn enrollable_template(
    pool: &sqlx::PgPool,
    config: &PlatformConfig,
    organization: Uuid,
    requested_id: Uuid,
) -> AppResult<(AgentTemplateSummary, serde_json::Value)> {
    let (runtime, template) = find_template(config, organization, requested_id).await?;
    let mut summary =
        template_summary(requested_id, runtime, &template)?.ok_or(AppError::NotFound)?;
    // Public catalog quarantine must not erase active enrollment dependencies.
    if let Some(defaults) = template.metadata.get("default_capability_ids") {
        summary.default_capability_ids = serde_json::from_value(defaults.clone())
            .context("invalid template capability defaults")?;
    }
    let tuning = template
        .metadata
        .get("default_tuning")
        .context("runtime template has no default_tuning")?
        .clone();
    if summary.supports_managed_mcp {
        crate::mcp_connections::extend_template(
            &mut summary,
            &crate::mcp_connections::available_offers(pool, organization).await?,
        );
    } else {
        crate::mcp_connections::extend_template(&mut summary, &[]);
    }
    Ok((summary, tuning))
}

/// Stable runtime id of the generalist assistant ("Agent généraliste"): the only
/// template business process agents are created from.
pub(crate) const PROCESS_AGENT_TEMPLATE: &str = "fred.github.assistant";

/// The generalist template in a runtime catalog, whatever its display title.
fn process_template_in(catalog: &RuntimeCatalog) -> Option<&RuntimeTemplate> {
    catalog
        .templates
        .iter()
        .find(|template| template.template_agent_id == PROCESS_AGENT_TEMPLATE)
}

/// Template for agents a business process specifies: the generalist assistant,
/// with editable instructions, usable in the space. Returns it with its prompt key.
/// Without it the creation fails: no silent fallback on another template.
pub(crate) async fn process_agent_template(
    pool: &sqlx::PgPool,
    config: &PlatformConfig,
    space: &crate::domain::Space,
) -> AppResult<(AgentTemplateSummary, String)> {
    for catalog in available_catalogs(config).await? {
        let Some(template) = process_template_in(&catalog) else {
            continue;
        };
        let id = template_id(
            space.organization,
            &catalog.runtime_id,
            &template.template_agent_id,
        );
        let Some(summary) = template_summary(id, catalog.runtime_id.clone(), template)? else {
            continue;
        };
        let Some(key) = summary.creation_assistant_prompt_key.clone() else {
            continue;
        };
        if authorization::can_use_agent(pool, id, space).await? {
            return Ok((summary, key));
        }
    }
    Err(AppError::Unprocessable(format!(
        "The generalist agent template (`{PROCESS_AGENT_TEMPLATE}`) is not available in this \
         space: remove the agents to create, or ask an administrator to enable it."
    )))
}

/// Organization "enabled for all" decision, shared by agents and capability offers.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetDefaultOnRequest {
    pub default_on: bool,
}

#[derive(Serialize, ToSchema)]
pub struct AgentDefaultOnResult {
    pub capability_id: Uuid,
    pub default_on: bool,
}

/// Organization namespace and unambiguous provenance determine the template identity.
pub fn template_id(organization: Uuid, runtime: &str, template: &str) -> Uuid {
    let runtime_id = Uuid::new_v5(&organization, runtime.as_bytes());
    Uuid::new_v5(&runtime_id, template.as_bytes())
}

fn project(
    organization: Uuid,
    catalogs: Vec<RuntimeCatalog>,
    offers: &[BTreeMap<String, serde_json::Value>],
) -> AppResult<Vec<AgentEnablement>> {
    let mut items = Vec::new();
    for catalog in catalogs {
        for template in catalog.templates {
            let dependencies = if let Some(mut summary) = template_summary(
                template_id(
                    organization,
                    &catalog.runtime_id,
                    &template.template_agent_id,
                ),
                catalog.runtime_id.clone(),
                &template,
            )? {
                crate::mcp_connections::extend_template(&mut summary, offers);
                summary.default_capability_ids
            } else {
                Vec::new()
            };
            items.push(AgentEnablement {
                id: template_id(
                    organization,
                    &catalog.runtime_id,
                    &template.template_agent_id,
                ),
                runtime_id: catalog.runtime_id.clone(),
                source_id: template.template_agent_id,
                name: template.title,
                description: template.description,
                version: "1".into(),
                public_version: template.public_version,
                icon: "smart_toy".into(),
                kind: AgentCapabilityKind::Agent,
                team_scope: AgentScopePolicy::AdminGated,
                default_on: false,
                default_capability_ids: dependencies,
            });
        }
    }
    Ok(items)
}

pub fn routes() -> utoipa_axum::router::OpenApiRouter<crate::api::AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .merge(creation_assistant::routes())
        .merge(inventory::routes())
        .routes(utoipa_axum::routes!(space_agent_templates))
        .routes(utoipa_axum::routes!(organization_agents))
        .routes(utoipa_axum::routes!(set_organization_agent_default))
}

#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-templates",
    params(("space_id" = Uuid, Path)),
    responses(
        (status = 200, body = [AgentTemplateSummary]),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn space_agent_templates(
    axum::extract::State(s): axum::extract::State<crate::api::AppState>,
    crate::onboarding::AdmittedUser(user): crate::onboarding::AdmittedUser,
    crate::extract::ApiPath(space_id): crate::extract::ApiPath<Uuid>,
) -> AppResult<axum::Json<Vec<AgentTemplateSummary>>> {
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    if !matches!(
        space.kind,
        SpaceKind::Team | SpaceKind::Project | SpaceKind::Personal
    ) {
        return Err(AppError::BadRequest(
            "agent templates require a team, project or personal space".into(),
        ));
    }
    // Discovery uses the pod's public catalog; no caller can opt into hidden agents.
    // Neither discovery nor template checks retain a SQL connection/transaction.
    let catalogs = available_catalogs(&s.agent_catalog).await?;
    let mut usable = BTreeMap::new();
    for catalog in &catalogs {
        let ids = enablement::usable_capability_ids(&s.pool, &space, &catalog.runtime_id).await?;
        usable.insert(catalog.runtime_id.clone(), ids);
    }
    let managed_offers =
        crate::mcp_connections::available_offers(&s.pool, space.organization).await?;
    let managed_offers = &managed_offers;
    let authorization_pool = &s.pool;
    let space = &space;
    let usable = &usable;
    let policy = enablement::Policy::load_for_space(&s.pool, space).await?;
    let policy = &policy;
    let items: Vec<Option<AgentTemplateSummary>> =
        futures::stream::iter(catalogs.into_iter().flat_map(|catalog| {
            let runtime = catalog.runtime_id;
            catalog
                .templates
                .into_iter()
                .map(move |template| (runtime.clone(), template))
        }))
        .map(|(runtime, template)| async move {
            let id = template_id(space.organization, &runtime, &template.template_agent_id);
            if !authorization::can_use_agent(authorization_pool, id, space).await? {
                return Ok(None);
            }
            let usable = usable.get(&runtime);
            let allowed = |id: &str| usable.is_some_and(|ids| ids.contains(id));
            let Some(mut summary) = template_summary(id, runtime, &template)? else {
                return Ok(None);
            };
            crate::mcp_connections::extend_template(&mut summary, managed_offers);
            // Offers the space may not use are neither proposed nor preselected.
            summary.available_capabilities.retain(|entry| {
                entry
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(allowed)
            });
            if !summary.supports_capabilities
                && summary.default_capability_ids.iter().any(|id| !allowed(id))
            {
                summary.status = AgentTemplateStatus::DependencyUnavailable;
            }
            summary
                .default_capability_ids
                .retain(|id| allowed(id) || !summary.supports_capabilities);
            policy.apply_required(space, &mut summary);
            Ok::<_, anyhow::Error>(Some(summary))
        })
        .buffered(READ_CONCURRENCY)
        .try_collect()
        .await?;
    Ok(axum::Json(items.into_iter().flatten().collect()))
}

#[utoipa::path(
    get, path = "/organizations/{organization_id}/agents",
    params(("organization_id" = uuid::Uuid, Path)),
    responses(
        (status = 200, body = [AgentEnablement]),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody)
    )
)]
async fn organization_agents(
    axum::extract::State(s): axum::extract::State<crate::api::AppState>,
    crate::onboarding::AdmittedUser(user): crate::onboarding::AdmittedUser,
    crate::extract::ApiPath(organization_id): crate::extract::ApiPath<uuid::Uuid>,
) -> crate::error::AppResult<axum::Json<Vec<AgentEnablement>>> {
    authorization::authorize_organization(&s.pool, &user.uid, organization_id, Permission::Manage)
        .await?;
    let mut items = project(
        organization_id,
        available_catalogs(&s.agent_catalog).await?,
        &crate::mcp_connections::available_offers(&s.pool, organization_id).await?,
    )?;
    for item in &mut items {
        item.default_on =
            authorization::agent_default_on(&s.pool, organization_id, item.id).await?;
    }
    Ok(axum::Json(items))
}

#[utoipa::path(
    put, path = "/organizations/{organization_id}/agents/{agent_id}/default-on",
    params(("organization_id" = Uuid, Path), ("agent_id" = Uuid, Path)),
    request_body = SetDefaultOnRequest,
    responses(
        (status = 200, body = AgentDefaultOnResult),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn set_organization_agent_default(
    axum::extract::State(s): axum::extract::State<crate::api::AppState>,
    crate::onboarding::AdmittedUser(user): crate::onboarding::AdmittedUser,
    crate::extract::ApiPath((organization_id, agent_id)): crate::extract::ApiPath<(Uuid, Uuid)>,
    crate::extract::ApiJson(body): crate::extract::ApiJson<SetDefaultOnRequest>,
) -> AppResult<axum::Json<AgentDefaultOnResult>> {
    authorization::authorize_organization(&s.pool, &user.uid, organization_id, Permission::Manage)
        .await?;
    // Revocation is an idempotent SQL decision, independent of runtime availability.
    // Enabling still requires a current advertised template, outside the transaction.
    let item = if body.default_on {
        let (runtime_id, template) =
            find_template(&s.agent_catalog, organization_id, agent_id).await?;
        project(
            organization_id,
            vec![RuntimeCatalog {
                runtime_id,
                templates: vec![template],
            }],
            &crate::mcp_connections::available_offers(&s.pool, organization_id).await?,
        )?
        .pop()
    } else {
        None
    };
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(organization_id),
        Permission::Manage,
    )
    .await?;
    if let Some(item) = item {
        // Read under the organization lock, which offer default-off also takes.
        let policy = enablement::Policy::load(&mut *tx, organization_id).await?;
        if let Some(missing) = item
            .default_capability_ids
            .iter()
            .find(|id| !policy.default_on(enablement::selection_source(&item.runtime_id, id), id))
        {
            return Err(AppError::problem(
                axum::http::StatusCode::CONFLICT,
                "agent_dependencies_unavailable",
                format!("Tool dependency {missing} is not enabled in this organization."),
            ));
        }
    }
    let changed =
        authorization::set_agent_default_on(&mut tx, organization_id, agent_id, body.default_on)
            .await?;
    tx.commit().await?;
    if changed {
        tracing::info!(target: "fred.security.audit", audit_event="agent.default_changed",
            actor_uid=%user.uid, organization_id=%organization_id, agent_id=%agent_id,
            default_on=body.default_on, "Organization agent default changed");
    }
    Ok(axum::Json(AgentDefaultOnResult {
        capability_id: agent_id,
        default_on: body.default_on,
    }))
}

pub(crate) fn catalog_client() -> Result<reqwest::Client> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let _ = CLIENT.set(client.clone());
    Ok(client)
}

async fn fetch_runtime_templates(
    client: &reqwest::Client,
    source: &RuntimeCatalogSource,
) -> Result<Vec<RuntimeTemplate>> {
    let response = client
        .get(format!(
            "{}/agents/templates",
            source.base_url.trim_end_matches('/')
        ))
        .send()
        .await
        .with_context(|| format!("runtime {} is unreachable", source.runtime_id))?;
    // Retain the HTTP status as a typed cause: edit fallback must not hide a denial.
    response.error_for_status_ref().with_context(|| {
        format!(
            "runtime {} returned HTTP {} while listing templates",
            source.runtime_id,
            response.status()
        )
    })?;
    ensure!(
        response.status().is_success(),
        "runtime {} returned HTTP {} while listing templates",
        source.runtime_id,
        response.status()
    );
    response
        .json::<Vec<RuntimeTemplate>>()
        .await
        .with_context(|| format!("runtime {} returned invalid templates", source.runtime_id))
}

/// Native discovery is immediate; external sources are independent and bounded.
fn catalog_results(
    config: &PlatformConfig,
) -> Result<impl futures::Stream<Item = Result<RuntimeCatalog>> + '_> {
    let client = catalog_client()?;
    let external = futures::stream::iter(
        config
            .runtime_catalog_sources
            .iter()
            .filter(|source| source.enabled),
    )
    .map(move |source| {
        let client = client.clone();
        async move {
            Ok(RuntimeCatalog {
                runtime_id: source.runtime_id.clone(),
                templates: fetch_runtime_templates(&client, source).await?,
            })
        }
    })
    .buffer_unordered(READ_CONCURRENCY);
    Ok(futures::stream::iter([Ok(native_catalog())]).chain(external))
}

/// Operator discovery stays strict: its JSON output must be a complete inventory.
/// Expects a configuration accepted by [`PlatformConfig::validate`].
pub async fn discover(config: &PlatformConfig) -> Result<Vec<RuntimeCatalog>> {
    catalog_results(config)?.try_collect().await
}

/// UI catalogs retain healthy sources; omitted sources remain explicit in server logs.
async fn available_catalogs(config: &PlatformConfig) -> Result<Vec<RuntimeCatalog>> {
    let results = catalog_results(config)?;
    futures::pin_mut!(results);
    let mut catalogs = Vec::new();
    while let Some(result) = results.next().await {
        match result {
            Ok(catalog) => catalogs.push(catalog),
            // The outer message identifies the source without exposing its URL.
            Err(error) => tracing::warn!(error = %error, "Runtime omitted from agent catalog"),
        }
    }
    Ok(catalogs)
}

fn catalog_error(error: anyhow::Error) -> AppError {
    let denied = error.chain().any(|cause| {
        cause
            .downcast_ref::<reqwest::Error>()
            .and_then(reqwest::Error::status)
            .is_some_and(|status| matches!(status.as_u16(), 401 | 403))
    });
    if denied {
        AppError::Forbidden
    } else {
        AppError::Unavailable("runtime template catalog unavailable".into())
    }
}

/// UUIDs are derived, not reversible: only a matching live template proves provenance.
async fn find_template(
    config: &PlatformConfig,
    organization: Uuid,
    requested_id: Uuid,
) -> AppResult<(String, RuntimeTemplate)> {
    let results = catalog_results(config)?;
    futures::pin_mut!(results);
    let mut failure = AppError::NotFound;
    while let Some(result) = results.next().await {
        match result {
            Ok(catalog) => {
                for template in catalog.templates {
                    if template_id(
                        organization,
                        &catalog.runtime_id,
                        &template.template_agent_id,
                    ) == requested_id
                    {
                        return Ok((catalog.runtime_id, template));
                    }
                }
            }
            Err(error) => {
                tracing::warn!(error = %error, "Runtime unavailable during template lookup");
                if !matches!(failure, AppError::Forbidden) {
                    failure = catalog_error(error);
                }
            }
        }
    }
    Err(failure)
}

/// Refresh only the saved source, reusing discovery and its visibility rules.
/// Missing/unavailable catalogs can fall back for tuning edits, never for capabilities.
pub(crate) async fn editable_template(
    pool: &sqlx::PgPool,
    config: &PlatformConfig,
    organization: Uuid,
    runtime_id: &str,
    agent_id: &str,
) -> AppResult<Option<AgentTemplateSummary>> {
    let templates = if runtime_id == NATIVE_RUNTIME_ID {
        native_catalog().templates
    } else {
        let Some(source) = config
            .runtime_catalog_sources
            .iter()
            .find(|source| source.enabled && source.runtime_id == runtime_id)
        else {
            return Ok(None);
        };
        fetch_runtime_templates(&catalog_client()?, source)
            .await
            .map_err(catalog_error)?
    };
    let Some(template) = templates
        .iter()
        .find(|template| template.template_agent_id == agent_id)
    else {
        return Ok(None);
    };
    let id = template_id(organization, runtime_id, agent_id);
    let mut summary =
        template_summary(id, runtime_id.to_owned(), template)?.ok_or(AppError::NotFound)?;
    // Catalog quarantine must not turn declared dependencies into an inactive selection.
    if let Some(defaults) = template.metadata.get("default_capability_ids") {
        summary.default_capability_ids = serde_json::from_value(defaults.clone())
            .context("invalid template capability defaults")?;
        if summary
            .default_capability_ids
            .iter()
            .any(|id| id.starts_with("managed-mcp:"))
        {
            return Err(
                anyhow::anyhow!("a pod cannot preselect centrally managed MCP offers").into(),
            );
        }
    }
    if summary.supports_managed_mcp {
        crate::mcp_connections::extend_template(
            &mut summary,
            &crate::mcp_connections::available_offers(pool, organization).await?,
        );
    }
    Ok(Some(summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::StatusCode, response::Redirect, routing::get};
    use serde_json::json;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    fn source(runtime_id: &str, base_url: &str) -> RuntimeCatalogSource {
        RuntimeCatalogSource {
            runtime_id: runtime_id.into(),
            base_url: base_url.into(),
            public_base_url: None,
            enabled: true,
        }
    }

    fn platform(runtime_catalog_sources: Vec<RuntimeCatalogSource>) -> PlatformConfig {
        PlatformConfig {
            runtime_catalog_sources,
            ..Default::default()
        }
    }

    async fn runtime() -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
        let disabled_hits = Arc::new(AtomicUsize::new(0));
        let hits = disabled_hits.clone();
        let app = Router::new()
            .route(
                "/ok/agents/templates",
                get(|| async {
                    Json(json!([{
                        "template_agent_id": "georges",
                        "title": "Georges",
                        "description": "Generalist",
                        "kind": "react",
                        "max_chat_input_chars": 20000,
                        "default_tuning": {"fields": []}
                    }]))
                }),
            )
            .route(
                "/failing/agents/templates",
                get(|| async { StatusCode::INTERNAL_SERVER_ERROR }),
            )
            .route(
                "/stalled/agents/templates",
                get(|| async { std::future::pending::<StatusCode>().await }),
            )
            .route(
                "/denied/agents/templates",
                get(|| async { StatusCode::FORBIDDEN }),
            )
            .route(
                "/malformed/agents/templates",
                get(|| async { Json(json!([{"template_agent_id": "x"}])) }),
            )
            .route(
                "/redirect/agents/templates",
                get(|| async { Redirect::temporary("/ok/agents/templates") }),
            )
            .route(
                "/disabled/agents/templates",
                get(move || {
                    hits.fetch_add(1, Ordering::SeqCst);
                    async { Json(json!([])) }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (base, disabled_hits, task)
    }

    #[test]
    fn process_agents_use_the_generalist_template_only() {
        let template = |id: &str, kind: &str| RuntimeTemplate {
            template_agent_id: id.into(),
            title: id.into(),
            description: String::new(),
            kind: kind.into(),
            public_version: None,
            metadata: BTreeMap::new(),
        };
        let catalog = |templates| RuntimeCatalog {
            runtime_id: "fred-agents".into(),
            templates,
        };
        let mixed = catalog(vec![
            template("custom", "react"),
            template("fred.github.deep_assistant", "deep"),
            template(PROCESS_AGENT_TEMPLATE, "react"),
        ]);
        assert_eq!(
            process_template_in(&mixed).map(|t| t.template_agent_id.as_str()),
            Some(PROCESS_AGENT_TEMPLATE)
        );
        // Another editable ReAct template is no fallback.
        let without = catalog(vec![template("custom", "react")]);
        assert!(process_template_in(&without).is_none());
    }

    #[test]
    fn validation_names_the_rejected_source_without_echoing_its_url() {
        for (sources, expected) in [
            (
                vec![source("", "http://h")],
                "runtime_id \"\" must be nonblank",
            ),
            (
                vec![source(" a ", "http://h")],
                "runtime_id \" a \" must be",
            ),
            (
                vec![source("a", "http://h"), source("a", "http://h")],
                "runtime_id a is duplicated",
            ),
            (vec![source("b", "not a url")], "runtime b base_url"),
            (vec![source("b", "ftp://h")], "runtime b base_url"),
            (vec![source("b", "http://u:p@h")], "runtime b base_url"),
            (vec![source("b", "http://h/?q")], "runtime b base_url"),
            (vec![source("b", "http://h/#f")], "runtime b base_url"),
        ] {
            let error = format!("{:#}", platform(sources).validate().unwrap_err());
            assert!(error.contains(expected), "{error}");
            assert!(!error.contains("u:p"), "{error}");
        }
        platform(vec![source("a", "https://h/fred/agents/v2/")])
            .validate()
            .unwrap();
    }

    #[test]
    fn reserved_runtime_sources_cannot_be_configured_even_when_disabled() {
        for id in [
            NATIVE_RUNTIME_ID,
            crate::mcp_connections::SOURCE_ID,
            crate::applications::SOURCE_ID,
        ] {
            let mut reserved = source(id, "http://localhost");
            reserved.enabled = false;
            assert!(
                platform(vec![reserved])
                    .validate()
                    .unwrap_err()
                    .to_string()
                    .contains("reserved")
            );
        }
    }

    #[tokio::test]
    async fn enrollment_and_lists_keep_healthy_sources_when_another_fails() {
        let (base, _, task) = runtime().await;
        let organization = Uuid::new_v4();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://unused:unused@localhost/unused")
            .unwrap();
        for failed in ["failing", "malformed", "redirect", "denied"] {
            let config = platform(vec![
                source("b", &format!("{base}/{failed}")),
                source("a", &format!("{base}/ok")),
            ]);
            let catalogs = available_catalogs(&config).await.unwrap();
            assert_eq!(catalogs.len(), 2);
            assert!(catalogs.iter().any(|catalog| catalog.runtime_id == "a"));
            let (summary, tuning) = enrollable_template(
                &pool,
                &config,
                organization,
                template_id(organization, "a", "georges"),
            )
            .await
            .unwrap();
            assert_eq!(summary.source_runtime_id, "a");
            assert_eq!(tuning, json!({"fields": []}));
            let error = find_template(&config, organization, Uuid::new_v4())
                .await
                .unwrap_err();
            if failed == "denied" {
                assert!(matches!(error, AppError::Forbidden));
            } else {
                assert!(matches!(error, AppError::Unavailable(_)));
            }
        }
        assert!(matches!(
            find_template(
                &platform(vec![source("a", &format!("{base}/ok"))]),
                organization,
                Uuid::new_v4()
            )
            .await,
            Err(AppError::NotFound)
        ));
        task.abort();
    }

    #[tokio::test]
    async fn template_lookup_does_not_wait_for_an_unrelated_stalled_source() {
        let (base, _, task) = runtime().await;
        let organization = Uuid::new_v4();
        let config = platform(vec![
            source("stalled", &format!("{base}/stalled")),
            source("healthy", &format!("{base}/ok")),
        ]);
        let (runtime, _) = tokio::time::timeout(
            Duration::from_secs(2),
            find_template(
                &config,
                organization,
                template_id(organization, "healthy", "georges"),
            ),
        )
        .await
        .expect("healthy template must not wait for the other pod's timeout")
        .unwrap();
        assert_eq!(runtime, "healthy");
        let config = platform(vec![
            source("denied", &format!("{base}/denied")),
            source("failing", &format!("{base}/failing")),
        ]);
        assert!(matches!(
            find_template(&config, organization, Uuid::new_v4()).await,
            Err(AppError::Forbidden)
        ));
        task.abort();
    }

    #[tokio::test]
    async fn native_enrollment_does_not_contact_external_sources() {
        let (base, hits, task) = runtime().await;
        let config = platform(vec![source("external", &format!("{base}/disabled"))]);
        let organization = Uuid::new_v4();
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://unused:unused@localhost/unused")
            .unwrap();
        let (summary, _) = enrollable_template(
            &pool,
            &config,
            organization,
            template_id(
                organization,
                NATIVE_RUNTIME_ID,
                fred_rust_agent::DEFINITION.id,
            ),
        )
        .await
        .unwrap();
        assert_eq!(summary.source_runtime_id, NATIVE_RUNTIME_ID);
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        task.abort();
    }

    #[tokio::test]
    async fn discovery_groups_enabled_sources_and_fails_on_any_source_error() {
        let (base, disabled_hits, task) = runtime().await;
        let ok = source("a", &format!("{base}/ok/"));
        let mut disabled = source("off", &format!("{base}/disabled"));
        disabled.enabled = false;

        let catalogs = discover(&platform(vec![ok.clone(), disabled]))
            .await
            .unwrap();
        assert_eq!(catalogs.len(), 2);
        assert_eq!(catalogs[0].runtime_id, NATIVE_RUNTIME_ID);
        assert_eq!(catalogs[1].runtime_id, "a");
        assert_eq!(catalogs[1].templates[0].template_agent_id, "georges");
        assert_eq!(
            catalogs[1].templates[0].metadata["max_chat_input_chars"],
            20000
        );
        assert_eq!(disabled_hits.load(Ordering::SeqCst), 0);

        for (path, expected) in [
            ("failing", "runtime b returned HTTP 500"),
            ("malformed", "runtime b returned invalid templates"),
            ("redirect", "runtime b returned HTTP 307"),
        ] {
            let failing = source("b", &format!("{base}/{path}"));
            let error = discover(&platform(vec![ok.clone(), failing]))
                .await
                .unwrap_err();
            assert!(error.to_string().contains(expected), "{error:#}");
        }
        task.abort();
    }

    #[tokio::test]
    async fn unreachable_runtime_keeps_its_cause() {
        let error = discover(&platform(vec![source("c", "http://127.0.0.1:1")]))
            .await
            .unwrap_err();
        assert!(
            format!("{error:#}").starts_with("runtime c is unreachable: "),
            "{error:#}"
        );
    }
}
