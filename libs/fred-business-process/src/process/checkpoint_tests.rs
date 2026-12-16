//! Checkpoints between activities: the same decision as between phases, one level
//! down. Their place, the rules of their `needs`, the locks they hold, the parent's
//! status, the inputs behind them and their decision.

use std::collections::BTreeSet;

use super::tests::{act, actor, definition, errors, find, linking, work};
use super::*;

/// Phase 1 prepares a bid: a strategy, decided at the kick-off (BKO), then the offer
/// written in two activities, decided at the board review (BBR), then the filing.
const BID: &str = "schema: 2
key: bid
name: Bid
roles:
  - { key: lead, name: Lead }
  - { key: board, name: Board }
phases:
  - key: prepare_bid
    name: Prepare Bid
    owner: lead
    activities:
      - key: response_strategy
        name: Stratégie de réponse
        deliverables: [{ key: strategy, name: Strategy }]
      - key: write_offer
        name: Rédaction de l'offre
        needs: [bko]
        activities:
          - key: technical
            name: Technical
            deliverables: [{ key: offer, name: Offer }]
          - key: pricing
            name: Pricing
      - key: finalize
        name: Finaliser et déposer
        needs: [bbr]
        deliverables: [{ key: receipt, name: Receipt }]
    checkpoints:
      - key: bko
        name: BKO — Bid Kick-Off
        by: board
        needs: [response_strategy]
        requires: [strategy]
        deliverables: [{ key: bko_minutes, name: BKO minutes }]
      - key: bbr
        name: BBR — Bid Board Review
        by: board
        needs: [write_offer]
        requires: [offer]
";

fn board() -> BTreeSet<String> {
    ["board".to_owned()].into()
}

fn run(def: &ProcessDefinition, state: &ProcessState, request: ProcessAction) -> ProcessState {
    let roles = board();
    apply_action(def, state, &request, &actor("u", &roles)).unwrap()
}

fn view(def: &ProcessDefinition, state: &ProcessState) -> ProcessView {
    let roles = board();
    derive_view(def, state, &actor("u", &roles))
}

fn with(yaml: &str, from: &str, to: &str) -> String {
    assert!(BID.contains(from), "{from}");
    yaml.replacen(from, to, 1)
}

fn rules(report: &ProcessReport) -> Vec<(&str, &str)> {
    errors(report)
        .into_iter()
        .map(|d| (d.rule.as_str(), d.path.as_str()))
        .collect()
}

#[test]
fn checkpoints_between_activities_are_placed_and_found_by_key() {
    let def = definition(BID);
    let tree = def.tree();
    let bko = tree.checkpoint("bko").unwrap();
    assert_eq!(bko.path, "phases[0].checkpoints[0]");
    assert!(bko.is_nested());
    assert_eq!(bko.parent().unwrap().key, "prepare_bid");
    assert_eq!(bko.step(), "prepare_bid");
    assert_eq!(
        def.checkpoint("bbr").unwrap().name,
        "BBR — Bid Board Review"
    );
    let keys: Vec<&str> = def
        .all_checkpoints()
        .iter()
        .map(|c| c.key.as_str())
        .collect();
    assert_eq!(keys, ["bko", "bbr"]);
    assert_eq!(def.deciding_roles(), BTreeSet::from(["board"]));
    // What the work comes after at each level, and what it is behind through the
    // work above it.
    assert_eq!(
        tree.upstream("finalize"),
        &BTreeSet::from(["bbr", "write_offer", "bko", "response_strategy"])
    );
    assert!(tree.behind("technical").contains("bko"));
    assert!(!tree.behind("response_strategy").contains("bko"));
}

