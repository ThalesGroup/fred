//! Instance state, derived statuses and human actions. Only facts are stored (activity
//! progress, checkpoint decisions, links); every status shown is derived. The process
//! guides the work and shares its progress: checkpoints are the only decisions it
//! records, and the only thing that waits is the work after a checkpoint, locked until
//! it is decided Go. Activities and phases are never validated. Who records a
//! checkpoint's decision, and the lock, are the rules an action can break.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessState {
    #[serde(default)]
    pub activities: BTreeMap<String, ActivityState>,
    /// Checkpoint key -> its decision, while it stands.
    #[serde(default)]
    pub checkpoints: BTreeMap<String, CheckpointState>,
    /// Deliverable or expected document key -> linked project document. Control
    /// Plane drops a link once its document is deleted: only live links count.
    #[serde(default)]
    pub deliverables: BTreeMap<String, DeliverableLink>,
    /// Activities whose deliverables folder holds a document: their work has started.
    /// Control Plane reads it from the project's folders with the state; never stored.
    #[serde(skip)]
    pub filed: BTreeSet<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityState {
    pub status: ActivityProgress,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActivityProgress {
    #[default]
    Todo,
    /// Started from its card: an agent conversation opened for it.
    InProgress,
    Done,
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
    /// A Go whose conditions are recorded with it.
    GoWithConditions,
    /// Stops the process; the phases after it stay locked.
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
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeliverableLink {
    pub document_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProcessStatus {
    Running,
    /// Every phase it owes is done and every checkpoint decided, none No-Go.
    Done,
    /// A checkpoint decided No-Go: the process is stopped, the phases after it locked.
    NoGo,
}

impl ProcessStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::NoGo => "no_go",
        }
    }
}

/// A phase's progress, read from its activities.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PhaseStatus {
    /// None of its activities started.
    Todo,
    InProgress,
    /// Every activity it owes is done or skipped.
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointStatus {
    /// No decision recorded yet; its committee can decide at any time.
    Pending,
    Go,
    GoWithConditions,
    NoGo,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ProcessActivityStatus)]
pub enum ActivityStatus {
    Todo,
    /// Started from its card, or a deliverable of it is linked or filed.
    InProgress,
    Done,
    Skipped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    /// Sent by the activity's card when a person opens an agent conversation for it;
    /// never a button.
    StartActivity,
    FinishActivity,
    SkipActivity,
    /// Takes a finished activity back to in progress, a skipped one back to do.
    ReopenActivity,
    /// The three decisions of a checkpoint.
    DecideGo,
    DecideGoWithConditions,
    DecideNoGo,
    /// Cancels a checkpoint's decision, with a reason.
    ReopenCheckpoint,
    LinkDeliverable,
}

impl ActionKind {
    /// Journal event kind written for the action.
    pub fn event_kind(self) -> &'static str {
        match self {
            Self::StartActivity => "activity_started",
            Self::FinishActivity => "activity_finished",
            Self::SkipActivity => "activity_skipped",
            Self::ReopenActivity => "activity_reopened",
            Self::DecideGo => "checkpoint_go",
            Self::DecideGoWithConditions => "checkpoint_go_with_conditions",
            Self::DecideNoGo => "checkpoint_no_go",
            Self::ReopenCheckpoint => "checkpoint_reopened",
            Self::LinkDeliverable => "deliverable_linked",
        }
    }
}

