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

/// The fixed references, as said to the person.
fn fixed(out: &EditOutcome) -> Vec<&str> {
    out.changes
        .references
        .iter()
        .map(|r| r.summary.as_str())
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
            "checkpoint «Comité» no longer decides on «Mémoire».",
            "activity 4.1 «Déposer» no longer works from «Mémoire technique».",
            "«Mémoire technique» is no longer presented to checkpoint «Comité».",
            "«Mémoire technique» is no longer a final deliverable of the process.",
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
            "phase 2 «Mémoire» now comes after «Go» instead of «Organisation».",
            "phase 3 «Chiffrage» now comes after «Go» instead of «Organisation».",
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
            "phase 5 «Dépôt» now comes after «Mémoire», «Chiffrage» instead of «Comité».",
            "activity 5.1 «Déposer» no longer works from «Compte rendu».",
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
            "checkpoint «Go» no longer decides on «Qualification».",
            "«Synthèse» is no longer presented to checkpoint «Go».",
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
            "activity 4.2 «Illustrer» no longer comes after «Rédiger».",
            "checkpoint «Revue du mémoire» now comes after «Rédiger» instead of «Illustrer».",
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
            "activity 3.4 «Chiffrage» no longer comes after «Organisation».",
            "checkpoint «Comité» no longer decides on «Chiffrage».",
        ]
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

