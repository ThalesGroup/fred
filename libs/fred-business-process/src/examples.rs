use crate::{CriteriaDefinition, EvidenceCategory, FixedCriterion, MethodDefinition};

/// Editable examples, not mandatory business rules or an installed method catalogue.
pub fn example_methods() -> Vec<MethodDefinition> {
    vec![
        MethodDefinition {
            schema_version: 1,
            id: "example-gate-2".into(),
            version: 1,
            name: "Example - Gate 2 review".into(),
            evidence: vec![
                category("business_case", "Business case", true, false),
                category("delivery_plan", "Delivery plan", true, false),
                category("risk_register", "Risk register", true, false),
            ],
            criteria: CriteriaDefinition::Fixed {
                items: vec![
                    criterion("value", "The business case states expected value and a measurable objective.", "business_case"),
                    criterion("feasibility", "The delivery plan identifies scope, responsibilities and milestones.", "delivery_plan"),
                    criterion("risks", "Material risks have owners and explicit mitigations.", "risk_register"),
                ],
            },
            analysis_instructions: "Assess each criterion from the adopted documents. Cite evidence and explain any gap or uncertainty. Do not invent missing facts or make the human decision.".into(),
            decision_role: "Gate 2 reviewer".into(),
        },
        MethodDefinition {
            schema_version: 1,
            id: "example-delivery-review".into(),
            version: 1,
            name: "Example - Delivery review".into(),
            evidence: vec![
                category("requirements", "Requirements", true, false),
                category("delivery", "Delivery evidence", true, true),
            ],
            criteria: CriteriaDefinition::FromEvidence {
                evidence: "requirements".into(),
                supporting_evidence: vec!["delivery".into()],
            },
            analysis_instructions: "Extract each applicable requirement with a stable ID and source locator. Declare whether the inventory is complete. Compare delivery evidence against every requirement; explain support, gaps and uncertainty without approving the delivery.".into(),
            decision_role: "Delivery reviewer".into(),
        },
    ]
}

fn category(id: &str, name: &str, required: bool, multiple: bool) -> EvidenceCategory {
    EvidenceCategory {
        id: id.into(),
        name: name.into(),
        required,
        multiple,
    }
}

fn criterion(id: &str, text: &str, evidence: &str) -> FixedCriterion {
    FixedCriterion {
        id: id.into(),
        text: text.into(),
        evidence: vec![evidence.into()],
    }
}
