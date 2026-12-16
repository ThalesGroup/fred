//! What an edit would leave pointing at nothing, fixed as the editor does, once per
//! batch from what the whole batch changed: the work that came after a removed
//! element comes after what it came after, an element moved to another level leaves
//! its order there, and nothing refers to a removed deliverable any more. The draft
//! keeps its order, layout and comments; each fixed reference is said to the person.

use std::collections::{BTreeMap, HashMap, HashSet};

use oneyaml::{Document, EditError};
use serde::Serialize;
use utoipa::ToSchema;

use super::model::*;
use super::parse::settings;

/// A reference an edit fixed so that nothing points at what it removed or moved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ReferenceChange {
    /// `needs_repointed`, `reference_removed`, or `not_checked` when the edited
    /// draft does not read as a process.
    pub kind: String,
    /// The change in one sentence, to tell the person.
    pub summary: String,
}

/// Where `needs` are read: between phases, or between the activities of a work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Level<'a> {
    Phases,
    Inside(&'a str),
}

/// A phase, an activity or a checkpoint, with what `needs` and a sentence need.
struct Element<'a> {
    key: &'a str,
    name: &'a str,
    needs: &'a [String],
    level: Level<'a>,
    /// Its YAML path, as diagnostics write it.
    path: String,
    checkpoint: bool,
    /// How a sentence designates it: `phase 2 «Name»`, `checkpoint «Name»`.
    label: String,
    /// Added by the batch: what refers to it is fixed without a word.
    added: bool,
}

fn elements<'a>(tree: &WorkTree<'a>) -> Vec<Element<'a>> {
    let level = |parent: Option<&'a Work>| parent.map_or(Level::Phases, |w| Level::Inside(&w.key));
    let work = tree.work().iter().map(|item| Element {
        key: &item.work.key,
        name: &item.work.name,
        needs: &item.work.needs,
        level: level(item.parent()),
        path: item.path(),
        checkpoint: false,
        added: false,
        label: format!(
            "{} {} «{}»",
            if item.is_phase() { "phase" } else { "activity" },
            item.number(),
            item.work.name
        ),
    });
    let checkpoints = tree.checkpoints().iter().map(|c| Element {
        key: &c.checkpoint.key,
        name: &c.checkpoint.name,
        needs: &c.checkpoint.needs,
        level: level(c.parent()),
        path: c.path.clone(),
        checkpoint: true,
        label: format!("checkpoint «{}»", c.checkpoint.name),
        added: false,
    });
    work.chain(checkpoints).collect()
}

fn by_key<'e, 'a>(elements: &'e [Element<'a>]) -> HashMap<&'a str, &'e Element<'a>> {
    let mut map = HashMap::new();
    for element in elements {
        map.entry(element.key).or_insert(element);
    }
    map
}

/// The document read as a process; none when it does not read as one.
pub(super) fn definition_of(doc: &Document) -> Option<ProcessDefinition> {
    definition(&doc.to_string())
}

/// The text read as a process; none when it does not read as one.
pub(super) fn definition(text: &str) -> Option<ProcessDefinition> {
    oneyaml::from_str_with(text, &settings()).ok()
}

/// Work an operation pointed at a new element in its `needs`, by key: said once the
/// batch is done, by the names and numbers of the edited draft.
pub(super) struct Repointed {
    pub(super) holder: String,
    /// What `to` replaced in its `needs`; none when it was added to them.
    pub(super) from: Option<String>,
    pub(super) to: String,
}

/// A checkpoint an operation added, as it was added: the batch may remove or move it
/// again, and what came to need it then needs what it replaced.
pub(super) struct Added {
    pub(super) key: String,
    pub(super) name: String,
    /// The work it was added after.
    pub(super) needs: Vec<String>,
    /// The work holding it; none between phases.
    pub(super) parent: Option<String>,
}

/// What a batch's operations did that comparing the drafts before and after it
/// does not show.
#[derive(Default)]
pub(super) struct Batch {
    pub(super) repointed: Vec<Repointed>,
    pub(super) added: Vec<Added>,
    /// Keys of phases, activities or checkpoints set to another key, in order: the
    /// operation already pointed the `needs` beside them at the new key.
    pub(super) renamed: Vec<(String, String)>,
}

