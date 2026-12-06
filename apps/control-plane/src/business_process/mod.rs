// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Persistent shared reviews. The pure method crate owns interpretation; this
//! module owns access, document references, transactions and human decisions.
mod access;
pub mod http;
pub mod mcp;
mod store;

use chrono::{DateTime, Utc};
use fred_business_process::*;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MethodReference {
    pub space_id: Uuid,
    pub page_id: Uuid,
    pub revision_id: Uuid,
}

#[derive(Serialize, ToSchema)]
pub struct MethodSource {
    pub space_id: Uuid,
    pub page_id: Uuid,
    pub revision_id: Uuid,
    pub title: String,
    pub method: MethodDefinition,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewInput {
    pub subject: SubjectRef,
    pub evidence: Vec<EvidenceRef>,
    pub criteria_inventory: Option<CriteriaInventory>,
    pub analysis: Option<Analysis>,
}

impl ReviewInput {
    fn preview(&self, method: &MethodDefinition) -> PreviewResult {
        preview(&PreviewRequest {
            method: method.clone(),
            subject: self.subject.clone(),
            evidence: self.evidence.clone(),
            criteria_inventory: self.criteria_inventory.clone(),
            analysis: self.analysis.clone(),
        })
    }
}

#[derive(Clone, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateCase {
    pub request_id: Uuid,
    pub name: String,
    pub method_source: MethodReference,
    pub subject: SubjectRef,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ValidateMethod {
    pub method: MethodDefinition,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateReview {
    pub expected_revision: i32,
    pub input: ReviewInput,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StartReview {
    pub expected_review_id: Uuid,
    pub expected_revision: i32,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SubmitReview {
    pub expected_revision: i32,
    pub reviewer_user_id: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DecideReview {
    pub expected_revision: i32,
    pub outcome: ProposedOutcome,
    pub comment: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct Decision {
    pub actor_user_id: String,
    pub decided_at: DateTime<Utc>,
    pub outcome: ProposedOutcome,
    pub comment: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct Review {
    pub id: Uuid,
    pub number: i32,
    pub status: ReviewStatus,
    pub revision: i32,
    pub input: ReviewInput,
    pub preview: PreviewResult,
    pub reviewer_user_id: Option<String>,
    pub decision: Option<Decision>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub submitted_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum ReviewStatus {
    Preparing,
    Submitted,
    Decided,
    Abandoned,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct CaseSummary {
    pub id: Uuid,
    pub name: String,
    pub current_review_id: Uuid,
    pub status: ReviewStatus,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub struct CaseDetail {
    pub id: Uuid,
    pub name: String,
    pub method: MethodDefinition,
    pub method_source: MethodReference,
    pub current_review_id: Uuid,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub reviews: Vec<Review>,
    pub evidence_documents: Vec<EvidenceDocument>,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct EvidenceDocument {
    pub id: String,
    pub space_id: Uuid,
    pub name: String,
    pub version: String,
}

fn invalid(message: impl Into<String>) -> crate::error::AppError {
    crate::error::AppError::Unprocessable(message.into())
}
