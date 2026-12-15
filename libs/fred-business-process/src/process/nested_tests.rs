//! Work nested in phases: numbering, the shape rules, statuses read from activities,
//! leaf phases, inputs across depths, locks, and the `context` upgrade.

use std::collections::BTreeSet;

use super::tests::{act, actor, definition, errors, find, linking, work};
use super::*;

/// Phase 1 holds a review and a parent activity with two activities of its own; phase 2
/// has no activity: it is worked on itself, after a checkpoint.
const NESTED: &str = "schema: 2
key: nested
name: Nested
guidance: Respect the client's vocabulary.
roles:
  - key: lead
    name: Lead
    guidance: Owns the bid.
  - { key: expert, name: Expert }
phases:
  - key: frame
    name: Frame
    owner: lead
    activities:
      - key: review
        name: Review meeting
        owner: lead
        contributors: [expert]
        deliverables: [{ key: minutes, name: Minutes }]
      - key: solution
        name: Solution
        guidance: Start from the reference architecture.
        activities:
          - key: architecture
            name: Architecture
            deliverables: [{ key: archi, name: Architecture file }]
          - key: costing
            name: Costing
            required: false
  - key: submit
    name: Submit
    needs: [go]
    owner: expert
    deliverables: [{ key: receipt, name: Receipt }]
checkpoints:
  - { key: go, name: Go, needs: [frame], by: lead }
";

fn writer() -> (BTreeSet<String>, BTreeSet<String>) {
    (BTreeSet::new(), ["lead".to_owned()].into())
}

fn run(def: &ProcessDefinition, state: &ProcessState, request: ProcessAction) -> ProcessState {
    let (_, lead) = writer();
    apply_action(def, state, &request, &actor("lead", &lead)).unwrap()
}

#[test]
fn work_is_numbered_depth_first_in_yaml_order() {
    let def = definition(NESTED);
    let numbers: Vec<(String, &str, bool)> = def
        .work()
        .iter()
        .map(|item| (item.number(), item.work.key.as_str(), item.work.is_leaf()))
        .collect();
    assert_eq!(
        numbers,
        [
            ("1".to_owned(), "frame", false),
            ("1.1".to_owned(), "review", true),
            ("1.2".to_owned(), "solution", false),
            ("1.2.1".to_owned(), "architecture", true),
            ("1.2.2".to_owned(), "costing", true),
            ("2".to_owned(), "submit", true),
        ]
    );
    let costing = def.work_item("costing").unwrap();
    assert_eq!(costing.path(), "phases[0].activities[1].activities[1]");
    assert_eq!(costing.phase.key, "frame");
    assert_eq!(
        costing
            .ancestors
            .iter()
            .map(|w| w.key.as_str())
            .collect::<Vec<_>>(),
        ["frame", "solution"]
    );
    assert!(!costing.required);
    assert_eq!(
        def.leaves().map(|i| i.work.key.clone()).collect::<Vec<_>>(),
        ["review", "architecture", "costing", "submit"]
    );
    // A leaf phase produces its own deliverables.
    assert!(matches!(def.producer("receipt"), Some(Producer::Work(item)) if item.is_phase()));
}