/// The buttons of an activity card.
const ACTIVITY_ACTIONS: [ActionKind; 3] = [
    ActionKind::FinishActivity,
    ActionKind::SkipActivity,
    ActionKind::ReopenActivity,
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
    /// First phase in progress, else the first phase to do that comes after work done.
    #[schema(required = true)]
    pub current_phase: Option<String>,
    /// Phases done.
    pub phases_done: u32,
    /// Phases owed: an optional phase nobody started is not.
    pub phases_total: u32,
    pub phases: Vec<PhaseView>,
    pub checkpoints: Vec<CheckpointView>,
    pub deliverables: Vec<DeliverableView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PhaseView {
    pub key: String,
    pub status: PhaseStatus,
    pub required_done: u32,
    pub required_total: u32,
    /// Checkpoints it comes after, directly or through other phases, not decided Go
    /// nor Go with conditions, in process order. While any is listed the phase is
    /// locked: its activities cannot be started, finished, skipped or reopened, nor
    /// their deliverables linked.
    pub locked_by: Vec<String>,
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
    /// Its `requires` not linked yet, except those of a skipped activity: shown to the
    /// committee, never in its way.
    pub missing: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivityView {
    pub key: String,
    pub status: ActivityStatus,
    /// What the person can do on it now: any member who can write can.
    pub actions: Vec<ActionKind>,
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
    /// and its activity done. A `document:` input is available while it lives.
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
}

/// Why a checkpoint action the person sees is not theirs to take.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DenialReason {
    /// Only members of one of `roles` can record the decision.
    RoleRequired,
    /// Only members of one of `roles`, who decide, or a project Owner can reopen it.
    DeciderRequired,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActionDenial {
    pub reason: DenialReason,
    /// The deciding role keys.
    pub roles: Vec<String>,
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
    /// Activity, checkpoint or deliverable key.
    pub target: Option<String>,
    pub comment: Option<String>,
    /// For `link_deliverable`; none removes the link.
    pub document_id: Option<String>,
    /// For a checkpoint decision.
    pub decision: Option<DecisionDetails>,
}

/// What a checkpoint decision records besides its comment.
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

fn conflict<T>(message: impl Into<String>) -> Result<T, ActionRefusal> {
    refuse(RefusalKind::Conflict, message)
}

fn checkpoint_decision(state: &ProcessState, checkpoint: &str) -> Option<CheckpointDecision> {
    state.checkpoints.get(checkpoint).map(|c| c.decision)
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

/// Done and skipped are what a person said; an activity is otherwise in progress once
/// started from its card or once one of its deliverables is linked or filed.
pub fn activity_status(state: &ProcessState, activity: &Activity) -> ActivityStatus {
    match state.activities.get(&activity.key).map(|a| a.status) {
        Some(ActivityProgress::Done) => ActivityStatus::Done,
        Some(ActivityProgress::Skipped) => ActivityStatus::Skipped,
        Some(ActivityProgress::InProgress) => ActivityStatus::InProgress,
        _ if state.filed.contains(&activity.key)
            || activity.deliverables.iter().any(|d| linked(state, &d.key)) =>
        {
            ActivityStatus::InProgress
        }
        _ => ActivityStatus::Todo,
    }
}

fn complete(status: ActivityStatus) -> bool {
    matches!(status, ActivityStatus::Done | ActivityStatus::Skipped)
}

/// Done once every activity it owes is done or skipped; an optional activity nobody
/// started is not owed.
pub fn phase_status(state: &ProcessState, phase: &Phase) -> PhaseStatus {
    let statuses: Vec<(&Activity, ActivityStatus)> = phase
        .activities
        .iter()
        .map(|a| (a, activity_status(state, a)))
        .collect();
    if statuses.iter().all(|(_, s)| *s == ActivityStatus::Todo) {
        PhaseStatus::Todo
    } else if statuses
        .iter()
        .all(|(a, s)| complete(*s) || (!a.required && *s == ActivityStatus::Todo))
    {
        PhaseStatus::Done
    } else {
        PhaseStatus::InProgress
    }
}

/// An optional phase nobody started: the process does without it.
fn passed_over(state: &ProcessState, phase: &Phase) -> bool {
    phase.optional && phase_status(state, phase) == PhaseStatus::Todo
}

pub fn checkpoint_status(state: &ProcessState, checkpoint: &Checkpoint) -> CheckpointStatus {
    match checkpoint_decision(state, &checkpoint.key) {
        Some(CheckpointDecision::Go) => CheckpointStatus::Go,
        Some(CheckpointDecision::GoWithConditions) => CheckpointStatus::GoWithConditions,
        Some(CheckpointDecision::NoGo) => CheckpointStatus::NoGo,
        None => CheckpointStatus::Pending,
    }
}

/// Stopped by a No-Go; done once every phase it owes is done and every checkpoint
/// decided; running otherwise.
pub fn process_status(def: &ProcessDefinition, state: &ProcessState) -> ProcessStatus {
    if def
        .checkpoints
        .iter()
        .any(|c| checkpoint_decision(state, &c.key) == Some(CheckpointDecision::NoGo))
    {
        return ProcessStatus::NoGo;
    }
    let phases_done = def
        .phases
        .iter()
        .all(|p| phase_status(state, p) == PhaseStatus::Done || passed_over(state, p));
    let some_done = def
        .phases
        .iter()
        .any(|p| phase_status(state, p) == PhaseStatus::Done);
    let decided = def
        .checkpoints
        .iter()
        .all(|c| checkpoint_decision(state, &c.key).is_some());
    if phases_done && some_done && decided {
        ProcessStatus::Done
    } else {
        ProcessStatus::Running
    }
}

/// A deliverable no one will produce: its activity was skipped.
fn excused(def: &ProcessDefinition, state: &ProcessState, key: &str) -> bool {
    matches!(def.producer(key), Some(Producer::Activity(_, a))
        if activity_status(state, a) == ActivityStatus::Skipped)
}

/// Its work is behind it: an activity done, a checkpoint decided.
fn produced(state: &ProcessState, producer: Producer<'_>) -> bool {
    match producer {
        Producer::Activity(_, activity) => activity_status(state, activity) == ActivityStatus::Done,
        Producer::Checkpoint(checkpoint) => checkpoint_decision(state, &checkpoint.key).is_some(),
    }
}

fn is_go(state: &ProcessState, checkpoint: &str) -> bool {
    matches!(
        checkpoint_decision(state, checkpoint),
        Some(CheckpointDecision::Go | CheckpointDecision::GoWithConditions)
    )
}

/// The checkpoints locking `phase`: those it comes after, directly or through other
/// phases, not decided Go nor Go with conditions, in process order. Phase `needs`
/// alone never lock anything.
pub fn locked_by<'d>(
    def: &'d ProcessDefinition,
    state: &ProcessState,
    phase: &Phase,
) -> Vec<&'d str> {
    let upstream = def.upstream(&phase.key);
    def.checkpoints
        .iter()
        .filter(|c| upstream.contains(&c.key) && !is_go(state, &c.key))
        .map(|c| c.key.as_str())
        .collect()
}

/// A checkpoint's `requires` still to link: shown to its committee, never in its way.
pub fn missing_requires<'d>(
    def: &'d ProcessDefinition,
    state: &ProcessState,
    checkpoint: &'d Checkpoint,
) -> Vec<&'d str> {
    checkpoint
        .requires
        .iter()
        .map(String::as_str)
        .filter(|key| !linked(state, key) && !excused(def, state, key))
        .collect()
}

