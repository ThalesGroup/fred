//! A process at the size limits reads and derives in near-linear time: the work tree
//! is laid out once per call, never once per element.

use std::collections::BTreeSet;
use std::fmt::Write;
use std::time::{Duration, Instant};

use super::tests::actor;
use super::*;

/// Three phases of 30 activities holding 30 activities each, written compactly to stay
/// under the text limit: 2,793 phases and activities, a deliverable on every leaf
/// of the first activity of each phase, and every phase after a checkpoint.
fn large(phases: usize, activities: usize, children: usize) -> String {
    let mut yaml =
        String::from("schema: 2\nkey: big\nname: Big\nroles: [{key: r, name: R}]\nphases:\n");
    for p in 0..phases {
        let needs = if p == 0 {
            String::new()
        } else {
            format!(", needs: [c{}]", p - 1)
        };
        let _ = writeln!(yaml, "- {{key: p{p}, name: P{needs}, activities: [");
        for a in 0..activities {
            let _ = write!(yaml, "  {{key: p{p}a{a}, name: A, activities: [");
            for c in 0..children {
                let deliverable = if a == 0 {
                    format!(", deliverables: [{{key: d{p}c{c}, name: D}}]")
                } else {
                    String::new()
                };
                let _ = write!(yaml, "{{key: p{p}a{a}c{c}, name: L{deliverable}}},");
            }
            yaml.push_str("]},\n");
        }
        yaml.push_str("  ]}\n");
    }
    yaml.push_str("checkpoints:\n");
    for p in 0..phases {
        let _ = writeln!(yaml, "- {{key: c{p}, name: C, needs: [p{p}], by: r}}");
    }
    yaml
}

fn timed<T>(run: impl FnOnce() -> T) -> (T, Duration) {
    let start = Instant::now();
    let out = run();
    (out, start.elapsed())
}

#[test]
fn a_process_at_the_limits_reads_and_derives_quickly() {
    let yaml = large(3, 30, 30);
    assert!(yaml.chars().count() <= MAX_TOTAL_CHARS, "{}", yaml.len());
    let (report, parsing) = timed(|| parse_process(&yaml, ProcessScope::Team));
    let def = report
        .valid_definition()
        .unwrap_or_else(|| panic!("{:?}", report.diagnostics));
    assert_eq!(def.tree().work().len(), 3 * (1 + 30 + 30 * 30));
    let roles: BTreeSet<String> = ["r".to_owned()].into();
    let (view, deriving) =
        timed(|| derive_view(def, &ProcessState::default(), &actor("u", &roles)));
    assert_eq!(view.work.len(), 2793);
    // Debug builds included: a tree rebuilt per element took seconds in release.
    let limit = Duration::from_secs(3);
    assert!(parsing < limit, "parsing took {parsing:?}");
    assert!(deriving < limit, "deriving took {deriving:?}");
}
