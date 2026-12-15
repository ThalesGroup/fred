//! Instance state, derived statuses and human actions. Only facts are stored
//! (activity progress, phase and checkpoint decisions, links); every status shown is
//! derived.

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
    /// Checkpoint key -> its decision, while it stands.
    #[serde(default)]
    pub checkpoints: BTreeMap<String, CheckpointState>,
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
    /// Validated by a member who can write, once its required activities are done.
    Validated,
    Skipped,
}

/// A checkpoint's standing decision and its record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CheckpointState {
    pub decision: CheckpointDecision,
    pub record: CheckpointRecord,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointDecision {
    Go,
    /// Opens the next phases like a Go; the conditions are recorded with it.
    GoWithConditions,
    /// Stops the process.
    NoGo,
}

/// A checkpoint's decision, taken by its committee and recorded by one person on its
/// behalf. There is no vote per member.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CheckpointRecord {
    /// The person who recorded the decision.
    pub recorded_by: String,
    /// The day the committee decided, `YYYY-MM-DD`.
    pub decided_on: String,
    /// What a Go with conditions asks for.
    #[serde(default)]
    #[schema(required = true)]
    pub conditions: Option<String>,
    /// Project members who took part in the decision.
    #[serde(default)]
    #[schema(required = true)]
    pub participants: Vec<String>,
    #[serde(default)]
    #[schema(required = true)]
    pub comment: Option<String>,
    /// A project document holding the minutes. Control Plane drops it once the
    /// document is deleted, as it drops a deliverable's link.
    #[serde(default)]
    #[schema(required = true)]
    pub minutes_document_id: Option<String>,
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
    Skipped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointStatus {
    /// A phase it needs is not done yet.
    Locked,
    /// Every phase it needs is done: its committee can decide.
    Ready,
    Go,
    GoWithConditions,
    NoGo,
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
    SkipPhase,
    ReopenPhase,
    /// The three decisions of a checkpoint.
    DecideGo,
    DecideGoWithConditions,
    DecideNoGo,
    /// Cancels a checkpoint's decision, and what followed it.
    ReopenCheckpoint,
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
            Self::SkipPhase => "phase_skipped",
            Self::ReopenPhase => "phase_reopened",
            Self::DecideGo => "checkpoint_go",
            Self::DecideGoWithConditions => "checkpoint_go_with_conditions",
            Self::DecideNoGo => "checkpoint_no_go",
            Self::ReopenCheckpoint => "checkpoint_reopened",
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
const PHASE_ACTIONS: [ActionKind; 3] = [
    ActionKind::ValidatePhase,
    ActionKind::SkipPhase,
    ActionKind::ReopenPhase,
];
const CHECKPOINT_ACTIONS: [ActionKind; 4] = [
    ActionKind::DecideGo,
    ActionKind::DecideGoWithConditions,
    ActionKind::DecideNoGo,
    ActionKind::ReopenCheckpoint,
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessView {
    pub status: ProcessStatus,
    /// First phase in progress, else first ready phase.
    #[schema(required = true)]
    pub current_phase: Option<String>,
    /// Validated phases.
    pub phases_done: u32,
    /// Phases not skipped.
    pub phases_total: u32,
    pub phases: Vec<PhaseView>,
    pub checkpoints: Vec<CheckpointView>,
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
pub struct CheckpointView {
    pub key: String,
    pub status: CheckpointStatus,
    pub actions: Vec<ActionKind>,
    pub denied: Vec<DeniedAction>,
    /// The record of its decision, while it stands.
    #[schema(required = true)]
    pub record: Option<CheckpointRecord>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityView {
    pub key: String,
    pub status: ActivityStatus,
    #[schema(required = true)]
    pub validated_by: Option<String>,
    pub actions: Vec<ActionKind>,
    pub denied: Vec<DeniedAction>,
    /// The documents it works from: its declared `inputs`, available or not, else every
    /// available one (see `activity_inputs`).
    pub inputs: Vec<InputView>,
}

/// A document an activity works from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct InputView {
    /// `expected:<key>`, `deliverable:<key>` or `document:<id>`.
    pub reference: String,
    /// It can be worked from now: an expected document linked, a deliverable linked
    /// and validated. A `document:` input is available while it lives.
    pub available: bool,
    #[schema(required = true)]
    pub document_id: Option<String>,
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
    /// Only members of one of `roles` can take it.
    RoleRequired,
    /// Only members of one of `roles`, who decide, or a project Owner can take it.
    DeciderRequired,
    /// `phase` is decided: it must be reopened first.
    PhaseDecided,
    /// `checkpoint` is decided: it must be reopened first.
    CheckpointDecided,
    /// The process is finished: one of its phases must be reopened first.
    ProcessFinished,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActionDenial {
    pub reason: DenialReason,
    /// Role keys, for `role_required` and `decider_required`.
    pub roles: Vec<String>,
    /// Phase key, for `phase_decided`.
    #[schema(required = true)]
    pub phase: Option<String>,
    /// Checkpoint key, for `checkpoint_decided`.
    #[schema(required = true)]
    pub checkpoint: Option<String>,
}

impl ActionDenial {
    fn new(reason: DenialReason) -> Self {
        Self {
            reason,
            roles: Vec::new(),
            phase: None,
            checkpoint: None,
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
    /// Activity, phase, checkpoint or deliverable key; none for `complete_process`.
    pub target: Option<String>,
    pub comment: Option<String>,
    /// For `link_deliverable`, none removes the link; for a checkpoint decision, the
    /// minutes.
    pub document_id: Option<String>,
    /// For a checkpoint decision.
    pub decision: Option<DecisionDetails>,
}

/// What a checkpoint decision records besides its comment and minutes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DecisionDetails {
    /// `YYYY-MM-DD`.
    pub decided_on: String,
    pub conditions: Option<String>,
    pub participants: Vec<String>,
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

fn checkpoint_decision(state: &ProcessState, checkpoint: &str) -> Option<CheckpointDecision> {
    state.checkpoints.get(checkpoint).map(|c| c.decision)
}

/// A phase decided, or a checkpoint that let the work go on.
fn satisfied(state: &ProcessState, key: &str) -> bool {
    decision(state, key).is_some()
        || matches!(
            checkpoint_decision(state, key),
            Some(CheckpointDecision::Go | CheckpointDecision::GoWithConditions)
        )
}

/// A phase or checkpoint waiting for one of its `needs`.
fn locked(state: &ProcessState, needs: &[String]) -> bool {
    needs.iter().any(|need| !satisfied(state, need))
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
        Some(PhaseDecision::Skipped) => PhaseStatus::Skipped,
        None if locked(state, &phase.needs) => PhaseStatus::Locked,
        None if phase.activities.iter().any(|a| has_work(state, a)) => PhaseStatus::InProgress,
        None => PhaseStatus::Ready,
    }
}

pub fn checkpoint_status(state: &ProcessState, checkpoint: &Checkpoint) -> CheckpointStatus {
    match checkpoint_decision(state, &checkpoint.key) {
        Some(CheckpointDecision::Go) => CheckpointStatus::Go,
        Some(CheckpointDecision::GoWithConditions) => CheckpointStatus::GoWithConditions,
        Some(CheckpointDecision::NoGo) => CheckpointStatus::NoGo,
        None if locked(state, &checkpoint.needs) => CheckpointStatus::Locked,
        None => CheckpointStatus::Ready,
    }
}

pub fn process_status(def: &ProcessDefinition, state: &ProcessState) -> ProcessStatus {
    if def
        .checkpoints
        .iter()
        .any(|c| checkpoint_decision(state, &c.key) == Some(CheckpointDecision::NoGo))
    {
        return ProcessStatus::NoGo;
    }
    let keys = def.phases.iter().map(|p| &p.key);
    if !keys
        .chain(def.checkpoints.iter().map(|c| &c.key))
        .all(|key| satisfied(state, key))
    {
        return ProcessStatus::Running;
    }
    if def.completion.is_some() && state.completion.is_none() {
        ProcessStatus::ToValidate
    } else {
        ProcessStatus::Done
    }
}

fn link<'s>(state: &'s ProcessState, key: &str) -> Option<&'s str> {
    state
        .deliverables
        .get(key)
        .and_then(|d| d.document_id.as_deref())
}

fn linked(state: &ProcessState, key: &str) -> bool {
    link(state, key).is_some()
}

/// A deliverable no one owes: its activity was skipped.
/// A deliverable no one will produce: its activity, or the whole phase, was skipped.
fn excused(def: &ProcessDefinition, state: &ProcessState, key: &str) -> bool {
    def.producer(key).is_some_and(|(phase, a)| {
        activity_status(state, a) == ActivityStatus::Skipped
            || decision(state, &phase.key) == Some(PhaseDecision::Skipped)
    })
}

/// The documents `activity` of `phase` works from. Declared `inputs` narrow them and
/// are owed: each is listed, available or not. Without any, they are every available
/// document: the expected documents linked, then the deliverables linked of the
/// validated activities upstream (the phases it needs, directly or not, and the other
/// activities of its phase). Agents and the project page read this one list.
pub fn activity_inputs(
    def: &ProcessDefinition,
    state: &ProcessState,
    phase: &Phase,
    activity: &Activity,
) -> Vec<InputView> {
    let validated = |key: &str| {
        def.producer(key)
            .is_some_and(|(_, a)| activity_status(state, a) == ActivityStatus::Done)
    };
    if !activity.inputs.is_empty() {
        return activity
            .inputs
            .iter()
            .map(|reference| {
                // A deliverable's document shows once linked, and counts once its
                // activity is validated.
                let (document_id, available) = match reference.split_once(':') {
                    Some(("document", id)) => (Some(id.to_owned()), true),
                    Some(("expected", key)) => {
                        let id = link(state, key).map(str::to_owned);
                        let linked = id.is_some();
                        (id, linked)
                    }
                    Some((_, key)) => {
                        let id = link(state, key).map(str::to_owned);
                        let ready = id.is_some() && validated(key);
                        (id, ready)
                    }
                    None => (None, false),
                };
                InputView {
                    reference: reference.clone(),
                    available,
                    document_id,
                }
            })
            .collect();
    }
    let available = |prefix: &str, key: &str| {
        link(state, key).map(|id| InputView {
            reference: format!("{prefix}:{key}"),
            available: true,
            document_id: Some(id.to_owned()),
        })
    };
    let expected = def
        .expected
        .iter()
        .filter_map(|e| available("expected", &e.key));
    let produced = def
        .upstream_activities(phase, &activity.key)
        .filter(|a| activity_status(state, a) == ActivityStatus::Done)
        .flat_map(|a| &a.deliverables)
        .filter_map(|d| available("deliverable", &d.key));
    expected.chain(produced).collect()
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
    // Actions the state allows, split into the actor's and the denied ones. What a
    // person types with an action (comment, decision details) is checked on submission.
    let offer = |kinds: &[ActionKind], target: Option<&str>| {
        let mut actions = Vec::new();
        let mut denied: Vec<DeniedAction> = Vec::new();
        for &action in kinds {
            let request = ProcessAction {
                action,
                target: target.map(str::to_owned),
                comment: None,
                document_id: None,
                decision: None,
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
            decision: None,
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
            PhaseStatus::Validated => {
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
                    inputs: activity_inputs(def, state, phase, activity),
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
    let checkpoints = def
        .checkpoints
        .iter()
        .map(|checkpoint| {
            let (actions, denied) = offer(&CHECKPOINT_ACTIONS, Some(&checkpoint.key));
            CheckpointView {
                key: checkpoint.key.clone(),
                status: checkpoint_status(state, checkpoint),
                actions,
                denied,
                record: state
                    .checkpoints
                    .get(&checkpoint.key)
                    .map(|c| c.record.clone()),
            }
        })
        .collect();
    let finals: Option<BTreeSet<&str>> = def
        .completion
        .as_ref()
        .map(|c| c.deliverables.iter().map(String::as_str).collect());
    let is_final = |key: &str, expected: bool| match &finals {
        Some(finals) => finals.contains(key),
        None => !expected,
    };
    let link = |key: &str| link(state, key).map(str::to_owned);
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
        checkpoints,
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

fn filled(text: Option<&str>) -> bool {
    text.is_some_and(|t| !t.trim().is_empty())
}

/// `YYYY-MM-DD` with a month and a day that can exist.
fn is_day(text: &str) -> bool {
    let parts: Vec<&str> = text.split('-').collect();
    let number = |part: &str, len: usize| {
        (part.len() == len && part.bytes().all(|b| b.is_ascii_digit()))
            .then(|| part.parse::<u32>().ok())
            .flatten()
    };
    matches!(
        parts.as_slice(),
        [year, month, day] if number(year, 4).is_some()
            && number(month, 2).is_some_and(|m| (1..=12).contains(&m))
            && number(day, 2).is_some_and(|d| (1..=31).contains(&d))
    )
}

/// What the person typed with the action: a reason where one is owed, and a
/// checkpoint decision's details.
fn check_request(request: &ProcessAction) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    if matches!(
        request.action,
        A::SkipActivity | A::DecideNoGo | A::ReopenPhase | A::ReopenCheckpoint
    ) && !filled(request.comment.as_deref())
    {
        return refuse(RefusalKind::Invalid, "A comment is required.");
    }
    if matches!(
        request.action,
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo
    ) {
        let Some(details) = &request.decision else {
            return refuse(
                RefusalKind::Invalid,
                "A decision states the day the committee decided.",
            );
        };
        if !is_day(&details.decided_on) {
            return refuse(
                RefusalKind::Invalid,
                "The decision day is written YYYY-MM-DD.",
            );
        }
        if request.action == A::DecideGoWithConditions && !filled(details.conditions.as_deref()) {
            return refuse(
                RefusalKind::Invalid,
                "A Go with conditions states its conditions.",
            );
        }
    } else if request.decision.is_some() {
        return refuse(
            RefusalKind::Invalid,
            "Only a checkpoint decision has decision details.",
        );
    }
    Ok(())
}

/// Why a deliverable's link is frozen: the phase producing it is decided, or a decided
/// checkpoint was presented with it. Reopening that phase or checkpoint unfreezes it.
fn frozen_by(def: &ProcessDefinition, state: &ProcessState, key: &str) -> Option<ActionDenial> {
    if let Some((phase, _)) = def.producer(key)
        && decision(state, &phase.key).is_some()
    {
        return Some(ActionDenial {
            phase: Some(phase.key.clone()),
            ..ActionDenial::new(DenialReason::PhaseDecided)
        });
    }
    def.checkpoints
        .iter()
        .find(|c| {
            checkpoint_decision(state, &c.key).is_some() && c.requires.iter().any(|r| r == key)
        })
        .map(|c| ActionDenial {
            checkpoint: Some(c.key.clone()),
            ..ActionDenial::new(DenialReason::CheckpointDecided)
        })
}

/// What the state allows, before any role check and whatever the person typed.
pub fn check_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    let status = process_status(def, state);
    // A finished process only takes an explicit reopening of one of its phases or
    // checkpoints.
    if matches!(status, ProcessStatus::Done | ProcessStatus::NoGo)
        && !matches!(request.action, A::ReopenPhase | A::ReopenCheckpoint)
    {
        return denied(
            RefusalKind::Conflict,
            "The process is finished: reopen one of its phases or checkpoints first.",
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
                    if locked(state, &phase.needs) {
                        return conflict("Nothing can be validated in a locked phase.");
                    }
                    matches!(current, S::InProgress | S::AwaitingValidation)
                }
                A::ReopenActivity => {
                    matches!(current, S::Done | S::AwaitingValidation | S::Skipped)
                }
                // The arm only lets activity actions in: what is left is a skip.
                // Any activity can be skipped, with the reason kept in the journal.
                _ => matches!(current, S::Todo | S::InProgress),
            };
            if ok {
                Ok(())
            } else {
                conflict("The activity's state does not allow this action.")
            }
        }
        A::ValidatePhase => {
            let key = target(request)?;
            let Some(phase) = def.phase(key) else {
                return refuse(RefusalKind::NotFound, "Unknown phase.");
            };
            if decision(state, key).is_some() {
                return conflict("The phase is already decided.");
            }
            if locked(state, &phase.needs) {
                return conflict("Nothing can be validated in a locked phase.");
            }
            let (done, total) = required_counts(state, phase);
            if done < total {
                return conflict("Required activities are not finished.");
            }
            // A validated phase freezes its deliverables: what a checkpoint after it is
            // presented is linked first.
            for checkpoint in &def.checkpoints {
                if let Some(missing) = checkpoint.requires.iter().find(|k| {
                    def.producer(k).is_some_and(|(p, _)| p.key == phase.key)
                        && !linked(state, k)
                        && !excused(def, state, k)
                }) {
                    return conflict(format!(
                        "The deliverable \"{}\", presented at \"{}\", is not linked.",
                        def.document_name(missing),
                        checkpoint.name
                    ));
                }
            }
            Ok(())
        }
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let checkpoint = target_checkpoint(def, request)?;
            if checkpoint_decision(state, &checkpoint.key).is_some() {
                return conflict("The checkpoint is already decided.");
            }
            if locked(state, &checkpoint.needs) {
                return conflict("The phases this checkpoint needs are not all done.");
            }
            // A No-Go needs nothing presented: the work stops.
            if request.action != A::DecideNoGo
                && let Some(missing) = checkpoint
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
        A::ReopenCheckpoint => {
            let checkpoint = target_checkpoint(def, request)?;
            if checkpoint_decision(state, &checkpoint.key).is_none() {
                return conflict("The checkpoint is not decided.");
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
            // Skipping waits like working does: a decision upstream is never bypassed.
            if locked(state, &phase.needs) {
                return conflict("A locked phase cannot be skipped.");
            }
            Ok(())
        }
        A::ReopenPhase => {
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
            if let Some(denial) = frozen_by(def, state, key) {
                let what = match (&denial.phase, &denial.checkpoint) {
                    (Some(phase), _) => def.phase(phase).map(|p| p.name.as_str()),
                    (_, Some(checkpoint)) => def.checkpoint(checkpoint).map(|c| c.name.as_str()),
                    _ => None,
                }
                .unwrap_or_default();
                return denied(
                    RefusalKind::Conflict,
                    format!("\"{what}\" is decided: reopen it before changing this deliverable."),
                    denial,
                );
            }
            Ok(())
        }
    }
}

fn target_checkpoint<'d>(
    def: &'d ProcessDefinition,
    request: &ProcessAction,
) -> Result<&'d Checkpoint, ActionRefusal> {
    match def.checkpoint(target(request)?) {
        Some(checkpoint) => Ok(checkpoint),
        None => refuse(RefusalKind::NotFound, "Unknown checkpoint."),
    }
}

fn holds_one(actor: &Actor<'_>, roles: &[String]) -> bool {
    roles.is_empty() || roles.iter().any(|role| actor.roles.contains(role))
}

fn listed(roles: &[String]) -> String {
    roles
        .iter()
        .map(|role| format!("`{role}`"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Skipping or reopening belongs to whoever decides: the roles that validate the
/// activity or decide at the checkpoint, else any writer, and always a project Owner.
fn require_decider(actor: &Actor<'_>, roles: &[String], what: &str) -> Result<(), ActionRefusal> {
    if actor.is_owner || holds_one(actor, roles) {
        return Ok(());
    }
    denied(
        RefusalKind::Forbidden,
        format!(
            "Only a member of {}, who decides {what}, or a project Owner can do this.",
            listed(roles)
        ),
        ActionDenial {
            roles: roles.to_vec(),
            ..ActionDenial::new(DenialReason::DeciderRequired)
        },
    )
}

fn require_role(actor: &Actor<'_>, roles: &[String]) -> Result<(), ActionRefusal> {
    if holds_one(actor, roles) {
        return Ok(());
    }
    denied(
        RefusalKind::Forbidden,
        format!("Only a member of {} can decide.", listed(roles)),
        ActionDenial {
            roles: roles.to_vec(),
            ..ActionDenial::new(DenialReason::RoleRequired)
        },
    )
}

/// Reopening a phase or checkpoint cancels the decisions that followed it: for each
/// decided checkpoint among them, the person must be one of its deciders.
fn require_downstream_deciders(
    def: &ProcessDefinition,
    state: &ProcessState,
    key: &str,
    actor: &Actor<'_>,
) -> Result<(), ActionRefusal> {
    let reopened = def.dependents(key).into_iter().chain([key.to_owned()]);
    for checkpoint in reopened.filter_map(|k| def.checkpoint(&k)) {
        if checkpoint_decision(state, &checkpoint.key).is_some() {
            require_decider(actor, &checkpoint.by, "this checkpoint")?;
        }
    }
    Ok(())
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
    match request.action {
        A::ValidateActivity | A::ReopenActivity | A::SkipActivity => {
            let Some((_, activity)) = def.activity(key) else {
                return refuse(RefusalKind::NotFound, "Unknown activity.");
            };
            let roles: Vec<String> = activity.review_by.iter().cloned().collect();
            if request.action == A::ValidateActivity {
                require_role(actor, &roles)
            } else {
                require_decider(actor, &roles, "this activity")
            }
        }
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            require_role(actor, &target_checkpoint(def, request)?.by)
        }
        A::ReopenPhase | A::ReopenCheckpoint => {
            // While the process waits for its final validation, the completing role
            // can reopen a phase or checkpoint too.
            let completion_role = (process_status(def, state) == ProcessStatus::ToValidate)
                .then(|| def.completion.as_ref().and_then(|c| c.by.as_deref()))
                .flatten();
            if completion_role.is_some_and(|r| actor.roles.contains(r)) {
                return Ok(());
            }
            require_downstream_deciders(def, state, key, actor)
        }
        A::CompleteProcess => {
            let roles: Vec<String> = def
                .completion
                .as_ref()
                .and_then(|c| c.by.clone())
                .into_iter()
                .collect();
            require_role(actor, &roles)
        }
        A::ValidatePhase
        | A::SkipPhase
        | A::StartActivity
        | A::CancelActivity
        | A::FinishActivity
        | A::LinkDeliverable => Ok(()),
    }
}

/// Checks the request, the state and the actor's roles, then returns the next state.
pub fn apply_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
    actor: &Actor<'_>,
) -> Result<ProcessState, ActionRefusal> {
    use ActionKind as A;
    check_request(request)?;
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
        A::ValidatePhase => {
            next.phases.entry(key).or_default().decision = Some(PhaseDecision::Validated);
        }
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let details = request.decision.clone().unwrap_or_default();
            let decision = match request.action {
                A::DecideGo => CheckpointDecision::Go,
                A::DecideGoWithConditions => CheckpointDecision::GoWithConditions,
                _ => CheckpointDecision::NoGo,
            };
            let text = |value: Option<&str>| {
                value
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
            };
            let mut participants = details.participants;
            participants.sort();
            participants.dedup();
            let record = CheckpointRecord {
                recorded_by: actor.user.to_owned(),
                decided_on: details.decided_on,
                conditions: (request.action == A::DecideGoWithConditions)
                    .then(|| text(details.conditions.as_deref()))
                    .flatten(),
                participants,
                comment: text(request.comment.as_deref()),
                minutes_document_id: request.document_id.clone(),
            };
            next.checkpoints
                .insert(key, CheckpointState { decision, record });
        }
        A::SkipPhase => {
            next.phases.entry(key).or_default().decision = Some(PhaseDecision::Skipped);
        }
        A::ReopenPhase | A::ReopenCheckpoint => {
            // Dependents lock again; their decisions are cancelled, kept in the journal.
            for dependent in def.dependents(&key).into_iter().chain([key]) {
                next.phases.remove(&dependent);
                next.checkpoints.remove(&dependent);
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