#[test]
fn a_checkpoint_between_activities_needs_activities_beside_it() {
    let below = parse_process(
        &with(BID, "needs: [response_strategy]", "needs: [technical]"),
        ProcessScope::Team,
    );
    let wrong = find(&below, "unknown_reference");
    assert_eq!(wrong.path, "phases[0].checkpoints[0].needs[0]");
    assert_eq!(
        wrong.message,
        "Unknown activity or checkpoint beside it `technical`."
    );
    let unknown = parse_process(
        &with(BID, "needs: [response_strategy]", "needs: [nope]"),
        ProcessScope::Team,
    );
    // Deciding on nothing it knows, it cannot be presented the strategy either.
    assert_eq!(
        rules(&unknown),
        [
            ("unknown_reference", "phases[0].checkpoints[0].needs[0]"),
            (
                "requires_unavailable",
                "phases[0].checkpoints[0].requires[0]"
            ),
        ]
    );
    let none = parse_process(
        &with(BID, "needs: [response_strategy]", "needs: []"),
        ProcessScope::Team,
    );
    assert_eq!(
        find(&none, "checkpoint_without_needs").message,
        "Checkpoint `bko` needs at least one activity or checkpoint beside it: what it comes after."
    );
}

#[test]
fn a_checkpoint_can_come_after_a_checkpoint_beside_it() {
    // Decisions in a row: the second one comes after the first, nothing more is said.
    let decision = parse_process(
        &with(BID, "needs: [write_offer]", "needs: [write_offer, bko]"),
        ProcessScope::Team,
    );
    assert!(
        decision
            .diagnostics
            .iter()
            .all(|d| d.severity != Severity::Error),
        "{:?}",
        decision.diagnostics
    );
    let tree = decision.definition.as_ref().unwrap().tree();
    assert!(tree.upstream("bbr").contains("bko"));
    // A cycle through checkpoints is refused like any cycle.
    let cycle = parse_process(
        &with(BID, "needs: [write_offer]", "needs: [write_offer, bko]").replace(
            "needs: [response_strategy]",
            "needs: [response_strategy, bbr]",
        ),
        ProcessScope::Team,
    );
    assert!(
        cycle.diagnostics.iter().any(|d| d.rule == "needs_cycle"),
        "{:?}",
        cycle.diagnostics
    );
}

#[test]
fn an_activity_only_comes_after_checkpoints_beside_it() {
    // Below write_offer, bko is not beside `technical`; nor is it a phase's.
    let deeper = parse_process(
        &with(
            BID,
            "name: Technical\n",
            "name: Technical\n            needs: [bko]\n",
        ),
        ProcessScope::Team,
    );
    let wrong = find(&deeper, "unknown_reference");
    assert_eq!(wrong.path, "phases[0].activities[1].activities[0].needs[0]");
    assert_eq!(wrong.message, "Unknown activity beside it `bko`.");
    let phase = parse_process(
        &format!("{BID}  - {{ key: deliver, name: Deliver, needs: [bbr] }}\n"),
        ProcessScope::Team,
    );
    assert!(errors(&phase).iter().any(|d| d.rule == "unknown_reference"));
    let typo = parse_process(
        &with(BID, "needs: [bko]", "needs: [bk0]"),
        ProcessScope::Team,
    );
    let wrong = find(&typo, "unknown_reference");
    assert_eq!(
        wrong.message,
        "Unknown activity or checkpoint beside it `bk0`."
    );
    assert_eq!(wrong.suggestions[0], "bko");
}

#[test]
fn cycles_through_a_checkpoint_between_activities_are_refused() {
    let report = parse_process(
        &with(BID, "needs: [response_strategy]", "needs: [finalize]"),
        ProcessScope::Team,
    );
    let cycles: Vec<&str> = errors(&report)
        .into_iter()
        .filter(|d| d.rule == "needs_cycle")
        .map(|d| d.path.as_str())
        .collect();
    assert_eq!(
        cycles,
        [
            "phases[0].checkpoints[0].needs",
            "phases[0].checkpoints[1].needs",
            "phases[0].activities[1].needs",
            "phases[0].activities[2].needs",
        ]
    );
}

