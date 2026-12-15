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
    /// `2` for a phase, `2.1` for an activity and its deliverables.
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

/// Activities with their `phase.activity` number.
fn numbered(definition: &ProcessDefinition) -> Vec<(String, &Activity)> {
    definition
        .phases
        .iter()
        .enumerate()
        .flat_map(|(p, phase)| {
            phase
                .activities
                .iter()
                .enumerate()
                .map(move |(a, activity)| (format!("{}.{}", p + 1, a + 1), activity))
        })
        .collect()
}

fn find_numbered<'a>(list: &[(String, &'a Activity)], key: &str) -> Option<(String, &'a Activity)> {
    list.iter()
        .find(|(_, activity)| activity.key == key)
        .map(|(number, activity)| (number.clone(), *activity))
}

fn compare(all: &mut Vec<DraftChange>, before: &ProcessDefinition, after: &ProcessDefinition) {
    if before.name != after.name || before.description != after.description {
        push(all, "label_changed", &after.name, None);
    }
    if before.expected != after.expected || before.completion != after.completion {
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
    for (index, phase) in after.phases.iter().enumerate() {
        let position = Some((index + 1).to_string());
        match keyed(&before.phases, |p| &p.key, &phase.key) {
            None => push(all, "phase_added", &phase.name, position),
            Some((_, old)) => {
                if old.name != phase.name {
                    push(all, "phase_renamed", &phase.name, position);
                } else if old.description != phase.description
                    || old.needs != phase.needs
                    || old.context != phase.context
                    || old.optional != phase.optional
                {
                    push(all, "phase_changed", &phase.name, position);
                }
            }
        }
    }
    for (index, phase) in before.phases.iter().enumerate() {
        if keyed(&after.phases, |p| &p.key, &phase.key).is_none() {
            push(
                all,
                "phase_removed",
                &phase.name,
                Some((index + 1).to_string()),
            );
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
    let old_activities = numbered(before);
    let new_activities = numbered(after);
    let phase_of = |definition: &ProcessDefinition, key: &str| {
        definition
            .activities()
            .find(|(_, activity)| activity.key == key)
            .map(|(phase, _)| phase.key.clone())
    };
    for (number, activity) in &new_activities {
        let position = Some(number.clone());
        let Some((_, old)) = find_numbered(&old_activities, &activity.key) else {
            push(all, "activity_added", &activity.name, position);
            continue;
        };
        if old.name != activity.name {
            push(all, "activity_renamed", &activity.name, position.clone());
        } else if phase_of(before, &activity.key) != phase_of(after, &activity.key) {
            push(all, "activity_moved", &activity.name, position.clone());
        }
        for deliverable in &activity.deliverables {
            if !old.deliverables.iter().any(|d| d.key == deliverable.key) {
                push(
                    all,
                    "deliverable_added",
                    &deliverable.name,
                    position.clone(),
                );
            }
        }
        for deliverable in &old.deliverables {
            if !activity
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
        let deliverable_edited = old.deliverables.iter().any(|d| {
            activity
                .deliverables
                .iter()
                .any(|n| n.key == d.key && n != d)
        });
        let rest_changed = old.description != activity.description
            || old.review_by != activity.review_by
            || old.agent != activity.agent
            || old.inputs != activity.inputs
            || old.updates != activity.updates
            || old.context != activity.context
            || old.required != activity.required
            || deliverable_edited;
        if old.name == activity.name && rest_changed {
            push(all, "activity_changed", &activity.name, position);
        }
    }
    for (number, activity) in &old_activities {
        if find_numbered(&new_activities, &activity.key).is_none() {
            push(
                all,
                "activity_removed",
                &activity.name,
                Some(number.clone()),
            );
        }
    }
}