#[test]
fn an_element_removed_then_added_back_in_one_batch_keeps_its_references() {
    let memo = definition(DRAFT).phase("memo").unwrap().clone();
    let (out, def) = edited(json!([
        {"op": "remove", "path": "phases.memo"},
        {"op": "add", "path": "phases", "before": "pricing", "value": memo}
    ]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(
        def.checkpoint("committee").unwrap().needs,
        ["memo", "pricing"]
    );
    assert_eq!(
        def.completion.unwrap().deliverables,
        ["memoire", "prix", "receipt"]
    );
    assert!(out.changes.references.is_empty(), "{:?}", fixed(&out));
}

#[test]
fn a_deliverable_moved_to_another_producer_keeps_its_references() {
    let (out, def) = edited(json!([
        {"op": "remove", "path": "phases.memo.activities.write.deliverables.memoire"},
        {"op": "add", "path": "phases.memo.activities.illustrate.deliverables",
         "value": {"key": "memoire", "name": "Mémoire technique"}}
    ]));
    assert!(out.changes.references.is_empty(), "{:?}", fixed(&out));
    let submit = &def.phase("submission").unwrap().activities[0];
    assert_eq!(submit.inputs[0], "deliverable:memoire");
    assert_eq!(
        def.checkpoint("committee").unwrap().requires,
        ["memoire", "prix"]
    );
}

#[test]
fn a_set_that_drops_an_activity_fixes_its_references() {
    let (out, def) = edited(json!([{
        "op": "set", "path": "phases.memo.activities",
        "value": [{"key": "write", "name": "Rédiger",
                   "deliverables": [{"key": "memoire", "name": "Mémoire technique"}]},
                  {"key": "reread", "name": "Relire", "needs": ["memo_review"], "updates": ["memoire"]}]
    }]));
    // The checkpoint that decided on `illustrate` decides on what it came after.
    assert_eq!(def.phase("memo").unwrap().checkpoints[0].needs, ["write"]);
    assert_eq!(
        fixed(&out),
        ["checkpoint «Revue du mémoire» now comes after «Rédiger» instead of «Illustrer»."]
    );
}

#[test]
fn an_unreadable_result_says_its_references_were_not_checked() {
    let out = apply(json!([{"op": "remove", "path": "phases.memo.name"}])).unwrap();
    assert!(out.report.definition.is_none());
    assert_eq!(out.changes.references[0].kind, "not_checked");
}

#[test]
fn a_checkpoint_keeps_its_decision_only_on_what_is_still_beside_it() {
    // The committee also comes after the Go: losing `pricing`, it still comes after the
    // Go alone, never after what `pricing` came after.
    let yaml = DRAFT.replace("needs: [memo, pricing]", "needs: [go, pricing]");
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(
            json!([{"op": "remove", "path": "phases.pricing"}]),
        )
        .unwrap(),
    )
    .unwrap();
    let def = out.report.definition.unwrap();
    assert_eq!(def.checkpoint("committee").unwrap().needs, ["go"]);
}

#[test]
fn a_checkpoint_under_a_repeated_key_is_placed_under_its_own_holder() {
    // Two activities named `write`: the checkpoint stands under the second phase's.
    let yaml = DRAFT.replace(
        "{ key: price, name: Chiffrer",
        "{ key: write, name: Chiffrer",
    );
    let yaml = yaml.replace(
        "      - { key: write, name: Chiffrer, deliverables: [{ key: prix, name: Offre financière }] }\n",
        "      - key: write\n        name: Chiffrer\n        activities:\n          - { key: a, name: A }\n          - { key: b, name: B }\n        checkpoints:\n          - { key: inner, name: Interne, needs: [a] }\n",
    );
    let def = parse_process(&yaml, ProcessScope::Team).definition.unwrap();
    let inner = outline(&def)
        .into_iter()
        .find(|e| e.name == "Interne")
        .unwrap();
    assert_eq!(
        inner.path,
        "phases.pricing.activities.write.checkpoints.inner"
    );
    assert_eq!(inner.after, ["4.1.1"]);
}

#[test]
fn a_checkpoint_added_between_phases_holds_the_phases_after_it() {
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.planning",
        "value": {"name": "Revue d'organisation", "by": "lead"}
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let added = def.checkpoint("planning_review").unwrap();
    assert_eq!(added.needs, ["planning"]);
    assert_eq!(added.by, ["lead"]);
    assert_eq!(def.checkpoints.last().unwrap().key, "planning_review");
    // Both phases that came after it wait for it, in place.
    assert_eq!(def.phase("memo").unwrap().needs, ["planning_review"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["planning_review"]);
    assert!(
        out.yaml
            .contains("    needs: [planning_review]\n    activities:\n      - key: write")
    );
    assert!(
        out.yaml
            .contains("  - key: planning_review\n    name: Revue d'organisation\n    needs:")
    );
    assert_eq!(
        fixed(&out),
        [
            "phase 3 «Mémoire» now comes after «Revue d'organisation» instead of «Organisation».",
            "phase 4 «Chiffrage» now comes after «Revue d'organisation» instead of «Organisation».",
        ]
    );
}

#[test]
fn a_checkpoint_added_between_activities_stands_in_their_parent() {
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.memo.activities.write",
        "value": {"key": "draft_review", "name": "Revue du premier jet"}
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let memo = def.phase("memo").unwrap();
    let keys: Vec<&str> = memo.checkpoints.iter().map(|c| c.key.as_str()).collect();
    assert_eq!(keys, ["memo_review", "draft_review"]);
    assert_eq!(memo.checkpoints[1].needs, ["write"]);
    assert_eq!(memo.activities[1].needs, ["draft_review"]);
    assert!(def.checkpoints.iter().all(|c| c.key != "draft_review"));
    assert_eq!(
        fixed(&out),
        ["activity 3.2 «Illustrer» now comes after «Revue du premier jet» instead of «Rédiger»."]
    );
}

#[test]
fn a_checkpoint_after_work_nothing_follows_creates_its_list() {
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.pricing.activities.price",
        "value": {"name": "Validation du prix"}
    }]));
    let pricing = def.phase("pricing").unwrap();
    assert_eq!(pricing.checkpoints[0].key, "price_review");
    assert_eq!(pricing.checkpoints[0].needs, ["price"]);
    assert!(out.changes.references.is_empty());
    // A key already taken gets a number.
    let (_, def) = edited(json!([
        {"op": "add_checkpoint", "after": "phases.planning", "value": {"name": "Un"}},
        {"op": "add_checkpoint", "after": "phases.planning", "value": {"name": "Deux"}}
    ]));
    assert!(def.checkpoint("planning_review_2").is_some());
}