#[test]
fn keys_are_shared_and_a_leaf_holds_no_checkpoint() {
    let duplicate = parse_process(&with(BID, "key: bbr", "key: technical"), ProcessScope::Team);
    assert!(
        errors(&duplicate)
            .iter()
            .any(|d| d.rule == "duplicate_key" && d.path == "phases[0].checkpoints[1].key")
    );
    let leaf = parse_process(
        &with(
            BID,
            "          - key: pricing\n            name: Pricing\n",
            "          - key: pricing\n            name: Pricing\n            checkpoints: [{ key: gate, name: Gate, needs: [x] }]\n",
        ),
        ProcessScope::Team,
    );
    assert_eq!(
        find(&leaf, "checkpoint_without_activities").path,
        "phases[0].activities[1].activities[1].checkpoints"
    );
    // An unknown key in a checkpoint between activities is placed where it is written.
    let unknown = parse_process(
        &with(
            BID,
            "by: board\n        needs: [write",
            "by: board\n        gate: x\n        needs: [write",
        ),
        ProcessScope::Team,
    );
    let wrong = find(&unknown, "unknown_key");
    assert_eq!(wrong.path, "phases[0].checkpoints[1].gate");
}

#[test]
fn work_after_an_undecided_checkpoint_between_activities_is_locked() {
    let def = definition(BID);
    let state = ProcessState::default();
    let shown = view(&def, &state);
    assert!(work(&shown, "1").locked_by.is_empty());
    assert!(work(&shown, "1").locked_by.is_empty());
    assert!(work(&shown, "1.1").locked_by.is_empty());
    assert_eq!(work(&shown, "1.2").locked_by, ["bko"]);
    // A lock holds the work below it too.
    assert_eq!(work(&shown, "1.2.1").locked_by, ["bko"]);
    assert!(work(&shown, "1.2.1").actions.is_empty());
    assert_eq!(work(&shown, "1.3").locked_by, ["bko", "bbr"]);
    let refused =
        check_action(&def, &state, &act(ActionKind::FinishActivity, "technical")).unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Conflict);
    assert!(
        refused
            .message
            .starts_with("Activity `write_offer` is locked until checkpoint `bko`"),
        "{}",
        refused.message
    );
    assert_eq!(
        check_action(&def, &state, &linking("offer", "doc-1"))
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
    let decided = run(&def, &state, act(ActionKind::DecideGo, "bko"));
    let shown = view(&def, &decided);
    assert!(work(&shown, "1.2.1").locked_by.is_empty());
    assert!(
        work(&shown, "1.2.1")
            .actions
            .contains(&ActionKind::FinishActivity)
    );
    assert_eq!(work(&shown, "1.3").locked_by, ["bbr"]);
    // A No-Go stops the process and keeps its work locked.
    let stopped = run(
        &def,
        &state,
        ProcessAction {
            comment: Some("Not our market.".into()),
            ..act(ActionKind::DecideNoGo, "bko")
        },
    );
    let shown = view(&def, &stopped);
    assert_eq!(shown.status, ProcessStatus::NoGo);
    assert_eq!(work(&shown, "1.2").locked_by, ["bko"]);
}

#[test]
fn a_checkpoint_between_activities_is_decided_by_its_roles() {
    let def = definition(BID);
    let state = ProcessState::default();
    let lead: BTreeSet<String> = ["lead".to_owned()].into();
    let refused = apply_action(
        &def,
        &state,
        &act(ActionKind::DecideGo, "bko"),
        &actor("l", &lead),
    )
    .unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Forbidden);
    let shown = derive_view(&def, &state, &actor("l", &lead));
    let bko = shown.checkpoints.iter().find(|c| c.key == "bko").unwrap();
    assert!(bko.actions.is_empty());
    assert_eq!(bko.denied[0].denial.roles, ["board"]);
    assert_eq!(bko.missing, ["strategy"]);
    let decided = run(&def, &state, act(ActionKind::DecideGo, "bko"));
    assert_eq!(decided.checkpoints["bko"].decision, CheckpointDecision::Go);
    let shown = view(&def, &decided);
    let bko = shown.checkpoints.iter().find(|c| c.key == "bko").unwrap();
    assert_eq!(bko.status, CheckpointStatus::Go);
    assert_eq!(bko.actions, [ActionKind::ReopenCheckpoint]);
    let reopened = run(
        &def,
        &decided,
        ProcessAction {
            comment: Some("New tender version.".into()),
            ..act(ActionKind::ReopenCheckpoint, "bko")
        },
    );
    assert!(reopened.checkpoints.is_empty());
}

