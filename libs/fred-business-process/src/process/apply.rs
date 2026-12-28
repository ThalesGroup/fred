//! Adjusting a running project: what a draft changes, and the YAML rewrite
//! once the agents it specifies exist in the project.

use std::collections::{BTreeMap, BTreeSet};

use oneyaml::{Document, Limits, Settings};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;
use super::state::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ApplyChange {
    /// Stable change kind, e.g. `activity_added` or `decided_checkpoint_changed`.
    pub rule: String,
    /// Phase, activity, deliverable or agent key; `.` for the process itself.
    pub target: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ApplyPlan {
    /// Applied without consequence on the work in progress.
    pub direct: Vec<ApplyChange>,
    /// Listed in the confirmation dialog with their consequences. Nothing blocks an
    /// application: a process guides its project, the work done stays.
    pub to_confirm: Vec<ApplyChange>,
    /// Agents the process specifies; each is created unless the person removes it.
    pub agents_to_create: Vec<AgentSpec>,
    /// Existing team agents the process names (`team_agent`); each is added to the project.
    #[serde(default)]
    pub team_agents: Vec<AgentSpec>,
}

fn change(rule: &str, target: &str, message: String) -> ApplyChange {
    ApplyChange {
        rule: rule.into(),
        target: target.into(),
        message,
    }
}

fn differs<T: Serialize>(a: &T, b: &T) -> bool {
    serde_json::to_value(a).ok() != serde_json::to_value(b).ok()
}

/// Its own fields without `needs`: what is compared across a change of level, where
/// `needs` names checkpoints and phases on one side and activities on the other.
pub(super) fn across_levels(work: &Work) -> Work {
    Work {
        needs: Vec::new(),
        ..work.own_fields()
    }
}

/// The rule prefix and the word of a phase or an activity.
fn level(item: &WorkItem<'_>) -> (&'static str, &'static str) {
    if item.is_phase() {
        ("phase", "Phase")
    } else {
        ("activity", "Activity")
    }
}

/// An activity's own `required`; a phase answers with its `optional`.
fn required(item: &WorkItem<'_>) -> bool {
    match item.parent() {
        Some(parent) => parent
            .activities
            .iter()
            .find(|a| a.key == item.work.key)
            .is_none_or(|a| a.required),
        None => !item.phase.optional,
    }
}

/// What a change of place says: a phase that becomes an activity, an activity that
/// becomes a phase, or an activity under another parent. None when it stays.
pub(super) fn moved(old: &WorkItem<'_>, new: &WorkItem<'_>) -> Option<String> {
    let name = &new.work.name;
    match (old.parent(), new.parent()) {
        (None, None) => None,
        (Some(was), Some(is)) if was.key == is.key => None,
        (None, Some(is)) => Some(format!(
            "Phase `{name}` becomes an activity of `{}`.",
            is.name
        )),
        (Some(_), None) => Some(format!("Activity `{name}` becomes a phase.")),
        (Some(_), Some(is)) => Some(format!("Activity `{name}` moves under `{}`.", is.name)),
    }
}

/// What a checkpoint's change of place says: between phases or between the
/// activities of another work. None when it stays.
fn moved_checkpoint(old: &CheckpointItem<'_>, new: &CheckpointItem<'_>) -> Option<String> {
    let name = &new.name;
    match (old.parent(), new.parent()) {
        (None, None) => None,
        (Some(was), Some(is)) if was.key == is.key => None,
        (_, Some(is)) => Some(format!(
            "Checkpoint `{name}` moves between the activities of `{}`.",
            is.name
        )),
        (Some(_), None) => Some(format!("Checkpoint `{name}` moves between the phases.")),
    }
}

/// Work started or done on it, or below it.
fn has_work(state: &ProcessState, work: &Work) -> bool {
    work_status(state, work) != WorkStatus::Todo
}

/// Classifies the draft's changes against the applied revision and the state.
pub fn diff_for_apply(
    applied: &ProcessDefinition,
    draft: &ProcessDefinition,
    state: &ProcessState,
) -> ApplyPlan {
    let mut plan = ApplyPlan::default();
    let top = [
        ("name", differs(&applied.name, &draft.name)),
        (
            "description",
            differs(&applied.description, &draft.description),
        ),
        ("guidance", differs(&applied.guidance, &draft.guidance)),
        ("roles", differs(&applied.roles, &draft.roles)),
        (
            "priorities",
            differs(&applied.priorities, &draft.priorities),
        ),
        ("expected", differs(&applied.expected, &draft.expected)),
        (
            "completion",
            differs(&applied.completion, &draft.completion),
        ),
    ];
    for (field, changed) in top {
        if changed {
            plan.direct.push(change(
                "process_changed",
                ".",
                format!("The process {field} changes."),
            ));
        }
    }
    let (before, after) = (applied.tree(), draft.tree());
    for old in before.work() {
        let (kind, what) = level(old);
        let Some(new) = after.item(&old.work.key) else {
            // Said once, for the highest work removed: its activities go with it.
            if old
                .parent()
                .is_some_and(|parent| after.item(&parent.key).is_none())
            {
                continue;
            }
            if has_work(state, old.work) {
                plan.to_confirm.push(change(
                    &format!("{kind}_removed_with_work"),
                    &old.work.key,
                    format!(
                        "{what} `{}` is removed; its work stays in the journal.",
                        old.work.name
                    ),
                ));
            } else {
                plan.direct.push(change(
                    &format!("{kind}_removed"),
                    &old.work.key,
                    format!("{what} `{}` is removed.", old.work.name),
                ));
            }
            continue;
        };
        if let Some(message) = moved(old, new) {
            plan.direct
                .push(change(&format!("{kind}_moved"), &old.work.key, message));
        }
        // A leaf given activities reads its status from them from now on: what was
        // recorded on it goes, so the person confirms it.
        if old.work.is_leaf() && !new.work.is_leaf() && state.activities.contains_key(&old.work.key)
        {
            plan.to_confirm.push(change(
                &format!("{kind}_split_with_work"),
                &old.work.key,
                format!(
                    "{what} `{}` now has activities: its status comes from them, and what was recorded on it leaves the process; the journal keeps it, and its inputs and deliverables folders stay with their documents.",
                    new.work.name
                ),
            ));
        }
        match (applied.phase(&old.work.key), draft.phase(&new.work.key)) {
            (Some(old_phase), Some(new_phase)) => {
                if old_phase.needs != new_phase.needs {
                    plan.direct.push(change(
                        "needs_changed",
                        &old.work.key,
                        format!("What phase `{}` comes after changes.", new.work.name),
                    ));
                }
                if differs(&old.work.own_fields(), &new.work.own_fields())
                    || old_phase.optional != new_phase.optional
                {
                    plan.direct.push(change(
                        "phase_changed",
                        &old.work.key,
                        format!("Phase `{}` changes.", new.work.name),
                    ));
                }
            }
            (None, None)
                if differs(&old.work.own_fields(), &new.work.own_fields())
                    || required(old) != required(new) =>
            {
                plan.direct.push(change(
                    "activity_changed",
                    &old.work.key,
                    format!("Activity `{}` changes.", new.work.name),
                ));
            }
            // A change of level: its move says it, and its other fields are compared.
            (old_phase, new_phase)
                if old_phase.is_some() != new_phase.is_some()
                    && differs(&across_levels(old.work), &across_levels(new.work)) =>
            {
                let (kind, what) = level(new);
                plan.direct.push(change(
                    &format!("{kind}_changed"),
                    &old.work.key,
                    format!("{what} `{}` changes.", new.work.name),
                ));
            }
            _ => {}
        }
    }
    for new in after.work() {
        let added = |key: &str| before.item(key).is_none();
        if !added(&new.work.key) || new.parent().is_some_and(|parent| added(&parent.key)) {
            continue;
        }
        let (kind, what) = level(new);
        plan.direct.push(change(
            &format!("{kind}_added"),
            &new.work.key,
            format!("{what} `{}` is added.", new.work.name),
        ));
    }
    for old in before.checkpoints() {
        let new = after.checkpoint(&old.key);
        let moved = new.and_then(|new| moved_checkpoint(old, new));
        if let Some(message) = &moved {
            plan.direct
                .push(change("checkpoint_moved", &old.key, message.clone()));
        }
        // Compared without `needs` across a move: they name work of another level.
        let changed = new.is_none_or(|new| match moved {
            Some(_) => differs(
                &Checkpoint {
                    needs: Vec::new(),
                    ..old.checkpoint.clone()
                },
                &Checkpoint {
                    needs: Vec::new(),
                    ..new.checkpoint.clone()
                },
            ),
            None => differs(old.checkpoint, new.checkpoint),
        });
        if !changed {
            continue;
        }
        let rule = if new.is_some() {
            "checkpoint_changed"
        } else {
            "checkpoint_removed"
        };
        let name = new.map_or(old.name.as_str(), |n| n.name.as_str());
        if state.checkpoints.contains_key(&old.key) {
            // Its record stays in the journal and on the Wiki; a removed checkpoint's
            // decision goes with it.
            plan.to_confirm.push(change(
                &format!("decided_{rule}"),
                &old.key,
                format!(
                    "Checkpoint `{name}` is decided and {}.",
                    if new.is_some() {
                        "changes: its decision stands"
                    } else {
                        "is removed: its decision stays in the journal"
                    }
                ),
            ));
        } else {
            plan.direct.push(change(
                rule,
                &old.key,
                format!(
                    "Checkpoint `{name}` {}.",
                    if new.is_some() {
                        "changes"
                    } else {
                        "is removed"
                    }
                ),
            ));
        }
    }
    for checkpoint in after.checkpoints() {
        if before.checkpoint(&checkpoint.key).is_none() {
            plan.direct.push(change(
                "checkpoint_added",
                &checkpoint.key,
                format!("Checkpoint `{}` is added.", checkpoint.name),
            ));
        }
    }
    let documents = document_keys(draft);
    for (key, link) in &state.deliverables {
        if link.document_id.is_some() && !documents.contains(key.as_str()) {
            plan.direct.push(change(
                "deliverable_link_removed",
                key,
                format!("Deliverable `{key}` is removed: its link goes, the document stays."),
            ));
        }
    }
    for agent in &draft.agents {
        if let Some(team_agent) = &agent.team_agent {
            plan.direct.push(change(
                "team_agent_added",
                &agent.key,
                format!(
                    "Team agent `{team_agent}` is added to the project as `{}`.",
                    agent.name
                ),
            ));
            plan.team_agents.push(agent.clone());
            continue;
        }
        plan.to_confirm.push(change(
            "agent_to_create",
            &agent.key,
            format!(
                "Project agent `{}` is created: {}",
                agent.name, agent.mission
            ),
        ));
        plan.agents_to_create.push(agent.clone());
    }
    plan
}

fn document_keys(def: &ProcessDefinition) -> BTreeSet<&str> {
    def.expected
        .iter()
        .map(|e| e.key.as_str())
        .chain(def.tree().deliverables().map(|(_, d)| d.key.as_str()))
        .collect()
}

/// State after an application: facts of removed deliverables, leaves and checkpoints
/// go, so a key added back later starts afresh; so does the progress of a leaf that
/// now has activities, its status read from them. Their history stays in the journal.
pub fn reconcile_state(def: &ProcessDefinition, state: &ProcessState) -> ProcessState {
    let mut next = state.clone();
    let documents = document_keys(def);
    let tree = def.tree();
    let leaves: BTreeSet<&str> = tree.leaves().map(|item| item.work.key.as_str()).collect();
    next.deliverables
        .retain(|key, _| documents.contains(key.as_str()));
    next.activities
        .retain(|key, _| leaves.contains(key.as_str()));
    next.checkpoints
        .retain(|key, _| tree.checkpoint(key).is_some());
    next
}

/// Rewrites `process/<key>` into the given reference (`project/<logical_name>` for a
/// created agent, `team/<logical_name>` for an added team agent), drops the
/// references of refused ones and removes both from `agents`.
/// Comments and layout elsewhere stay byte for byte.
pub fn rewrite_agents(
    yaml: &str,
    created: &BTreeMap<String, String>,
    dropped: &BTreeSet<String>,
) -> Result<String, String> {
    let settings = Settings::new().limits(Limits::untrusted());
    let mut document = Document::parse_with(yaml, &settings).map_err(|e| e.to_string())?;
    let def: ProcessDefinition =
        oneyaml::from_str_with(yaml, &settings).map_err(|e| e.to_string())?;
    let target = |reference: &str| -> Option<Option<String>> {
        let key = reference.strip_prefix("process/")?;
        if let Some(reference) = created.get(key) {
            Some(Some(reference.clone()))
        } else if dropped.contains(key) {
            Some(None)
        } else {
            None
        }
    };
    let error = |e: oneyaml::EditError| e.to_string();
    for item in def.tree().work() {
        let path = format!("{}.agent", item.path());
        match &item.work.agent {
            Some(AgentRefs::One(reference)) => match target(reference) {
                Some(Some(new)) => {
                    document.set_path(path.as_str(), new).map_err(error)?;
                }
                Some(None) => {
                    let _ = document.remove_path(path.as_str()).map_err(error)?;
                }
                None => {}
            },
            Some(AgentRefs::Many(references)) => {
                let mut kept = references.len();
                for (i, reference) in references.iter().enumerate().rev() {
                    let item = format!("{path}[{i}]");
                    match target(reference) {
                        Some(Some(new)) => {
                            document.set_path(item.as_str(), new).map_err(error)?;
                        }
                        Some(None) => {
                            let _ = document.remove_path(item.as_str()).map_err(error)?;
                            kept -= 1;
                        }
                        None => {}
                    }
                }
                if kept == 0 {
                    let _ = document.remove_path(path.as_str()).map_err(error)?;
                }
            }
            None => {}
        }
    }
    let mut kept = def.agents.len();
    for (i, agent) in def.agents.iter().enumerate().rev() {
        if created.contains_key(&agent.key) || dropped.contains(&agent.key) {
            let _ = document
                .remove_path(format!("agents[{i}]").as_str())
                .map_err(error)?;
            kept -= 1;
        }
    }
    if kept == 0 && !def.agents.is_empty() {
        let _ = document.remove_path("agents").map_err(error)?;
    }
    Ok(document.to_string())
}
