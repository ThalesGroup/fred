// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Space-scoped instance management, without execution admission.

use std::collections::BTreeMap;

use anyhow::Context;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agents::{self, enablement::usable_capability_ids},
    api::AppState,
    authorization,
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery, present},
    model_catalog::instance::{self as models, ModelOfferKey, ModelOptions, SavedModelSettings},
    onboarding::AdmittedUser,
    spaces,
};

use super::{
    AgentInstance, CreateAgentInstanceRequest, PAGE_SIZE, TuningValue, instance_write_error,
    prepare_create, require_instance_space, save_created, tuning,
};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateAgentInstanceRequest {
    /// Omitted/null preserves the choice. Personal instances stay private.
    pub discoverable: Option<bool>,
    pub powerpoint: Option<crate::capability_preparation::FileChange>,
    pub word_template: Option<crate::documents::powerpoint::word::LibraryChange>,
    /// Omitted/null metadata leaves the saved value unchanged.
    /// A new display name must remain unique within the space, ignoring case.
    #[schema(min_length = 1, max_length = 255)]
    pub display_name: Option<String>,
    /// An empty string is an explicit description.
    #[schema(max_length = 500)]
    pub description: Option<String>,
    #[schema(min_length = 1, max_length = 255)]
    pub role: Option<String>,
    #[schema(min_length = 1)]
    pub usage_statement: Option<String>,
    /// True records the caller as the Engagement's reviewer, at the server time;
    /// false withdraws the review and disables the agent. A changed
    /// `usage_statement` without true clears the review and disables the agent.
    /// Enabling an agent whose Engagement is not reviewed is refused with 409.
    pub usage_validated: Option<bool>,
    /// Omitted keeps the saved list; [] clears it; same rules as on creation.
    #[schema(max_items = 3)]
    pub starter_prompts: Option<Vec<String>>,
    /// Omitted keeps the saved mode.
    pub starter_prompts_auto: Option<bool>,
    pub status: Option<AgentInstanceStatus>,
    /// Omitted keeps values; null/{} clears them; an object replaces known values.
    #[serde(default, deserialize_with = "present")]
    pub tuning_field_values: Option<Option<BTreeMap<String, TuningValue>>>,
    /// Omitted keeps selection; null resolves current defaults; [] selects none.
    #[serde(default, deserialize_with = "present")]
    pub capability_ids: Option<Option<Vec<String>>>,
    /// Omitted keeps config for an unchanged selection; null resets selected config.
    #[serde(default, deserialize_with = "present")]
    pub capability_config_values: Option<Option<BTreeMap<String, BTreeMap<String, Value>>>>,
    /// Omitted keeps; null clears; a key sets a current M2-admissible recommendation.
    #[serde(default, deserialize_with = "present")]
    pub recommended_model: Option<Option<ModelOfferKey>>,
    /// Omitted keeps; null/{} resets; an object replaces all three overrides.
    #[serde(default, deserialize_with = "present")]
    pub model_options: Option<Option<ModelOptions>>,
}

#[derive(Serialize, ToSchema)]
pub struct ManagedAgentInstanceSummary {
    pub discoverable: bool,
    pub configuration_revision: i64,
    pub preparation_state: String,
    #[schema(required = true)]
    pub preparation_error: Option<String>,
    pub agent_instance_id: Uuid,
    pub space_id: Uuid,
    pub template_id: Uuid,
    pub source_runtime_id: String,
    pub source_agent_id: String,
    pub logical_name: String,
    pub display_name: String,
    pub description: Option<String>,
    pub role: String,
    pub usage_statement: String,
    /// The person who reviewed the Engagement; null with a review time means the
    /// agent predates the review.
    #[schema(required = true)]
    pub usage_validated_by: Option<String>,
    pub usage_validated_by_name: Option<String>,
    /// Null until a person reviews the Engagement; the agent cannot be enabled before.
    #[schema(required = true)]
    pub usage_validated_at: Option<DateTime<Utc>>,
    pub starter_prompts: Vec<String>,
    /// The creation assistant rewrites the starter prompts when the agent is saved.
    pub starter_prompts_auto: bool,
    pub recommended_model: Option<ModelOfferKey>,
    /// Absent on pre-M3 records means no overrides, just like {}.
    pub model_options: Option<ModelOptions>,
    /// Operator state only, not runtime availability.
    pub status: AgentInstanceStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub created_by: String,
    pub updated_by: String,
    pub created_by_name: Option<String>,
    pub updated_by_name: Option<String>,
    pub tuning_field_values: BTreeMap<String, Value>,
    pub selected_capability_ids: Option<Vec<String>>,
    /// Canonical names of selected managed MCP offers, including withdrawn offers.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    #[schema(required = false)]
    pub selected_capability_names: BTreeMap<String, String>,
    pub capability_config: BTreeMap<String, BTreeMap<String, Value>>,
}