#[test]
fn a_parent_is_done_once_its_activities_and_checkpoints_are() {
    let def = definition(BID);
    let mut state = ProcessState::default();
    for (action, target) in [
        (ActionKind::FinishActivity, "response_strategy"),
        (ActionKind::DecideGo, "bko"),
        (ActionKind::FinishActivity, "technical"),
        (ActionKind::FinishActivity, "pricing"),
    ] {
        state = run(&def, &state, act(action, target));
    }
    let shown = view(&def, &state);
    assert_eq!(work(&shown, "1.2").status, WorkStatus::Done);
    let phase = work(&shown, "1");
    assert_eq!(phase.status, WorkStatus::InProgress);
    assert_eq!((phase.required_done, phase.required_total), (3, 5));
    state = run(&def, &state, act(ActionKind::DecideGo, "bbr"));
    state = run(&def, &state, act(ActionKind::FinishActivity, "finalize"));
    let shown = view(&def, &state);
    assert_eq!(work(&shown, "1").status, WorkStatus::Done);
    assert_eq!(shown.status, ProcessStatus::Done);
    // Every activity done but a checkpoint undecided: the parent is still in progress.
    let undecided = ProcessState {
        checkpoints: state
            .checkpoints
            .iter()
            .filter(|(key, _)| *key != "bbr")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        ..state
    };
    assert_eq!(
        work_status(&undecided, def.phase("prepare_bid").unwrap()),
        WorkStatus::InProgress
    );
}

#[test]
fn work_behind_a_decided_checkpoint_receives_its_deliverables() {
    let def = definition(BID);
    let tree = def.tree();
    let mut state = run(
        &def,
        &ProcessState::default(),
        linking("bko_minutes", "minutes-1"),
    );
    let inputs = |state: &ProcessState, key: &str| -> Vec<String> {
        work_inputs(&tree, state, tree.item(key).unwrap())
            .into_iter()
            .map(|input| input.reference)
            .collect()
    };
    // Undecided, its minutes are not behind anyone yet.
    assert!(inputs(&state, "technical").is_empty());
    state = run(&def, &state, act(ActionKind::DecideGo, "bko"));
    // `technical` is behind bko through write_offer, the work above it; `finalize`
    // through bbr; `response_strategy` comes before it.
    assert_eq!(inputs(&state, "technical"), ["deliverable:bko_minutes"]);
    assert_eq!(inputs(&state, "finalize"), ["deliverable:bko_minutes"]);
    assert!(inputs(&state, "response_strategy").is_empty());
}

#[test]
fn a_checkpoint_between_activities_holds_back_the_work_reading_what_it_decided_on() {
    // `finalize` reads the offer: bbr, decided on write_offer, holds it back.
    let held = parse_process(
        &with(
            BID,
            "        needs: [bbr]\n",
            "        needs: [bbr]\n        inputs: [deliverable:offer]\n",
        ),
        ProcessScope::Team,
    );
    assert!(held.is_valid(), "{:#?}", held.diagnostics);
    assert!(
        !held
            .diagnostics
            .iter()
            .any(|d| d.rule == "same_phase_input")
    );
    // `response_strategy` reading the offer has nothing holding it back.
    let open = parse_process(
        &with(
            BID,
            "        deliverables: [{ key: strategy",
            "        inputs: [deliverable:offer]\n        deliverables: [{ key: strategy",
        ),
        ProcessScope::Team,
    );
    assert_eq!(
        find(&open, "same_phase_input").path,
        "phases[0].activities[0].inputs[0]"
    );
    // bbr may only be presented what it decides on, directly or not.
    let unavailable = parse_process(
        &with(BID, "requires: [offer]", "requires: [receipt]"),
        ProcessScope::Team,
    );
    assert_eq!(
        find(&unavailable, "requires_unavailable").path,
        "phases[0].checkpoints[1].requires[0]"
    );
}

