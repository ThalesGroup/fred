//! What a removal or a move would leave pointing at nothing, fixed as the editor
//! does: the work that came after a removed element comes after what it came after,
//! and nothing refers to a removed deliverable any more. The draft keeps its order,
//! layout and comments; each fixed reference is reported to the person.

use std::collections::{BTreeMap, HashSet};

use oneyaml::{Document, EditError};
use serde::Serialize;
use utoipa::ToSchema;

use super::model::*;
use super::parse::settings;

/// A reference an edit changed so that nothing points at what it removed or moved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ReferenceChange {
    /// `needs_repointed`: it came after the removed or moved element and now comes
    /// after what that element came after (`now`). `reference_removed`: the
    /// reference is gone.
    pub kind: String,
    /// Where the reference was: `needs`, `inputs`, `updates`, `requires` or
    /// `completion`.
    pub field: String,
    /// The phase, activity or checkpoint holding it, by name; the process for
    /// `completion`.
    pub holder: String,
    /// The holder's number, for a phase or an activity.
    #[schema(required = true)]
    pub position: Option<String>,
    /// What it referred to, by name.
    pub reference: String,
    /// For `needs_repointed`: what it comes after now, by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub now: Vec<String>,
    /// The change in one sentence, to tell the person.
    pub summary: String,
}

/// A fixed reference, its holder and new targets by key until the edit ends.
#[derive(Debug)]
pub(super) struct Fixed {
    kind: &'static str,
    field: &'static str,
    /// None for `completion`.
    holder: Option<String>,
    reference: String,
    now: Vec<String>,
}

/// The document read as a process; none when it does not read as one.
pub(super) fn definition_of(doc: &Document) -> Option<ProcessDefinition> {
    oneyaml::from_str_with(&doc.to_string(), &settings()).ok()
}

/// A removed or moved element: its name and what it came after.
struct Gone {
    name: String,
    needs: Vec<String>,
}

/// The level `needs` are read at: the work holding the element, none between phases.
fn level_of<'a>(tree: &WorkTree<'a>, key: &str) -> Option<Option<&'a str>> {
    match (tree.item(key), tree.checkpoint(key)) {
        (Some(item), _) => Some(item.parent().map(|parent| parent.key.as_str())),
        (None, Some(checkpoint)) => Some(checkpoint.parent().map(|parent| parent.key.as_str())),
        (None, None) => None,
    }
}

fn gone_element(tree: &WorkTree<'_>, key: &str) -> Option<Gone> {
    match (tree.item(key), tree.checkpoint(key)) {
        (Some(item), _) => Some(Gone {
            name: item.work.name.clone(),
            needs: item.work.needs.clone(),
        }),
        (None, Some(checkpoint)) => Some(Gone {
            name: checkpoint.name.clone(),
            needs: checkpoint.needs.clone(),
        }),
        (None, None) => None,
    }
}

/// After a removal turned `before` into `doc`: what came after a removed phase,
/// activity or checkpoint comes after what it came after; references to a removed
/// deliverable are dropped.
pub(super) fn after_removal(
    doc: &mut Document,
    before: &ProcessDefinition,
    fixed: &mut Vec<Fixed>,
) -> Result<(), EditError> {
    let Some(after) = definition_of(doc) else {
        return Ok(());
    };
    let (old, new) = (before.tree(), after.tree());
    let elements = old
        .work()
        .iter()
        .map(|item| item.work.key.as_str())
        .chain(old.checkpoints().iter().map(|c| c.key.as_str()));
    let gone: BTreeMap<String, Gone> = elements
        .filter(|key| new.item(key).is_none() && new.checkpoint(key).is_none())
        .filter_map(|key| Some((key.to_owned(), gone_element(&old, key)?)))
        .collect();
    let deliverables: BTreeMap<String, String> = old
        .deliverables()
        .filter(|(_, d)| new.producer(&d.key).is_none())
        .map(|(_, d)| (d.key.clone(), d.name.clone()))
        .collect();
    repoint_needs(doc, &new, &gone, None, fixed)?;
    drop_deliverables(doc, &after, &deliverables, fixed)
}