#[test]
fn the_shape_of_nested_work_is_checked() {
    let cases = [
        // A third level of activities.
        (
            NESTED.replace(
                "          - key: costing\n            name: Costing\n",
                "          - key: costing\n            name: Costing\n            activities:\n              - { key: deep, name: Deep }\n",
            ),
            "limit_depth",
            "phases[0].activities[1].activities[1].activities",
        ),
        // A parent's own deliverables belong to one of its activities.
        (
            NESTED.replace(
                "        guidance: Start from the reference architecture.\n",
                "        deliverables: [{ key: plan, name: Plan }]\n",
            ),
            "parent_work_field",
            "phases[0].activities[1].deliverables",
        ),
        (
            NESTED.replace("    owner: lead\n    activities:", "    agent: team/a\n    activities:"),
            "parent_work_field",
            "phases[0].agent",
        ),
        // Keys are unique across phases, checkpoints and activities at any depth.
        (
            NESTED.replace("key: costing", "key: submit"),
            "duplicate_key",
            "phases[1].key",
        ),
        (
            NESTED.replace("contributors: [expert]", "contributors: [exprt]"),
            "unknown_reference",
            "phases[0].activities[0].contributors[0]",
        ),
        (
            NESTED.replace("    owner: expert\n", "    owner: boss\n"),
            "unknown_reference",
            "phases[1].owner",
        ),
        (
            NESTED.replace("            required: false\n", "")
                .replace(
                    "            name: Architecture\n",
                    "            name: Architecture\n            required: false\n",
                )
                .replace(
                    "            name: Costing\n",
                    "            name: Costing\n            required: false\n",
                ),
            "no_required_activity",
            "phases[0].activities[1].activities",
        ),
        (
            NESTED.replace(
                "        guidance: Start from the reference architecture.\n",
                &format!("        guidance: {}\n", "g".repeat(MAX_GUIDANCE_CHARS + 1)),
            ),
            "limit_text",
            "phases[0].activities[1].guidance",
        ),
    ];
    for (yaml, rule, path) in cases {
        let report = parse_process(&yaml, ProcessScope::Team);
        assert!(
            errors(&report)
                .iter()
                .any(|d| d.rule == rule && d.path == path),
            "{rule} at {path}: {:#?}",
            report.diagnostics
        );
    }
    // The owner's role is used: no unused-role warning for a role owning work only.
    let report = parse_process(NESTED, ProcessScope::Team);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    assert!(report.diagnostics.iter().all(|d| d.rule != "unused_role"));
}

#[test]
fn a_reading_error_deep_in_a_phase_is_located_at_its_key() {
    let yaml = NESTED.replace(
        "            name: Costing\n",
        "            name: Costing\n            contxt: x\n",
    );
    let report = parse_process(&yaml, ProcessScope::Team);
    let unknown = find(&report, "unknown_key");
    assert_eq!(unknown.path, "phases[0].activities[1].activities[1].contxt");
    assert_eq!(unknown.line, Some(29));
    // A type error is placed at the activity at fault.
    let yaml = NESTED.replace("required: false", "required: maybe");
    let report = parse_process(&yaml, ProcessScope::Team);
    assert_eq!(
        report.diagnostics[0].path,
        "phases[0].activities[1].activities[1]"
    );
    // `context` is `guidance` now: a pasted older text says so.
    let yaml = NESTED.replace("        guidance: Start", "        context: Start");
    let report = parse_process(&yaml, ProcessScope::Team);
    let retired = find(&report, "unknown_key");
    assert_eq!(retired.path, "phases[0].activities[1].context");
    assert!(retired.message.contains("now `guidance`"), "{retired:?}");
}

#[test]
fn a_parent_reads_its_status_from_its_activities() {
    let def = definition(NESTED);
    let (none, lead) = writer();
    let member = actor("member", &none);
    let view = derive_view(&def, &ProcessState::default(), &member);
    assert_eq!(work(&view, "1.2").status, WorkStatus::Todo);
    // A parent has no button and no inputs; a leaf has its own.
    assert!(work(&view, "1.2").actions.is_empty());
    assert_eq!(
        work(&view, "1.2.1").actions,
        [ActionKind::FinishActivity, ActionKind::SkipActivity]
    );
    assert_eq!(
        (
            work(&view, "1.2").required_done,
            work(&view, "1.2").required_total
        ),
        (0, 1)
    );
    // Acting on a parent is refused: its status comes from its activities.
    let refused = apply_action(
        &def,
        &ProcessState::default(),
        &act(ActionKind::FinishActivity, "solution"),
        &actor("lead", &lead),
    )
    .unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Conflict);

    let state = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::FinishActivity, "architecture"),
    );
    let view = derive_view(&def, &state, &member);
    // The optional costing nobody started is not owed: the parent is done, its phase
    // still waits for the review.
    assert_eq!(work(&view, "1.2").status, WorkStatus::Done);
    assert_eq!(work(&view, "1").status, WorkStatus::InProgress);
    assert_eq!(
        (
            work(&view, "1").required_done,
            work(&view, "1").required_total
        ),
        (1, 2)
    );
    let state = run(&def, &state, act(ActionKind::SkipActivity, "review"));
    assert_eq!(work_status(&state, &def.phases[0]), WorkStatus::Done);
    // Every activity skipped, the parent reads skipped.
    let skipped = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::SkipActivity, "architecture"),
    );
    assert_eq!(
        work_status(&skipped, &def.phases[0].activities[1]),
        WorkStatus::Skipped
    );
}

