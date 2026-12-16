use serde_json::json;

use super::*;

const DRAFT: &str = "\
schema: 2
key: offre
name: Offre
roles:
  - key: chef_offre   # owns the bid
    name: Chef d'offre
  - key: direction
    name: Direction
phases:
  # First look at the tender.
  - key: qualification
    name: Qualification
    activities:
      - key: analyser
        name: Analyser le DCE
        deliverables: [{ key: synthese, name: Synthèse }]
  - key: chiffrage
    name: Chiffrage
    needs: [qualification]
    activities:
      # Prices first.
      - key: bpu
        name: Établir le BPU
        description: Prix unitaires
      - key: marge
        name: Calculer la marge
";

fn ops(value: serde_json::Value) -> Vec<ProcessOperation> {
    serde_json::from_value(value).unwrap()
}

fn apply(value: serde_json::Value) -> Result<EditOutcome, EditRefusal> {
    apply_operations(DRAFT, ProcessScope::Team, &ops(value))
}

#[test]
fn set_by_key_path_keeps_comments_and_order() {
    let out = apply(json!([
        {"op": "set", "path": "phases.chiffrage.activities.bpu.name", "value": "Établir le bordereau"},
        {"op": "add", "path": "checkpoints", "value": {
            "key": "price_review", "name": "Revue du prix", "needs": ["chiffrage"], "by": "direction"
        }}
    ]))
    .unwrap();
    assert!(
        out.yaml
            .contains("# Prices first.\n      - key: bpu\n        name: Établir le bordereau\n")
    );
    assert!(out.yaml.contains("  - key: chef_offre   # owns the bid\n"));
    assert!(out.yaml.contains("  # First look at the tender.\n"));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let def = out.report.definition.unwrap();
    // One decider written as a plain role key reads as a committee of one.
    assert_eq!(def.checkpoint("price_review").unwrap().by, ["direction"]);
    // Adding a decider to that single role makes a committee of two.
    let added = apply_operations(
        &out.yaml,
        ProcessScope::Team,
        &ops(json!([
            {"op": "add", "path": "checkpoints.price_review.by", "value": "chef_offre"}
        ])),
    )
    .unwrap();
    assert!(added.report.is_valid(), "{:?}", added.report.diagnostics);
    assert_eq!(
        added
            .report
            .definition
            .unwrap()
            .checkpoint("price_review")
            .unwrap()
            .by,
        ["direction", "chef_offre"]
    );
}

#[test]
fn a_checkpoint_is_created_renamed_staffed_and_removed_by_path() {
    // Between two phases: the checkpoint needs the first, the second needs it.
    let created = apply_operations(
        DRAFT,
        ProcessScope::Team,
        &ops(json!([
            {"op": "add", "path": "checkpoints", "value": {
                "key": "go_no_go", "name": "Go / No-Go", "needs": ["qualification"],
                "by": ["direction"], "requires": ["synthese"]
            }},
            {"op": "set", "path": "phases.chiffrage.needs.qualification", "value": "go_no_go"}
        ])),
    )
    .unwrap();
    assert!(
        created.report.is_valid(),
        "{:?}",
        created.report.diagnostics
    );
    assert_eq!(
        created
            .report
            .definition
            .unwrap()
            .phase("chiffrage")
            .unwrap()
            .needs,
        ["go_no_go"]
    );
    let edited = apply_operations(
        &created.yaml,
        ProcessScope::Team,
        &ops(json!([
            {"op": "set", "path": "checkpoints.go_no_go.name", "value": "Comité d'engagement"},
            {"op": "add", "path": "checkpoints.go_no_go.by", "value": "chef_offre"},
            {"op": "add", "path": "checkpoints.go_no_go.criteria", "value": "Marge supérieure à 15 %"},
            {"op": "remove", "path": "checkpoints.go_no_go.requires.synthese"},
            {"op": "add", "path": "checkpoints.go_no_go.deliverables",
             "value": {"key": "engagement_minutes", "name": "Compte rendu du comité"}}
        ])),
    )
    .unwrap();
    assert!(edited.report.is_valid(), "{:?}", edited.report.diagnostics);
    let def = edited.report.definition.unwrap();
    assert_eq!(
        def.checkpoint("go_no_go").unwrap(),
        &Checkpoint {
            key: "go_no_go".into(),
            name: "Comité d'engagement".into(),
            description: None,
            guidance: None,
            needs: vec!["qualification".into()],
            by: vec!["direction".into(), "chef_offre".into()],
            criteria: vec!["Marge supérieure à 15 %".into()],
            requires: Vec::new(),
            deliverables: vec![Deliverable {
                key: "engagement_minutes".into(),
                name: "Compte rendu du comité".into(),
                description: None,
            }],
        }
    );
    // Removed, the phase after it comes after what it decided on again.
    let removed = apply_operations(
        &edited.yaml,
        ProcessScope::Team,
        &ops(json!([{"op": "remove", "path": "checkpoints.go_no_go"}])),
    )
    .unwrap();
    assert!(
        removed.report.is_valid(),
        "{:?}",
        removed.report.diagnostics
    );
    let def = removed.report.definition.unwrap();
    assert_eq!(def.phase("chiffrage").unwrap().needs, ["qualification"]);
    // A checkpoint is no field of a phase, whatever its former name.
    for field in ["gate", "checkpoint"] {
        let refused = apply(json!([
            {"op": "set", "path": format!("phases.chiffrage.{field}"), "value": {"by": "direction"}}
        ]))
        .unwrap_err();
        assert_eq!(refused.rule, "unknown_key");
    }
}