/// After a move turned `before` into `doc`: when `key` left its level (another
/// parent, or a phase becoming an activity), what came after it there comes after
/// what it came after, and it keeps only the `needs` that name work beside it now.
pub(super) fn after_move(
    doc: &mut Document,
    before: &ProcessDefinition,
    key: &str,
    fixed: &mut Vec<Fixed>,
) -> Result<(), EditError> {
    let Some(after) = definition_of(doc) else {
        return Ok(());
    };
    let (old, new) = (before.tree(), after.tree());
    let (Some(from), Some(to)) = (level_of(&old, key), level_of(&new, key)) else {
        return Ok(());
    };
    if from == to {
        return Ok(());
    }
    let Some(moved) = gone_element(&old, key) else {
        return Ok(());
    };
    let own_needs = moved.needs.clone();
    let gone = BTreeMap::from([(key.to_owned(), moved)]);
    repoint_needs(doc, &new, &gone, Some(from), fixed)?;
    // What it named belongs to the level it left: it keeps what is beside it now.
    let beside: HashSet<&str> = new
        .work()
        .iter()
        .map(|item| item.work.key.as_str())
        .chain(new.checkpoints().iter().map(|c| c.key.as_str()))
        .filter(|other| *other != key && level_of(&new, other) == Some(to))
        .collect();
    // A checkpoint's `needs` is required: emptied, it stays and its diagnostic says so.
    let (path, required) = match (new.item(key), new.checkpoint(key)) {
        (Some(item), _) => (item.path(), false),
        (None, Some(checkpoint)) => (checkpoint.path.clone(), true),
        (None, None) => return Ok(()),
    };
    let dropped = rewrite(
        doc,
        &format!("{path}.needs"),
        &own_needs,
        required,
        |need| (!beside.contains(need)).then(Vec::new),
    )?;
    for need in dropped {
        fixed.push(Fixed {
            kind: "reference_removed",
            field: "needs",
            holder: Some(key.to_owned()),
            reference: gone_element(&old, &need).map_or(need, |element| element.name),
            now: Vec::new(),
        });
    }
    Ok(())
}

/// What `key` came after, through the other gone elements it came after.
fn expand(gone: &BTreeMap<String, Gone>, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut visited = HashSet::from([key.to_owned()]);
    let mut stack: Vec<String> = gone[key].needs.iter().rev().cloned().collect();
    while let Some(need) = stack.pop() {
        if !visited.insert(need.clone()) {
            continue;
        }
        match gone.get(&need) {
            Some(through) => stack.extend(through.needs.iter().rev().cloned()),
            None => out.push(need),
        }
    }
    out
}

/// Repoints the `needs` naming a gone element, at `level` only when given. Work
/// comes after what the element came after; a checkpoint, which decides on work
/// only, just loses it, unless that leaves it deciding on nothing.
fn repoint_needs(
    doc: &mut Document,
    tree: &WorkTree<'_>,
    gone: &BTreeMap<String, Gone>,
    level: Option<Option<&str>>,
    fixed: &mut Vec<Fixed>,
) -> Result<(), EditError> {
    if gone.is_empty() {
        return Ok(());
    }
    let mut holders: Vec<(String, &str, &[String], bool)> = tree
        .work()
        .iter()
        .map(|item| {
            (
                item.path(),
                item.work.key.as_str(),
                item.work.needs.as_slice(),
                false,
            )
        })
        .collect();
    holders.extend(
        tree.checkpoints()
            .iter()
            .map(|c| (c.path.clone(), c.key.as_str(), c.needs.as_slice(), true)),
    );
    for (path, holder, needs, decides) in holders {
        if level.is_some_and(|level| level_of(tree, holder) != Some(level))
            || !needs.iter().any(|need| gone.contains_key(need))
        {
            continue;
        }
        let keeps_work = needs.iter().any(|need| !gone.contains_key(need));
        let replacement = |need: &str| -> Vec<String> {
            if decides && keeps_work {
                return Vec::new();
            }
            expand(gone, need)
                .into_iter()
                .filter(|key| key != holder && (!decides || tree.item(key).is_some()))
                .collect()
        };
        rewrite(doc, &format!("{path}.needs"), needs, decides, |need| {
            gone.contains_key(need).then(|| replacement(need))
        })?;
        for need in needs.iter().filter(|need| gone.contains_key(*need)) {
            let now = replacement(need);
            fixed.push(Fixed {
                kind: if now.is_empty() {
                    "reference_removed"
                } else {
                    "needs_repointed"
                },
                field: "needs",
                holder: Some(holder.to_owned()),
                reference: gone[need].name.clone(),
                now,
            });
        }
    }
    Ok(())
}

