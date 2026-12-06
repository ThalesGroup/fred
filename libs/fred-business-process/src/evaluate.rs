use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::*;

const MAX_CATEGORIES: usize = 100;
const MAX_CRITERIA: usize = 500;
const MAX_EVIDENCE: usize = 1_000;

fn diagnostic(code: &str, path: &str, message: &str) -> Diagnostic {
    Diagnostic {
        code: code.into(),
        path: path.into(),
        message: message.into(),
    }
}

fn require(errors: &mut Vec<Diagnostic>, condition: bool, code: &str, path: &str, message: &str) {
    if !condition {
        errors.push(diagnostic(code, path, message));
    }
}

fn text(errors: &mut Vec<Diagnostic>, value: &str, limit: usize, path: &str) {
    require(
        errors,
        !value.trim().is_empty(),
        "required_text",
        path,
        "A non-empty value is required.",
    );
    require(
        errors,
        value.len() <= limit,
        "text_limit",
        path,
        "The value exceeds the supported length.",
    );
}

fn size<T: Serialize>(value: &T, limit: usize) -> bool {
    // Transport adapters must also bound request bodies before deserialization.
    serde_json::to_vec(value).is_ok_and(|bytes| bytes.len() <= limit)
}

pub fn validate_method(method: &MethodDefinition) -> ValidationResult {
    let mut errors = Vec::new();
    if !size(method, 100_000) {
        errors.push(diagnostic(
            "method_size_limit",
            "method",
            "A method must fit within 100,000 JSON bytes.",
        ));
        return ValidationResult {
            valid: false,
            errors,
            warnings: Vec::new(),
        };
    }
    require(
        &mut errors,
        method.schema_version == 1,
        "unsupported_schema_version",
        "method.schema_version",
        "Only schema version 1 is supported.",
    );
    require(
        &mut errors,
        method.version > 0,
        "invalid_version",
        "method.version",
        "The method version must be positive.",
    );
    text(&mut errors, &method.id, 200, "method.id");
    text(&mut errors, &method.name, 500, "method.name");
    text(
        &mut errors,
        &method.analysis_instructions,
        30_000,
        "method.analysis_instructions",
    );
    text(
        &mut errors,
        &method.decision_role,
        500,
        "method.decision_role",
    );
    require(
        &mut errors,
        !method.evidence.is_empty() && method.evidence.len() <= MAX_CATEGORIES,
        "category_count",
        "method.evidence",
        "Provide between 1 and 100 evidence categories.",
    );
    let mut categories = BTreeSet::new();
    for (index, category) in method.evidence.iter().enumerate() {
        let path = format!("method.evidence[{index}]");
        text(&mut errors, &category.id, 200, &format!("{path}.id"));
        text(&mut errors, &category.name, 500, &format!("{path}.name"));
        require(
            &mut errors,
            categories.insert(category.id.as_str()),
            "duplicate_category",
            &format!("{path}.id"),
            "Evidence category IDs must be unique.",
        );
    }
    match &method.criteria {
        CriteriaDefinition::Fixed { items } => {
            require(
                &mut errors,
                !items.is_empty() && items.len() <= MAX_CRITERIA,
                "criterion_count",
                "method.criteria.items",
                "Provide between 1 and 500 criteria.",
            );
            let mut ids = BTreeSet::new();
            for (index, item) in items.iter().enumerate() {
                let path = format!("method.criteria.items[{index}]");
                text(&mut errors, &item.id, 200, &format!("{path}.id"));
                text(&mut errors, &item.text, 10_000, &format!("{path}.text"));
                require(
                    &mut errors,
                    ids.insert(item.id.as_str()),
                    "duplicate_criterion",
                    &format!("{path}.id"),
                    "Criterion IDs must be unique.",
                );
                validate_category_references(
                    &item.evidence,
                    &categories,
                    &format!("{path}.evidence"),
                    &mut errors,
                );
            }
        }
        CriteriaDefinition::FromEvidence {
            evidence,
            supporting_evidence,
        } => {
            require(
                &mut errors,
                categories.contains(evidence.as_str()),
                "unknown_category",
                "method.criteria.evidence",
                "The requirements evidence category is not defined.",
            );
            validate_category_references(
                supporting_evidence,
                &categories,
                "method.criteria.supporting_evidence",
                &mut errors,
            );
        }
    }
    ValidationResult {
        valid: errors.is_empty(),
        errors,
        warnings: Vec::new(),
    }
}

