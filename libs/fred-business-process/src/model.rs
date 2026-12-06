use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MethodDefinition {
    pub schema_version: u32,
    pub id: String,
    pub version: u32,
    pub name: String,
    pub evidence: Vec<EvidenceCategory>,
    pub criteria: CriteriaDefinition,
    pub analysis_instructions: String,
    /// A business responsibility, never an authenticated identity or permission.
    pub decision_role: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EvidenceCategory {
    pub id: String,
    pub name: String,
    pub required: bool,
    pub multiple: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CriteriaDefinition {
    Fixed {
        items: Vec<FixedCriterion>,
    },
    FromEvidence {
        evidence: String,
        /// Every listed category must be cited to support an extracted criterion.
        supporting_evidence: Vec<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct FixedCriterion {
    pub id: String,
    pub text: String,
    /// Every listed category must be cited by a supported finding.
    pub evidence: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SubjectRef {
    pub id: String,
    pub version: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EvidenceRef {
    pub id: String,
    pub category: String,
    pub version: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CriteriaInventory {
    /// Declaration by the contributor; the core cannot certify extraction completeness.
    pub complete: bool,
    pub items: Vec<InventoryCriterion>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct InventoryCriterion {
    pub id: String,
    pub text: String,
    pub source: CriterionSource,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CriterionSource {
    pub evidence_id: String,
    pub locator: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AnalysisBasis {
    pub method_id: String,
    /// Declared identity/version only: the caller must keep each method version immutable.
    /// Stateless preview cannot detect content rewritten under the same identity/version.
    pub method_version: u32,
    pub subject: SubjectRef,
    pub evidence: Vec<EvidenceRef>,
    pub criteria_inventory: Option<CriteriaInventory>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Analysis {
    pub based_on: AnalysisBasis,
    pub findings: Vec<Finding>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Finding {
    pub criterion_id: String,
    pub result: FindingResult,
    pub evidence_ids: Vec<String>,
    pub explanation: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FindingResult {
    Supported,
    Gap,
    Uncertain,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PreviewRequest {
    pub method: MethodDefinition,
    pub subject: SubjectRef,
    pub evidence: Vec<EvidenceRef>,
    pub criteria_inventory: Option<CriteriaInventory>,
    pub analysis: Option<Analysis>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Diagnostic {
    pub code: String,
    pub path: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStage {
    CollectEvidence,
    DefineScope,
    Analyze,
    HumanReview,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProposedOutcome {
    Approved,
    ChangesRequested,
    Rejected,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CriterionStatus {
    pub id: String,
    pub text: String,
    pub result: Option<FindingResult>,
    pub evidence_ids: Vec<String>,
    pub explanation: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PreviewResult {
    pub input_valid: bool,
    pub errors: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
    pub stage: ReviewStage,
    pub issues: Vec<Diagnostic>,
    pub criteria: Vec<CriterionStatus>,
    pub approval_blockers: Vec<Diagnostic>,
    /// Suggestions only. A preview never records or authenticates a decision.
    pub proposed_outcomes: Vec<ProposedOutcome>,
    pub next_action: String,
}