/// The documents `activity` of `phase` works from. Declared `inputs` narrow them and
/// are owed: each is listed, available or not. Without any, they are every available
/// document: the expected documents linked, then the deliverables linked of what is
/// behind it upstream: the done activities of the phases it comes after, directly or
/// not, and of its own phase, and the decided checkpoints on the way. Agents and the
/// project page read this one list.
pub fn activity_inputs(
    def: &ProcessDefinition,
    state: &ProcessState,
    phase: &Phase,
    activity: &Activity,
) -> Vec<InputView> {
    let done = |key: &str| def.producer(key).is_some_and(|p| produced(state, p));
    if !activity.inputs.is_empty() {
        return activity
            .inputs
            .iter()
            .map(|reference| {
                // A deliverable's document shows once linked, and counts once its
                // activity is done or its checkpoint decided.
                let (document_id, available) = match reference.split_once(':') {
                    Some(("document", id)) => (Some(id.to_owned()), true),
                    Some(("expected", key)) => {
                        let id = link(state, key).map(str::to_owned);
                        let linked = id.is_some();
                        (id, linked)
                    }
                    Some((_, key)) => {
                        let id = link(state, key).map(str::to_owned);
                        let ready = id.is_some() && done(key);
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
    let upstream = def
        .upstream_producers(phase, &activity.key)
        .filter(|p| produced(state, *p))
        .flat_map(|p| p.deliverables())
        .filter_map(|d| available("deliverable", &d.key));
    expected.chain(upstream).collect()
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

/// A phase or checkpoint a phase comes after is behind it: a phase done or passed
/// over, a checkpoint decided Go or Go with conditions.
fn behind(def: &ProcessDefinition, state: &ProcessState, key: &str) -> bool {
    match def.phase(key) {
        Some(phase) => phase_status(state, phase) == PhaseStatus::Done || passed_over(state, phase),
        None => is_go(state, key),
    }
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
    let offer = |kinds: &[ActionKind], target: &str| {
        let mut actions = Vec::new();
        let mut denied: Vec<DeniedAction> = Vec::new();
        for &action in kinds {
            let request = ProcessAction {
                action,
                target: Some(target.to_owned()),
                comment: None,
                document_id: None,
                decision: None,
            };
            if check_action(def, state, &request).is_err() {
                continue;
            }
            match check_actor(def, &request, actor) {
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
    let mut phases = Vec::with_capacity(def.phases.len());
    let (mut done, mut total) = (0u32, 0u32);
    for phase in &def.phases {
        let status = phase_status(state, phase);
        if status == PhaseStatus::Done {
            done += 1;
        }
        if !passed_over(state, phase) {
            total += 1;
        }
        let (required_done, required_total) = required_counts(state, phase);
        let activities = phase
            .activities
            .iter()
            .map(|activity| ActivityView {
                key: activity.key.clone(),
                status: activity_status(state, activity),
                actions: offer(&ACTIVITY_ACTIONS, &activity.key).0,
                inputs: activity_inputs(def, state, phase, activity),
            })
            .collect();
        phases.push(PhaseView {
            key: phase.key.clone(),
            status,
            required_done,
            required_total,
            locked_by: locked_by(def, state, phase)
                .into_iter()
                .map(str::to_owned)
                .collect(),
            activities,
        });
    }
    let current_phase = phases
        .iter()
        .find(|p| p.status == PhaseStatus::InProgress)
        .or_else(|| {
            phases.iter().find(|p| {
                p.status == PhaseStatus::Todo
                    && def
                        .needs_of(&p.key)
                        .iter()
                        .all(|need| behind(def, state, need))
            })
        })
        .map(|p| p.key.clone());
    let checkpoints = def
        .checkpoints
        .iter()
        .map(|checkpoint| {
            let (actions, denied) = offer(&CHECKPOINT_ACTIONS, &checkpoint.key);
            CheckpointView {
                key: checkpoint.key.clone(),
                status: checkpoint_status(state, checkpoint),
                actions,
                denied,
                record: state
                    .checkpoints
                    .get(&checkpoint.key)
                    .map(|c| c.record.clone()),
                missing: missing_requires(def, state, checkpoint)
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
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
        })
        .collect();
    deliverables.extend(def.deliverables().map(|(_, d)| DeliverableView {
        key: d.key.clone(),
        expected: false,
        is_final: is_final(&d.key, false),
        document_id: link(&d.key),
    }));
    ProcessView {
        status: process_status(def, state),
        current_phase,
        phases_done: done,
        phases_total: total,
        phases,
        checkpoints,
        deliverables,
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

/// What the person typed with the action: the reason of a No-Go or of a reopened
/// decision, a checkpoint decision's details, and the document of a link.
fn check_request(request: &ProcessAction) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    if request.document_id.is_some() && request.action != A::LinkDeliverable {
        return refuse(
            RefusalKind::Invalid,
            "Only a deliverable link names a document: a checkpoint's minutes are one of its deliverables.",
        );
    }
    if matches!(request.action, A::DecideNoGo | A::ReopenCheckpoint)
        && !filled(request.comment.as_deref())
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

/// What the state allows, before any role check and whatever the person typed: an
/// action that would change nothing, a target that does not exist, or an activity of a
/// locked phase.
pub fn check_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    match request.action {
        A::StartActivity | A::FinishActivity | A::SkipActivity | A::ReopenActivity => {
            let Some((phase, activity)) = def.activity(target(request)?) else {
                return refuse(RefusalKind::NotFound, "Unknown activity.");
            };
            unlocked(def, state, phase)?;
            let current = activity_status(state, activity);
            use ActivityStatus as S;
            let ok = match request.action {
                A::StartActivity => current == S::Todo,
                A::FinishActivity | A::SkipActivity => matches!(current, S::Todo | S::InProgress),
                _ => matches!(current, S::Done | S::Skipped),
            };
            if ok {
                Ok(())
            } else {
                conflict("The activity's state does not allow this action.")
            }
        }
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let checkpoint = target_checkpoint(def, request)?;
            if checkpoint_decision(state, &checkpoint.key).is_some() {
                return conflict(
                    "The checkpoint is already decided: reopen it to record another decision.",
                );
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
        A::LinkDeliverable => {
            let key = target(request)?;
            match def.producer(key) {
                Some(Producer::Activity(phase, _)) => unlocked(def, state, phase),
                Some(Producer::Checkpoint(_)) => Ok(()),
                None if def.expected.iter().any(|e| e.key == key) => Ok(()),
                None => refuse(RefusalKind::NotFound, "Unknown deliverable."),
            }
        }
    }
}

/// A conflict naming the checkpoints that lock `phase`, when some do.
fn unlocked(
    def: &ProcessDefinition,
    state: &ProcessState,
    phase: &Phase,
) -> Result<(), ActionRefusal> {
    let holding = locked_by(def, state, phase);
    if holding.is_empty() {
        return Ok(());
    }
    conflict(format!(
        "Phase `{}` is locked until checkpoint `{}` is decided Go or Go with conditions: its activities and their deliverables stay as they are until then.",
        phase.key,
        holding.join("`, `")
    ))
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

fn denied<T>(message: String, reason: DenialReason, roles: &[String]) -> Result<T, ActionRefusal> {
    Err(ActionRefusal {
        kind: RefusalKind::Forbidden,
        message,
        denial: Some(ActionDenial {
            reason,
            roles: roles.to_vec(),
        }),
    })
}

/// Whether the actor's roles let them take an action the state allows: a checkpoint's
/// deciding roles record its decision, and they or a project Owner reopen it. Any
/// other action belongs to every member who can write.
pub fn check_actor(
    def: &ProcessDefinition,
    request: &ProcessAction,
    actor: &Actor<'_>,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    match request.action {
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let by = &target_checkpoint(def, request)?.by;
            if holds_one(actor, by) {
                return Ok(());
            }
            denied(
                format!("Only a member of {} can decide.", listed(by)),
                DenialReason::RoleRequired,
                by,
            )
        }
        A::ReopenCheckpoint => {
            let by = &target_checkpoint(def, request)?.by;
            if actor.is_owner || holds_one(actor, by) {
                return Ok(());
            }
            denied(
                format!(
                    "Only a member of {}, who decides this checkpoint, or a project Owner can do this.",
                    listed(by)
                ),
                DenialReason::DeciderRequired,
                by,
            )
        }
        A::StartActivity
        | A::FinishActivity
        | A::SkipActivity
        | A::ReopenActivity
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
    check_actor(def, request, actor)?;
    let mut next = state.clone();
    let key = request.target.clone().unwrap_or_default();
    match request.action {
        A::StartActivity | A::FinishActivity | A::SkipActivity | A::ReopenActivity => {
            let entry = next.activities.entry(key).or_default();
            entry.status = match request.action {
                A::StartActivity => ActivityProgress::InProgress,
                A::FinishActivity => ActivityProgress::Done,
                A::SkipActivity => ActivityProgress::Skipped,
                // A finished activity goes back to work; a skipped one to do, shown in
                // progress when a deliverable of it is already there.
                _ if entry.status == ActivityProgress::Done => ActivityProgress::InProgress,
                _ => ActivityProgress::Todo,
            };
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
            };
            next.checkpoints
                .insert(key, CheckpointState { decision, record });
        }
        // The cancelled decision stays in the journal; the decisions after it stand.
        A::ReopenCheckpoint => {
            next.checkpoints.remove(&key);
        }
        A::LinkDeliverable => {
            next.deliverables.entry(key).or_default().document_id = request.document_id.clone();
        }
    }
    Ok(next)
}
