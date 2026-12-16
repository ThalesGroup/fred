//! The process as people see it: every phase, activity and checkpoint with the
//! number its card shows, its name and the key path an edit names it by. People
//! designate work by that number or by name, and a checkpoint by name: an assistant
//! resolves what they say here instead of counting positions in the text.

use oneyaml::Path;
use serde::Serialize;
use utoipa::ToSchema;

use super::model::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct OutlineEntry {
    /// `phase`, `activity` or `checkpoint`.
    pub kind: String,
    /// The number shown to people: `3` for the third phase, `3.1` for its first
    /// activity, `3.1.2` below it. A checkpoint has none: people name it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    pub name: String,
    /// The key path that names it in an edit: `phases.proposal.activities.write`,
    /// `checkpoints.go`, `phases.proposal.checkpoints.kickoff`.
    pub path: String,
    /// For a checkpoint: what it comes after, the numbers of the work beside it and
    /// the names of the checkpoints beside it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<String>,
}

/// Pushes `list` and the item at `index` of it: by its key, or by its position when
/// another item of the list has the same key.
fn push_item<'k>(path: &mut Path, list: &str, keys: impl Iterator<Item = &'k str>, index: usize) {
    let keys: Vec<&str> = keys.collect();
    path.push_key(list);
    match keys.get(index) {
        Some(key) if keys.iter().filter(|k| *k == key).count() == 1 => path.push_key(*key),
        _ => path.push_index(index),
    }
}

fn work_path(def: &ProcessDefinition, item: &WorkItem<'_>) -> Path {
    let mut path = Path::new();
    let phases = def.phases.iter().map(|phase| phase.key.as_str());
    push_item(&mut path, "phases", phases, item.position[0]);
    for (depth, &index) in item.position.iter().enumerate().skip(1) {
        let parent = item.ancestors[depth - 1];
        let siblings = parent.activities.iter().map(|a| a.key.as_str());
        push_item(&mut path, "activities", siblings, index);
    }
    path
}

/// Every phase and activity, depth first in process order, then every checkpoint:
/// between phases first, then between activities in process order.
pub fn outline(def: &ProcessDefinition) -> Vec<OutlineEntry> {
    let tree = def.tree();
    let mut entries: Vec<OutlineEntry> = tree
        .work()
        .iter()
        .map(|item| OutlineEntry {
            kind: if item.is_phase() { "phase" } else { "activity" }.into(),
            number: Some(item.number()),
            name: item.work.name.clone(),
            path: work_path(def, item).to_string(),
            after: Vec::new(),
        })
        .collect();
    for checkpoint in tree.checkpoints() {
        // The work it stands between, found by identity: a key used twice must not
        // lead through the other element.
        let (mut path, list, beside, prefix) = match checkpoint.parent() {
            Some(parent) => {
                let item = tree
                    .work()
                    .iter()
                    .find(|item| std::ptr::eq(item.work, parent))
                    .expect("a checkpoint's parent is work of the tree");
                (
                    work_path(def, item),
                    &parent.checkpoints,
                    parent
                        .activities
                        .iter()
                        .map(|a| &a.work)
                        .collect::<Vec<_>>(),
                    format!("{}.", item.number()),
                )
            }
            None => (
                Path::new(),
                &def.checkpoints,
                def.phases.iter().map(|p| &p.work).collect(),
                String::new(),
            ),
        };
        let index = list
            .iter()
            .position(|c| std::ptr::eq(c, checkpoint.checkpoint))
            .expect("a checkpoint is in its parent's list");
        push_item(
            &mut path,
            "checkpoints",
            list.iter().map(|c| c.key.as_str()),
            index,
        );
        entries.push(OutlineEntry {
            kind: "checkpoint".into(),
            number: None,
            name: checkpoint.name.clone(),
            path: path.to_string(),
            // What it comes after: the numbers of the work beside it, the names of the
            // checkpoints beside it.
            after: checkpoint
                .needs
                .iter()
                .filter_map(|need| {
                    beside
                        .iter()
                        .position(|w| &w.key == need)
                        .map(|index| format!("{prefix}{}", index + 1))
                        .or_else(|| list.iter().find(|c| &c.key == need).map(|c| c.name.clone()))
                })
                .collect(),
        });
    }
    entries
}
