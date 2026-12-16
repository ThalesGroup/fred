//! The outline people and assistants designate elements by, and the references a
//! removal or a move fixes so that nothing points at what is gone.

use serde_json::json;

use super::tests::definition;
use super::*;

/// The frontend's `NESTED_EXAMPLE_YAML` (process.testUtils.ts): its numbers are
/// pinned by processYaml.test.ts ("numbers every phase and activity in YAML order"),
/// the outline must give the same.
const FRONTEND_NESTED: &str = "schema: 2
key: capture
name: Capture
guidance: |
  ## Rules
  Every decision is written down.
roles:
  - { key: capture_lead, name: Capture lead, guidance: Owns the capture plan. }
  - { key: sales, name: Sales }
phases:
  - key: qualify
    name: Qualify
    owner: capture_lead
    activities:
      - key: customer
        name: Know the customer
        owner: sales
        contributors: [capture_lead]
        activities:
          - key: map_people
            name: Map the people
            deliverables: [{ key: org_chart, name: Org chart }]
          - key: meet
            name: Meet them
            needs: [map_people]
            agent: team/notes
      - key: review
        name: Capture review
        required: false
        guidance: Thirty minutes, every two weeks.
  - key: submit
    name: Submit
    needs: [qualify]
    agent: team/submitter
    deliverables: [{ key: offer, name: Offer }]
";

#[test]
fn the_outline_numbers_work_as_the_editor_shows_it() {
    let entries = outline(&definition(FRONTEND_NESTED));
    let listed: Vec<String> = entries
        .iter()
        .map(|e| format!("{} {}", e.number.as_deref().unwrap_or("-"), e.path))
        .collect();
    assert_eq!(
        listed,
        [
            "1 phases.qualify",
            "1.1 phases.qualify.activities.customer",
            "1.1.1 phases.qualify.activities.customer.activities.map_people",
            "1.1.2 phases.qualify.activities.customer.activities.meet",
            "1.2 phases.qualify.activities.review",
            "2 phases.submit",
        ]
    );
    assert_eq!(entries[3].kind, "activity");
    assert_eq!(entries[3].name, "Meet them");
    assert_eq!(entries[5].kind, "phase");
}

#[test]
fn the_outline_names_checkpoints_and_what_they_decide_on() {
    let entries = outline(&definition(DRAFT));
    let checkpoints: Vec<(&str, &str, Vec<&str>)> = entries
        .iter()
        .filter(|e| e.kind == "checkpoint")
        .map(|e| {
            assert_eq!(e.number, None);
            (
                e.name.as_str(),
                e.path.as_str(),
                e.after.iter().map(String::as_str).collect(),
            )
        })
        .collect();
    assert_eq!(
        checkpoints,
        [
            ("Go", "checkpoints.go", vec!["1"]),
            ("Comité", "checkpoints.committee", vec!["3", "4"]),
            (
                "Revue du mémoire",
                "phases.memo.checkpoints.memo_review",
                vec!["3.2"]
            ),
        ]
    );
    // Every path the outline gives names its element in an edit.
    for entry in &entries {
        let renamed = apply(json!([
            {"op": "set", "path": format!("{}.name", entry.path), "value": "Renommé"}
        ]));
        assert!(renamed.is_ok(), "{}: {renamed:?}", entry.path);
    }
}

#[test]
fn a_key_used_twice_in_a_list_is_named_by_position() {
    let yaml = DRAFT.replace("key: pricing\n", "key: memo\n");
    let entries = outline(&parse_process(&yaml, ProcessScope::Team).definition.unwrap());
    let phases: Vec<&str> = entries
        .iter()
        .filter(|e| e.kind == "phase")
        .map(|e| e.path.as_str())
        .collect();
    assert_eq!(
        phases,
        [
            "phases.qualification",
            "phases.planning",
            "phases[2]",
            "phases[3]",
            "phases.submission"
        ]
    );
}

