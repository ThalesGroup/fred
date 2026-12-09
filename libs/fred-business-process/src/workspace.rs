use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::ValidationResult;

/// Conservative UTF-8 envelope within the existing Wiki 100,000-character limit.
/// Adapters must bound transport input before deserialization as well.
pub const MAX_WORKSPACE_BYTES: usize = 100_000;

/// A declarative organization of work, never a workflow or a case's current state.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceDefinition {
    pub schema_version: u32,
    pub id: String,
    pub version: u32,
    pub title: String,
    pub sources: Vec<WorkspaceSource>,
    pub contexts: Vec<WorkspaceContext>,
    pub roles: Vec<WorkspaceRole>,
    pub case_fields: Vec<WorkspaceCaseField>,
    pub documents: Vec<WorkspaceDocument>,
    pub workspace: WorkspaceOrganization,
    pub guidance: Vec<WorkspaceGuidance>,
    pub questions: Vec<WorkspaceQuestion>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceOrigin {
    Source,
    Proposal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceSource {
    pub id: String,
    pub title: String,
    /// Required key, nullable for drafts. The core cannot verify access or content.
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    #[schema(required = true)]
    pub document_id: Option<String>,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceReference {
    pub source: String,
    pub locator: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceContext {
    pub id: String,
    pub title: String,
    pub purpose: String,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceRole {
    pub id: String,
    pub title: String,
    /// A responsibility; assigning it never grants permissions.
    pub description: String,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceCaseField {
    pub id: String,
    pub title: String,
    pub prompt: String,
    /// Empty means free text. No option is selected by the definition.
    pub options: Vec<String>,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceDocument {
    pub id: String,
    pub title: String,
    pub folder: String,
    pub uses: Vec<WorkspaceDocumentUse>,
    pub guidance: String,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceExpectation {
    Expected,
    Conditional,
    ToConfirm,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceDocumentUse {
    pub context: String,
    pub expectation: WorkspaceExpectation,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceOrganization {
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
    pub folders: Vec<WorkspaceFolder>,
    pub pages: Vec<WorkspacePage>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceFolder {
    pub id: String,
    pub title: String,
    pub purpose: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspacePage {
    pub id: String,
    pub title: String,
    pub sections: Vec<WorkspaceSection>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceSection {
    pub id: String,
    pub title: String,
    /// Exactly one of text or view must be supplied, checked by validate_workspace.
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub text: Option<String>,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub view: Option<WorkspaceView>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceView {
    Case,
    Evidence,
    Decisions,
    Questions,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceGuidance {
    pub id: String,
    pub text: String,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceQuestion {
    pub id: String,
    pub text: String,
    pub contexts: Vec<String>,
    pub origin: WorkspaceOrigin,
    pub references: Vec<WorkspaceReference>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceCounts {
    pub sources: usize,
    pub unbound_sources: usize,
    pub contexts: usize,
    pub roles: usize,
    pub case_fields: usize,
    pub documents: usize,
    pub document_uses: usize,
    pub folders: usize,
    pub pages: usize,
    pub editable_sections: usize,
    pub projected_sections: usize,
    pub guidance: usize,
    pub unresolved_questions: usize,
    pub proposals: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspacePreview {
    pub validation: ValidationResult,
    /// Invalid inputs have no applicable organization and zero counts.
    #[schema(required = true)]
    pub definition: Option<WorkspaceDefinition>,
    pub counts: WorkspaceCounts,
    pub limitations: Vec<String>,
}

// Optional keys may be absent, but their values must have the declared type.
fn present_value<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}