impl Batch {
    /// Every key renamed, to the key it ends with.
    fn renames(&self) -> HashMap<String, String> {
        let mut renames: HashMap<String, String> = HashMap::new();
        for (from, to) in &self.renamed {
            for now in renames.values_mut() {
                if now == from {
                    now.clone_from(to);
                }
            }
            renames.entry(from.clone()).or_insert_with(|| to.clone());
        }
        renames.retain(|from, to| from != to);
        renames
    }
}

/// Fixes the references the batch turning `start` into `doc` left dangling, and
/// says them with those the batch's operations repointed. Nothing to compare with
/// when the draft before the batch did not read as a process.
pub(super) fn fix(
    doc: &mut Document,
    start: Option<&ProcessDefinition>,
    batch: Batch,
) -> Result<Vec<ReferenceChange>, EditError> {
    let Some(old_def) = start else {
        return Ok(Vec::new());
    };
    let Some(new_def) = definition(&doc.to_string()) else {
        return Ok(vec![ReferenceChange {
            kind: "not_checked".into(),
            summary: "The edited draft does not read as a process: references to removed or moved elements were not checked.".into(),
        }]);
    };
    let renames = batch.renames();
    let now = |key: &str| renames.get(key).map_or(key, String::as_str).to_owned();
    let (old_tree, new_tree) = (old_def.tree(), new_def.tree());
    let mut old = elements(&old_tree);
    // A checkpoint added by the batch can leave it again: it starts as it was added.
    old.extend(batch.added.iter().map(|a| Element {
        key: &a.key,
        name: &a.name,
        needs: &a.needs,
        level: a.parent.as_deref().map_or(Level::Phases, Level::Inside),
        path: String::new(),
        checkpoint: true,
        label: format!("checkpoint «{}»", a.name),
        added: true,
    }));
    // Levels are compared by the keys of the end.
    for element in &mut old {
        if let Level::Inside(parent) = element.level
            && let Some(to) = renames.get(parent)
        {
            element.level = Level::Inside(to);
        }
    }
    let new = elements(&new_tree);
    let (old_keys, new_keys) = (by_key(&old), by_key(&new));
    // Elements that left a level: removed, or now at another one. A renamed element
    // is still there under its new key.
    let departed: BTreeMap<&str, &Element<'_>> = old_keys
        .iter()
        .filter(|(key, element)| {
            new_keys
                .get(renames.get(**key).map_or(**key, String::as_str))
                .is_none_or(|now| now.level != element.level)
        })
        .map(|(key, element)| (*key, *element))
        .collect();
    // The key an element had before the batch, from the one it has now.
    let start_key = |key: &str| {
        old_keys
            .keys()
            .find(|from| now(from) == key)
            .map_or(key, |from| *from)
            .to_owned()
    };
    // What an operation appended to a holder's needs, by the keys of the end.
    let appended: HashSet<(String, String)> = batch
        .repointed
        .iter()
        .filter(|r| r.from.is_none())
        .map(|r| (now(&r.holder), now(&r.to)))
        .collect();
    let mut said = Vec::new();
    for holder in &new {
        let moved = departed.contains_key(start_key(holder.key).as_str());
        // What left the holder's level, with what it came after there.
        let gone = |need: &str| departed.get(need).filter(|d| d.level == holder.level);
        let replacement = |need: &str| -> Option<Vec<String>> {
            if moved {
                // Its order belongs to the level it left: it keeps what is beside it now.
                let beside = new_keys
                    .get(need)
                    .is_some_and(|n| n.level == holder.level && n.key != holder.key);
                return (!beside).then(Vec::new);
            }
            let departed_work = !gone(need)?.checkpoint;
            // A checkpoint that loses work it decides on keeps deciding on the rest,
            // never on what that work came after; one that loses a checkpoint it came
            // after comes after what that checkpoint came after.
            let keeps_work = holder.checkpoint
                && departed_work
                && holder.needs.iter().any(|n| {
                    gone(n).is_none()
                        && new_keys
                            .get(n.as_str())
                            .is_some_and(|e| e.level == holder.level)
                });
            if keeps_work || appended.contains(&(holder.key.to_owned(), need.to_owned())) {
                return Some(Vec::new());
            }
            Some(
                expand(&departed, holder.level, need)
                    .into_iter()
                    .map(now)
                    .filter(|key| key.as_str() != holder.key)
                    .collect(),
            )
        };
        let path = format!("{}.needs", holder.path);
        let changed = rewrite(doc, &path, holder.needs, holder.checkpoint, replacement)?;
        for need in changed {
            if old_keys.get(need.as_str()).is_some_and(|e| e.added) {
                continue;
            }
            let reference = old_keys
                .get(need.as_str())
                .map_or(need.as_str(), |e| e.name);
            let now = replacement(&need).unwrap_or_default();
            said.push(match (now.is_empty(), holder.checkpoint) {
                (false, _) => ReferenceChange {
                    kind: "needs_repointed".into(),
                    summary: format!(
                        "{} now comes after «{}» instead of «{reference}».",
                        holder.label,
                        now.iter()
                            .map(|k| new_keys.get(k.as_str()).map_or(k.as_str(), |e| e.name))
                            .collect::<Vec<_>>()
                            .join("», «")
                    ),
                },
                (true, true) => removed(format!(
                    "{} no longer decides on «{reference}».",
                    holder.label
                )),
                (true, false) => removed(format!(
                    "{} no longer comes after «{reference}».",
                    holder.label
                )),
            });
        }
    }
    drop_deliverables(doc, &old_tree, &new_def, &new_keys, &mut said)?;
    let name = |key: &str| new_keys.get(key).map_or(key, |e| e.name).to_owned();
    for Repointed { holder, from, to } in batch.repointed {
        let (holder, to) = (now(&holder), now(&to));
        // Only what is still true is said: the holder is there, in its place, and
        // still needs what the operation pointed it at.
        let Some(element) = new_keys.get(holder.as_str()) else {
            continue;
        };
        let stays = !departed.contains_key(start_key(&holder).as_str())
            && !departed.contains_key(start_key(&to).as_str())
            && element.needs.contains(&to);
        if !stays {
            continue;
        }
        let label = element.label.clone();
        let to = name(&to);
        said.push(ReferenceChange {
            kind: "needs_repointed".into(),
            summary: match from {
                Some(from) => format!(
                    "{label} now comes after «{to}» instead of «{}».",
                    name(&now(&from))
                ),
                None => format!("{label} now also comes after «{to}»."),
            },
        });
    }
    Ok(said)
}