#[test]
fn diagnostic_paths_are_accepted() {
    let out = apply(
        json!([{"op": "set", "path": "phases[1].activities[0].guidance", "value": "Prix publics"}]),
    )
    .unwrap();
    let def = out.report.definition.unwrap();
    assert_eq!(
        def.tree().item("bpu").unwrap().work.guidance.as_deref(),
        Some("Prix publics")
    );
}

#[test]
fn add_before_an_item_and_create_a_missing_list() {
    let out = apply(json!([
        {"op": "add", "path": "phases.chiffrage.activities", "before": "marge",
         "value": {"key": "metres", "name": "Relever les métrés"}},
        {"op": "add", "path": "expected", "value": {"key": "dce", "name": "DCE"}},
        {"op": "add", "path": "phases.chiffrage.activities.bpu.inputs", "value": "expected:dce"}
    ]))
    .unwrap();
    let def = out.report.definition.unwrap();
    let keys: Vec<_> = def
        .phase("chiffrage")
        .unwrap()
        .activities
        .iter()
        .map(|a| a.key.as_str())
        .collect();
    assert_eq!(keys, ["bpu", "metres", "marge"]);
    assert_eq!(def.expected[0].key, "dce");
    assert_eq!(
        def.tree().item("bpu").unwrap().work.inputs,
        ["expected:dce"]
    );
    assert!(out.yaml.contains("# Prices first."));
}

#[test]
fn remove_by_key_or_reference_text() {
    let out = apply(json!([
        {"op": "remove", "path": "phases.chiffrage.needs.qualification"},
        {"op": "remove", "path": "phases.chiffrage.activities.marge"}
    ]))
    .unwrap();
    let def = out.report.definition.unwrap();
    let phase = def.phase("chiffrage").unwrap();
    assert!(phase.needs.is_empty());
    assert_eq!(phase.activities.len(), 1);
}

#[test]
fn move_carries_the_comments_across_phases() {
    let out = apply(json!([
        {"op": "move", "path": "phases.chiffrage.activities.bpu", "to": "phases.qualification.activities"},
        {"op": "move", "path": "phases.chiffrage", "before": "qualification"}
    ]))
    .unwrap();
    let def = out.report.definition.unwrap();
    assert_eq!(def.phases[0].key, "chiffrage");
    let keys: Vec<_> = def
        .phase("qualification")
        .unwrap()
        .activities
        .iter()
        .map(|a| a.key.as_str())
        .collect();
    assert_eq!(keys, ["analyser", "bpu"]);
    assert!(
        out.yaml.contains("# Prices first.\n      - key: bpu"),
        "{}",
        out.yaml
    );
    // Saved even though the moved order now breaks a rule: the diagnostics say so.
    assert!(
        out.report
            .diagnostics
            .iter()
            .all(|d| d.rule != "unknown_key")
    );
}

#[test]
fn refusals_name_the_operation_and_the_closest_names() {
    let error = apply(json!([
        {"op": "set", "path": "name", "value": "Offre 2"},
        {"op": "set", "path": "phases.chifrage.name", "value": "X"}
    ]))
    .unwrap_err();
    assert_eq!(error.rule, "unknown_path");
    assert_eq!(error.operation, Some(1));
    assert_eq!(error.suggestions[0], "chiffrage");

    let error =
        apply(json!([{"op": "set", "path": "phases.chiffrage.tasks", "value": []}])).unwrap_err();
    assert_eq!(error.rule, "unknown_key");

    let error = apply(json!([{"op": "remove", "path": "phases.chiffrage.gaet"}])).unwrap_err();
    assert_eq!(error.rule, "unknown_path");
}