#[test]
fn a_leaf_phase_is_worked_on_itself_once_its_checkpoint_is_go() {
    let def = definition(NESTED);
    let (none, lead) = writer();
    let member = actor("member", &none);
    let locked = derive_view(&def, &ProcessState::default(), &member);
    assert_eq!(locked.phases[1].locked_by, ["go"]);
    assert!(work(&locked, "2").actions.is_empty());
    let refused = check_action(&def, &ProcessState::default(), &linking("receipt", "d1"));
    assert_eq!(refused.unwrap_err().kind, RefusalKind::Conflict);

    let decided = apply_action(
        &def,
        &ProcessState::default(),
        &act(ActionKind::DecideGo, "go"),
        &actor("lead", &lead),
    )
    .unwrap();
    let linked = run(&def, &decided, linking("receipt", "d1"));
    let view = derive_view(&def, &linked, &member);
    // A deliverable linked: the leaf phase is in progress, with the leaf's buttons.
    assert_eq!(work(&view, "2").status, WorkStatus::InProgress);
    assert_eq!(
        work(&view, "2").actions,
        [ActionKind::FinishActivity, ActionKind::SkipActivity]
    );
    let done = run(&def, &linked, act(ActionKind::FinishActivity, "submit"));
    assert_eq!(work_status(&done, &def.phases[1]), WorkStatus::Done);
}

#[test]
fn a_leaf_works_from_done_work_of_its_phase_at_any_depth_never_its_own() {
    let def = definition(NESTED);
    let (none, _) = writer();
    let member = actor("member", &none);
    let mut state = run(&def, &ProcessState::default(), linking("archi", "a1"));
    state = run(&def, &state, linking("minutes", "m1"));
    state = run(
        &def,
        &state,
        act(ActionKind::FinishActivity, "architecture"),
    );
    let view = derive_view(&def, &state, &member);
    let references = |number: &str| {
        work(&view, number)
            .inputs
            .iter()
            .map(|i| i.reference.clone())
            .collect::<Vec<_>>()
    };
    // The review works from the architecture done below its sibling; the architecture
    // never from its own file, nor from the minutes of a review not done yet.
    assert_eq!(references("1.1"), ["deliverable:archi"]);
    assert!(references("1.2.1").is_empty());
    assert!(work(&view, "1.2").inputs.is_empty());
}

#[test]
fn progress_of_a_leaf_that_gets_activities_goes() {
    let def = definition(NESTED);
    let state = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::FinishActivity, "review"),
    );
    let grown = definition(&NESTED.replace(
        "        deliverables: [{ key: minutes, name: Minutes }]\n",
        "        activities:\n          - { key: prepare, name: Prepare, deliverables: [{ key: minutes, name: Minutes }] }\n",
    ));
    let next = reconcile_state(&grown, &state);
    assert!(!next.activities.contains_key("review"));
    // Adding activities under it is one change, said once.
    let plan = diff_for_apply(&def, &grown, &state);
    let rules: Vec<(&str, &str)> = plan
        .direct
        .iter()
        .map(|c| (c.rule.as_str(), c.target.as_str()))
        .collect();
    assert!(rules.contains(&("activity_changed", "review")), "{rules:?}");
    assert!(rules.contains(&("activity_added", "prepare")), "{rules:?}");
    // Removing a parent says it once, with the work done below it.
    let pruned = definition(&NESTED.replace(
        "      - key: solution\n        name: Solution\n        guidance: Start from the reference architecture.\n        activities:\n          - key: architecture\n            name: Architecture\n            deliverables: [{ key: archi, name: Architecture file }]\n          - key: costing\n            name: Costing\n            required: false\n",
        "",
    ));
    let started = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::StartActivity, "costing"),
    );
    let plan = diff_for_apply(&def, &pruned, &started);
    assert_eq!(plan.to_confirm.len(), 1, "{plan:?}");
    assert_eq!(plan.to_confirm[0].rule, "activity_removed_with_work");
    assert_eq!(plan.to_confirm[0].target, "solution");
    assert!(plan.direct.iter().all(|c| c.target != "architecture"));
}

