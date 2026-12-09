use std::{collections::BTreeSet, io};

use crate::*;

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

fn text(errors: &mut Vec<Diagnostic>, value: &str, path: &str) {
    require(
        errors,
        !value.trim().is_empty() && !value.contains('\0'),
        "invalid_text",
        path,
        "A non-empty text without NUL characters is required.",
    );
}

fn id(errors: &mut Vec<Diagnostic>, value: &str, path: &str) {
    require(
        errors,
        !value.is_empty()
            && value.len() <= 200
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'),
        "invalid_id",
        path,
        "Use 1 to 200 ASCII letters, digits, underscores or hyphens; IDs are not paths or commands.",
    );
}

fn ids<'a>(
    errors: &mut Vec<Diagnostic>,
    values: impl Iterator<Item = &'a str>,
    path: &str,
) -> BTreeSet<&'a str> {
    let mut ids = BTreeSet::new();
    for (index, value) in values.enumerate() {
        let path = format!("{path}[{index}].id");
        id(errors, value, &path);
        require(
            errors,
            ids.insert(value),
            "duplicate_id",
            &path,
            "IDs must be unique within their collection.",
        );
    }
    ids
}

fn provenance(
    errors: &mut Vec<Diagnostic>,
    warnings: &mut Vec<Diagnostic>,
    origin: WorkspaceOrigin,
    references: &[WorkspaceReference],
    sources: &BTreeSet<&str>,
    path: &str,
) {
    require(
        errors,
        origin != WorkspaceOrigin::Source || !references.is_empty(),
        "source_reference_required",
        &format!("{path}.references"),
        "Source content requires at least one localized reference.",
    );
    if origin == WorkspaceOrigin::Proposal {
        warnings.push(diagnostic("proposal_to_review", &format!("{path}.origin"),
            "This local proposal requires human review; its provenance remains a proposal after acceptance."));
    }
    let mut seen = BTreeSet::new();
    for (index, reference) in references.iter().enumerate() {
        let path = format!("{path}.references[{index}]");
        require(
            errors,
            sources.contains(reference.source.as_str()),
            "unknown_source",
            &format!("{path}.source"),
            "The reference must identify a declared source.",
        );
        text(errors, &reference.locator, &format!("{path}.locator"));
        require(
            errors,
            seen.insert((&reference.source, &reference.locator)),
            "duplicate_reference",
            &path,
            "A localized source reference must not be repeated.",
        );
    }
}

/// Stop serialization at the shared envelope rather than allocating unbounded JSON.
struct Envelope(usize);