#[test]
fn rule_breaks_are_saved_with_their_diagnostics() {
    let out = apply(json!([{"op": "add", "path": "checkpoints", "value": {
        "key": "revue", "name": "Revue", "needs": ["chiffrage"], "by": "directeur"
    }}]))
    .unwrap();
    let unknown = out
        .report
        .diagnostics
        .iter()
        .find(|d| d.rule == "unknown_reference")
        .unwrap();
    assert_eq!(unknown.path, "checkpoints[0].by[0]");
    assert!(unknown.suggestions.contains(&"direction".to_owned()));
}

#[test]
fn whole_text_only_over_an_empty_draft() {
    assert_eq!(
        write_whole(DRAFT, DRAFT, ProcessScope::Team)
            .unwrap_err()
            .rule,
        "not_empty"
    );
    assert!(
        write_whole("  \n", DRAFT, ProcessScope::Team)
            .unwrap()
            .report
            .is_valid()
    );
    assert_eq!(
        write_whole("", "a: [", ProcessScope::Team)
            .unwrap_err()
            .rule,
        "unreadable_yaml"
    );
    assert_eq!(
        apply_operations(
            "",
            ProcessScope::Team,
            &ops(json!([{"op": "remove", "path": "name"}]))
        )
        .unwrap_err()
        .rule,
        "empty_draft"
    );
    assert_eq!(
        apply_operations(
            "a: [",
            ProcessScope::Team,
            &ops(json!([{"op": "remove", "path": "a"}]))
        )
        .unwrap_err()
        .rule,
        "unreadable_yaml"
    );
}

#[test]
fn operations_are_strict_and_all_or_nothing() {
    assert!(
        serde_json::from_value::<Vec<ProcessOperation>>(
            json!([{"op": "set", "path": "a", "value": 1, "x": 2}])
        )
        .is_err()
    );
    assert_eq!(apply(json!([])).unwrap_err().rule, "invalid_operation");
}

#[test]
fn format_reference_example_parses_as_a_process() {
    // The reference's skeleton stays a readable process text: its YAML part
    // (until the first blank line after `completion`) is valid YAML.
    let yaml = FORMAT_REFERENCE
        .split_once("\n\n")
        .unwrap()
        .1
        .split_once("\n\n")
        .unwrap()
        .0;
    let report = parse_process(yaml, ProcessScope::Team);
    assert!(
        report
            .diagnostics
            .iter()
            .all(|d| d.rule != "yaml_syntax" && d.rule != "unknown_key"),
        "{:?}",
        report.diagnostics
    );
}

fn listed(out: &EditOutcome) -> Vec<(String, String, Option<String>)> {
    out.changes
        .changes
        .iter()
        .map(|c| (c.kind.clone(), c.target.clone(), c.position.clone()))
        .collect()
}

#[test]
fn an_edit_describes_what_it_changed_with_numbers() {
    let out = apply(json!([
        {"op": "set", "path": "phases.chiffrage.activities.bpu.name", "value": "Établir le bordereau"},
        {"op": "remove", "path": "phases.qualification.activities.analyser.deliverables.synthese"},
        {"op": "add", "path": "phases", "value": {"key": "depot", "name": "Dépôt", "activities": [
            {"key": "deposer", "name": "Déposer l'offre"}
        ]}}
    ]))
    .unwrap();
    let some = |s: &str| Some(s.to_string());
    assert_eq!(
        listed(&out),
        vec![
            ("deliverable_removed".into(), "Synthèse".into(), some("1.1")),
            (
                "activity_renamed".into(),
                "Établir le bordereau".into(),
                some("2.1")
            ),
            ("phase_added".into(), "Dépôt".into(), some("3")),
            (
                "activity_added".into(),
                "Déposer l'offre".into(),
                some("3.1")
            ),
        ]
    );
    assert_eq!(out.changes.more, 0);
}

#[test]
fn a_whole_text_is_described_as_written() {
    let out = write_whole("", DRAFT, ProcessScope::Team).unwrap();
    assert_eq!(
        listed(&out),
        vec![("process_written".into(), "Offre".into(), None)]
    );
}