#[test]
fn checkpoints_between_activities_are_listed_in_draft_changes() {
    let before = definition(BID);
    let after = definition(&with(
        BID,
        "name: BBR — Bid Board Review",
        "name: Bid Board Review",
    ));
    let changes = describe_changes(&before, &after);
    assert_eq!(
        changes,
        [(
            "checkpoint_changed".to_owned(),
            "Bid Board Review".to_owned()
        )]
    );
    let plan = diff_for_apply(&before, &after, &ProcessState::default());
    assert_eq!(plan.direct[0].rule, "checkpoint_changed");
    assert_eq!(plan.direct[0].target, "bbr");
}

fn describe_changes(
    before: &ProcessDefinition,
    after: &ProcessDefinition,
) -> Vec<(String, String)> {
    super::summary::describe(Some(before), Some(after))
        .changes
        .into_iter()
        .map(|c| (c.kind, c.target))
        .collect()
}

#[test]
fn a_decided_checkpoint_completes_its_parent_but_is_no_work_done() {
    let def = definition(BID);
    let phase = def.phase("prepare_bid").unwrap();
    // A decision alone starts the parent; it is not work done.
    let decided = run(
        &def,
        &ProcessState::default(),
        act(ActionKind::DecideGo, "bko"),
    );
    assert_eq!(work_status(&decided, phase), WorkStatus::InProgress);
    // Every activity skipped and every checkpoint decided: skipped, never done.
    let mut state = decided;
    for (action, target) in [
        (ActionKind::SkipActivity, "response_strategy"),
        (ActionKind::SkipActivity, "technical"),
        (ActionKind::SkipActivity, "pricing"),
        (ActionKind::DecideGo, "bbr"),
        (ActionKind::SkipActivity, "finalize"),
    ] {
        state = run(&def, &state, act(action, target));
    }
    assert_eq!(work_status(&state, phase), WorkStatus::Skipped);
    assert_eq!(view(&def, &state).status, ProcessStatus::Running);
}

/// The bid phase comes after a top-level go/no-go, and its offer holds a quality
/// review between its two activities, one level deeper.
fn behind_a_gate() -> String {
    let yaml = with(
        BID,
        "  - key: prepare_bid\n",
        "  - key: qualify\n    name: Qualify\n    deliverables: [{ key: brief, name: Brief }]\n  - key: prepare_bid\n    needs: [go]\n",
    );
    let yaml = with(
        &yaml,
        "          - key: pricing\n            name: Pricing\n",
        "          - key: pricing\n            name: Pricing\n            needs: [qa]\n        checkpoints:\n          - { key: qa, name: QA, by: board, needs: [technical], deliverables: [{ key: qa_note, name: QA note }] }\n",
    );
    format!("{yaml}checkpoints:\n  - {{ key: go, name: Go, by: board, needs: [qualify] }}\n")
}