/// Resolve one page's authors together, outside SQL transactions. Missing profiles are display data only.
async fn resolve_authors(s: &AppState, items: &mut [ManagedAgentInstanceSummary]) {
    let subjects = items
        .iter()
        .flat_map(|item| {
            [item.created_by.clone(), item.updated_by.clone()]
                .into_iter()
                .chain(item.usage_validated_by.clone())
        })
        .collect();
    let names = async {
        crate::api::organization_directory(s)?
            .display_names(subjects)
            .await
    };
    let names = names.await.unwrap_or_else(|_| {
        tracing::warn!("Agent author names unavailable");
        Default::default()
    });
    for item in items {
        item.created_by_name = names.get(&item.created_by).cloned();
        item.updated_by_name = names.get(&item.updated_by).cloned();
        item.usage_validated_by_name = item
            .usage_validated_by
            .as_ref()
            .and_then(|subject| names.get(subject).cloned());
    }
}

#[derive(Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AgentInstanceStatus {
    Enabled,
    Disabled,
}

pub(crate) fn record_to_summary(
    record: AgentInstance,
    managed_offers: &[agents::catalog::StoredCapability],
) -> AppResult<ManagedAgentInstanceSummary> {
    #[derive(Deserialize)]
    struct SavedTuning {
        role: String,
        #[serde(default)]
        usage_statement: String,
        #[serde(default)]
        starter_prompts: Vec<String>,
        starter_prompts_auto: Option<bool>,
        recommended_model: Option<ModelOfferKey>,
        model_options: Option<ModelOptions>,
        #[serde(default)]
        values: BTreeMap<String, Value>,
        selected_capability_ids: Option<Vec<String>>,
        #[serde(default)]
        capability_config: BTreeMap<String, BTreeMap<String, Value>>,
    }
    let tuning: SavedTuning =
        serde_json::from_value(record.tuning.0).context("invalid saved agent tuning")?;
    let selected_capability_names = managed_offers
        .iter()
        .filter(|offer| {
            tuning
                .selected_capability_ids
                .as_ref()
                .is_some_and(|ids| ids.contains(&offer.capability_id))
        })
        .filter_map(|offer| {
            offer
                .descriptor
                .get("name")
                .and_then(Value::as_str)
                .map(|name| (offer.capability_id.clone(), name.to_owned()))
        })
        .collect();
    Ok(ManagedAgentInstanceSummary {
        discoverable: record.discoverable,
        selected_capability_names,
        created_by_name: None,
        updated_by_name: None,
        configuration_revision: record.configuration_revision,
        preparation_state: record.preparation_state,
        preparation_error: record.preparation_error,
        agent_instance_id: record.agent_instance_id,
        space_id: record.space_id,
        template_id: record.template_id,
        source_runtime_id: record.source_runtime_id,
        source_agent_id: record.source_agent_id,
        logical_name: record.logical_name,
        display_name: record.display_name,
        description: record.description,
        role: tuning.role,
        usage_statement: tuning.usage_statement,
        usage_validated_by: record.usage_validated_by,
        usage_validated_by_name: None,
        usage_validated_at: record.usage_validated_at,
        // Agents saved before the mode existed: those without prompts get them generated.
        starter_prompts_auto: tuning
            .starter_prompts_auto
            .unwrap_or(tuning.starter_prompts.is_empty()),
        starter_prompts: tuning.starter_prompts,
        recommended_model: tuning.recommended_model,
        model_options: tuning.model_options,
        status: if record.enabled {
            AgentInstanceStatus::Enabled
        } else {
            AgentInstanceStatus::Disabled
        },
        created_at: record.created_at,
        updated_at: record.updated_at,
        created_by: record.created_by,
        updated_by: record.updated_by,
        tuning_field_values: tuning.values,
        selected_capability_ids: tuning.selected_capability_ids,
        capability_config: tuning.capability_config,
    })
}