/// A chain of phases with checkpoints between phases and between activities, and
/// deliverables read further on.
const DRAFT: &str = "\
schema: 2
key: offre
name: Offre
roles:
  - { key: lead, name: Lead }
phases:
  - key: qualification
    name: Qualification
    activities:
      - key: analyse
        name: Analyser
        deliverables: [{ key: synthese, name: Synthèse }]
  - key: planning
    name: Organisation
    needs: [go]   # after the Go
    activities:
      - { key: kickoff, name: Lancer, deliverables: [{ key: retroplanning, name: Rétroplanning }] }
  - key: memo
    name: Mémoire
    needs: [planning]
    activities:
      - key: write
        name: Rédiger
        deliverables: [{ key: memoire, name: Mémoire technique }]
      - key: illustrate
        name: Illustrer
        needs: [write]
        deliverables: [{ key: schemas, name: Schémas }]
      - key: reread
        name: Relire
        needs: [memo_review]
        updates: [memoire]
    checkpoints:
      - { key: memo_review, name: Revue du mémoire, needs: [illustrate] }
  - key: pricing
    name: Chiffrage
    needs: [planning]
    activities:
      - { key: price, name: Chiffrer, deliverables: [{ key: prix, name: Offre financière }] }
  - key: submission
    name: Dépôt
    needs: [committee]
    activities:
      - key: submit
        name: Déposer
        inputs: [deliverable:memoire, deliverable:prix, deliverable:minutes]
        deliverables: [{ key: receipt, name: Accusé de dépôt }]
checkpoints:
  - { key: go, name: Go, needs: [qualification], requires: [synthese] }
  - key: committee
    name: Comité
    needs: [memo, pricing]
    requires: [memoire, prix]
    deliverables: [{ key: minutes, name: Compte rendu }]
completion:
  deliverables: [memoire, prix, receipt]
";

fn apply(value: serde_json::Value) -> Result<EditOutcome, EditRefusal> {
    apply_operations(
        DRAFT,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(value).unwrap(),
    )
}

fn edited(value: serde_json::Value) -> (EditOutcome, ProcessDefinition) {
    let out = apply(value).unwrap();
    let def = out.report.definition.clone().unwrap();
    (out, def)
}

/// The fixed references: kind, field, holder (number), reference, now.
fn fixed(out: &EditOutcome) -> Vec<String> {
    out.changes
        .references
        .iter()
        .map(|r| {
            let holder = match &r.position {
                Some(number) => format!("{} ({number})", r.holder),
                None => r.holder.clone(),
            };
            let now = if r.now.is_empty() {
                String::new()
            } else {
                format!(" -> {}", r.now.join(", "))
            };
            format!("{} {}: {holder} / {}{now}", r.kind, r.field, r.reference)
        })
        .collect()
}

#[test]
fn the_draft_is_valid_to_start_with() {
    let report = parse_process(DRAFT, ProcessScope::Team);
    assert!(report.is_valid(), "{:?}", report.diagnostics);
}

