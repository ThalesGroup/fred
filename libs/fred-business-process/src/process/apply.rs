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
    /// Stable change kind, e.g. `activity_added` or `validated_phase_modified`.
    pub rule: String,
    /// Phase, activity, deliverable or agent key; `.` for the process itself.
    pub target: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ApplyPlan {
    /// Applied without consequence on the work in progress.
    pub direct: Vec<ApplyChange>,
    /// Listed in the confirmation dialog with their consequences.
    pub to_confirm: Vec<ApplyChange>,
    /// Block the application until the draft changes.
    pub refused: Vec<ApplyChange>,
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

fn has_work(state: &ProcessState, activity: &Activity) -> bool {
    activity_status(state, activity) != ActivityStatus::Todo
}

/// A skipped phase is decided too: changing it, e.g. making it required, waits
/// for its reopening like any other decision.
fn decided(state: &ProcessState, phase: &Phase) -> bool {
    matches!(
        phase_status(state, phase),
        PhaseStatus::Validated | PhaseStatus::Skipped
    )
}

fn checkpoint_decided(state: &ProcessState, checkpoint: &Checkpoint) -> bool {
    state.checkpoints.contains_key(&checkpoint.key)
}

/// Classifies the draft's changes against the applied revision and the state.
pub fn diff_for_apply(
    applied: &ProcessDefinition,
    draft: &ProcessDefinition,
    state: &ProcessState,
) -> ApplyPlan {
    let mut plan = ApplyPlan::default();
    // A finished process changes only after an explicit reopening.
    if matches!(
        process_status(applied, state),
        ProcessStatus::Done | ProcessStatus::NoGo
    ) && differs(applied, draft)
    {
        plan.refused.push(change(
            "process_finished",
            ".",
            "The process is finished: reopen one of its phases or checkpoints before changing it."
                .into(),
        ));
    }
    let top = [
        ("name", differs(&applied.name, &draft.name)),
        (
            "description",
            differs(&applied.description, &draft.description),
        ),
        ("roles", differs(&applied.roles, &draft.roles)),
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
    for old in &applied.phases {
        let Some(new) = draft.phase(&old.key) else {
            if decided(state, old) {
                plan.refused.push(change(
                    "validated_phase_modified",
                    &old.key,
                    format!(
                        "Phase `{}` is decided: reopen it before removing it.",
                        old.name
                    ),
                ));
            } else if old.activities.iter().any(|a| has_work(state, a)) {
                plan.to_confirm.push(change(
                    "phase_removed_with_work",
                    &old.key,
                    format!(
                        "Phase `{}` is removed; its work stays in the journal.",
                        old.name
                    ),
                ));
            } else {
                plan.direct.push(change(
                    "phase_removed",
                    &old.key,
                    format!("Phase `{}` is removed.", old.name),
                ));
            }
            continue;
        };
        if !differs(old, new) {
            continue;
        }
        if decided(state, old) {
            plan.refused.push(change(
                "validated_phase_modified",
                &old.key,
                format!(
                    "Phase `{}` is decided: reopen it before changing it.",
                    old.name
                ),
            ));
            continue;
        }
        let added_needs = new.needs.iter().any(|n| !old.needs.contains(n));
        if added_needs && phase_status(state, old) == PhaseStatus::InProgress {
            plan.to_confirm.push(change(
                "needs_added_relocks",
                &old.key,
                format!(
                    "Phase `{}` gets a new prerequisite and locks again; its work is kept.",
                    new.name
                ),
            ));
        } else if old.needs != new.needs {
            plan.direct.push(change(
                "needs_changed",
                &old.key,
                format!("Prerequisites of phase `{}` change.", new.name),
            ));
        }
        let mut old_rest = old.clone();
        let mut new_rest = new.clone();
        old_rest.activities.clear();
        new_rest.activities.clear();
        old_rest.needs.clear();
        new_rest.needs.clear();
        if differs(&old_rest, &new_rest) {
            plan.direct.push(change(
                "phase_changed",
                &old.key,
                format!("Phase `{}` changes.", new.name),
            ));
        }
        for activity in &old.activities {
            match new.activities.iter().find(|a| a.key == activity.key) {
                Some(updated) if differs(activity, updated) => plan.direct.push(change(
                    "activity_changed",
                    &activity.key,
                    format!("Activity `{}` changes.", updated.name),
                )),
                Some(_) => {}
                None if draft.activity(&activity.key).is_some() => plan.direct.push(change(
                    "activity_moved",
                    &activity.key,
                    format!("Activity `{}` moves to another phase.", activity.name),
                )),
                None if has_work(state, activity) => plan.to_confirm.push(change(
                    "activity_removed_with_work",
                    &activity.key,
                    format!(
                        "Activity `{}` is removed; its work stays in the journal.",
                        activity.name
                    ),
                )),
                None => plan.direct.push(change(
                    "activity_removed",
                    &activity.key,
                    format!("Activity `{}` is removed.", activity.name),
                )),
            }
        }
        for activity in &new.activities {
            if applied.activity(&activity.key).is_none() {
                plan.direct.push(change(
                    "activity_added",
                    &activity.key,
                    format!("Activity `{}` is added.", activity.name),
                ));
            }
        }
    }
    for phase in &draft.phases {
        if applied.phase(&phase.key).is_none() {
            plan.direct.push(change(
                "phase_added",
                &phase.key,
                format!("Phase `{}` is added.", phase.name),
            ));
        }
    }
    for old in &applied.checkpoints {
        let new = draft.checkpoint(&old.key);
        if new.is_some_and(|new| !differs(old, new)) {
            continue;
        }
        let rule = if new.is_some() {
            "checkpoint_changed"
        } else {
            "checkpoint_removed"
        };
        if checkpoint_decided(state, old) {
            plan.refused.push(change(
                "decided_checkpoint_modified",
                &old.key,
                format!(
                    "Checkpoint `{}` is decided: reopen it before {}.",
                    old.name,
                    if new.is_some() {
                        "changing it"
                    } else {
                        "removing it"
                    }
                ),
            ));
        } else {
            plan.direct.push(change(
                rule,
                &old.key,
                format!(
                    "Checkpoint `{}` {}.",
                    new.map_or(old.name.as_str(), |n| n.name.as_str()),
                    if new.is_some() {
                        "changes"
                    } else {
                        "is removed"
                    }
                ),
            ));
        }
    }
    for checkpoint in &draft.checkpoints {
        if applied.checkpoint(&checkpoint.key).is_none() {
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
        .chain(
            def.activities()
                .flat_map(|(_, a)| a.deliverables.iter().map(|d| d.key.as_str())),
        )
        .collect()
}

/// State after an application: facts of removed deliverables, activities and
/// phases go, so a key added back later starts afresh. Their history stays in
/// the journal.
pub fn reconcile_state(def: &ProcessDefinition, state: &ProcessState) -> ProcessState {
    let mut next = state.clone();
    let documents = document_keys(def);
    next.deliverables
        .retain(|key, _| documents.contains(key.as_str()));
    next.activities.retain(|key, _| def.activity(key).is_some());
    next.phases.retain(|key, _| def.phase(key).is_some());
    next.checkpoints
        .retain(|key, _| def.checkpoint(key).is_some());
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
    for (p, phase) in def.phases.iter().enumerate() {
        for (a, activity) in phase.activities.iter().enumerate() {
            let path = format!("phases[{p}].activities[{a}].agent");
            match &activity.agent {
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