#[test]
fn a_checkpoint_comes_after_an_element_only() {
    let refused = apply(json!([{
        "op": "add_checkpoint", "after": "phases.memo.name", "value": {"name": "X"}
    }]))
    .unwrap_err();
    assert_eq!(refused.rule, "invalid_operation");
    let refused = apply(json!([{
        "op": "add_checkpoint", "after": "phases.memo", "value": {"name": "X", "critera": ["a"]}
    }]))
    .unwrap_err();
    assert_eq!(refused.rule, "unknown_key");
    assert!(refused.message.contains("critera"), "{}", refused.message);
    assert_eq!(refused.suggestions[0], "criteria");
}

#[test]
fn a_checkpoint_between_parallel_activities_is_said_to_hold_nothing_back() {
    let (out, _) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.qualification.activities.analyse",
        "value": {"name": "Revue"}
    }]));
    assert!(
        out.report
            .diagnostics
            .iter()
            .all(|d| d.rule != "checkpoint_locks_nothing")
    );
    let yaml = DRAFT.replace(
        "        deliverables: [{ key: synthese, name: Synthèse }]\n",
        "        deliverables: [{ key: synthese, name: Synthèse }]\n      - { key: brief, name: Brief }\n",
    );
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([{
            "op": "add_checkpoint", "after": "phases.qualification.activities.analyse",
            "value": {"name": "Revue"}
        }]))
        .unwrap(),
    )
    .unwrap();
    let warning = out
        .report
        .diagnostics
        .iter()
        .find(|d| d.rule == "checkpoint_locks_nothing")
        .unwrap();
    assert!(
        warning.message.contains("`brief` do not wait"),
        "{}",
        warning.message
    );
}

#[test]
fn a_checkpoint_between_phases_holds_only_the_work_named_before() {
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.planning", "before": ["memo"],
        "value": {"name": "Revue d'organisation"}
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    // The phase named comes after it in place; the other one still runs after planning.
    assert_eq!(def.phase("memo").unwrap().needs, ["planning_review"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["planning"]);
    assert!(
        out.yaml
            .contains("    needs: [planning_review]\n    activities:\n      - key: write")
    );
    assert_eq!(
        fixed(&out),
        ["phase 3 «Mémoire» now comes after «Revue d'organisation» instead of «Organisation»."]
    );
}

#[test]
fn a_checkpoint_between_parallel_activities_holds_the_one_named_before() {
    // Live scenario: the deposit never came after the review; the checkpoint added
    // between them makes it wait.
    let yaml = DRAFT.replace(
        "        deliverables: [{ key: synthese, name: Synthèse }]\n",
        "        deliverables: [{ key: synthese, name: Synthèse }]\n      - { key: brief, name: Brief }\n",
    );
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([{
            "op": "add_checkpoint", "after": "phases.qualification.activities.analyse",
            "before": ["brief"], "value": {"name": "Revue"}
        }]))
        .unwrap(),
    )
    .unwrap();
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let def = out.report.definition.clone().unwrap();
    let qualification = def.phase("qualification").unwrap();
    assert_eq!(qualification.activities[1].needs, ["analyse_review"]);
    assert_eq!(qualification.checkpoints[0].needs, ["analyse"]);
    assert!(
        out.report
            .diagnostics
            .iter()
            .all(|d| d.rule != "checkpoint_locks_nothing")
    );
    assert_eq!(
        fixed(&out),
        ["activity 1.2 «Brief» now also comes after «Revue»."]
    );
}

#[test]
fn before_names_work_beside_and_after_only() {
    for (after, before, says) in [
        ("phases.planning", "write", "is not beside"),
        ("phases.planning", "planning", "is not beside"),
        (
            "phases.memo",
            "qualification",
            "comes after `qualification`",
        ),
        (
            "phases.memo.activities.reread",
            "write",
            "comes after `write`",
        ),
    ] {
        let refused = apply(json!([{
            "op": "add_checkpoint", "after": after, "before": [before], "value": {"name": "X"}
        }]))
        .unwrap_err();
        assert_eq!(refused.rule, "invalid_operation", "{after} {before}");
        assert!(refused.message.contains(says), "{}", refused.message);
    }
}