pub fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(create_agent_instance))
        .routes(utoipa_axum::routes!(list_agent_instances))
        .routes(utoipa_axum::routes!(list_inherited_agent_instances))
        .routes(utoipa_axum::routes!(list_team_agent_candidates))
        .routes(utoipa_axum::routes!(add_team_agent, remove_team_agent))
        .routes(utoipa_axum::routes!(get_agent_instance))
        .routes(utoipa_axum::routes!(update_agent_instance))
        .routes(utoipa_axum::routes!(delete_agent_instance))
        .merge(super::dictation::routes())
        .merge(super::runtime::routes())
        .merge(super::preparation::routes())
}

#[utoipa::path(
    post, path = "/spaces/{space_id}/agent-instances",
    params(("space_id" = Uuid, Path)),
    request_body = CreateAgentInstanceRequest,
    responses(
        (status = 201, body = ManagedAgentInstanceSummary),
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
async fn create_agent_instance(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    headers: HeaderMap,
    ApiJson(mut body): ApiJson<CreateAgentInstanceRequest>,
) -> AppResult<(StatusCode, Json<ManagedAgentInstanceSummary>)> {
    let (instance, template) = prepare_create(
        &s,
        &user,
        space_id,
        headers.get(header::AUTHORIZATION),
        &mut body,
    )
    .await?;
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    let record = save_created(
        &mut tx,
        &user,
        &space,
        &instance,
        &template,
        body.powerpoint.as_ref(),
        body.word_template.as_ref(),
    )
    .await?;
    let managed_offers = agents::catalog::capabilities(
        &mut *tx,
        crate::mcp_connections::SOURCE_ID,
        space.organization,
    )
    .await?;
    let mut record = record;
    super::refresh_readiness(
        &mut tx,
        &space,
        std::slice::from_mut(&mut record),
        Some(&template),
    )
    .await?;
    let mut summary = record_to_summary(record, &managed_offers)?;
    tx.commit().await?;
    resolve_authors(&s, std::slice::from_mut(&mut summary)).await;
    Ok((StatusCode::CREATED, Json(summary)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentQuery {
    after: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct AgentInstancePage {
    /// Authorized instances in immutable logical-name order; at most 100 rows.
    #[schema(max_items = 100)]
    pub items: Vec<ManagedAgentInstanceSummary>,
    /// Follow until null. Pages are current reads, not a snapshot.
    #[schema(required = true)]
    pub next_cursor: Option<String>,
}

#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-instances",
    params(("space_id" = Uuid, Path), ("after" = Option<String>, Query, description = "Previous page cursor")),
    responses(
        (status = 200, body = AgentInstancePage),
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
async fn list_agent_instances(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<AgentQuery>,
) -> AppResult<Json<AgentInstancePage>> {
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, &user.uid, space_id, Permission::Read).await?;
    require_instance_space(space.kind)?;
    if query
        .after
        .as_deref()
        .is_some_and(|name| !crate::domain::valid_logical_name(name))
    {
        return Err(AppError::BadRequest("invalid agent catalog cursor".into()));
    }
    let mut records = super::list_by_space(&mut *tx, &space, query.after.as_deref()).await?;
    let next_cursor = if records.len() > PAGE_SIZE {
        records.truncate(PAGE_SIZE);
        records.last().map(|record| record.logical_name.clone())
    } else {
        None
    };
    super::refresh_readiness(&mut tx, &space, &mut records, None).await?;
    let managed_offers = agents::catalog::capabilities(
        &mut *tx,
        crate::mcp_connections::SOURCE_ID,
        space.organization,
    )
    .await?;
    let mut items = records
        .into_iter()
        .map(|record| record_to_summary(record, &managed_offers))
        .collect::<AppResult<Vec<_>>>()?;
    tx.commit().await?;
    resolve_authors(&s, &mut items).await;
    Ok(Json(AgentInstancePage { items, next_cursor }))
}

#[derive(Serialize, ToSchema)]
pub struct InheritedAgentInstances {
    /// Enabled instances of readable ancestor spaces, nearest ancestor first; at most 100 rows.
    /// A project lists only the team agents it added.
    #[schema(max_items = 100)]
    pub items: Vec<ManagedAgentInstanceSummary>,
}

#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-instances/inherited",
    params(("space_id" = Uuid, Path)),
    responses(
        (status = 200, body = InheritedAgentInstances),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn list_inherited_agent_instances(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<InheritedAgentInstances>> {
    inherited(&s, &user.uid, space_id, Permission::Read, false)
        .await
        .map(Json)
}

/// Enabled team agents the project has not added yet, for a person who may add them.
#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-instances/inherited/candidates",
    params(("space_id" = Uuid, Path)),
    responses(
        (status = 200, body = InheritedAgentInstances),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn list_team_agent_candidates(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<InheritedAgentInstances>> {
    inherited(&s, &user.uid, space_id, Permission::Write, true)
        .await
        .map(Json)
}

/// Adds a team agent to the project; the same right as creating an agent there.
#[utoipa::path(
    put, path = "/spaces/{space_id}/agent-instances/inherited/{agent_instance_id}",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path)),
    responses(
        (status = 204),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn add_team_agent(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    super::link_to_project(&mut tx, &user.uid, &space, agent_instance_id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Removes a team agent from the project; the agent stays in its team.
#[utoipa::path(
    delete, path = "/spaces/{space_id}/agent-instances/inherited/{agent_instance_id}",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path)),
    responses(
        (status = 204),
        (status = 400, body = crate::error::ErrorBody),
        (status = 401, body = crate::error::ErrorBody),
        (status = 403, body = crate::error::ErrorBody),
        (status = 404, body = crate::error::ErrorBody),
        (status = 409, body = crate::error::ErrorBody),
        (status = 500, body = crate::error::ErrorBody),
        (status = 503, body = crate::error::ErrorBody)
    )
)]
async fn remove_team_agent(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    super::unlink_from_project(&mut tx, &space, agent_instance_id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Ancestor agents of the space (a project's linked or candidate team agents).
async fn inherited(
    s: &AppState,
    subject: &str,
    space_id: Uuid,
    permission: Permission,
    candidates: bool,
) -> AppResult<InheritedAgentInstances> {
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, subject, space_id, permission).await?;
    if candidates {
        super::require_project(&space)?;
    }
    require_instance_space(space.kind)?;
    // Path is ancestors then self; only ancestors the person can read cascade down.
    let ancestors = &space.path[..space.path.len().saturating_sub(1)];
    let readable = authorization::readable_path(&mut *tx, subject, ancestors, None).await?;
    if readable.is_empty() {
        return Ok(InheritedAgentInstances { items: Vec::new() });
    }
    let mut records = super::list_inherited(&mut *tx, &readable, &space, candidates).await?;
    super::refresh_readiness(&mut tx, &space, &mut records, None).await?;
    let managed_offers = agents::catalog::capabilities(
        &mut *tx,
        crate::mcp_connections::SOURCE_ID,
        space.organization,
    )
    .await?;
    let mut items = records
        .into_iter()
        .map(|record| record_to_summary(record, &managed_offers))
        .collect::<AppResult<Vec<_>>>()?;
    tx.commit().await?;
    resolve_authors(s, &mut items).await;
    Ok(InheritedAgentInstances { items })
}

#[utoipa::path(
    get, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path)),
    responses(
        (status = 200, body = ManagedAgentInstanceSummary),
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
async fn get_agent_instance(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<ManagedAgentInstanceSummary>> {
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let space = authorization::authorize(&mut *tx, &user.uid, space_id, Permission::Read).await?;
    require_instance_space(space.kind)?;
    let record = super::get_for_space(&mut *tx, space_id, agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !authorization::can_use_agent(&mut *tx, record.template_id, &space).await? {
        return Err(AppError::NotFound);
    }
    let managed_offers = agents::catalog::capabilities(
        &mut *tx,
        crate::mcp_connections::SOURCE_ID,
        space.organization,
    )
    .await?;
    let mut record = record;
    super::refresh_readiness(&mut tx, &space, std::slice::from_mut(&mut record), None).await?;
    let mut summary = record_to_summary(record, &managed_offers)?;
    tx.commit().await?;
    resolve_authors(&s, std::slice::from_mut(&mut summary)).await;
    Ok(Json(summary))
}

#[utoipa::path(
    patch, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path)),
    request_body = UpdateAgentInstanceRequest,
    responses(
        (status = 200, body = ManagedAgentInstanceSummary),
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
async fn update_agent_instance(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
    headers: HeaderMap,
    ApiJson(mut body): ApiJson<UpdateAgentInstanceRequest>,
) -> AppResult<Json<ManagedAgentInstanceSummary>> {
    // An effective edit preserves a failed analysis when its input file is unchanged.
    // A no-op PATCH (in particular {}) explicitly retries failure without changing
    // saved configuration; pending/ready preparations are retained, including on replay.
    let space = authorization::authorize(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_instance_space(space.kind)?;
    let record = super::get_for_space(&s.pool, space_id, agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !authorization::can_use_agent(&s.pool, record.template_id, &space).await? {
        return Err(AppError::NotFound);
    }
    tuning::validate_update_request(&mut body)?;
    let changes_capabilities =
        body.capability_ids.is_some() || body.capability_config_values.is_some();
    // Discovery and pod validation run before the lock, without retaining a SQL connection.
    let mut template = if body.tuning_field_values.is_some() || changes_capabilities {
        match agents::editable_template(
            &s.pool,
            &s.agent_catalog,
            space.organization,
            &record.source_runtime_id,
            &record.source_agent_id,
        )
        .await
        {
            Ok(template) => template,
            Err(AppError::Unavailable(_)) if !changes_capabilities => {
                tracing::warn!("agent edit uses saved tuning fields: catalog unavailable");
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    if let Some(template) = &mut template {
        agents::enablement::Policy::load_for_space(&s.pool, &space)
            .await?
            .apply_required(&space, template);
    }
    let capabilities = match (&template, changes_capabilities) {
        (Some(template), true) => Some(
            tuning::validate_capability_update(
                &s.agent_catalog,
                headers.get(header::AUTHORIZATION),
                template,
                &usable_capability_ids(&s.pool, &space, &template.source_runtime_id).await?,
                &record,
                &body,
            )
            .await?,
        ),
        (None, true) => {
            return Err(AppError::Unavailable(
                "Current template catalog is required to change capability settings.".into(),
            ));
        }
        _ => None,
    };
    if let Some(change) = &body.word_template {
        crate::documents::powerpoint::word::preflight(
            &s,
            &user,
            space_id,
            Some(agent_instance_id),
            &record.source_runtime_id,
            change,
            headers.get(header::AUTHORIZATION),
        )
        .await?;
    }
    if let Some(change) = &body.powerpoint {
        let config = capabilities
            .as_ref()
            .and_then(|c| c.config.get("ppt_builder"))
            .and_then(|v| v.get("config"))
            .unwrap_or_else(|| crate::documents::powerpoint::acceptance::slice(&record.tuning.0));
        crate::documents::powerpoint::acceptance::preflight(
            &s,
            &user,
            crate::documents::powerpoint::PowerPointTarget {
                space_id,
                agent: Some(agent_instance_id),
                runtime: &record.source_runtime_id,
                capability: "ppt_builder",
                slot: 0,
            },
            change,
            config,
            headers.get(header::AUTHORIZATION),
        )
        .await?;
    }
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_instance_space(space.kind)?;
    if let Some(discoverable) = body.discoverable {
        crate::team_discovery::validate_resource_visibility(space.kind, discoverable)?;
    }
    // Lock before reading: concurrent partial edits must compose on the current row.
    sqlx::query("select agent_instance_id from agent_instance where space_id=$1 and agent_instance_id=$2 for update")
        .bind(space_id).bind(agent_instance_id).execute(&mut *tx).await?;
    let mut current = super::get_for_space(&mut *tx, space_id, agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !authorization::can_use_agent(&mut *tx, current.template_id, &space).await? {
        return Err(AppError::NotFound);
    }
    if (body.powerpoint.is_some() || body.word_template.is_some())
        && record.configuration_revision != current.configuration_revision
    {
        return Err(AppError::Conflict(
            "The agent changed during file validation; reload before saving".into(),
        ));
    }
    let previous = SavedModelSettings::read(&current.tuning.0)?;
    let new_recommendation = body
        .recommended_model
        .as_ref()
        .and_then(Option::as_ref)
        .is_some_and(|key| previous.recommended_model.as_ref() != Some(key));
    let discovery_changed = body
        .discoverable
        .is_some_and(|discoverable| discoverable != current.discoverable);
    let previous_engagement = super::engagement_text(&current.tuning.0).map(str::to_owned);
    tuning::apply_update(&mut current, &body, template.as_ref(), capabilities)?;
    super::review_engagement(
        &mut current,
        previous_engagement.as_deref(),
        body.usage_validated,
        body.status.as_ref(),
        &user.uid,
        Utc::now(),
    )?;
    if let Some(discoverable) = body.discoverable {
        current.discoverable = discoverable;
    }
    // Descriptive edits and explicit clears never depend on discovery health.
    if new_recommendation || matches!(body.model_options, Some(Some(_))) {
        models::validate_write(&mut tx, &space, &current.tuning.0, new_recommendation).await?;
    }

    if body.powerpoint.is_some() || body.word_template.is_some() {
        sqlx::query("update agent_instance set configuration_revision=configuration_revision+1 where agent_instance_id=$1")
            .bind(agent_instance_id).execute(&mut *tx).await?;
    }
    let mut record = super::update(&mut *tx, &current, &user.uid)
        .await
        .map_err(instance_write_error)?;
    let mut policy = agents::enablement::Policy::load_for_space(&mut *tx, &space).await?;
    if let Some(template) = &template {
        policy.observe_template(template);
    }
    record.tuning.0["selected_capability_ids"] = serde_json::json!(policy.effective_selection(
        &space,
        &record.source_runtime_id,
        &record.source_agent_id,
        &tuning::saved_selection(&record.tuning.0)?
    ));
    crate::documents::powerpoint::acceptance::saved_agent(
        &mut tx,
        &user,
        &record,
        body.powerpoint.as_ref(),
        // A no-op save retries a failed preparation; starter prompts keep the
        // revision but are a real change, so they never count as one.
        record.configuration_revision == current.configuration_revision
            && !discovery_changed
            && body.starter_prompts.is_none()
            && body.starter_prompts_auto.is_none()
            && body.usage_validated.is_none(),
    )
    .await?;
    crate::documents::powerpoint::word::saved_agent(
        &mut tx,
        &user,
        &record,
        body.word_template.as_ref(),
    )
    .await?;
    let record = super::get_for_space(&mut *tx, space_id, record.agent_instance_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let managed_offers = agents::catalog::capabilities(
        &mut *tx,
        crate::mcp_connections::SOURCE_ID,
        space.organization,
    )
    .await?;
    let mut record = record;
    super::refresh_readiness(
        &mut tx,
        &space,
        std::slice::from_mut(&mut record),
        template.as_ref(),
    )
    .await?;
    let mut summary = record_to_summary(record, &managed_offers)?;
    tx.commit().await?;
    resolve_authors(&s, std::slice::from_mut(&mut summary)).await;
    Ok(Json(summary))
}

#[utoipa::path(
    delete, path = "/spaces/{space_id}/agent-instances/{agent_instance_id}",
    params(("space_id" = Uuid, Path), ("agent_instance_id" = Uuid, Path)),
    responses(
        (status = 204, description = "Agent instance deleted; no CP file cleanup pending"),
        (status = 202, description = "Agent removed; original and prepared template cleanup pending"),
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
async fn delete_agent_instance(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, agent_instance_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_instance_space(space.kind)?;
    // Space editors can remove an instance even after its template is revoked.

    if !super::delete(&mut *tx, space_id, agent_instance_id).await? {
        return Err(AppError::NotFound);
    }
    let files_pending: bool = sqlx::query_scalar("select exists(select 1 from powerpoint_file where agent_instance_id=$1 and cleaned_at is null) or exists(select 1 from capability_preparation where agent_instance_id=$1 and state='obsolete' and cleaned_at is null)")
        .bind(agent_instance_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(if files_pending {
        StatusCode::ACCEPTED
    } else {
        StatusCode::NO_CONTENT
    })
}
