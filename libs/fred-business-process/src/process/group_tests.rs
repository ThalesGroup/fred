//! Phase groups: their numbers, the checkpoints inside their frame, the rules that keep
//! a frame drawable, and how a change of group reads in a draft and an application.

use super::tests::{definition, errors, find, work};
use super::*;

/// Qualify (1) is decided at `go`; group 2 frames baseline (2.1), the `bko` checkpoint
/// and define (2.2); submit (3) follows after `bbr`, outside the group.
const GROUPED: &str = "schema: 2
key: grouped
name: Grouped
roles:
  - { key: lead, name: Lead }
groups:
  - key: prepare
    name: Prepare bid
    guidance: One team, one baseline.
phases:
  - key: qualify
    name: Qualify
    activities:
      - { key: read, name: Read the tender }
  - key: baseline
    name: Baseline
    group: prepare
    needs: [go]
    activities:
      - key: solution
        name: Solution
        activities:
          - { key: architecture, name: Architecture }
          - { key: costing, name: Costing, needs: [architecture] }
  - key: define
    name: Define
    group: prepare
    needs: [bko]
    deliverables: [{ key: offer, name: Offer }]
  - key: submit
    name: Submit
    needs: [bbr]
    deliverables: [{ key: receipt, name: Receipt }]
checkpoints:
  - { key: go, name: Go, needs: [qualify], by: lead }
  - { key: bko, name: Bid kick-off, needs: [baseline], by: lead }
  - { key: bbr, name: Bid review, needs: [define], by: lead }
";

#[test]
fn a_group_takes_one_number_and_its_phases_the_level_below() {
    let def = definition(GROUPED);
    let tree = def.tree();
    let numbers: Vec<(String, &str)> = tree
        .work()
        .iter()
        .map(|item| (item.number(), item.work.key.as_str()))
        .collect();
    let expected = [
        ("1", "qualify"),
        ("1.1", "read"),
        ("2.1", "baseline"),
        ("2.1.1", "solution"),
        ("2.1.1.1", "architecture"),
        ("2.1.1.2", "costing"),
        ("2.2", "define"),
        ("3", "submit"),
    ];
    assert_eq!(
        numbers,
        expected
            .iter()
            .map(|(n, k)| ((*n).to_owned(), *k))
            .collect::<Vec<_>>()
    );
    // The order between activities reads in the same numbers.
    let costing = tree.item("costing").unwrap();
    assert_eq!(costing.after()[0].0, "2.1.1.1");
    assert_eq!(costing.number_at(0), "2.1");
    assert_eq!(costing.number_at(1), "2.1.1");
    assert_eq!(costing.group.unwrap().key, "prepare");
    // The checkpoint between two of its phases stands in its frame; the one before
    // it and the one after it do not.
    let group = tree.group("prepare").unwrap();
    assert_eq!(group.number(), "2");
    let phases: Vec<&str> = group.phases.iter().map(|p| p.key.as_str()).collect();
    assert_eq!(phases, ["baseline", "define"]);
    let inside: Vec<&str> = group.checkpoints.iter().map(|c| c.key.as_str()).collect();
    assert_eq!(inside, ["bko"]);
    // The view numbers its work the same way; the flow and locks are unchanged.
    let view = derive_view(
        &def,
        &ProcessState::default(),
        &Actor {
            user: "u",
            roles: &Default::default(),
            is_owner: false,
        },
    );
    assert_eq!(work(&view, "2.2").key, "define");
    let baseline = view.phases.iter().find(|p| p.key == "baseline").unwrap();
    assert_eq!(baseline.locked_by, ["go"]);
}

#[test]
fn a_group_frames_phases_that_follow_one_another() {
    // An unknown group, with the close one suggested.
    let report = parse_process(
        &GROUPED.replace(
            "group: prepare\n    needs: [bko]",
            "group: prepare_bid\n    needs: [bko]",
        ),
        ProcessScope::Team,
    );
    let unknown = find(&report, "unknown_reference");
    assert_eq!(unknown.path, "phases[2].group");
    assert_eq!(unknown.suggestions, ["prepare"]);
    // A group without phases is an error: it would be a frame around nothing.
    let report = parse_process(
        &GROUPED.replace("    group: prepare\n", ""),
        ProcessScope::Team,
    );
    let empty = find(&report, "empty_group");
    assert_eq!(empty.path, "groups[0]");
    assert_eq!(errors(&report).len(), 1, "{:#?}", report.diagnostics);
    // A group key is a key like a phase's.
    let report = parse_process(
        &GROUPED
            .replace("  - key: prepare\n", "  - key: define\n")
            .replace("group: prepare", "group: define"),
        ProcessScope::Team,
    );
    assert!(report.diagnostics.iter().any(|d| d.rule == "duplicate_key"));
    // A phase outside the group between two of its phases breaks the frame.
    let report = parse_process(
        &GROUPED
            .replace(
                "    name: Qualify\n",
                "    name: Qualify\n    group: prepare\n",
            )
            .replace("    group: prepare\n    needs: [go]\n", "    needs: [go]\n"),
        ProcessScope::Team,
    );
    let apart = find(&report, "group_not_contiguous");
    assert_eq!(apart.path, "phases[1]");
    assert!(
        apart.message.contains("`qualify`") && apart.message.contains("`define`"),
        "{apart:?}"
    );
    // Written apart in the text, the numbers jump: a warning says where.
    let moved = GROUPED
        .replace("  - key: qualify\n    name: Qualify\n    activities:\n      - { key: read, name: Read the tender }\n", "")
        .replace(
            "  - key: define\n",
            "  - key: qualify\n    name: Qualify\n    activities:\n      - { key: read, name: Read the tender }\n  - key: define\n",
        );
    let report = parse_process(&moved, ProcessScope::Team);
    let warning = find(&report, "group_phases_apart");
    assert_eq!(warning.severity, Severity::Warning);
    assert_eq!(warning.path, "phases[1]");
}