#[test]
fn a_checkpoint_added_then_removed_leaves_the_order_as_it_was() {
    let (out, def) = edited(json!([
        {"op": "add_checkpoint", "after": "phases.planning", "value": {"name": "Revue"}},
        {"op": "remove", "path": "checkpoints.planning_review"}
    ]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.phase("memo").unwrap().needs, ["planning"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["planning"]);
    assert!(fixed(&out).is_empty(), "{:?}", fixed(&out));
    // Work that only came to need it needs nothing more than before.
    let (out, def) = edited(json!([
        {"op": "add_checkpoint", "after": "phases.memo.activities.write", "before": ["reread"],
         "value": {"name": "Revue"}},
        {"op": "move", "path": "phases.memo.checkpoints.write_review", "to": "checkpoints"}
    ]));
    let memo = def.phase("memo").unwrap();
    assert_eq!(memo.activities[1].needs, ["write"]);
    assert_eq!(memo.activities[2].needs, ["memo_review"]);
    assert!(
        fixed(&out).iter().all(|s| !s.contains("now")),
        "{:?}",
        fixed(&out)
    );
}

#[test]
fn setting_a_key_renames_the_element_where_it_is_needed() {
    let (out, def) = edited(json!([
        {"op": "set", "path": "phases.planning.key", "value": "organisation"},
        {"op": "set", "path": "checkpoints.go.key", "value": "go_nogo"},
        {"op": "set", "path": "phases.memo.activities.illustrate.key", "value": "figures"},
        {"op": "set", "path": "phases.memo.key", "value": "technical_memo"}
    ]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.phase("organisation").unwrap().needs, ["go_nogo"]);
    let memo = def.phase("technical_memo").unwrap();
    assert_eq!(memo.needs, ["organisation"]);
    assert_eq!(memo.activities[2].needs, ["memo_review"]);
    assert_eq!(memo.checkpoints[0].needs, ["figures"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["organisation"]);
    assert_eq!(
        def.checkpoint("committee").unwrap().needs,
        ["technical_memo", "pricing"]
    );
    assert!(fixed(&out).is_empty(), "{:?}", fixed(&out));
}

#[test]
fn an_entry_listed_twice_is_said_once() {
    let yaml = DRAFT.replace(
        "    name: Chiffrage\n    needs: [planning]",
        "    name: Chiffrage\n    needs: [planning, planning]",
    );
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([
            {"op": "remove", "path": "phases.planning"}
        ]))
        .unwrap(),
    )
    .unwrap();
    let def = out.report.definition.clone().unwrap();
    assert_eq!(def.phase("pricing").unwrap().needs, ["go"]);
    let pricing: Vec<&str> = fixed(&out)
        .into_iter()
        .filter(|s| s.contains("Chiffrage"))
        .collect();
    assert_eq!(
        pricing,
        ["phase 3 «Chiffrage» now comes after «Go» instead of «Organisation»."]
    );
}

#[test]
fn a_made_key_stays_within_the_key_length() {
    let long = "p".repeat(60);
    let yaml = DRAFT.replace("pricing", &long);
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([
            {"op": "add_checkpoint", "after": format!("phases.{long}"), "value": {"name": "Un"}},
            {"op": "add_checkpoint", "after": format!("phases.{long}"), "value": {"name": "Deux"}}
        ]))
        .unwrap(),
    )
    .unwrap();
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    let def = out.report.definition.clone().unwrap();
    let made: Vec<&str> = def.checkpoints[2..]
        .iter()
        .map(|c| c.key.as_str())
        .collect();
    assert_eq!(made.len(), 2);
    assert!(made.iter().all(|k| k.len() <= 64), "{made:?}");
    assert_ne!(made[0], made[1]);
}

