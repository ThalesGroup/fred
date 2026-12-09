// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Project-owned framework snapshot and explicit working facts. No workflow engine.
use super::*;

#[derive(Serialize, ToSchema)]
pub struct PublishedWorkspace {
    pub space_id: Uuid,
    pub page_id: Uuid,
    pub revision_id: Uuid,
    pub title: String,
    pub definition: WorkspaceDefinition,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceDefinitionInput {
    pub definition: WorkspaceDefinition,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ApplyWorkspace {
    pub request_id: Uuid,
    pub framework_source: WorkspaceSourceReference,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceState {
    pub contexts: Vec<String>,
    pub fields: Vec<WorkspaceFieldValue>,
    pub roles: Vec<WorkspaceRoleAssignment>,
    pub evidence: Vec<WorkspaceEvidence>,
    pub questions: Vec<WorkspaceAnswer>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceValueStatus {
    Proposed,
    Adopted,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceFieldValue {
    pub field_id: String,
    pub value: String,
    pub status: WorkspaceValueStatus,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceRoleAssignment {
    pub role_id: String,
    pub user_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceEvidenceStatus {
    Present,
    ToReview,
    Validated,
    NotApplicable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceEvidenceRef {
    pub document_id: Uuid,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceEvidence {
    pub document_id: Uuid,
    pub sha256: String,
    pub category_id: String,
    pub context_id: String,
    pub status: WorkspaceEvidenceStatus,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceQuestionStatus {
    Open,
    Resolved,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceAnswer {
    pub question_id: String,
    pub answer: String,
    pub status: WorkspaceQuestionStatus,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateWorkspace {
    pub expected_instance_id: Uuid,
    pub expected_revision: i32,
    pub state: WorkspaceState,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordWorkspaceDecision {
    pub request_id: Uuid,
    pub expected_instance_id: Uuid,
    pub expected_revision: i32,
    pub title: String,
    pub outcome: String,
    pub comment: String,
    pub contexts: Vec<String>,
    pub evidence: Vec<WorkspaceEvidenceRef>,
}

#[derive(Serialize, Deserialize, ToSchema, sqlx::FromRow)]
pub struct WorkspaceDecision {
    pub id: Uuid,
    pub request_id: Uuid,
    pub title: String,
    pub outcome: String,
    pub comment: String,
    pub contexts: Vec<String>,
    /// Labels captured with the decision, independent of later method edits.
    #[sqlx(json)]
    pub context_titles: std::collections::BTreeMap<String, String>,
    #[sqlx(json)]
    pub evidence: Vec<WorkspaceEvidenceRef>,
    pub actor_user_id: String,
    pub decided_at: DateTime<Utc>,
    pub workspace_revision: i32,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct WorkspaceFolderMapping {
    pub id: String,
    pub folder_id: Uuid,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct WorkspacePageMapping {
    pub id: String,
    pub page_id: Uuid,
}

#[derive(Serialize, ToSchema)]
pub struct WorkspaceDetail {
    pub instance_id: Uuid,
    pub definition: WorkspaceDefinition,
    pub framework_source: WorkspaceSourceReference,
    pub source_content_md: String,
    pub revision: i32,
    pub state: WorkspaceState,
    pub folders: Vec<WorkspaceFolderMapping>,
    pub pages: Vec<WorkspacePageMapping>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub decisions: Vec<WorkspaceDecision>,
    pub issues: Vec<Diagnostic>,
    pub evidence_documents: Vec<EvidenceDocument>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ResetWorkspace {
    pub expected_instance_id: Uuid,
    pub expected_revision: i32,
}