/// Drops `inputs`, `updates`, `requires` and `completion` references to the
/// deliverables no longer produced.
fn drop_deliverables(
    doc: &mut Document,
    def: &ProcessDefinition,
    deliverables: &BTreeMap<String, String>,
    fixed: &mut Vec<Fixed>,
) -> Result<(), EditError> {
    if deliverables.is_empty() {
        return Ok(());
    }
    let tree = def.tree();
    // Its path, holder, field and entries; inputs name `deliverable:<key>`.
    let mut lists: Vec<(String, Option<&str>, &'static str, &[String])> = Vec::new();
    for item in tree.work() {
        let (at, key) = (item.path(), Some(item.work.key.as_str()));
        lists.push((format!("{at}.inputs"), key, "inputs", &item.work.inputs));
        lists.push((format!("{at}.updates"), key, "updates", &item.work.updates));
    }
    for checkpoint in tree.checkpoints() {
        let (at, key) = (&checkpoint.path, Some(checkpoint.key.as_str()));
        lists.push((
            format!("{at}.requires"),
            key,
            "requires",
            &checkpoint.requires,
        ));
    }
    if let Some(completion) = &def.completion {
        let deliverables = completion.deliverables.as_slice();
        lists.push((
            "completion.deliverables".into(),
            None,
            "completion",
            deliverables,
        ));
    }
    let deliverable = |field: &str, entry: &str| -> String {
        match field {
            "inputs" => entry
                .strip_prefix("deliverable:")
                .unwrap_or_default()
                .to_owned(),
            _ => entry.to_owned(),
        }
    };
    for (path, holder, field, entries) in lists {
        let dropped = rewrite(doc, &path, entries, false, |entry| {
            deliverables
                .contains_key(&deliverable(field, entry))
                .then(Vec::new)
        })?;
        for entry in dropped {
            fixed.push(Fixed {
                kind: "reference_removed",
                field,
                holder: holder.map(str::to_owned),
                reference: deliverables[&deliverable(field, &entry)].clone(),
                now: Vec::new(),
            });
        }
    }
    Ok(())
}

/// Rewrites the list of references at `path` in place: `replace` gives the entries
/// that take an entry's place (none drops it), or keeps it. Entries keep their
/// position and comment; nothing is listed twice; an emptied list is removed unless
/// `required` (a checkpoint's `needs`): it then stays, empty, and its diagnostic
/// says so. Returns the entries replaced or dropped.
fn rewrite(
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
            changed.push(entry.clone());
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

/// The fixed references, by name and number in the edited draft.
pub(super) fn describe(fixed: Vec<Fixed>, def: Option<&ProcessDefinition>) -> Vec<ReferenceChange> {
    let tree = def.map(ProcessDefinition::tree);
    // Its name, its number, and how a sentence designates it.
    let element = |key: &str| -> (String, Option<String>, String) {
        let found = tree
            .as_ref()
            .and_then(|tree| match (tree.item(key), tree.checkpoint(key)) {
                (Some(item), _) => {
                    let kind = if item.is_phase() { "phase" } else { "activity" };
                    let (name, number) = (item.work.name.clone(), item.number());
                    let label = format!("{kind} {number} «{name}»");
                    Some((name, Some(number), label))
                }
                (None, Some(checkpoint)) => {
                    let label = format!("checkpoint «{}»", checkpoint.name);
                    Some((checkpoint.name.clone(), None, label))
                }
                (None, None) => None,
            });
        found.unwrap_or_else(|| (key.to_owned(), None, format!("«{key}»")))
    };
    fixed
        .into_iter()
        .map(|fixed| {
            let (holder, position, label) = match &fixed.holder {
                Some(key) => element(key),
                None => {
                    let name = def.map_or_else(String::new, |d| d.name.clone());
                    (name, None, "the process".into())
                }
            };
            let now: Vec<String> = fixed.now.iter().map(|key| element(key).0).collect();
            let reference = fixed.reference;
            let summary = match (fixed.kind, fixed.field) {
                ("needs_repointed", _) => format!(
                    "{label} now comes after «{}» instead of «{reference}».",
                    now.join("», «")
                ),
                (_, "needs") if label.starts_with("checkpoint") => {
                    format!("{label} no longer decides on «{reference}».")
                }
                (_, "needs") => format!("{label} no longer comes after «{reference}»."),
                (_, "inputs") => format!("{label} no longer works from «{reference}»."),
                (_, "updates") => format!("{label} no longer revises «{reference}»."),
                (_, "requires") => format!("«{reference}» is no longer presented to {label}."),
                _ => format!("«{reference}» is no longer a final deliverable of the process."),
            };
            ReferenceChange {
                kind: fixed.kind.into(),
                field: fixed.field.into(),
                holder,
                position,
                reference,
                now,
                summary,
            }
        })
        .collect()
}
