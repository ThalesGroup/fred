// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Shared Rust building blocks for Fred services. Internal, unpublished API.
pub mod inference;
pub mod logging;
pub mod metrics;
pub mod security;
pub mod telemetry;

/// One prompt insertion occurrence, consumed on its first submitted turn.
/// Identifiers are requests; Control Plane validates scope and permission.
#[derive(Clone, Debug, serde::Deserialize, serde::Serialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PromptUse {
    pub prompt_id: uuid::Uuid,
    pub occurrence_id: uuid::Uuid,
}
