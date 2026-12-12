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
    /// Deliverable or expected document key -> linked project document. Control
    /// Plane drops a link once its document is deleted: only live links count.
    #[serde(default)]
    pub deliverables: BTreeMap<String, DeliverableLink>,
    #[serde(default)]
    pub completion: Option<CompletionState>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityState {
    pub status: ActivityProgress,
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
    /// Takes back a start: the activity in progress returns to do.
    CancelActivity,
    FinishActivity,
    ValidateActivity,
    ReopenActivity,
    SkipActivity,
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
            Self::CancelActivity => "activity_cancelled",
            Self::FinishActivity => "activity_finished",
            Self::ValidateActivity => "activity_validated",
            Self::ReopenActivity => "activity_reopened",
            Self::SkipActivity => "activity_skipped",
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

const ACTIVITY_ACTIONS: [ActionKind; 6] = [
    ActionKind::StartActivity,
    ActionKind::CancelActivity,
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
    /// Process-level actions the person can take now.
    pub actions: Vec<ActionKind>,
    /// Process-level actions the state allows but the person cannot take, and why.
    pub denied: Vec<DeniedAction>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PhaseView {
    pub key: String,
    pub status: PhaseStatus,
    pub required_done: u32,
    pub required_total: u32,
    pub actions: Vec<ActionKind>,
    pub denied: Vec<DeniedAction>,
    pub activities: Vec<ActivityView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityView {
    pub key: String,
    pub status: ActivityStatus,
    #[schema(required = true)]
    pub validated_by: Option<String>,
    pub actions: Vec<ActionKind>,
    pub denied: Vec<DeniedAction>,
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
    /// Why the person cannot link or unlink a document now; none when they can.
    #[schema(required = true)]
    pub link_denied: Option<ActionDenial>,
}

/// Why an action the person sees is not theirs to take now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DenialReason {
    /// Only members of `role` can take it.
    RoleRequired,
    /// Only members of `role`, who decide, or a project Owner can take it.
    DeciderRequired,
    /// `phase` is decided: it must be reopened first.
    PhaseDecided,
    /// The process is finished: one of its phases must be reopened first.
    ProcessFinished,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActionDenial {
    pub reason: DenialReason,
    /// Role key, for `role_required` and `decider_required`.
    #[schema(required = true)]
    pub role: Option<String>,
    /// Phase key, for `phase_decided`.
    #[schema(required = true)]
    pub phase: Option<String>,
}

impl ActionDenial {
    fn new(reason: DenialReason) -> Self {
        Self {
            reason,
            role: None,
            phase: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeniedAction {
    pub action: ActionKind,
    pub denial: ActionDenial,
}

/// A human action on the instance; the caller adds idempotency and revision.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessAction {
    pub action: ActionKind,
    /// Activity, phase or deliverable key; none for `complete_process`.
    pub target: Option<String>,
    pub comment: Option<String>,
    /// For `link_deliverable`; none removes the link.
    pub document_id: Option<String>,
}

impl ProcessAction {
    /// Journal event kind written for the action: removing a link is its own event.
    pub fn event_kind(&self) -> &'static str {
        match (self.action, &self.document_id) {
            (ActionKind::LinkDeliverable, None) => "deliverable_unlinked",
            (action, _) => action.event_kind(),
        }
    }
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
    /// The reason a person can be shown before trying, when there is one.
    pub denial: Option<ActionDenial>,
}

fn refuse<T>(kind: RefusalKind, message: impl Into<String>) -> Result<T, ActionRefusal> {
    Err(ActionRefusal {
        kind,
        message: message.into(),
        denial: None,
    })
}

fn denied<T>(
    kind: RefusalKind,
    message: impl Into<String>,
    denial: ActionDenial,
) -> Result<T, ActionRefusal> {
    Err(ActionRefusal {
        kind,
        message: message.into(),
        denial: Some(denial),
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
        .is_some_and(|a| a.status != ActivityProgress::Todo)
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

/// A deliverable no one owes: its activity was skipped.
fn excused(def: &ProcessDefinition, state: &ProcessState, key: &str) -> bool {
    def.producer(key)
        .is_some_and(|(_, a)| activity_status(state, a) == ActivityStatus::Skipped)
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

/// Derives every displayed status from the definition and the stored facts, and
/// what `actor` can do: the same checks as `apply_action`, so they cannot diverge.
pub fn derive_view(
    def: &ProcessDefinition,
    state: &ProcessState,
    actor: &Actor<'_>,
) -> ProcessView {
    // Actions the state allows, split into the actor's and the denied ones.
    let offer = |kinds: &[ActionKind], target: Option<&str>| {
        let mut actions = Vec::new();
        let mut denied = Vec::new();
        for &action in kinds {
            let request = ProcessAction {
                action,
                target: target.map(str::to_owned),
                comment: Some("-".into()),
                document_id: None,
            };
            if check_action(def, state, &request).is_err() {
                continue;
            }
            match check_actor(def, state, &request, actor) {
                Ok(()) => actions.push(action),
                Err(ActionRefusal {
                    denial: Some(denial),
                    ..
                }) => denied.push(DeniedAction { action, denial }),
                Err(_) => {}
            }
        }
        (actions, denied)
    };
    let link_denied = |key: &str| {
        let request = ProcessAction {
            action: ActionKind::LinkDeliverable,
            target: Some(key.to_owned()),
            comment: None,
            document_id: None,
        };
        check_action(def, state, &request)
            .err()
            .and_then(|refusal| refusal.denial)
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
                let (actions, denied) = offer(&ACTIVITY_ACTIONS, Some(&activity.key));
                ActivityView {
                    key: activity.key.clone(),
                    status: activity_status(state, activity),
                    validated_by: stored.and_then(|s| s.validated_by.clone()),
                    actions,
                    denied,
                }
            })
            .collect();
        let (actions, denied) = offer(&PHASE_ACTIONS, Some(&phase.key));
        phases.push(PhaseView {
            key: phase.key.clone(),
            status,
            required_done,
            required_total,
            actions,
            denied,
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
            link_denied: link_denied(&e.key),
        })
        .collect();
    deliverables.extend(def.activities().flat_map(|(_, a)| {
        a.deliverables.iter().map(|d| DeliverableView {
            key: d.key.clone(),
            expected: false,
            is_final: is_final(&d.key, false),
            document_id: link(&d.key),
            link_denied: link_denied(&d.key),
        })
    }));
    let (actions, denied) = offer(&[ActionKind::CompleteProcess], None);
    ProcessView {
        status: process_status(def, state),
        current_phase: current_in_progress.or(current_ready),
        phases_done: done,
        phases_total: total,
        phases,
        deliverables,
        actions,
        denied,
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

/// The decided phase that freezes a deliverable's link: the phase whose activity
/// produces it, or whose gate requires it. Reopening the phase unfreezes it.
fn frozen_by<'d>(def: &'d ProcessDefinition, state: &ProcessState, key: &str) -> Option<&'d Phase> {
    def.phases.iter().find(|phase| {
        decision(state, &phase.key).is_some()
            && (phase
                .activities
                .iter()
                .any(|a| a.deliverables.iter().any(|d| d.key == key))
                || phase
                    .gate
                    .as_ref()
                    .is_some_and(|g| g.requires.iter().any(|r| r == key)))
    })
}

/// What the state allows, before any role check.
pub fn check_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    let status = process_status(def, state);
    // A finished process only takes an explicit reopening of one of its phases.
    if matches!(status, ProcessStatus::Done | ProcessStatus::NoGo)
        && request.action != A::ReopenPhase
    {
        return denied(
            RefusalKind::Conflict,
            "The process is finished: reopen one of its phases first.",
            ActionDenial::new(DenialReason::ProcessFinished),
        );
    }
    match request.action {
        A::StartActivity
        | A::CancelActivity
        | A::FinishActivity
        | A::ValidateActivity
        | A::ReopenActivity
        | A::SkipActivity => {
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
                A::CancelActivity => current == S::InProgress,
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
                // The arm only lets activity actions in: what is left is a skip.
                // Any activity can be skipped, with the reason kept in the journal.
                _ => {
                    require_comment(request)?;
                    matches!(current, S::Todo | S::InProgress)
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
                && let Some(missing) = gate
                    .requires
                    .iter()
                    .find(|k| !linked(state, k) && !excused(def, state, k))
            {
                return conflict(format!(
                    "The required deliverable \"{}\" is not linked.",
                    def.document_name(missing)
                ));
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
                    if required && !linked(state, key) && !excused(def, state, key) {
                        return conflict(format!(
                            "The final deliverable \"{}\" is not linked.",
                            def.document_name(key)
                        ));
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
            if let Some(phase) = frozen_by(def, state, key) {
                return denied(
                    RefusalKind::Conflict,
                    format!(
                        "Phase \"{}\" is decided: reopen it before changing its deliverables.",
                        phase.name
                    ),
                    ActionDenial {
                        phase: Some(phase.key.clone()),
                        ..ActionDenial::new(DenialReason::PhaseDecided)
                    },
                );
            }
            Ok(())
        }
    }
}

/// Skipping or reopening belongs to whoever decides: the role that validates the
/// activity or phase, else any writer, and always a project Owner.
fn require_decider(actor: &Actor<'_>, role: Option<&str>, what: &str) -> Result<(), ActionRefusal> {
    match role {
        Some(role) if !actor.is_owner && !actor.roles.contains(role) => denied(
            RefusalKind::Forbidden,
            format!(
                "Only a member of role `{role}`, who validates {what}, or a project Owner can do this."
            ),
            ActionDenial {
                role: Some(role.to_owned()),
                ..ActionDenial::new(DenialReason::DeciderRequired)
            },
        ),
        _ => Ok(()),
    }
}

fn require_role(actor: &Actor<'_>, role: Option<&str>) -> Result<(), ActionRefusal> {
    match role {
        Some(role) if !actor.roles.contains(role) => denied(
            RefusalKind::Forbidden,
            format!("Only a member of role `{role}` can decide."),
            ActionDenial {
                role: Some(role.to_owned()),
                ..ActionDenial::new(DenialReason::RoleRequired)
            },
        ),
        _ => Ok(()),
    }
}

/// Whether the actor's roles let them take an action the state allows.
pub fn check_actor(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
    actor: &Actor<'_>,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    let key = request.target.as_deref().unwrap_or_default();
    let phase = || {
        def.phase(key).ok_or(ActionRefusal {
            kind: RefusalKind::NotFound,
            message: "Unknown phase.".into(),
            denial: None,
        })
    };
    match request.action {
        A::ValidateActivity | A::ReopenActivity | A::SkipActivity => {
            let Some((_, activity)) = def.activity(key) else {
                return refuse(RefusalKind::NotFound, "Unknown activity.");
            };
            let role = activity.review_by.as_deref();
            if request.action == A::ValidateActivity {
                require_role(actor, role)
            } else {
                require_decider(actor, role, "this activity")
            }
        }
        A::ValidatePhase | A::DecideGo | A::DecideNoGo => {
            require_role(actor, phase()?.gate.as_ref().and_then(|g| g.by.as_deref()))
        }
        A::SkipPhase => require_decider(
            actor,
            phase()?.gate.as_ref().and_then(|g| g.by.as_deref()),
            "this phase",
        ),
        A::ReopenPhase => {
            let gate_role = phase()?.gate.as_ref().and_then(|g| g.by.as_deref());
            // While the process waits for its final validation, the completing role
            // can reopen a phase too.
            let completion_role = (process_status(def, state) == ProcessStatus::ToValidate)
                .then(|| def.completion.as_ref().and_then(|c| c.by.as_deref()))
                .flatten();
            if completion_role.is_some_and(|r| actor.roles.contains(r)) {
                return Ok(());
            }
            require_decider(actor, gate_role, "this phase")
        }
        A::CompleteProcess => {
            require_role(actor, def.completion.as_ref().and_then(|c| c.by.as_deref()))
        }
        A::StartActivity | A::CancelActivity | A::FinishActivity | A::LinkDeliverable => Ok(()),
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
    check_action(def, state, request)?;
    check_actor(def, state, request, actor)?;
    let mut next = state.clone();
    let key = request.target.clone().unwrap_or_default();
    match request.action {
        A::StartActivity
        | A::CancelActivity
        | A::FinishActivity
        | A::ValidateActivity
        | A::ReopenActivity
        | A::SkipActivity => {
            let entry = next.activities.entry(key.clone()).or_default();
            match request.action {
                A::StartActivity => entry.status = ActivityProgress::InProgress,
                A::CancelActivity => entry.status = ActivityProgress::Todo,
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
                // The arm only lets activity actions in: what is left is a skip.
                _ => entry.status = ActivityProgress::Skipped,
            }
        }
        A::ValidatePhase | A::DecideGo | A::DecideNoGo => {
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
            // Dependents lock again; their decisions are cancelled, kept in the journal.
            for dependent in def.dependents(&key).into_iter().chain([key]) {
                if let Some(phase) = next.phases.get_mut(&dependent) {
                    phase.decision = None;
                }
            }
            next.completion = None;
        }
        A::CompleteProcess => {
            next.completion = Some(CompletionState::Done);
        }
        A::LinkDeliverable => {
            next.deliverables.entry(key).or_default().document_id = request.document_id.clone();
        }
    }
    Ok(next)
}