#[test]
fn groups_cannot_come_after_each_other() {
    // b1 comes after a1 and a2 after b2: each group is convex, yet neither can be drawn
    // before the other.
    let yaml = "schema: 2
key: crossed
name: Crossed
roles:
  - { key: lead, name: Lead }
groups:
  - { key: ga, name: A }
  - { key: gb, name: B }
phases:
  - { key: a1, name: A1, group: ga }
  - { key: a2, name: A2, group: ga, needs: [b2] }
  - { key: b1, name: B1, group: gb, needs: [a1] }
  - { key: b2, name: B2, group: gb }
";
    let report = parse_process(yaml, ProcessScope::Team);
    let crossed: Vec<_> = errors(&report)
        .into_iter()
        .filter(|d| d.rule == "group_order_cycle")
        .collect();
    assert_eq!(crossed.len(), 2, "{:#?}", report.diagnostics);
    assert_eq!(crossed[0].path, "groups[0]");
    assert!(
        crossed[0].message.contains("group `gb`"),
        "{:?}",
        crossed[0]
    );
    assert!(
        !report
            .diagnostics
            .iter()
            .any(|d| d.rule == "group_not_contiguous"),
        "{:#?}",
        report.diagnostics
    );
    // Groups in order are fine, through a checkpoint in a frame too.
    let report = parse_process(&yaml.replace(", needs: [b2]", ""), ProcessScope::Team);
    assert!(errors(&report).is_empty(), "{:#?}", report.diagnostics);
}

#[test]
fn a_needs_cycle_is_said_once_not_as_a_broken_group() {
    // x needs a1 and a1 needs x: the cycle is the error, not a frame broken by x.
    let yaml = "schema: 2
key: looped
name: Looped
roles:
  - { key: lead, name: Lead }
groups:
  - { key: ga, name: A }
phases:
  - { key: a1, name: A1, group: ga, needs: [x] }
  - { key: a2, name: A2, group: ga, needs: [a1] }
  - { key: x, name: X, needs: [a1] }
";
    let report = parse_process(yaml, ProcessScope::Team);
    assert!(report.diagnostics.iter().any(|d| d.rule == "needs_cycle"));
    assert!(
        !report
            .diagnostics
            .iter()
            .any(|d| d.rule.starts_with("group_")),
        "{:#?}",
        report.diagnostics
    );
}

#[test]
fn a_checkpoint_between_two_groups_frames_once() {
    // `joint` decides on a and x; b and y come after it: it would stand in both frames.
    let yaml = "schema: 2
key: joint
name: Joint
roles:
  - { key: lead, name: Lead }
groups:
  - { key: left, name: Left }
  - { key: right, name: Right }
phases:
  - { key: a, name: A, group: left }
  - { key: b, name: B, group: left, needs: [joint] }
  - { key: x, name: X, group: right }
  - { key: y, name: Y, group: right, needs: [joint] }
checkpoints:
  - { key: joint, name: Joint, needs: [a, x] }
";
    let report = parse_process(yaml, ProcessScope::Team);
    let both = find(&report, "group_not_contiguous");
    assert_eq!(both.path, "checkpoints[0]");
    assert!(both.message.contains("`left` and `right`"), "{both:?}");
}

#[test]
fn a_change_of_group_reads_as_a_move_and_a_group_as_its_own_change() {
    let def = definition(GROUPED);
    let ungrouped = definition(
        &GROUPED
            .replace(
                "    group: prepare\n    needs: [bko]\n",
                "    needs: [bko]\n",
            )
            .replace("    name: Prepare bid\n", "    name: Prepare the bid\n"),
    );
    let plan = diff_for_apply(&def, &ungrouped, &ProcessState::default());
    let rules: Vec<(&str, &str)> = plan
        .direct
        .iter()
        .map(|c| (c.rule.as_str(), c.target.as_str()))
        .collect();
    assert!(rules.contains(&("group_changed", "prepare")), "{rules:?}");
    assert!(rules.contains(&("phase_moved", "define")), "{rules:?}");
    assert!(plan.to_confirm.is_empty());
    let changes = super::summary::describe(Some(&def), Some(&ungrouped)).changes;
    let kinds: Vec<(&str, &str, Option<&str>)> = changes
        .iter()
        .map(|c| (c.kind.as_str(), c.target.as_str(), c.position.as_deref()))
        .collect();
    assert!(
        kinds.contains(&("group_changed", "Prepare the bid", None)),
        "{kinds:?}"
    );
    // Out of the group, define takes the next top-level number.
    assert!(
        kinds.contains(&("phase_moved", "Define", Some("3"))),
        "{kinds:?}"
    );
    // A group removed with its phases' `group` reads as removed.
    let removed = definition(
        &GROUPED
            .replace("groups:\n  - key: prepare\n    name: Prepare bid\n    guidance: One team, one baseline.\n", "")
            .replace("    group: prepare\n", ""),
    );
    let plan = diff_for_apply(&def, &removed, &ProcessState::default());
    assert!(
        plan.direct
            .iter()
            .any(|c| c.rule == "group_removed" && c.target == "prepare")
    );
}
