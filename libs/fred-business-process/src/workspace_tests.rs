use serde_json::{Value, json};

use crate::*;

fn acquisition() -> Value {
    json!({
        "schema_version": 1, "id": "library-acquisition", "version": 2,
        "title": "Library acquisition",
        "sources": [{"id": "handbook", "title": "Collection handbook", "document_id": null,
            "sha256": "a".repeat(64)}],
        "contexts": [{"id": "selection", "title": "Selection", "purpose": "Compare proposed acquisitions",
            "origin": "source", "references": [{"source": "handbook", "locator": "Section 2"}]}],
        "roles": [{"id": "librarian", "title": "Collection librarian", "description": "Prepare acquisition choices",
            "origin": "proposal", "references": []}],
        "case_fields": [{"id": "collection", "title": "Collection", "prompt": "Which collection needs this item?",
            "options": ["Reference", "Lending"], "origin": "proposal", "references": []}],
        "documents": [{"id": "catalogue", "title": "Supplier catalogue", "folder": "received",
            "uses": [{"context": "selection", "expectation": "conditional", "note": "If an external supplier is considered"}],
            "guidance": "Compare dated offers", "origin": "source",
            "references": [{"source": "handbook", "locator": "Section 3"}]}],
        "workspace": {"origin": "proposal", "references": [],
            "folders": [{"id": "received", "title": "Received material", "purpose": "Keep original offers"}],
            "pages": [{"id": "working", "title": "Acquisition notes", "sections": [
                {"id": "introduction", "title": "Purpose", "text": "Record the scope of the acquisition."},
                {"id": "framing", "title": "Case", "view": "case"},
                {"id": "evidence", "title": "Evidence", "view": "evidence"},
                {"id": "decisions", "title": "Decisions", "view": "decisions"},
                {"id": "questions", "title": "Questions", "view": "questions"}
            ]}]
        },
        "guidance": [{"id": "versions", "text": "Keep the date and source of each offer.", "origin": "proposal", "references": []}],
        "questions": [{"id": "budget", "text": "Which budget is available?", "contexts": ["selection"],
            "origin": "proposal", "references": []}]
    })
}

fn maintenance() -> Value {
    json!({
        "schema_version": 1, "id": "equipment-maintenance", "version": 1,
        "title": "Equipment maintenance",
        "sources": [],
        "contexts": [
            {"id": "inspection", "title": "Inspection", "purpose": "Describe the equipment condition", "origin": "proposal", "references": []},
            {"id": "repair", "title": "Repair", "purpose": "Record planned repairs", "origin": "proposal", "references": []}
        ],
        "roles": [], "case_fields": [],
        "documents": [{"id": "photos", "title": "Equipment photographs", "folder": "observations",
            "uses": [{"context": "inspection", "expectation": "expected"},
                {"context": "repair", "expectation": "to_confirm", "note": "The technician determines whether new photographs are needed"}],
            "guidance": "Identify when photographs were taken", "origin": "proposal", "references": []}],
        "workspace": {"origin": "proposal", "references": [],
            "folders": [{"id": "observations", "title": "Observations", "purpose": "Keep inspection material"}],
            "pages": [{"id": "log", "title": "Maintenance log", "sections": []}]},
        "guidance": [], "questions": []
    })
}

fn definition(value: Value) -> WorkspaceDefinition {
    serde_json::from_value(value).expect("valid generic fixture")
}

fn codes(value: Value) -> Vec<String> {
    validate_workspace(&definition(value))
        .errors
        .into_iter()
        .map(|d| d.code)
        .collect()
}

#[test]
fn two_unrelated_processes_use_the_same_contract_without_default_case_state() {
    for fixture in [acquisition(), maintenance()] {
        let definition = definition(fixture);
        let preview = preview_workspace(&definition);
        assert!(preview.validation.valid, "{:?}", preview.validation.errors);
        assert_eq!(preview.definition, Some(definition.clone()));
        assert_eq!(
            serde_json::from_value::<WorkspaceDefinition>(
                serde_json::to_value(&definition).unwrap()
            )
            .unwrap(),
            definition
        );
        assert_eq!(preview, preview_workspace(&definition));
    }
    let preview = preview_workspace(&definition(acquisition()));
    assert_eq!(preview.counts.unbound_sources, 1);
    assert_eq!(preview.counts.editable_sections, 1);
    assert_eq!(preview.counts.projected_sections, 4);
    assert_eq!(preview.counts.unresolved_questions, 1);
    assert_eq!(preview.counts.proposals, 5);
    for code in [
        "unbound_source",
        "proposal_to_review",
        "expectation_to_resolve",
        "unresolved_question",
    ] {
        assert!(preview.validation.warnings.iter().any(|d| d.code == code));
    }
}

