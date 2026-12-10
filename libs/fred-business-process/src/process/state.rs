//! Instance state, derived statuses and human actions. Only facts are stored
//! (activity progress, phase decisions, links); every status shown is derived.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessState {
    #[serde(default)]
    pub activities: BTreeMap<String, ActivityState>,
    #[serde(default)]
    pub phases: BTreeMap<String, PhaseState>,
    /// Deliverable or expected document key -> linked project document.
    #[serde(default)]
    pub deliverables: BTreeMap<String, DeliverableLink>,
    #[serde(default)]
    pub completion: Option<CompletionState>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityState {
    pub status: ActivityProgress,
    #[serde(default)]
    pub tasks: Vec<bool>,
    #[serde(default)]
    pub validated_by: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityProgress {
    #[default]
    Todo,
    InProgress,
    Done,
    Skipped,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PhaseState {
    pub decision: Option<PhaseDecision>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PhaseDecision {
    Validated,
    Go,
    NoGo,
    Skipped,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeliverableLink {
    pub document_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CompletionState {
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProcessStatus {
    Running,
    ToValidate,
    Done,
    NoGo,
}

impl ProcessStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::ToValidate => "to_validate",
            Self::Done => "done",
            Self::NoGo => "no_go",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PhaseStatus {
    Locked,
    Ready,
    InProgress,
    Validated,
    Go,
    NoGo,
    Skipped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ProcessActivityStatus)]
pub enum ActivityStatus {
    Todo,
    InProgress,
    AwaitingValidation,
    Done,
    Skipped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    StartActivity,
    FinishActivity,
    ValidateActivity,
    ReopenActivity,
    SkipActivity,
    CheckTask,
    UncheckTask,
    ValidatePhase,
    DecideGo,
    DecideNoGo,
    SkipPhase,
    ReopenPhase,
    CompleteProcess,
    LinkDeliverable,
}

impl ActionKind {
    /// Journal event kind written for the action.
    pub fn event_kind(self) -> &'static str {
        match self {
            Self::StartActivity => "activity_started",
            Self::FinishActivity => "activity_finished",
            Self::ValidateActivity => "activity_validated",
            Self::ReopenActivity => "activity_reopened",
            Self::SkipActivity => "activity_skipped",
            Self::CheckTask => "task_checked",
            Self::UncheckTask => "task_unchecked",
            Self::ValidatePhase => "phase_validated",
            Self::DecideGo => "phase_go",
            Self::DecideNoGo => "phase_no_go",
            Self::SkipPhase => "phase_skipped",
            Self::ReopenPhase => "phase_reopened",
            Self::CompleteProcess => "process_completed",
            Self::LinkDeliverable => "deliverable_linked",
        }
    }
}

const ACTIVITY_ACTIONS: [ActionKind; 5] = [
    ActionKind::StartActivity,
    ActionKind::FinishActivity,
    ActionKind::ValidateActivity,
    ActionKind::ReopenActivity,
    ActionKind::SkipActivity,
];
const PHASE_ACTIONS: [ActionKind; 5] = [
    ActionKind::ValidatePhase,
    ActionKind::DecideGo,
    ActionKind::DecideNoGo,
    ActionKind::SkipPhase,
    ActionKind::ReopenPhase,
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessView {
    pub status: ProcessStatus,
    /// First phase in progress, else first ready phase.
    #[schema(required = true)]
    pub current_phase: Option<String>,
    /// Validated or Go phases.
    pub phases_done: u32,
    /// Phases not skipped.
    pub phases_total: u32,
    pub phases: Vec<PhaseView>,
    pub deliverables: Vec<DeliverableView>,
    /// Process-level actions the state allows; roles are checked on submission.
    pub actions: Vec<ActionKind>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PhaseView {
    pub key: String,
    pub status: PhaseStatus,
    pub required_done: u32,
    pub required_total: u32,
    pub actions: Vec<ActionKind>,
    pub activities: Vec<ActivityView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityView {
    pub key: String,
    pub status: ActivityStatus,
    /// One flag per declared task.
    pub tasks: Vec<bool>,
    #[schema(required = true)]
    pub validated_by: Option<String>,
    pub actions: Vec<ActionKind>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeliverableView {
    pub key: String,
    /// True for an expected document coming from outside.
    pub expected: bool,
    /// Listed in `completion.deliverables`, or every deliverable without completion.
    pub is_final: bool,
    #[schema(required = true)]
    pub document_id: Option<String>,
}

/// A human action on the instance; the caller adds idempotency and revision.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessAction {
    pub action: ActionKind,
    /// Activity, phase or deliverable key; none for `complete_process`.
    pub target: Option<String>,
    pub task_index: Option<u32>,
    pub comment: Option<String>,
    /// For `link_deliverable`; none removes the link.
    pub document_id: Option<String>,
}

/// The acting person: current roles of the process and project ownership.
/// The caller already checked that the person can write in the project.
pub struct Actor<'a> {
    pub user: &'a str,
    pub roles: &'a BTreeSet<String>,
    pub is_owner: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefusalKind {
    NotFound,
    Forbidden,
    Conflict,
    Invalid,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActionRefusal {
    pub kind: RefusalKind,
    pub message: String,
}

fn refuse<T>(kind: RefusalKind, message: impl Into<String>) -> Result<T, ActionRefusal> {
    Err(ActionRefusal {
        kind,
        message: message.into(),
    })
}

fn conflict<T>(message: impl Into<String>) -> Result<T, ActionRefusal> {
    refuse(RefusalKind::Conflict, message)
}

fn decision(state: &ProcessState, phase: &str) -> Option<PhaseDecision> {
    state.phases.get(phase).and_then(|p| p.decision)
}

fn satisfies_needs(decision: Option<PhaseDecision>) -> bool {
    matches!(
        decision,
        Some(PhaseDecision::Validated | PhaseDecision::Go | PhaseDecision::Skipped)
    )
}

fn locked(state: &ProcessState, phase: &Phase) -> bool {
    phase
        .needs
        .iter()
        .any(|need| !satisfies_needs(decision(state, need)))
}

pub fn activity_status(state: &ProcessState, activity: &Activity) -> ActivityStatus {
    let Some(current) = state.activities.get(&activity.key) else {
        return ActivityStatus::Todo;
    };
    match current.status {
        ActivityProgress::Todo => ActivityStatus::Todo,
        ActivityProgress::InProgress => ActivityStatus::InProgress,
        ActivityProgress::Skipped => ActivityStatus::Skipped,
        ActivityProgress::Done
            if activity.review_by.is_some() && current.validated_by.is_none() =>
        {
            ActivityStatus::AwaitingValidation
        }
        ActivityProgress::Done => ActivityStatus::Done,
    }
}

fn complete(status: ActivityStatus) -> bool {
    matches!(status, ActivityStatus::Done | ActivityStatus::Skipped)
}

fn has_work(state: &ProcessState, activity: &Activity) -> bool {
    state
        .activities
        .get(&activity.key)
        .is_some_and(|a| a.status != ActivityProgress::Todo || a.tasks.iter().any(|done| *done))
}

pub fn phase_status(state: &ProcessState, phase: &Phase) -> PhaseStatus {
    match decision(state, &phase.key) {
        Some(PhaseDecision::Validated) => PhaseStatus::Validated,
        Some(PhaseDecision::Go) => PhaseStatus::Go,
        Some(PhaseDecision::NoGo) => PhaseStatus::NoGo,
        Some(PhaseDecision::Skipped) => PhaseStatus::Skipped,
        None if locked(state, phase) => PhaseStatus::Locked,
        None if phase.activities.iter().any(|a| has_work(state, a)) => PhaseStatus::InProgress,
        None => PhaseStatus::Ready,
    }
}

pub fn process_status(def: &ProcessDefinition, state: &ProcessState) -> ProcessStatus {
    if def
        .phases
        .iter()
        .any(|p| decision(state, &p.key) == Some(PhaseDecision::NoGo))
    {
        return ProcessStatus::NoGo;
    }
    if !def
        .phases
        .iter()
        .all(|p| satisfies_needs(decision(state, &p.key)))
    {
        return ProcessStatus::Running;
    }
    if def.completion.is_some() && state.completion.is_none() {
        ProcessStatus::ToValidate
    } else {
        ProcessStatus::Done
    }
}

fn linked(state: &ProcessState, key: &str) -> bool {
    state
        .deliverables
        .get(key)
        .is_some_and(|d| d.document_id.is_some())
}

fn required_counts(state: &ProcessState, phase: &Phase) -> (u32, u32) {
    let required: Vec<&Activity> = phase.activities.iter().filter(|a| a.required).collect();
    let done = required
        .iter()
        .filter(|a| complete(activity_status(state, a)))
        .count();
    (
        u32::try_from(done).unwrap_or(u32::MAX),
        u32::try_from(required.len()).unwrap_or(u32::MAX),
    )
}

/// Derives every displayed status from the definition and the stored facts.
pub fn derive_view(def: &ProcessDefinition, state: &ProcessState) -> ProcessView {
    let allowed = |action, target: Option<&str>| {
        let request = ProcessAction {
            action,
            target: target.map(str::to_owned),
            task_index: None,
            comment: Some("-".into()),
            document_id: None,
        };
        check(def, state, &request).is_ok()
    };
    let mut phases = Vec::with_capacity(def.phases.len());
    let (mut done, mut total) = (0u32, 0u32);
    let mut current_in_progress = None;
    let mut current_ready = None;
    for phase in &def.phases {
        let status = phase_status(state, phase);
        match status {
            PhaseStatus::Skipped => {}
            PhaseStatus::Validated | PhaseStatus::Go => {
                done += 1;
                total += 1;
            }
            _ => total += 1,
        }
        if status == PhaseStatus::InProgress && current_in_progress.is_none() {
            current_in_progress = Some(phase.key.clone());
        }
        if status == PhaseStatus::Ready && current_ready.is_none() {
            current_ready = Some(phase.key.clone());
        }
        let (required_done, required_total) = required_counts(state, phase);
        let activities = phase
            .activities
            .iter()
            .map(|activity| {
                let stored = state.activities.get(&activity.key);
                let mut tasks = stored.map(|s| s.tasks.clone()).unwrap_or_default();
                tasks.resize(activity.tasks.len(), false);
                ActivityView {
                    key: activity.key.clone(),
                    status: activity_status(state, activity),
                    tasks,
                    validated_by: stored.and_then(|s| s.validated_by.clone()),
                    actions: ACTIVITY_ACTIONS
                        .into_iter()
                        .filter(|a| allowed(*a, Some(&activity.key)))
                        .collect(),
                }
            })
            .collect();
        phases.push(PhaseView {
            key: phase.key.clone(),
            status,
            required_done,
            required_total,
            actions: PHASE_ACTIONS
                .into_iter()
                .filter(|a| allowed(*a, Some(&phase.key)))
                .collect(),
            activities,
        });
    }
    let finals: Option<BTreeSet<&str>> = def
        .completion
        .as_ref()
        .map(|c| c.deliverables.iter().map(String::as_str).collect());
    let is_final = |key: &str, expected: bool| match &finals {
        Some(finals) => finals.contains(key),
        None => !expected,
    };
    let link = |key: &str| {
        state
            .deliverables
            .get(key)
            .and_then(|d| d.document_id.clone())
    };
    let mut deliverables: Vec<DeliverableView> = def
        .expected
        .iter()
        .map(|e| DeliverableView {
            key: e.key.clone(),
            expected: true,
            is_final: is_final(&e.key, true),
            document_id: link(&e.key),
        })
        .collect();
    deliverables.extend(def.activities().flat_map(|(_, a)| {
        a.deliverables.iter().map(|d| DeliverableView {
            key: d.key.clone(),
            expected: false,
            is_final: is_final(&d.key, false),
            document_id: link(&d.key),
        })
    }));
    ProcessView {
        status: process_status(def, state),
        current_phase: current_in_progress.or(current_ready),
        phases_done: done,
        phases_total: total,
        phases,
        deliverables,
        actions: [ActionKind::CompleteProcess]
            .into_iter()
            .filter(|a| allowed(*a, None))
            .collect(),
    }
}

fn target(request: &ProcessAction) -> Result<&str, ActionRefusal> {
    match request.target.as_deref() {
        Some(target) => Ok(target),
        None => refuse(RefusalKind::Invalid, "A target is required."),
    }
}

fn require_comment(request: &ProcessAction) -> Result<(), ActionRefusal> {
    if request
        .comment
        .as_deref()
        .is_none_or(|c| c.trim().is_empty())
    {
        return refuse(RefusalKind::Invalid, "A comment is required.");
    }
    Ok(())
}

/// What the state allows, before any role check.
fn check(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    let status = process_status(def, state);
    if matches!(status, ProcessStatus::Done | ProcessStatus::NoGo) {
        return conflict("The process is finished.");
    }
    match request.action {
        A::StartActivity
        | A::FinishActivity
        | A::ValidateActivity
        | A::ReopenActivity
        | A::SkipActivity
        | A::CheckTask
        | A::UncheckTask => {
            let key = target(request)?;
            let Some((phase, activity)) = def.activity(key) else {
                return refuse(RefusalKind::NotFound, "Unknown activity.");
            };
            if decision(state, &phase.key).is_some() {
                return conflict("The phase is already decided; reopen it first.");
            }
            let current = activity_status(state, activity);
            use ActivityStatus as S;
            let ok = match request.action {
                A::StartActivity => current == S::Todo,
                A::FinishActivity => matches!(current, S::Todo | S::InProgress),
                A::ValidateActivity => {
                    if activity.review_by.is_none() {
                        return refuse(RefusalKind::Invalid, "This activity has no reviewer.");
                    }
                    if locked(state, phase) {
                        return conflict("Nothing can be validated in a locked phase.");
                    }
                    matches!(current, S::InProgress | S::AwaitingValidation)
                }
                A::ReopenActivity => {
                    matches!(current, S::Done | S::AwaitingValidation | S::Skipped)
                }
                A::SkipActivity => {
                    if activity.required {
                        return refuse(
                            RefusalKind::Invalid,
                            "Only an optional activity can be skipped.",
                        );
                    }
                    matches!(current, S::Todo | S::InProgress)
                }
                _ => {
                    let index = request.task_index.map(|i| i as usize);
                    let Some(index) = index.filter(|i| *i < activity.tasks.len()) else {
                        return refuse(RefusalKind::Invalid, "Unknown task.");
                    };
                    let checked = state
                        .activities
                        .get(key)
                        .and_then(|a| a.tasks.get(index).copied())
                        .unwrap_or(false);
                    current != S::Skipped && checked == (request.action == A::UncheckTask)
                }
            };
            if ok {
                Ok(())
            } else {
                conflict("The activity's state does not allow this action.")
            }
        }
        A::ValidatePhase | A::DecideGo | A::DecideNoGo => {
            let key = target(request)?;
            let Some(phase) = def.phase(key) else {
                return refuse(RefusalKind::NotFound, "Unknown phase.");
            };
            let kind = phase.gate.as_ref().map(|g| g.kind).unwrap_or_default();
            let expected = if request.action == A::ValidatePhase {
                GateType::Approval
            } else {
                GateType::GoNoGo
            };
            if kind != expected {
                return refuse(
                    RefusalKind::Invalid,
                    "This decision does not match the phase's gate.",
                );
            }
            if request.action == A::DecideNoGo {
                require_comment(request)?;
            }
            if decision(state, key).is_some() {
                return conflict("The phase is already decided.");
            }
            if locked(state, phase) {
                return conflict("Nothing can be validated in a locked phase.");
            }
            let (done, total) = required_counts(state, phase);
            if done < total {
                return conflict("Required activities are not finished.");
            }
            if request.action != A::DecideNoGo
                && let Some(gate) = &phase.gate
                && let Some(missing) = gate.requires.iter().find(|k| !linked(state, k))
            {
                return conflict(format!("Required deliverable `{missing}` is not linked."));
            }
            Ok(())
        }
        A::SkipPhase => {
            let key = target(request)?;
            let Some(phase) = def.phase(key) else {
                return refuse(RefusalKind::NotFound, "Unknown phase.");
            };
            if !phase.optional {
                return refuse(
                    RefusalKind::Invalid,
                    "Only an optional phase can be skipped.",
                );
            }
            if decision(state, key).is_some() {
                return conflict("The phase is already decided.");
            }
            Ok(())
        }
        A::ReopenPhase => {
            require_comment(request)?;
            let key = target(request)?;
            if def.phase(key).is_none() {
                return refuse(RefusalKind::NotFound, "Unknown phase.");
            }
            if decision(state, key).is_none() {
                return conflict("The phase is not decided.");
            }
            Ok(())
        }
        A::CompleteProcess => {
            if status != ProcessStatus::ToValidate {
                return conflict("The process is not waiting for its final validation.");
            }
            if let Some(completion) = &def.completion {
                for key in &completion.deliverables {
                    let required = def.producer(key).is_some_and(|(_, a)| a.required);
                    if required && !linked(state, key) {
                        return conflict(format!("Final deliverable `{key}` is not linked."));
                    }
                }
            }
            Ok(())
        }
        A::LinkDeliverable => {
            let key = target(request)?;
            if def.producer(key).is_none() && !def.expected.iter().any(|e| e.key == key) {
                return refuse(RefusalKind::NotFound, "Unknown deliverable.");
            }
            Ok(())
        }
    }
}

fn require_role(actor: &Actor<'_>, role: Option<&str>) -> Result<(), ActionRefusal> {
    match role {
        Some(role) if !actor.roles.contains(role) => refuse(
            RefusalKind::Forbidden,
            format!("Only a member of role `{role}` can decide."),
        ),
        _ => Ok(()),
    }
}

/// Checks the state and the actor's roles, then returns the next state.
pub fn apply_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
    actor: &Actor<'_>,
) -> Result<ProcessState, ActionRefusal> {
    use ActionKind as A;
    check(def, state, request)?;
    let mut next = state.clone();
    let key = request.target.clone().unwrap_or_default();
    match request.action {
        A::StartActivity
        | A::FinishActivity
        | A::ValidateActivity
        | A::ReopenActivity
        | A::SkipActivity
        | A::CheckTask
        | A::UncheckTask => {
            let Some((_, activity)) = def.activity(&key) else {
                return refuse(RefusalKind::NotFound, "Unknown activity.");
            };
            if request.action == A::ValidateActivity {
                require_role(actor, activity.review_by.as_deref())?;
            }
            let entry = next.activities.entry(key.clone()).or_default();
            entry.tasks.resize(activity.tasks.len(), false);
            match request.action {
                A::StartActivity => entry.status = ActivityProgress::InProgress,
                A::FinishActivity => {
                    entry.status = ActivityProgress::Done;
                    entry.validated_by = None;
                }
                A::ValidateActivity => {
                    entry.status = ActivityProgress::Done;
                    entry.validated_by = Some(actor.user.to_owned());
                }
                A::ReopenActivity => {
                    entry.status = ActivityProgress::InProgress;
                    entry.validated_by = None;
                }
                A::SkipActivity => entry.status = ActivityProgress::Skipped,
                _ => {
                    let index = request.task_index.unwrap_or_default() as usize;
                    if let Some(task) = entry.tasks.get_mut(index) {
                        *task = request.action == A::CheckTask;
                    }
                }
            }
        }
        A::ValidatePhase | A::DecideGo | A::DecideNoGo => {
            let phase = def.phase(&key).ok_or(ActionRefusal {
                kind: RefusalKind::NotFound,
                message: "Unknown phase.".into(),
            })?;
            require_role(actor, phase.gate.as_ref().and_then(|g| g.by.as_deref()))?;
            next.phases.entry(key).or_default().decision = Some(match request.action {
                A::ValidatePhase => PhaseDecision::Validated,
                A::DecideGo => PhaseDecision::Go,
                _ => PhaseDecision::NoGo,
            });
        }
        A::SkipPhase => {
            next.phases.entry(key).or_default().decision = Some(PhaseDecision::Skipped);
        }
        A::ReopenPhase => {
            let phase = def.phase(&key).ok_or(ActionRefusal {
                kind: RefusalKind::NotFound,
                message: "Unknown phase.".into(),
            })?;
            let gate_role = phase.gate.as_ref().and_then(|g| g.by.as_deref());
            let completion_role = (process_status(def, state) == ProcessStatus::ToValidate)
                .then(|| def.completion.as_ref().and_then(|c| c.by.as_deref()))
                .flatten();
            let allowed = actor.is_owner
                || gate_role.is_none_or(|r| actor.roles.contains(r))
                || completion_role.is_some_and(|r| actor.roles.contains(r));
            if !allowed {
                return refuse(
                    RefusalKind::Forbidden,
                    "Only the phase's deciding role or a project Owner can reopen it.",
                );
            }
            // Dependents lock again; their decisions are cancelled, kept in the journal.
            for dependent in def.dependents(&key).into_iter().chain([key]) {
                if let Some(phase) = next.phases.get_mut(&dependent) {
                    phase.decision = None;
                }
            }
            next.completion = None;
        }
        A::CompleteProcess => {
            require_role(actor, def.completion.as_ref().and_then(|c| c.by.as_deref()))?;
            next.completion = Some(CompletionState::Done);
        }
        A::LinkDeliverable => {
            next.deliverables.entry(key).or_default().document_id = request.document_id.clone();
        }
    }
    Ok(next)
}