impl io::Write for Envelope {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.0 {
            return Err(io::Error::other("workspace size limit"));
        }
        self.0 -= bytes.len();
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Deterministic structural validation only. Source access/version checks belong to callers.
pub fn validate_workspace(definition: &WorkspaceDefinition) -> ValidationResult {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    if serde_json::to_writer(Envelope(MAX_WORKSPACE_BYTES), definition).is_err() {
        return ValidationResult {
            valid: false,
            errors: vec![diagnostic(
                "workspace_size_limit",
                "workspace",
                "A workspace definition must fit within 100,000 JSON bytes.",
            )],
            warnings,
        };
    }
    require(
        &mut errors,
        definition.schema_version == 1,
        "unsupported_schema_version",
        "schema_version",
        "Only schema version 1 is supported.",
    );
    require(
        &mut errors,
        definition.version > 0,
        "invalid_version",
        "version",
        "The definition version must be positive.",
    );
    id(&mut errors, &definition.id, "id");
    text(&mut errors, &definition.title, "title");
    let sources = ids(
        &mut errors,
        definition.sources.iter().map(|x| x.id.as_str()),
        "sources",
    );
    let contexts = ids(
        &mut errors,
        definition.contexts.iter().map(|x| x.id.as_str()),
        "contexts",
    );
    let folders = ids(
        &mut errors,
        definition.workspace.folders.iter().map(|x| x.id.as_str()),
        "workspace.folders",
    );
    ids(
        &mut errors,
        definition.roles.iter().map(|x| x.id.as_str()),
        "roles",
    );
    ids(
        &mut errors,
        definition.case_fields.iter().map(|x| x.id.as_str()),
        "case_fields",
    );
    ids(
        &mut errors,
        definition.documents.iter().map(|x| x.id.as_str()),
        "documents",
    );
    ids(
        &mut errors,
        definition.guidance.iter().map(|x| x.id.as_str()),
        "guidance",
    );
    ids(
        &mut errors,
        definition.questions.iter().map(|x| x.id.as_str()),
        "questions",
    );
    ids(
        &mut errors,
        definition.workspace.pages.iter().map(|x| x.id.as_str()),
        "workspace.pages",
    );
    for (path, empty) in [
        ("contexts", definition.contexts.is_empty()),
        ("workspace.folders", definition.workspace.folders.is_empty()),
        ("workspace.pages", definition.workspace.pages.is_empty()),
    ] {
        require(
            &mut errors,
            !empty,
            "empty_collection",
            path,
            "At least one item is required.",
        );
    }
    for (index, source) in definition.sources.iter().enumerate() {
        let path = format!("sources[{index}]");
        text(&mut errors, &source.title, &format!("{path}.title"));
        require(
            &mut errors,
            source.sha256.len() == 64 && source.sha256.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid_sha256",
            &format!("{path}.sha256"),
            "A SHA-256 digest must contain exactly 64 hexadecimal characters.",
        );
        if let Some(document_id) = &source.document_id {
            text(&mut errors, document_id, &format!("{path}.document_id"));
            warnings.push(diagnostic("source_not_verified", &path,
                "A declared document reference does not verify its accessibility, content version or completeness of reading."));
        } else {
            warnings.push(diagnostic("unbound_source", &format!("{path}.document_id"),
                "This draft source is not bound to a Fred document; operational adoption requires an accessible source and verified content version."));
        }
    }
    for (index, context) in definition.contexts.iter().enumerate() {
        let path = format!("contexts[{index}]");
        text(&mut errors, &context.title, &format!("{path}.title"));
        text(&mut errors, &context.purpose, &format!("{path}.purpose"));
        provenance(
            &mut errors,
            &mut warnings,
            context.origin,
            &context.references,
            &sources,
            &path,
        );
    }
    for (index, role) in definition.roles.iter().enumerate() {
        let path = format!("roles[{index}]");
        text(&mut errors, &role.title, &format!("{path}.title"));
        text(
            &mut errors,
            &role.description,
            &format!("{path}.description"),
        );
        provenance(
            &mut errors,
            &mut warnings,
            role.origin,
            &role.references,
            &sources,
            &path,
        );
    }
    for (index, field) in definition.case_fields.iter().enumerate() {
        let path = format!("case_fields[{index}]");
        text(&mut errors, &field.title, &format!("{path}.title"));
        text(&mut errors, &field.prompt, &format!("{path}.prompt"));
        provenance(
            &mut errors,
            &mut warnings,
            field.origin,
            &field.references,
            &sources,
            &path,
        );
        let mut options = BTreeSet::new();
        for (index, option) in field.options.iter().enumerate() {
            let path = format!("{path}.options[{index}]");
            text(&mut errors, option, &path);
            require(
                &mut errors,
                options.insert(option),
                "duplicate_option",
                &path,
                "Options must be unique.",
            );
        }
    }
    for (index, document) in definition.documents.iter().enumerate() {
        let path = format!("documents[{index}]");
        text(&mut errors, &document.title, &format!("{path}.title"));
        text(&mut errors, &document.guidance, &format!("{path}.guidance"));
        provenance(
            &mut errors,
            &mut warnings,
            document.origin,
            &document.references,
            &sources,
            &path,
        );
        require(
            &mut errors,
            folders.contains(document.folder.as_str()),
            "unknown_folder",
            &format!("{path}.folder"),
            "The document folder must be declared in workspace.folders.",
        );
        let mut used_contexts = BTreeSet::new();
        for (index, usage) in document.uses.iter().enumerate() {
            let path = format!("{path}.uses[{index}]");
            require(
                &mut errors,
                contexts.contains(usage.context.as_str()),
                "unknown_context",
                &format!("{path}.context"),
                "The context must be declared in contexts.",
            );
            require(
                &mut errors,
                used_contexts.insert(&usage.context),
                "duplicate_document_use",
                &path,
                "Only one use per document category and context is allowed.",
            );
            if let Some(note) = &usage.note {
                text(&mut errors, note, &format!("{path}.note"));
            }
            if usage.expectation != WorkspaceExpectation::Expected {
                require(
                    &mut errors,
                    usage.note.is_some(),
                    "expectation_note_required",
                    &format!("{path}.note"),
                    "Conditional and to-confirm expectations require a human-readable explanation.",
                );
                warnings.push(diagnostic("expectation_to_resolve", &path, "Applicability remains a human choice for each case; the preview does not resolve it."));
            }
        }
    }
    provenance(
        &mut errors,
        &mut warnings,
        definition.workspace.origin,
        &definition.workspace.references,
        &sources,
        "workspace",
    );
    for (index, folder) in definition.workspace.folders.iter().enumerate() {
        text(
            &mut errors,
            &folder.title,
            &format!("workspace.folders[{index}].title"),
        );
        text(
            &mut errors,
            &folder.purpose,
            &format!("workspace.folders[{index}].purpose"),
        );
    }
    for (index, page) in definition.workspace.pages.iter().enumerate() {
        let path = format!("workspace.pages[{index}]");
        text(&mut errors, &page.title, &format!("{path}.title"));
        ids(
            &mut errors,
            page.sections.iter().map(|x| x.id.as_str()),
            &format!("{path}.sections"),
        );
        for (index, section) in page.sections.iter().enumerate() {
            let path = format!("{path}.sections[{index}]");
            text(&mut errors, &section.title, &format!("{path}.title"));
            require(
                &mut errors,
                section.text.is_some() != section.view.is_some(),
                "invalid_section",
                &path,
                "A section must contain exactly one of text or view.",
            );
            if let Some(content) = &section.text {
                text(&mut errors, content, &format!("{path}.text"));
                require(
                    &mut errors,
                    !["{{", "{%", "${"]
                        .iter()
                        .any(|marker| content.contains(marker)),
                    "template_not_supported",
                    &format!("{path}.text"),
                    "Initial text cannot contain template expressions.",
                );
            }
        }
    }
    for (index, guidance) in definition.guidance.iter().enumerate() {
        let path = format!("guidance[{index}]");
        text(&mut errors, &guidance.text, &format!("{path}.text"));
        provenance(
            &mut errors,
            &mut warnings,
            guidance.origin,
            &guidance.references,
            &sources,
            &path,
        );
    }
    for (index, question) in definition.questions.iter().enumerate() {
        let path = format!("questions[{index}]");
        text(&mut errors, &question.text, &format!("{path}.text"));
        provenance(
            &mut errors,
            &mut warnings,
            question.origin,
            &question.references,
            &sources,
            &path,
        );
        let mut seen = BTreeSet::new();
        for (index, context) in question.contexts.iter().enumerate() {
            let path = format!("{path}.contexts[{index}]");
            require(
                &mut errors,
                contexts.contains(context.as_str()),
                "unknown_context",
                &path,
                "The question context must be declared in contexts.",
            );
            require(
                &mut errors,
                seen.insert(context),
                "duplicate_context",
                &path,
                "Question contexts must not be repeated.",
            );
        }
        warnings.push(diagnostic(
            "unresolved_question",
            &path,
            "This framework question remains open; publication and preview do not answer it.",
        ));
    }
    ValidationResult {
        valid: errors.is_empty(),
        errors,
        warnings,
    }
}

/// Describe what would be organized, without creating anything or inventing case state.
pub fn preview_workspace(definition: &WorkspaceDefinition) -> WorkspacePreview {
    let validation = validate_workspace(definition);
    let mut counts = WorkspaceCounts::default();
    if validation.valid {
        counts = WorkspaceCounts {
            sources: definition.sources.len(),
            unbound_sources: definition
                .sources
                .iter()
                .filter(|x| x.document_id.is_none())
                .count(),
            contexts: definition.contexts.len(),
            roles: definition.roles.len(),
            case_fields: definition.case_fields.len(),
            documents: definition.documents.len(),
            document_uses: definition.documents.iter().map(|x| x.uses.len()).sum(),
            folders: definition.workspace.folders.len(),
            pages: definition.workspace.pages.len(),
            guidance: definition.guidance.len(),
            unresolved_questions: definition.questions.len(),
            proposals: validation
                .warnings
                .iter()
                .filter(|x| x.code == "proposal_to_review")
                .count(),
            ..WorkspaceCounts::default()
        };
        for section in definition.workspace.pages.iter().flat_map(|x| &x.sections) {
            counts.editable_sections += usize::from(section.text.is_some());
            counts.projected_sections += usize::from(section.view.is_some());
        }
    }
    WorkspacePreview {
        definition: validation.valid.then(|| definition.clone()), validation, counts,
        limitations: vec![
            "Preview only: no files, pages, permissions, workflow transitions or human decisions are created.".into(),
            "Structural validity does not certify complete reading or business interpretation.".into(),
            "Contexts, roles, fields, applicability and questions remain for humans to resolve; no answers or people are selected.".into(),
            "Text sections are initial editable prose. View sections project canonical structured case records; they are not a second editable authority. Delayed projections must be identified and refreshed by the application.".into(),
            "Proposals retain their origin after acceptance. Wiki publication does not certify compliance or a future decision-maker's authority.".into(),
        ],
    }
}