#[test]
fn context_becomes_guidance_with_the_text_kept() {
    let old = "schema: 2\nkey: p\nname: P\nroles: [{ key: lead, name: Lead }]\nphases:\n  - key: one   # first\n    name: One\n    context: |\n      Keep it short.\n    activities:\n      - { key: a, name: A, \"context\": Note }\n      - key: b\n        name: B\n        activities:\n          - key: c\n            name: C\n            context: Deep   # kept\n          - { key: d, name: D, context: x, guidance: y }\n";
    let upgraded = upgrade_guidance(old).unwrap();
    assert_eq!(
        upgraded,
        old.replacen("    context: |", "    guidance: |", 1)
            .replacen("\"context\": Note", "\"guidance\": Note", 1)
            .replacen("context: Deep", "guidance: Deep", 1)
    );
    // Already upgraded: nothing to do. Unreadable: left as its author wrote it.
    assert_eq!(upgrade_guidance(&upgraded), None);
    assert_eq!(upgrade_guidance("phases: [x"), None);
    // An item holding both keys keeps them, for its author to merge: the parser says so.
    assert!(upgraded.contains("{ key: d, name: D, context: x, guidance: y }"));
    let report = parse_process(&upgraded, ProcessScope::Team);
    assert_eq!(
        find(&report, "unknown_key").path,
        "phases[0].activities[1].activities[1].context"
    );
    let merged = upgraded.replace("context: x, ", "");
    assert_eq!(
        definition(&merged)
            .work_item("c")
            .unwrap()
            .work
            .guidance
            .as_deref(),
        Some("Deep")
    );
}

#[test]
fn activities_may_follow_each_other_without_waiting() {
    // The costing comes after the architecture: a meant order, never a lock.
    let yaml = NESTED.replace(
        "            name: Costing\n",
        "            name: Costing\n            needs: [architecture]\n",
    );
    let def = definition(&yaml);
    let (none, _) = writer();
    let view = derive_view(&def, &ProcessState::default(), &actor("member", &none));
    assert_eq!(work(&view, "1.2.2").after, ["1.2.1"]);
    assert!(work(&view, "1.2.1").after.is_empty());
    assert!(
        work(&view, "1.2.2")
            .actions
            .contains(&ActionKind::FinishActivity)
    );
    let state = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::FinishActivity, "costing"),
    );
    assert_eq!(
        work_status(&state, &def.phases[0].activities[1].activities[1]),
        WorkStatus::Done
    );

    let cases = [
        // Only activities beside it: not its parent's sibling, not itself.
        (
            yaml.replace("needs: [architecture]", "needs: [review]"),
            "unknown_reference",
        ),
        (
            yaml.replace("needs: [architecture]", "needs: [costing]"),
            "needs_cycle",
        ),
        (
            yaml.replace(
                "            name: Architecture\n",
                "            name: Architecture\n            needs: [costing]\n",
            ),
            "needs_cycle",
        ),
    ];
    for (yaml, rule) in cases {
        let report = parse_process(&yaml, ProcessScope::Team);
        assert!(
            errors(&report)
                .iter()
                .any(|d| d.rule == rule && d.path.starts_with("phases[0].activities[1].activities")),
            "{rule}: {:#?}",
            report.diagnostics
        );
    }
    // Written before what it comes after, the numbers read out of order: a warning.
    let reversed = NESTED.replace(
        "            name: Architecture\n",
        "            name: Architecture\n            needs: [costing]\n",
    );
    let report = parse_process(&reversed, ProcessScope::Team);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    assert_eq!(
        find(&report, "needs_later_activity").path,
        "phases[0].activities[1].activities[0].needs[0]"
    );
}