fn validate_category_references(
    references: &[String],
    categories: &BTreeSet<&str>,
    path: &str,
    errors: &mut Vec<Diagnostic>,
) {
    require(
        errors,
        !references.is_empty() && references.len() <= MAX_CATEGORIES,
        "criterion_evidence_count",
        path,
        "Each criterion must name between 1 and 100 evidence categories.",
    );
    let mut refs = BTreeSet::new();
    for (offset, category) in references.iter().enumerate() {
        let path = format!("{path}[{offset}]");
        require(
            errors,
            categories.contains(category.as_str()),
            "unknown_category",
            &path,
            "The referenced evidence category is not defined.",
        );
        require(
            errors,
            refs.insert(category),
            "duplicate_category_reference",
            &path,
            "A criterion must not repeat an evidence category.",
        );
    }
}

fn validate_subject(subject: &SubjectRef, path: &str, errors: &mut Vec<Diagnostic>) {
    text(errors, &subject.id, 200, &format!("{path}.id"));
    text(errors, &subject.version, 200, &format!("{path}.version"));
}

fn validate_evidence(evidence: &[EvidenceRef], path: &str, errors: &mut Vec<Diagnostic>) {
    require(
        errors,
        evidence.len() <= MAX_EVIDENCE,
        "evidence_count",
        path,
        "At most 1,000 evidence references are supported.",
    );
    let mut ids = BTreeSet::new();
    for (index, item) in evidence.iter().enumerate() {
        let path = format!("{path}[{index}]");
        text(errors, &item.id, 200, &format!("{path}.id"));
        text(errors, &item.category, 200, &format!("{path}.category"));
        text(errors, &item.version, 200, &format!("{path}.version"));
        require(
            errors,
            ids.insert(&item.id),
            "duplicate_evidence",
            &format!("{path}.id"),
            "An evidence document may be adopted only once.",
        );
    }
}

fn validate_inventory(
    inventory: &CriteriaInventory,
    evidence: &[EvidenceRef],
    category: Option<&str>,
    path: &str,
    errors: &mut Vec<Diagnostic>,
) {
    require(
        errors,
        inventory.items.len() <= MAX_CRITERIA,
        "criterion_count",
        path,
        "At most 500 inventory criteria are supported.",
    );
    let adopted: BTreeMap<_, _> = evidence
        .iter()
        .map(|item| (item.id.as_str(), item.category.as_str()))
        .collect();
    let mut ids = BTreeSet::new();
    for (index, item) in inventory.items.iter().enumerate() {
        let path = format!("{path}.items[{index}]");
        text(errors, &item.id, 200, &format!("{path}.id"));
        text(errors, &item.text, 10_000, &format!("{path}.text"));
        text(
            errors,
            &item.source.evidence_id,
            200,
            &format!("{path}.source.evidence_id"),
        );
        text(
            errors,
            &item.source.locator,
            1_000,
            &format!("{path}.source.locator"),
        );
        require(
            errors,
            ids.insert(item.id.as_str()),
            "duplicate_criterion",
            &format!("{path}.id"),
            "Criterion IDs must be unique.",
        );
        require(
            errors,
            adopted.contains_key(item.source.evidence_id.as_str()),
            "unknown_source_evidence",
            &format!("{path}.source.evidence_id"),
            "The source must refer to adopted evidence.",
        );
        if let Some(category) = category {
            require(
                errors,
                adopted.get(item.source.evidence_id.as_str()) == Some(&category),
                "invalid_source_category",
                &format!("{path}.source.evidence_id"),
                "The source must belong to the method's requirements category.",
            );
        }
    }
}