fn removed(summary: String) -> ReferenceChange {
    ReferenceChange {
        kind: "reference_removed".into(),
        summary,
    }
}

/// What `key` came after at `level`, through the other elements that left it.
fn expand<'a>(
    departed: &BTreeMap<&str, &Element<'a>>,
    level: Level<'_>,
    key: &str,
) -> Vec<&'a str> {
    let gone = |key: &str| departed.get(key).filter(|d| d.level == level).copied();
    let mut out = Vec::new();
    let mut visited = HashSet::from([key.to_owned()]);
    let mut stack: Vec<&'a str> = gone(key).map_or(Vec::new(), |d| {
        d.needs.iter().rev().map(String::as_str).collect()
    });
    while let Some(need) = stack.pop() {
        if !visited.insert(need.to_owned()) {
            continue;
        }
        match gone(need) {
            Some(through) => stack.extend(through.needs.iter().rev().map(String::as_str)),
            None => out.push(need),
        }
    }
    out
}

/// A list naming deliverables, and what dropping one of its entries means.
#[derive(Clone, Copy)]
enum Field {
    Inputs,
    Updates,
    Requires,
    Completion,
}

impl Field {
    /// The deliverable an entry names; inputs name `deliverable:<key>`.
    fn names(self, entry: &str) -> Option<&str> {
        match self {
            Self::Inputs => entry.strip_prefix("deliverable:"),
            _ => Some(entry),
        }
    }

    fn dropped(self, holder: &str, deliverable: &str) -> String {
        match self {
            Self::Inputs => format!("{holder} no longer works from «{deliverable}»."),
            Self::Updates => format!("{holder} no longer revises «{deliverable}»."),
            Self::Requires => format!("«{deliverable}» is no longer presented to {holder}."),
            Self::Completion => {
                format!("«{deliverable}» is no longer a final deliverable of the process.")
            }
        }
    }
}