#[test]
fn removing_a_phase_drops_the_references_to_its_deliverables() {
    let (out, def) = edited(json!([{"op": "remove", "path": "phases.memo"}]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let committee = def.checkpoint("committee").unwrap();
    assert_eq!(committee.needs, ["pricing"]);
    assert_eq!(committee.requires, ["prix"]);
    let submit = &def.phase("submission").unwrap().activities[0];
    assert_eq!(submit.inputs, ["deliverable:prix", "deliverable:minutes"]);
    assert_eq!(def.completion.unwrap().deliverables, ["prix", "receipt"]);
    assert_eq!(
        fixed(&out),
        [
            "reference_removed needs: Comité / Mémoire",
            "reference_removed inputs: Déposer (4.1) / Mémoire technique",
            "reference_removed requires: Comité / Mémoire technique",
            "reference_removed completion: Offre / Mémoire technique",
        ]
    );
}

#[test]
fn removing_a_phase_puts_what_came_after_it_after_what_it_came_after() {
    let (out, def) = edited(json!([{"op": "remove", "path": "phases.planning"}]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.phase("memo").unwrap().needs, ["go"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["go"]);
    assert!(
        out.yaml
            .contains("    needs: [go]\n    activities:\n      - key: write")
    );
    assert_eq!(
        fixed(&out),
        [
            "needs_repointed needs: Mémoire (2) / Organisation -> Go",
            "needs_repointed needs: Chiffrage (3) / Organisation -> Go",
        ]
    );
    // The removal itself is said once, with the number it had.
    let removed: Vec<_> = out
        .changes
        .changes
        .iter()
        .filter(|c| c.kind.ends_with("_removed"))
        .map(|c| (c.kind.as_str(), c.target.as_str(), c.position.as_deref()))
        .collect();
    assert_eq!(
        removed,
        [
            ("phase_removed", "Organisation", Some("2")),
            ("activity_removed", "Lancer", Some("2.1")),
        ]
    );
}

#[test]
fn removing_a_checkpoint_repoints_its_followers_and_drops_its_minutes() {
    let (out, def) = edited(json!([{"op": "remove", "path": "checkpoints.committee"}]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.phase("submission").unwrap().needs, ["memo", "pricing"]);
    let submit = &def.phase("submission").unwrap().activities[0];
    assert_eq!(submit.inputs, ["deliverable:memoire", "deliverable:prix"]);
    assert_eq!(
        fixed(&out),
        [
            "needs_repointed needs: Dépôt (5) / Comité -> Mémoire, Chiffrage",
            "reference_removed inputs: Déposer (5.1) / Compte rendu",
        ]
    );
}

#[test]
fn removing_a_checkpoint_between_activities_repoints_the_activities_after_it() {
    let (out, def) = edited(json!([
        {"op": "remove", "path": "phases.memo.checkpoints.memo_review"}
    ]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let memo = def.phase("memo").unwrap();
    assert!(memo.checkpoints.is_empty());
    assert_eq!(memo.activities[2].needs, ["illustrate"]);
    assert!(
        !out.yaml
            .contains("checkpoints:\n      - { key: memo_review")
    );
}

#[test]
fn removing_a_deliverable_drops_the_references_to_it() {
    let (out, def) = edited(json!([
        {"op": "remove", "path": "phases.pricing.activities.price.deliverables.prix"}
    ]));
    let submit = &def.phase("submission").unwrap().activities[0];
    assert_eq!(
        submit.inputs,
        ["deliverable:memoire", "deliverable:minutes"]
    );
    assert_eq!(def.checkpoint("committee").unwrap().requires, ["memoire"]);
    assert_eq!(def.completion.unwrap().deliverables, ["memoire", "receipt"]);
    assert_eq!(fixed(&out).len(), 3);
}

#[test]
fn a_checkpoint_left_deciding_on_nothing_keeps_its_diagnostic() {
    let (out, def) = edited(json!([{"op": "remove", "path": "phases.qualification"}]));
    let go = def.checkpoint("go").unwrap();
    assert!(go.needs.is_empty());
    assert!(go.requires.is_empty());
    assert!(
        out.report
            .diagnostics
            .iter()
            .any(|d| d.rule == "checkpoint_without_needs" && d.path == "checkpoints[0].needs"),
        "{:?}",
        out.report.diagnostics
    );
    assert_eq!(
        fixed(&out),
        [
            "reference_removed needs: Go / Qualification",
            "reference_removed requires: Go / Synthèse",
        ]
    );
}

#[test]
fn moving_an_activity_to_another_phase_leaves_no_order_behind() {
    let (out, def) = edited(json!([{
        "op": "move", "path": "phases.memo.activities.illustrate", "to": "phases.pricing.activities"
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let memo = def.phase("memo").unwrap();
    // The checkpoint that decided on it decides on what it came after.
    assert_eq!(memo.checkpoints[0].needs, ["write"]);
    let pricing = def.phase("pricing").unwrap();
    assert_eq!(pricing.activities[1].key, "illustrate");
    assert!(pricing.activities[1].needs.is_empty());
    assert_eq!(
        fixed(&out),
        [
            "needs_repointed needs: Revue du mémoire / Illustrer -> Rédiger",
            "reference_removed needs: Illustrer (4.2) / Rédiger",
        ]
    );
}

#[test]
fn moving_inside_its_own_list_changes_no_reference() {
    let (out, def) = edited(json!([{
        "op": "move", "path": "phases.memo.activities.reread", "before": "write"
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(
        def.phase("memo").unwrap().activities[0].needs,
        ["memo_review"]
    );
    assert!(out.changes.references.is_empty());
}

#[test]
fn a_phase_moved_into_another_becomes_an_activity_without_phase_order() {
    let (out, def) = edited(json!([{
        "op": "move", "path": "phases.pricing", "to": "phases.memo.activities"
    }]));
    let memo = def.phase("memo").unwrap();
    assert_eq!(memo.activities[3].key, "pricing");
    assert!(memo.activities[3].needs.is_empty());
    assert_eq!(def.checkpoint("committee").unwrap().needs, ["memo"]);
    assert_eq!(
        fixed(&out),
        [
            "reference_removed needs: Comité / Chiffrage",
            "reference_removed needs: Chiffrage (3.4) / Organisation",
        ]
    );
}

#[test]
fn each_fixed_reference_says_itself_in_a_sentence() {
    let (out, _) = edited(json!([{"op": "remove", "path": "phases.memo"}]));
    let said: Vec<&str> = out
        .changes
        .references
        .iter()
        .map(|r| r.summary.as_str())
        .collect();
    assert_eq!(
        said,
        [
            "checkpoint «Comité» no longer decides on «Mémoire».",
            "activity 4.1 «Déposer» no longer works from «Mémoire technique».",
            "«Mémoire technique» is no longer presented to checkpoint «Comité».",
            "«Mémoire technique» is no longer a final deliverable of the process.",
        ]
    );
    let (out, _) = edited(json!([{"op": "remove", "path": "phases.planning"}]));
    assert_eq!(
        out.changes.references[0].summary,
        "phase 2 «Mémoire» now comes after «Go» instead of «Organisation»."
    );
}

#[test]
fn a_list_emptied_by_a_move_or_a_removal_disappears() {
    let (out, def) = edited(json!([{
        "op": "move", "path": "phases.pricing.activities.price", "to": "phases.memo.activities"
    }]));
    assert!(!out.yaml.contains("activities: []"), "{}", out.yaml);
    assert!(def.phase("pricing").unwrap().is_leaf());
    let (out, _) = edited(json!([
        {"op": "remove", "path": "phases.memo.checkpoints.memo_review"}
    ]));
    assert!(!out.yaml.contains("checkpoints: []"), "{}", out.yaml);
}

#[test]
fn a_checkpoint_nothing_comes_after_is_said_to_hold_nothing_back() {
    // Added after a phase without the phases after it waiting for it.
    let (out, _) = edited(json!([{"op": "add", "path": "checkpoints", "value": {
        "key": "planning_go", "name": "Revue d'organisation", "needs": ["planning"]
    }}]));
    let warning = out
        .report
        .diagnostics
        .iter()
        .find(|d| d.rule == "checkpoint_locks_nothing")
        .unwrap();
    assert_eq!(warning.path, "checkpoints[2]");
    assert!(
        warning.message.contains("`memo`, `pricing`"),
        "{}",
        warning.message
    );
    // Once they need it, it holds them back.
    let fixed = apply_operations(
        &out.yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([
            {"op": "set", "path": "phases.memo.needs", "value": ["planning_go"]},
            {"op": "set", "path": "phases.pricing.needs", "value": ["planning_go"]}
        ]))
        .unwrap(),
    )
    .unwrap();
    assert!(fixed.report.is_valid(), "{:?}", fixed.report.diagnostics);
    assert!(
        fixed
            .report
            .diagnostics
            .iter()
            .all(|d| d.rule != "checkpoint_locks_nothing")
    );
}