fn evidence_set(evidence: &[EvidenceRef]) -> BTreeSet<(&str, &str, &str)> {
    evidence
        .iter()
        .map(|item| {
            (
                item.id.as_str(),
                item.category.as_str(),
                item.version.as_str(),
            )
        })
        .collect()
}

fn same_inventory(left: Option<&CriteriaInventory>, right: Option<&CriteriaInventory>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => {
            left.complete == right.complete
                && left
                    .items
                    .iter()
                    .map(|item| (&item.id, item))
                    .collect::<BTreeMap<_, _>>()
                    == right
                        .items
                        .iter()
                        .map(|item| (&item.id, item))
                        .collect::<BTreeMap<_, _>>()
        }
        _ => false,
    }
}

fn analysis_current(request: &PreviewRequest, analysis: &Analysis) -> bool {
    let basis = &analysis.based_on;
    basis.method_id == request.method.id
        && basis.method_version == request.method.version
        && basis.subject == request.subject
        && evidence_set(&basis.evidence) == evidence_set(&request.evidence)
        && same_inventory(
            basis.criteria_inventory.as_ref(),
            request.criteria_inventory.as_ref(),
        )
}

fn validate_analysis(
    request: &PreviewRequest,
    analysis: &Analysis,
    current: bool,
    errors: &mut Vec<Diagnostic>,
) {
    let basis = &analysis.based_on;
    text(errors, &basis.method_id, 200, "analysis.based_on.method_id");
    require(
        errors,
        basis.method_version > 0,
        "invalid_version",
        "analysis.based_on.method_version",
        "The method version must be positive.",
    );
    validate_subject(&basis.subject, "analysis.based_on.subject", errors);
    validate_evidence(&basis.evidence, "analysis.based_on.evidence", errors);
    if let Some(inventory) = &basis.criteria_inventory {
        validate_inventory(
            inventory,
            &basis.evidence,
            None,
            "analysis.based_on.criteria_inventory",
            errors,
        );
    }
    require(
        errors,
        analysis.findings.len() <= MAX_CRITERIA,
        "finding_count",
        "analysis.findings",
        "At most 500 findings are supported.",
    );
    let adopted: BTreeMap<_, _> = basis
        .evidence
        .iter()
        .map(|item| (item.id.as_str(), item.category.as_str()))
        .collect();
    let criteria: BTreeSet<_> = match &request.method.criteria {
        CriteriaDefinition::Fixed { items } => items.iter().map(|item| item.id.as_str()).collect(),
        CriteriaDefinition::FromEvidence { .. } => basis
            .criteria_inventory
            .iter()
            .flat_map(|inventory| inventory.items.iter().map(|item| item.id.as_str()))
            .collect(),
    };
    let mut ids = BTreeSet::new();
    for (index, finding) in analysis.findings.iter().enumerate() {
        let path = format!("analysis.findings[{index}]");
        text(
            errors,
            &finding.criterion_id,
            200,
            &format!("{path}.criterion_id"),
        );
        text(
            errors,
            &finding.explanation,
            10_000,
            &format!("{path}.explanation"),
        );
        require(
            errors,
            ids.insert(finding.criterion_id.as_str()),
            "duplicate_finding",
            &format!("{path}.criterion_id"),
            "Only one finding per criterion is supported.",
        );
        // A stale analysis may describe the previous method's criteria; it is never used.
        if current {
            require(
                errors,
                criteria.contains(finding.criterion_id.as_str()),
                "unknown_criterion",
                &format!("{path}.criterion_id"),
                "The finding must refer to a review criterion.",
            );
        }
        require(
            errors,
            finding.evidence_ids.len() <= MAX_EVIDENCE,
            "finding_evidence_count",
            &format!("{path}.evidence_ids"),
            "At most 1,000 evidence references are supported.",
        );
        let mut refs = BTreeSet::new();
        for (offset, id) in finding.evidence_ids.iter().enumerate() {
            let path = format!("{path}.evidence_ids[{offset}]");
            require(
                errors,
                adopted.contains_key(id.as_str()),
                "unknown_finding_evidence",
                &path,
                "A finding must cite evidence adopted in its analysis basis.",
            );
            require(
                errors,
                refs.insert(id),
                "duplicate_finding_evidence",
                &path,
                "A finding must not repeat an evidence reference.",
            );
        }
        if finding.result == FindingResult::Supported {
            require(
                errors,
                !finding.evidence_ids.is_empty(),
                "supported_without_evidence",
                &format!("{path}.evidence_ids"),
                "A supported finding requires evidence.",
            );
            if current {
                let required_categories = match &request.method.criteria {
                    CriteriaDefinition::Fixed { items } => items
                        .iter()
                        .find(|item| item.id == finding.criterion_id)
                        .map(|item| item.evidence.as_slice())
                        .unwrap_or_default(),
                    CriteriaDefinition::FromEvidence {
                        supporting_evidence,
                        ..
                    } => supporting_evidence,
                };
                let cited: BTreeSet<_> = finding
                    .evidence_ids
                    .iter()
                    .filter_map(|id| adopted.get(id.as_str()).copied())
                    .collect();
                require(
                    errors,
                    required_categories
                        .iter()
                        .all(|category| cited.contains(category.as_str())),
                    "missing_criterion_evidence",
                    &format!("{path}.evidence_ids"),
                    "A supported finding must cite every evidence category required by its criterion.",
                );
            }
        }
    }
}