/// Drops `inputs`, `updates`, `requires` and `completion` references to the
/// deliverables no longer produced.
fn drop_deliverables(
    doc: &mut Document,
    old: &WorkTree<'_>,
    def: &ProcessDefinition,
    elements: &HashMap<&str, &Element<'_>>,
    said: &mut Vec<ReferenceChange>,
) -> Result<(), EditError> {
    let tree = def.tree();
    let gone: BTreeMap<&str, &str> = old
        .deliverables()
        .filter(|(_, d)| tree.producer(&d.key).is_none())
        .map(|(_, d)| (d.key.as_str(), d.name.as_str()))
        .collect();
    if gone.is_empty() {
        return Ok(());
    }
    let label = |key: &str| {
        elements
            .get(key)
            .map_or_else(String::new, |e| e.label.clone())
    };
    // Each list: its path, its field, its holder and its entries.
    let mut lists: Vec<(String, Field, String, &[String])> = Vec::new();
    for item in tree.work() {
        let (at, holder) = (item.path(), label(&item.work.key));
        lists.push((
            format!("{at}.inputs"),
            Field::Inputs,
            holder.clone(),
            &item.work.inputs,
        ));
        lists.push((
            format!("{at}.updates"),
            Field::Updates,
            holder,
            &item.work.updates,
        ));
    }
    for checkpoint in tree.checkpoints() {
        let path = format!("{}.requires", checkpoint.path);
        lists.push((
            path,
            Field::Requires,
            label(&checkpoint.key),
            &checkpoint.requires,
        ));
    }
    if let Some(completion) = &def.completion {
        let path = "completion.deliverables".to_owned();
        lists.push((
            path,
            Field::Completion,
            String::new(),
            &completion.deliverables,
        ));
    }
    for (path, field, holder, entries) in lists {
        let dropped = rewrite(doc, &path, entries, false, |entry| {
            gone.contains_key(field.names(entry)?).then(Vec::new)
        })?;
        for entry in dropped {
            let name = field.names(&entry).map_or(entry.as_str(), |key| gone[key]);
            said.push(removed(field.dropped(&holder, name)));
        }
    }
    Ok(())
}

/// Rewrites the list of references at `path` in place: `replace` gives the entries
/// that take an entry's place (none drops it), or keeps it. Entries keep their
/// position and comment; nothing is listed twice; an emptied list is removed unless
/// `required` (a checkpoint's `needs`): it then stays, empty, and its diagnostic
/// says so. Returns the entries replaced or dropped, each once.
pub(super) fn rewrite(
    doc: &mut Document,
    path: &str,
    entries: &[String],
    required: bool,
    replace: impl Fn(&str) -> Option<Vec<String>>,
) -> Result<Vec<String>, EditError> {
    let plan: Vec<Option<Vec<String>>> = entries.iter().map(|entry| replace(entry)).collect();
    if plan.iter().all(Option::is_none) {
        return Ok(Vec::new());
    }
    let kept: HashSet<&str> = entries
        .iter()
        .zip(&plan)
        .filter(|(_, plan)| plan.is_none())
        .map(|(entry, _)| entry.as_str())
        .collect();
    let mut listed: HashSet<String> = HashSet::new();
    let mut changed = Vec::new();
    let mut at = 0;
    {
        let mut list = doc.get_path_mut(path)?;
        for (entry, plan) in entries.iter().zip(plan) {
            let Some(replacement) = plan else {
                listed.insert(entry.clone());
                at += 1;
                continue;
            };
            if !changed.contains(entry) {
                changed.push(entry.clone());
            }
            let replacement: Vec<String> = replacement
                .into_iter()
                .filter(|key| !kept.contains(key.as_str()) && listed.insert(key.clone()))
                .collect();
            match replacement.split_first() {
                None => drop(list.remove_at(at)?),
                Some((first, rest)) => {
                    list.replace_at(at, first)?;
                    at += 1;
                    for key in rest {
                        list.insert_at(at, key)?;
                        at += 1;
                    }
                }
            }
        }
    }
    if at == 0 && !required {
        drop(doc.remove_path(path)?);
    }
    Ok(changed)
}
