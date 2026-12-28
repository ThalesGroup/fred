// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A short-lived admission for a chat connection or reasoning test.

use axum::{Json, extract::State, http::header};
use fred_rust_sdk::inference::{
    EffectiveModelOptions, InferenceAdmission, InferenceSelection, ModelOfferKey,
    ModelSelectionSource, ReasoningEffort,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{ModelMetadata, instance, metadata, policy, store};
use crate::{
    api::AppState,
    authorization::{self, Delegation, RuntimeCaller},
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding,
};

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ReasoningProbeRequest {
    key: ModelOfferKey,
    source_revision: i64,
    snapshot_revision: i64,
    metadata_revision: i64,
    #[serde(default)]
    connection_only: bool,
    values: std::collections::BTreeMap<String, Value>,
}

#[derive(Serialize, ToSchema)]
struct ReasoningProbeAdmission {
    subject_id: String,
    run_id: String,
    organization_id: Uuid,
    inference: InferenceAdmission,
    metadata: ModelMetadata,
}

#[utoipa::path(operation_id="admit_reasoning_probe", post, path="/organizations/{organization_id}/models/reasoning-test/runtime",
    params(("organization_id"=Uuid,Path),("person"=String,Query),("run"=String,Query),("agent"=String,Query)),
    request_body=ReasoningProbeRequest,
    responses((status=200,body=ReasoningProbeAdmission),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),
        (status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
pub(super) async fn admit_reasoning_probe(
    State(s): State<AppState>,
    RuntimeCaller(caller): RuntimeCaller,
    ApiPath(organization): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<Delegation>,
    ApiJson(input): ApiJson<ReasoningProbeRequest>,
) -> AppResult<impl axum::response::IntoResponse> {
    if query.agent.as_deref() != Some("model-reasoning-test") || query.person.is_none() {
        return Err(AppError::Forbidden);
    }
    let subject = query.subject(&s, &caller)?;
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    onboarding::require_accepted(&mut *tx, s.onboarding.gcu_version.as_deref(), subject).await?;
    authorization::authorize_organization(&mut *tx, subject, organization, Permission::Manage)
        .await?;
    let policy = policy::read(&mut tx, organization).await?;
    if !policy.permitted.contains(&input.key) {
        return Err(AppError::Forbidden);
    }
    let source = store::read_inventory(&mut tx, Some(&input.key.source_id), Some(organization))
        .await?
        .pop()
        .ok_or(AppError::NotFound)?;
    let stored = source
        .offers
        .iter()
        .find(|o| o.upstream_model_id == input.key.upstream_model_id)
        .ok_or(AppError::NotFound)?;
    let mut offer = instance::describe_offer(input.key, true, Some(&source), &Default::default());
    if !offer.selectable
        || stored.metadata_revision != input.metadata_revision
        || source.observation.source_revision != input.source_revision
        || source.observation.snapshot_revision != input.snapshot_revision
    {
        return Err(AppError::Conflict("Reload the current model offer.".into()));
    }
    let metadata = if input.connection_only {
        if !input.values.is_empty() {
            return Err(AppError::Unprocessable(
                "Connection tests use saved settings.".into(),
            ));
        }
        stored.metadata.0.clone()
    } else {
        if input.values.keys().any(|key| {
            key != "request_parameters" && key != "reasoning" && !key.starts_with("reasoning_")
        }) {
            return Err(AppError::Unprocessable(
                "Expected only reasoning settings and request parameters.".into(),
            ));
        }
        // Preserve all other effective facts, especially the approved output ceilings.
        let mut values = stored.metadata_complements.clone();
        if let Some(fields) = values.as_object_mut() {
            fields.retain(|key, _| key != "reasoning" && !key.starts_with("reasoning_"));
            fields.extend(input.values);
        }
        let detected =
            serde_json::to_value(&stored.detected_metadata.0).map_err(anyhow::Error::from)?;
        metadata::project(&detected, &values)?
    };
    offer.metadata = Some(metadata.clone());
    let reasoning_effort = if input.connection_only && metadata.reasoning_required != Some(true) {
        None
    } else {
        let levels = offer.reasoning_efforts();
        let effort = ReasoningEffort::LEVELS
            .into_iter()
            .find(|(name, level)| {
                metadata.reasoning_default.as_deref() == Some(*name) && levels.contains(level)
            })
            .map(|(_, level)| level)
            .or_else(|| levels.first().copied());
        if effort.is_none() && !input.connection_only {
            return Err(AppError::Unprocessable(
                "No supported reasoning effort.".into(),
            ));
        }
        effort
    };
    // Explicit choice only. A withdrawn model must never cause a test on a fallback.
    let selection = InferenceSelection {
        key: offer.key,
        source: ModelSelectionSource::UserChoice,
        options: EffectiveModelOptions {
            reasoning_effort,
            ..instance::ModelOptions {
                max_tokens: Some(1024),
                ..Default::default()
            }
            .with_defaults(&metadata)
        },
        source_revision: source.observation.source_revision,
        snapshot_revision: source.observation.snapshot_revision,
        policy_revision: policy.revision,
    };
    let inference = instance::admit(&mut tx, organization, selection).await?;
    tx.commit().await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(ReasoningProbeAdmission {
            subject_id: subject.to_owned(),
            run_id: query.run.ok_or(AppError::Forbidden)?,
            organization_id: organization,
            inference,
            metadata,
        }),
    ))
}