#[test]
fn a_checkpoint_inside_locked_work_waits_with_it() {
    let def = definition(&behind_a_gate());
    let tree = def.tree();
    assert_eq!(
        tree.checkpoint("qa").unwrap().path,
        "phases[1].activities[1].checkpoints[0]"
    );
    let state = ProcessState::default();
    // Its phase waits for the go/no-go: neither decision inside it can be taken yet,
    // nor its minutes linked.
    for request in [
        act(ActionKind::DecideGo, "bko"),
        ProcessAction {
            comment: Some("Out of scope.".into()),
            ..act(ActionKind::DecideNoGo, "bko")
        },
        linking("bko_minutes", "doc-1"),
    ] {
        let refused = check_action(&def, &state, &request).unwrap_err();
        assert_eq!(refused.kind, RefusalKind::Conflict, "{request:?}");
        assert!(
            refused
                .message
                .starts_with("Phase `prepare_bid` is locked until checkpoint `go`")
        );
    }
    let shown = view(&def, &state);
    let bko = shown.checkpoints.iter().find(|c| c.key == "bko").unwrap();
    assert!(bko.actions.is_empty() && bko.denied.is_empty());
    // Once Go, the kick-off is decided; the review one level deeper waits for it.
    let state = run(&def, &state, act(ActionKind::DecideGo, "go"));
    assert_eq!(
        check_action(&def, &state, &act(ActionKind::DecideGo, "qa"))
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
    let state = run(&def, &state, act(ActionKind::DecideGo, "bko"));
    let shown = view(&def, &state);
    assert_eq!(work(&shown, "2.2.2").locked_by, ["qa"]);
    assert!(work(&shown, "2.2.1").locked_by.is_empty());
    let state = run(&def, &state, act(ActionKind::DecideGo, "qa"));
    let shown = view(&def, &state);
    assert!(work(&shown, "2.2.2").locked_by.is_empty());
    assert_eq!(work(&shown, "2.3").locked_by, ["bbr"]);
    // Reopening a decision inside locked work waits too.
    let reopen = ProcessAction {
        comment: Some("Redo.".into()),
        ..act(ActionKind::ReopenCheckpoint, "qa")
    };
    let relocked = ProcessState {
        checkpoints: state
            .checkpoints
            .iter()
            .filter(|(key, _)| *key != "bko")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        ..state.clone()
    };
    assert_eq!(
        check_action(&def, &relocked, &reopen).unwrap_err().kind,
        RefusalKind::Conflict
    );
    assert!(check_action(&def, &state, &reopen).is_ok());
}

#[test]
fn minutes_of_a_later_checkpoint_beside_it_are_not_upstream() {
    let report = parse_process(
        &with(
            BID,
            "        deliverables: [{ key: strategy",
            "        inputs: [deliverable:bko_minutes]\n        deliverables: [{ key: strategy",
        ),
        ProcessScope::Team,
    );
    let wrong = find(&report, "not_upstream");
    assert_eq!(wrong.path, "phases[0].activities[0].inputs[0]");
    assert_eq!(
        wrong.message,
        "`bko_minutes` is produced by `bko`, which is not upstream of `response_strategy` through needs."
    );
}

#[test]
fn a_decided_checkpoint_between_activities_moved_or_removed_is_confirmed() {
    let before = definition(&behind_a_gate());
    let state = [
        act(ActionKind::DecideGo, "go"),
        act(ActionKind::DecideGo, "bko"),
        act(ActionKind::DecideGo, "qa"),
    ]
    .into_iter()
    .fold(ProcessState::default(), |state, request| {
        run(&before, &state, request)
    });
    // `qa` moves up beside the offer; `bko` goes.
    let moved = behind_a_gate()
        .replace("            needs: [qa]\n", "")
        .replace(
            "        checkpoints:\n          - { key: qa, name: QA, by: board, needs: [technical], deliverables: [{ key: qa_note, name: QA note }] }\n",
            "",
        )
        .replace(
            "    checkpoints:\n      - key: bko",
            "    checkpoints:\n      - { key: qa, name: QA, by: board, needs: [write_offer], deliverables: [{ key: qa_note, name: QA note }] }\n      - key: bko",
        );
    let without = moved
        .replace("        needs: [bko]\n", "")
        .replace(
            "      - key: bko\n        name: BKO — Bid Kick-Off\n        by: board\n        needs: [response_strategy]\n        requires: [strategy]\n        deliverables: [{ key: bko_minutes, name: BKO minutes }]\n",
            "",
        );
    let after = definition(&without);
    let plan = diff_for_apply(&before, &after, &state);
    let rules = |changes: &[ApplyChange]| -> Vec<(String, String)> {
        changes
            .iter()
            .filter(|c| c.target == "qa" || c.target == "bko")
            .map(|c| (c.rule.clone(), c.message.clone()))
            .collect()
    };
    assert_eq!(
        rules(&plan.direct),
        [(
            "checkpoint_moved".to_owned(),
            "Checkpoint `QA` moves between the activities of `Prepare Bid`.".to_owned()
        )]
    );
    assert_eq!(
        rules(&plan.to_confirm),
        [(
            "decided_checkpoint_removed".to_owned(),
            "Checkpoint `BKO — Bid Kick-Off` is decided and is removed: its decision stays in the journal.".to_owned()
        )]
    );
    let next = reconcile_state(&after, &state);
    let kept: Vec<&str> = next.checkpoints.keys().map(String::as_str).collect();
    assert_eq!(kept, ["go", "qa"]);
}

/// Capture review, then Gate 0, then the bid: two decisions in a row between phases.
const IN_A_ROW: &str = "schema: 2
key: bid
name: Bid
roles:
  - { key: board, name: Board }
phases:
  - key: capture
    name: Capture
    deliverables: [{ key: plan, name: Plan }]
  - key: bid
    name: Bid
    needs: [gate]
    deliverables: [{ key: offer, name: Offer }]
checkpoints:
  - { key: review, name: Capture review, needs: [capture], by: board }
  - { key: gate, name: Gate 0, needs: [review], requires: [plan] }
";

#[test]
fn decisions_in_a_row_are_taken_in_order() {
    let report = parse_process(IN_A_ROW, ProcessScope::Project);
    // No word against the chain: the review holds the gate back, the gate the bid.
    assert!(report.diagnostics.is_empty(), "{:?}", report.diagnostics);
    let def = report.definition.unwrap();
    let state = ProcessState::default();
    // The gate waits for the review; the bid waits for both.
    let refused = check_action(&def, &state, &act(ActionKind::DecideGo, "gate")).unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Conflict);
    assert_eq!(
        refused.message,
        "Checkpoint `gate` is locked until checkpoint `review` is decided Go or Go with conditions."
    );
    let shown = view(&def, &state);
    let gate = shown.checkpoints.iter().find(|c| c.key == "gate").unwrap();
    assert_eq!(gate.locked_by, ["review"]);
    assert!(gate.actions.is_empty() && gate.denied.is_empty());
    assert_eq!(work(&shown, "2").locked_by, ["review", "gate"]);
    // Go on the review opens the gate, not the bid.
    let state = run(&def, &state, act(ActionKind::DecideGo, "review"));
    let shown = view(&def, &state);
    assert!(shown.checkpoints.iter().all(|c| c.locked_by.is_empty()));
    assert_eq!(work(&shown, "2").locked_by, ["gate"]);
    let state = run(&def, &state, act(ActionKind::DecideGo, "gate"));
    assert!(work(&view(&def, &state), "2").locked_by.is_empty());
    // Reopened, the review holds the gate's reopening and the bid again.
    let reopen = ProcessAction {
        comment: Some("New facts.".into()),
        ..act(ActionKind::ReopenCheckpoint, "review")
    };
    let state = run(&def, &state, reopen);
    let shown = view(&def, &state);
    assert_eq!(work(&shown, "2").locked_by, ["review"]);
    assert_eq!(
        check_action(
            &def,
            &state,
            &ProcessAction {
                comment: Some("x".into()),
                ..act(ActionKind::ReopenCheckpoint, "gate")
            }
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
}

#[test]
fn a_no_go_stops_the_decisions_after_it() {
    let def = definition(IN_A_ROW);
    let no_go = ProcessAction {
        comment: Some("Out of scope.".into()),
        ..act(ActionKind::DecideNoGo, "review")
    };
    let state = run(&def, &ProcessState::default(), no_go);
    let shown = view(&def, &state);
    assert_eq!(shown.status, ProcessStatus::NoGo);
    assert!(check_action(&def, &state, &act(ActionKind::DecideGo, "gate")).is_err());
    assert_eq!(work(&shown, "2").locked_by, ["review", "gate"]);
}

#[test]
fn a_checkpoint_only_a_checkpoint_comes_after_holds_through_it() {
    // The review is held back by the gate after it: nothing is said of it; the gate,
    // that nothing comes after, is.
    let yaml = IN_A_ROW.replace("    needs: [gate]\n", "");
    let report = parse_process(&yaml, ProcessScope::Team);
    let warned: Vec<&str> = report
        .diagnostics
        .iter()
        .filter(|d| d.rule == "checkpoint_locks_nothing")
        .map(|d| d.path.as_str())
        .collect();
    assert_eq!(warned, ["checkpoints[1]"]);
}