#[test]
fn every_object_is_closed_and_rejects_injected_authority_or_execution() {
    for pointer in [
        "",
        "/sources/0",
        "/contexts/0",
        "/contexts/0/references/0",
        "/roles/0",
        "/case_fields/0",
        "/documents/0",
        "/documents/0/uses/0",
        "/workspace",
        "/workspace/folders/0",
        "/workspace/pages/0",
        "/workspace/pages/0/sections/0",
        "/guidance/0",
        "/questions/0",
    ] {
        let mut fixture = acquisition();
        fixture
            .pointer_mut(pointer)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert("approved_by".into(), json!("model"));
        assert!(
            serde_json::from_value::<WorkspaceDefinition>(fixture).is_err(),
            "{pointer}"
        );
    }
    let json = serde_json::to_string(&acquisition()).unwrap();
    let duplicate = json.replacen(
        "\"schema_version\":1",
        "\"schema_version\":1,\"schema_version\":1",
        1,
    );
    assert!(serde_json::from_str::<WorkspaceDefinition>(&duplicate).is_err());
}

#[test]
fn lists_are_required_and_document_binding_is_explicitly_nullable() {
    for field in [
        "sources",
        "contexts",
        "roles",
        "case_fields",
        "documents",
        "guidance",
        "questions",
    ] {
        let mut fixture = acquisition();
        fixture.as_object_mut().unwrap().remove(field);
        assert!(
            serde_json::from_value::<WorkspaceDefinition>(fixture).is_err(),
            "{field}"
        );
    }
    let mut fixture = acquisition();
    fixture["sources"][0]
        .as_object_mut()
        .unwrap()
        .remove("document_id");
    assert!(serde_json::from_value::<WorkspaceDefinition>(fixture).is_err());
    for pointer in [
        "/workspace/pages/0/sections/0/text",
        "/workspace/pages/0/sections/1/view",
        "/documents/0/uses/0/note",
    ] {
        let mut fixture = acquisition();
        *fixture.pointer_mut(pointer).unwrap() = Value::Null;
        assert!(
            serde_json::from_value::<WorkspaceDefinition>(fixture).is_err(),
            "{pointer}"
        );
    }
}

#[test]
fn rejects_unknown_vocabulary_and_inconsistent_sections() {
    for (pointer, value) in [
        ("/contexts/0/origin", "approved"),
        ("/documents/0/uses/0/expectation", "validated"),
        ("/workspace/pages/0/sections/1/view", "sql"),
    ] {
        let mut fixture = acquisition();
        *fixture.pointer_mut(pointer).unwrap() = json!(value);
        assert!(serde_json::from_value::<WorkspaceDefinition>(fixture).is_err());
    }
    let mut fixture = acquisition();
    fixture["workspace"]["pages"][0]["sections"][0]["view"] = json!("case");
    assert!(codes(fixture).contains(&"invalid_section".into()));
    let mut fixture = acquisition();
    fixture["workspace"]["pages"][0]["sections"][0]
        .as_object_mut()
        .unwrap()
        .remove("text");
    assert!(codes(fixture).contains(&"invalid_section".into()));
    let mut fixture = acquisition();
    fixture["workspace"]["pages"][0]["sections"][0]["text"] = json!("{{ execute() }}");
    assert!(codes(fixture).contains(&"template_not_supported".into()));
}

#[test]
fn rejects_dangling_references_and_uncited_source_claims() {
    for (pointer, expected) in [
        ("/contexts/0/references/0/source", "unknown_source"),
        ("/documents/0/folder", "unknown_folder"),
        ("/documents/0/uses/0/context", "unknown_context"),
        ("/questions/0/contexts/0", "unknown_context"),
    ] {
        let mut fixture = acquisition();
        *fixture.pointer_mut(pointer).unwrap() = json!("missing");
        assert!(codes(fixture).contains(&expected.into()), "{pointer}");
    }
    let mut fixture = acquisition();
    fixture["contexts"][0]["references"] = json!([]);
    assert!(codes(fixture).contains(&"source_reference_required".into()));
    let mut fixture = acquisition();
    fixture["contexts"][0]["references"][0]["locator"] = json!(" ");
    assert!(codes(fixture).contains(&"invalid_text".into()));
}

