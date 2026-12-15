//! What an edit of a draft changed, for the person following the conversation:
//! each change in the editor's vocabulary (`activity_renamed`, `phase_added`...),
//! the name it concerns and its number in the process.

use serde::Serialize;
use utoipa::ToSchema;

use super::model::*;

/// At most this many changes are described; `more` counts the rest.
const MAX_LISTED: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct DraftChange {
    /// `process_written`, `label_changed`, `process_changed`, `role_added`,
    /// `role_removed`, `agent_specified`, `agent_removed`, `agent_spec_changed`,
    /// `phase_added`, `phase_removed`, `phase_renamed`, `phase_changed`,
    /// `activity_added`, `activity_removed`, `activity_renamed`, `activity_moved`,
    /// `activity_changed`, `checkpoint_added`, `checkpoint_removed`,
    /// `checkpoint_changed`, `deliverable_added` or `deliverable_removed`.
    pub kind: String,
    /// The name concerned, as it reads after the edit (before it, for a removal).
    pub target: String,
    /// `2` for a phase, `2.1` for an activity and its deliverables, `2.1.1` below it.
    #[schema(required = true)]
    pub position: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct DraftChanges {
    pub changes: Vec<DraftChange>,
    /// Changes beyond the listed ones.
    pub more: usize,
}

/// The changes from `before` to `after`; no `before` is a draft written whole.
pub fn describe(
    before: Option<&ProcessDefinition>,
    after: Option<&ProcessDefinition>,
) -> DraftChanges {
    let mut all = Vec::new();
    match (before, after) {
        (None, Some(after)) => push(&mut all, "process_written", &after.name, None),
        (Some(before), Some(after)) => compare(&mut all, before, after),
        _ => {}
    }
    let more = all.len().saturating_sub(MAX_LISTED);
    all.truncate(MAX_LISTED);
    DraftChanges { changes: all, more }
}

fn push(all: &mut Vec<DraftChange>, kind: &str, target: &str, position: Option<String>) {
    all.push(DraftChange {
        kind: kind.into(),
        target: target.into(),
        position,
    });
}

fn keyed<'a, T>(items: &'a [T], key: impl Fn(&T) -> &str, wanted: &str) -> Option<(usize, &'a T)> {
    items
        .iter()
        .enumerate()
        .find(|(_, item)| key(item) == wanted)
}

fn compare(all: &mut Vec<DraftChange>, before: &ProcessDefinition, after: &ProcessDefinition) {
    if before.name != after.name || before.description != after.description {
        push(all, "label_changed", &after.name, None);
    }
    if before.expected != after.expected
        || before.completion != after.completion
        || before.guidance != after.guidance
    {
        push(all, "process_changed", &after.name, None);
    }
    for role in &after.roles {
        match keyed(&before.roles, |r| &r.key, &role.key) {
            None => push(all, "role_added", &role.name, None),
            Some((_, old)) if old != role => push(all, "process_changed", &role.name, None),
            _ => {}
        }
    }
    for role in &before.roles {
        if keyed(&after.roles, |r| &r.key, &role.key).is_none() {
            push(all, "role_removed", &role.name, None);
        }
    }
    for agent in &after.agents {
        match keyed(&before.agents, |a| &a.key, &agent.key) {
            None => push(all, "agent_specified", &agent.name, None),
            Some((_, old)) if old != agent => push(all, "agent_spec_changed", &agent.name, None),
            _ => {}
        }
    }
    for agent in &before.agents {
        if keyed(&after.agents, |a| &a.key, &agent.key).is_none() {
            push(all, "agent_removed", &agent.name, None);
        }
    }
    for checkpoint in &after.checkpoints {
        match keyed(&before.checkpoints, |c| &c.key, &checkpoint.key) {
            None => push(all, "checkpoint_added", &checkpoint.name, None),
            Some((_, old)) if old != checkpoint => {
                push(all, "checkpoint_changed", &checkpoint.name, None);
            }
            _ => {}
        }
    }
    for checkpoint in &before.checkpoints {
        if keyed(&after.checkpoints, |c| &c.key, &checkpoint.key).is_none() {
            push(all, "checkpoint_removed", &checkpoint.name, None);
        }
    }
    let (old_work, new_work) = (before.work(), after.work());
    let find =
        |items: &'_ [WorkItem<'_>], key: &str| items.iter().position(|item| item.work.key == key);
    let kind = |item: &WorkItem<'_>, what: &str| {
        format!(
            "{}_{what}",
            if item.is_phase() { "phase" } else { "activity" }
        )
    };
    for item in &new_work {
        let position = Some(item.number());
        let Some(old) = find(&old_work, &item.work.key).map(|i| &old_work[i]) else {
            push(all, &kind(item, "added"), &item.work.name, position);
            continue;
        };
        let (old_work_fields, new_work_fields) = (old.work, item.work);
        if old_work_fields.name != new_work_fields.name {
            push(
                all,
                &kind(item, "renamed"),
                &item.work.name,
                position.clone(),
            );
        } else if old.parent().map(|p| &p.key) != item.parent().map(|p| &p.key) {
            push(all, "activity_moved", &item.work.name, position.clone());
        }
        for deliverable in &new_work_fields.deliverables {
            if !old_work_fields
                .deliverables
                .iter()
                .any(|d| d.key == deliverable.key)
            {
                push(
                    all,
                    "deliverable_added",
                    &deliverable.name,
                    position.clone(),
                );
            }
        }
        for deliverable in &old_work_fields.deliverables {
            if !new_work_fields
                .deliverables
                .iter()
                .any(|d| d.key == deliverable.key)
            {
                push(
                    all,
                    "deliverable_removed",
                    &deliverable.name,
                    position.clone(),
                );
            }
        }
        if old_work_fields.name == new_work_fields.name
            && (own_changed(old_work_fields, new_work_fields)
                || place_changed(before, after, &item.work.key))
        {
            push(all, &kind(item, "changed"), &item.work.name, position);
        }
    }
    for item in &old_work {
        if find(&new_work, &item.work.key).is_none() {
            push(
                all,
                &kind(item, "removed"),
                &item.work.name,
                Some(item.number()),
            );
        }
    }
}

/// Its own fields changed, besides its name and the deliverables added or removed,
/// which are said on their own.
fn own_changed(old: &Work, new: &Work) -> bool {
    let comparable = |work: &Work, other: &Work| {
        let mut fields = work.own_fields();
        fields.name.clear();
        fields
            .deliverables
            .retain(|d| other.deliverables.iter().any(|o| o.key == d.key));
        fields
    };
    comparable(old, new) != comparable(new, old)
}

/// What a phase comes after, whether it is optional, or whether an activity is required.
fn place_changed(before: &ProcessDefinition, after: &ProcessDefinition, key: &str) -> bool {
    match (before.phase(key), after.phase(key)) {
        (Some(old), Some(new)) => old.needs != new.needs || old.optional != new.optional,
        _ => {
            let required = |def: &ProcessDefinition| {
                let item = def.work_item(key)?;
                let parent = item.parent()?;
                parent
                    .activities
                    .iter()
                    .find(|a| a.key == key)
                    .map(|a| a.required)
            };
            required(before) != required(after)
        }
    }
}