#[test]
fn a_new_list_of_checkpoints_comes_right_after_the_work() {
    let yaml = DRAFT.replace(
        "      - { key: price, name: Chiffrer, deliverables: [{ key: prix, name: Offre financière }] }\n",
        "      - { key: price, name: Chiffrer, deliverables: [{ key: prix, name: Offre financière }] }\n    guidance: Chiffrer vite.\n",
    );
    let out = apply_operations(
        &yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(json!([{
            "op": "add_checkpoint", "after": "phases.pricing.activities.price",
            "value": {"name": "Validation du prix"}
        }]))
        .unwrap(),
    )
    .unwrap();
    assert!(
        out.yaml
            .contains("Offre financière }] }\n    checkpoints:\n      - key: price_review\n"),
        "{}",
        out.yaml
    );
    assert!(
        out.yaml
            .contains("    guidance: Chiffrer vite.\n  - key: submission")
    );
}

#[test]
fn before_names_work_by_key_or_by_path() {
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "phases.planning", "before": ["phases.memo"],
        "value": {"name": "Revue d'organisation"}
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.phase("memo").unwrap().needs, ["planning_review"]);
    assert_eq!(def.phase("pricing").unwrap().needs, ["planning"]);
    // A path to work elsewhere is refused with a value that would do.
    let refused = apply(json!([{
        "op": "add_checkpoint", "after": "phases.planning",
        "before": ["phases.memo.activities.write"], "value": {"name": "X"}
    }]))
    .unwrap_err();
    assert!(
        refused.message.contains("e.g. `memo`"),
        "{}",
        refused.message
    );
}

#[test]
fn a_checkpoint_added_after_a_checkpoint_comes_before_what_followed_it() {
    // Capture review, then Gate 0: the decision added after the Go stands between.
    let (out, def) = edited(json!([{
        "op": "add_checkpoint", "after": "checkpoints.go", "value": {"name": "Gate 0"}
    }]));
    assert!(out.report.is_valid(), "{:?}", out.report.diagnostics);
    assert_eq!(def.checkpoint("go_review").unwrap().needs, ["go"]);
    assert_eq!(def.phase("planning").unwrap().needs, ["go_review"]);
    assert_eq!(
        fixed(&out),
        ["phase 2 «Organisation» now comes after «Gate 0» instead of «Go»."]
    );
    let gate = outline(&def)
        .into_iter()
        .find(|e| e.name == "Gate 0")
        .unwrap();
    assert_eq!(gate.after, ["Go"]);
    // A decision after it then comes after it in turn.
    let (_, def) = edited(json!([
        {"op": "add_checkpoint", "after": "checkpoints.go", "value": {"key": "gate", "name": "Gate 0"}},
        {"op": "add_checkpoint", "after": "checkpoints.go", "value": {"key": "legal", "name": "Juridique"}}
    ]));
    assert_eq!(def.checkpoint("legal").unwrap().needs, ["go"]);
    assert_eq!(def.checkpoint("gate").unwrap().needs, ["legal"]);
    assert_eq!(def.phase("planning").unwrap().needs, ["gate"]);
}

#[test]
fn removing_a_checkpoint_puts_the_one_after_it_after_what_it_came_after() {
    let (out, def) = edited(json!([
        {"op": "add_checkpoint", "after": "checkpoints.go", "value": {"key": "gate", "name": "Gate 0"}}
    ]));
    let out = apply_operations(
        &out.yaml,
        ProcessScope::Team,
        &serde_json::from_value::<Vec<ProcessOperation>>(
            json!([{"op": "remove", "path": "checkpoints.go"}]),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(def.checkpoint("go").is_some());
    let def = out.report.definition.clone().unwrap();
    assert_eq!(def.checkpoint("gate").unwrap().needs, ["qualification"]);
    assert_eq!(def.phase("planning").unwrap().needs, ["gate"]);
    assert_eq!(
        fixed(&out),
        ["checkpoint «Gate 0» now comes after «Qualification» instead of «Go»."]
    );
}