#[test]
fn identifiers_are_unique_per_collection_and_never_paths_or_commands() {
    for pointer in [
        "/sources",
        "/contexts",
        "/roles",
        "/case_fields",
        "/documents",
        "/guidance",
        "/questions",
        "/workspace/folders",
        "/workspace/pages",
        "/workspace/pages/0/sections",
    ] {
        let mut fixture = acquisition();
        let array = fixture
            .pointer_mut(pointer)
            .unwrap()
            .as_array_mut()
            .unwrap();
        array.push(array[0].clone());
        assert!(codes(fixture).contains(&"duplicate_id".into()), "{pointer}");
    }
    for invalid in [
        "",
        "../escape",
        "/tmp/work",
        "a/b",
        "$(run)",
        "a;b",
        "a b",
        "a.b",
    ] {
        let mut fixture = acquisition();
        fixture["workspace"]["folders"][0]["id"] = json!(invalid);
        assert!(codes(fixture).contains(&"invalid_id".into()), "{invalid}");
    }
    let mut fixture = acquisition();
    let page = fixture["workspace"]["pages"][0].clone();
    fixture["workspace"]["pages"]
        .as_array_mut()
        .unwrap()
        .push(page);
    fixture["workspace"]["pages"][1]["id"] = json!("another-page");
    assert!(
        validate_workspace(&definition(fixture)).valid,
        "Section IDs are scoped to their page"
    );
}

#[test]
fn uses_options_and_question_contexts_cannot_repeat() {
    for (pointer, expected) in [
        ("/documents/0/uses", "duplicate_document_use"),
        ("/case_fields/0/options", "duplicate_option"),
        ("/questions/0/contexts", "duplicate_context"),
        ("/contexts/0/references", "duplicate_reference"),
    ] {
        let mut fixture = acquisition();
        let array = fixture
            .pointer_mut(pointer)
            .unwrap()
            .as_array_mut()
            .unwrap();
        array.push(array[0].clone());
        assert!(codes(fixture).contains(&expected.into()), "{pointer}");
    }
    for expectation in ["conditional", "to_confirm"] {
        let mut fixture = acquisition();
        fixture["documents"][0]["uses"][0]["expectation"] = json!(expectation);
        fixture["documents"][0]["uses"][0]
            .as_object_mut()
            .unwrap()
            .remove("note");
        assert!(codes(fixture).contains(&"expectation_note_required".into()));
    }
    let mut fixture = acquisition();
    fixture["documents"][0]["uses"][0]["note"] = json!(" ");
    assert!(codes(fixture).contains(&"invalid_text".into()));
}

#[test]
fn source_hashes_are_syntax_checked_but_never_certified() {
    for invalid in ["", "abc", &"g".repeat(64)] {
        let mut fixture = acquisition();
        fixture["sources"][0]["sha256"] = json!(invalid);
        assert!(codes(fixture).contains(&"invalid_sha256".into()));
    }
    let mut fixture = acquisition();
    fixture["sources"][0]["sha256"] = json!("ABCDEF0123456789".repeat(4));
    fixture["sources"][0]["document_id"] = json!("shared-document-reference");
    let preview = preview_workspace(&definition(fixture));
    assert!(preview.validation.valid);
    assert_eq!(preview.counts.unbound_sources, 0);
    assert!(
        preview
            .validation
            .warnings
            .iter()
            .any(|x| x.code == "source_not_verified")
    );
    assert!(
        preview
            .limitations
            .iter()
            .any(|x| x.contains("complete reading or business interpretation"))
    );
}

#[test]
fn bounds_invalid_input_before_producing_an_organization() {
    for pointer in ["/contexts", "/workspace/folders", "/workspace/pages"] {
        let mut fixture = acquisition();
        *fixture.pointer_mut(pointer).unwrap() = json!([]);
        assert!(codes(fixture).contains(&"empty_collection".into()));
    }
    let mut fixture = acquisition();
    fixture["schema_version"] = json!(2);
    fixture["version"] = json!(0);
    let errors = codes(fixture);
    assert!(errors.contains(&"unsupported_schema_version".into()));
    assert!(errors.contains(&"invalid_version".into()));
    let mut fixture = acquisition();
    fixture["title"] = json!("x".repeat(MAX_WORKSPACE_BYTES));
    let preview = preview_workspace(&definition(fixture));
    assert!(!preview.validation.valid);
    assert_eq!(preview.validation.errors.len(), 1);
    assert_eq!(preview.validation.errors[0].code, "workspace_size_limit");
    assert!(preview.definition.is_none());
    assert_eq!(preview.counts, WorkspaceCounts::default());
}

#[test]
fn openapi_preserves_the_required_nullable_source_binding() {
    #[derive(utoipa::OpenApi)]
    #[openapi(components(schemas(WorkspaceDefinition, WorkspacePreview)))]
    struct Api;
    let api = serde_json::to_value(<Api as utoipa::OpenApi>::openapi()).unwrap();
    let source = &api["components"]["schemas"]["WorkspaceSource"];
    assert!(
        source["required"]
            .as_array()
            .unwrap()
            .contains(&json!("document_id"))
    );
    assert_eq!(source["additionalProperties"], json!(false));
    assert!(api["components"]["schemas"]["WorkspaceView"].is_object());
}