pub fn preview(request: &PreviewRequest) -> PreviewResult {
    let validation = validate_method(&request.method);
    let mut result = PreviewResult {
        input_valid: false,
        errors: validation.errors,
        warnings: validation.warnings,
        stage: ReviewStage::Analyze,
        issues: Vec::new(),
        criteria: Vec::new(),
        approval_blockers: Vec::new(),
        proposed_outcomes: Vec::new(),
        next_action: "Correct the invalid review input.".into(),
    };
    if !size(request, 1_000_000) {
        result.errors.push(diagnostic(
            "review_size_limit",
            "review",
            "A review must fit within 1,000,000 JSON bytes.",
        ));
        result.approval_blockers = result.errors.clone();
        return result;
    }
    if !validation.valid {
        result.approval_blockers = result.errors.clone();
        return result;
    }
    validate_subject(&request.subject, "subject", &mut result.errors);
    validate_evidence(&request.evidence, "evidence", &mut result.errors);
    let mut counts = BTreeMap::<&str, usize>::new();
    for (index, evidence) in request.evidence.iter().enumerate() {
        require(
            &mut result.errors,
            request
                .method
                .evidence
                .iter()
                .any(|category| category.id == evidence.category),
            "unknown_category",
            &format!("evidence[{index}].category"),
            "The evidence category is not defined by the method.",
        );
        *counts.entry(&evidence.category).or_default() += 1;
    }
    for category in &request.method.evidence {
        let count = counts
            .get(category.id.as_str())
            .copied()
            .unwrap_or_default();
        require(
            &mut result.errors,
            category.multiple || count <= 1,
            "multiple_evidence_not_allowed",
            "evidence",
            &format!("Category '{}' accepts only one document.", category.id),
        );
        if category.required && count == 0 {
            result.issues.push(diagnostic(
                "required_evidence_missing",
                "evidence",
                &format!("Provide evidence for '{}'.", category.name),
            ));
        }
    }
    let (criteria, scope_ready): (Vec<(&str, &str)>, bool) = match &request.method.criteria {
        CriteriaDefinition::Fixed { items } => {
            require(
                &mut result.errors,
                request.criteria_inventory.is_none(),
                "unexpected_inventory",
                "criteria_inventory",
                "A fixed method does not accept a criteria inventory.",
            );
            (
                items
                    .iter()
                    .map(|item| (item.id.as_str(), item.text.as_str()))
                    .collect(),
                true,
            )
        }
        CriteriaDefinition::FromEvidence { evidence, .. } => {
            if counts.get(evidence.as_str()).copied().unwrap_or_default() == 0
                && !request
                    .method
                    .evidence
                    .iter()
                    .any(|category| category.id == *evidence && category.required)
            {
                result.issues.push(diagnostic(
                    "requirements_evidence_missing",
                    "evidence",
                    "Provide the document from which criteria will be extracted.",
                ));
            }
            if let Some(inventory) = &request.criteria_inventory {
                validate_inventory(
                    inventory,
                    &request.evidence,
                    Some(evidence),
                    "criteria_inventory",
                    &mut result.errors,
                );
                result.warnings.push(diagnostic("completeness_not_certified", "criteria_inventory.complete", "Inventory completeness is declared by its contributor, not certified by the preview."));
                (
                    inventory
                        .items
                        .iter()
                        .map(|item| (item.id.as_str(), item.text.as_str()))
                        .collect(),
                    inventory.complete && !inventory.items.is_empty(),
                )
            } else {
                (Vec::new(), false)
            }
        }
    };
    let current = request
        .analysis
        .as_ref()
        .is_some_and(|analysis| analysis_current(request, analysis));
    if let Some(analysis) = &request.analysis {
        validate_analysis(request, analysis, current, &mut result.errors);
        if !current {
            result.issues.push(diagnostic("analysis_obsolete", "analysis.based_on", "The method, subject, adopted evidence or inventory changed. Analyze the entire current review again."));
        }
    }
    if !result.errors.is_empty() {
        result.approval_blockers = result.errors.clone();
        return result;
    }
    result.input_valid = true;
    let findings: BTreeMap<_, _> = request
        .analysis
        .iter()
        .filter(|_| current)
        .flat_map(|analysis| {
            analysis
                .findings
                .iter()
                .map(|finding| (finding.criterion_id.as_str(), finding))
        })
        .collect();
    for (id, description) in criteria {
        let finding = findings.get(id).copied();
        result.criteria.push(CriterionStatus {
            id: id.into(),
            text: description.into(),
            result: finding.map(|finding| finding.result),
            evidence_ids: finding
                .map(|finding| finding.evidence_ids.clone())
                .unwrap_or_default(),
            explanation: finding.map(|finding| finding.explanation.clone()),
        });
        if finding.is_none() {
            result.issues.push(diagnostic(
                "finding_missing",
                &format!("criteria.{id}"),
                "Analyze this criterion against the current evidence.",
            ));
        } else if finding.is_some_and(|finding| finding.result != FindingResult::Supported) {
            result.issues.push(diagnostic(
                "criterion_not_supported",
                &format!("criteria.{id}"),
                "This criterion has a gap or remains uncertain.",
            ));
        }
    }
    if !scope_ready {
        result.issues.push(diagnostic("inventory_incomplete", "criteria_inventory", "Extract a non-empty criteria inventory with source locators, and explicitly declare completeness."));
    }
    result.approval_blockers = result.issues.clone();
    if result.issues.iter().any(|issue| {
        matches!(
            issue.code.as_str(),
            "required_evidence_missing" | "requirements_evidence_missing"
        )
    }) {
        result.stage = ReviewStage::CollectEvidence;
        result.next_action = "Collect and adopt the missing evidence.".into();
    } else if !scope_ready {
        result.stage = ReviewStage::DefineScope;
        result.next_action =
            "Complete and check the criteria inventory against its sources.".into();
    } else if !current
        || result
            .criteria
            .iter()
            .any(|criterion| criterion.result.is_none())
    {
        result.stage = ReviewStage::Analyze;
        result.next_action =
            "Analyze every criterion using the current method, subject and adopted evidence."
                .into();
    } else {
        result.stage = ReviewStage::HumanReview;
        result.proposed_outcomes =
            vec![ProposedOutcome::ChangesRequested, ProposedOutcome::Rejected];
        if result.approval_blockers.is_empty() {
            result
                .proposed_outcomes
                .insert(0, ProposedOutcome::Approved);
        }
        result.next_action = format!(
            "Ask the {} to review the findings and record a human decision.",
            request.method.decision_role
        );
    }
    result
}
