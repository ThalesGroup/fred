//! Instance state, derived statuses and human actions. Only facts are stored (the
//! progress of each leaf, checkpoint decisions, links); every status shown is derived.
//! A leaf (a phase or an activity without activities) is finished, skipped or reopened;
//! a parent reads its status from its activities and its checkpoints. The process
//! guides the work and shares its progress: checkpoints, between phases or between
//! activities, are the only decisions it records, and the only thing that waits is the
//! work after a checkpoint, locked until it is decided Go.
//! Work is never validated. Who records a checkpoint's decision, and the lock, are the
//! rules an action can break.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessState {
    /// Leaf key -> its progress: an activity without activities, or a phase without
    /// any. The name predates leaf phases; keys are unique across the process.
    #[serde(default)]
    pub activities: BTreeMap<String, ActivityState>,
    /// Checkpoint key -> its decision, while it stands.
    #[serde(default)]
    pub checkpoints: BTreeMap<String, CheckpointState>,
    /// Deliverable or expected document key -> linked project document. Control
    /// Plane drops a link once its document is deleted: only live links count.
    #[serde(default)]
    pub deliverables: BTreeMap<String, DeliverableLink>,
    /// Leaves whose deliverables folder holds a document: their work has started.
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
/// behalf. There is no vote per member. Records stored before decisions stopped listing
/// their participants still hold a `participants` key: reading ignores it.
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointStatus {
    /// No decision recorded yet; its committee can decide at any time.
    Pending,
    Go,
    GoWithConditions,
    NoGo,
}

/// The status of a phase or an activity. A leaf's says what people did on it; a
/// parent's is read from its activities: to do while none started, done or skipped
/// once every one it owes is (skipped when none of them was done), in progress
/// otherwise.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ProcessWorkStatus)]
pub enum WorkStatus {
    Todo,
    /// Started from its card, or a deliverable of it is linked or filed.
    InProgress,
    Done,
    Skipped,
}

impl WorkStatus {
    /// Done or skipped: nothing more is expected from it.
    pub fn is_complete(self) -> bool {
        matches!(self, Self::Done | Self::Skipped)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    /// The four leaf actions keep their activity names: a leaf phase takes them too.
    /// Sent by the leaf's card when a person opens an agent conversation for it;
    /// never a button.
    StartActivity,
    FinishActivity,
    SkipActivity,
    /// Takes a finished leaf back to in progress, a skipped one back to do.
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

/// The buttons of a leaf's card.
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
    /// Phases done or skipped.
    pub phases_done: u32,
    /// Phases owed: an optional phase nobody started is not.
    pub phases_total: u32,
    /// Every phase and activity, depth first in process order.
    pub work: Vec<WorkView>,
    /// Every checkpoint: between phases first, then between activities in process order.
    pub checkpoints: Vec<CheckpointView>,
    pub deliverables: Vec<DeliverableView>,
}

/// A phase or an activity as the person sees it now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct WorkView {
    pub key: String,
    /// `1`, `1.2`, `1.2.1`: its place in the process, in YAML order.
    pub number: String,
    pub status: WorkStatus,
    /// The numbers of the activities beside it it comes after (its `needs`): the
    /// order the work is meant to follow, never a lock.
    pub after: Vec<String>,
    /// Checkpoints it is behind, not decided Go nor Go with conditions, in process
    /// order: between phases before its phase, and between activities before it or a
    /// work above it. While any is listed it is locked with all the work below it.
    pub locked_by: Vec<String>,
    /// Its required activities done or skipped and its checkpoints decided, and how
    /// many it has of both; 0 and 0 for a leaf.
    pub required_done: u32,
    pub required_total: u32,
    /// What the person can do on a leaf now: any member who can write can. A parent
    /// has none: its status comes from its activities.
    pub actions: Vec<ActionKind>,
    /// The documents a leaf works from: its declared `inputs`, available or not, else
    /// every available one (see `work_inputs`). None for a parent.
    pub inputs: Vec<InputView>,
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
    /// Its `requires` not linked yet, except those of a skipped leaf: shown to the
    /// committee, never in its way.
    pub missing: Vec<String>,
    /// Checkpoints not decided Go that hold its decision, in process order: those
    /// locking the work holding it, and those it comes after through `needs`.
    #[serde(default)]
    #[schema(required = true)]
    pub locked_by: Vec<String>,
}

/// A document a leaf works from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct InputView {
    /// `expected:<key>`, `deliverable:<key>` or `document:<id>`.
    pub reference: String,
    /// It can be worked from now: an expected document linked, a deliverable linked
    /// and its leaf done or its checkpoint decided. A `document:` input is available while it lives.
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
    /// Leaf, checkpoint or deliverable key.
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

/// A leaf's status: done and skipped are what a person said; it is otherwise in
/// progress once started from its card or once one of its deliverables is linked or
/// filed. A parent's is read from its activities, depth first, and from its
/// checkpoints, each owed and done once decided.
pub fn work_status(state: &ProcessState, work: &Work) -> WorkStatus {
    if !work.is_leaf() {
        return rollup(
            work.activities
                .iter()
                .map(|a| (a.required, work_status(state, a)))
                .chain(work.checkpoints.iter().map(|c| (true, decided(state, c)))),
        );
    }
    match state.activities.get(&work.key).map(|a| a.status) {
        Some(ActivityProgress::Done) => WorkStatus::Done,
        Some(ActivityProgress::Skipped) => WorkStatus::Skipped,
        Some(ActivityProgress::InProgress) => WorkStatus::InProgress,
        _ if state.filed.contains(&work.key)
            || work.deliverables.iter().any(|d| linked(state, &d.key)) =>
        {
            WorkStatus::InProgress
        }
        _ => WorkStatus::Todo,
    }
}

/// A checkpoint between activities as its parent counts it: owed until decided, then
/// complete without being work done, as a skipped activity is. A parent is done only
/// when one of its activities was.
fn decided(state: &ProcessState, checkpoint: &Checkpoint) -> WorkStatus {
    if checkpoint_decision(state, &checkpoint.key).is_some() {
        WorkStatus::Skipped
    } else {
        WorkStatus::Todo
    }
}

/// A parent's status from its activities' (`required`, status): to do while none
/// started; once every one it owes is done or skipped (an optional one nobody started
/// is not owed), done when one of them was done and skipped otherwise; in progress
/// in between.
fn rollup(children: impl Iterator<Item = (bool, WorkStatus)>) -> WorkStatus {
    let children: Vec<(bool, WorkStatus)> = children.collect();
    if children.iter().all(|(_, s)| *s == WorkStatus::Todo) {
        WorkStatus::Todo
    } else if children
        .iter()
        .all(|(required, s)| s.is_complete() || (!required && *s == WorkStatus::Todo))
    {
        if children.iter().any(|(_, s)| *s == WorkStatus::Done) {
            WorkStatus::Done
        } else {
            WorkStatus::Skipped
        }
    } else {
        WorkStatus::InProgress
    }
}

/// An optional phase nobody started: the process does without it.
fn passed_over(state: &ProcessState, phase: &Phase) -> bool {
    phase.optional && work_status(state, phase) == WorkStatus::Todo
}

pub fn checkpoint_status(state: &ProcessState, checkpoint: &Checkpoint) -> CheckpointStatus {
    match checkpoint_decision(state, &checkpoint.key) {
        Some(CheckpointDecision::Go) => CheckpointStatus::Go,
        Some(CheckpointDecision::GoWithConditions) => CheckpointStatus::GoWithConditions,
        Some(CheckpointDecision::NoGo) => CheckpointStatus::NoGo,
        None => CheckpointStatus::Pending,
    }
}

/// Stopped by a No-Go, between phases or between activities; done once every phase it
/// owes is done or skipped (its checkpoints decided), one of them done, and every
/// checkpoint between phases decided; running otherwise.
pub fn process_status(def: &ProcessDefinition, state: &ProcessState) -> ProcessStatus {
    if def
        .all_checkpoints()
        .into_iter()
        .any(|c| checkpoint_decision(state, &c.key) == Some(CheckpointDecision::NoGo))
    {
        return ProcessStatus::NoGo;
    }
    let phases_done = def
        .phases
        .iter()
        .all(|p| work_status(state, p).is_complete() || passed_over(state, p));
    let some_done = def
        .phases
        .iter()
        .any(|p| work_status(state, p) == WorkStatus::Done);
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

/// A deliverable no one will produce: its leaf was skipped.
fn excused(tree: &WorkTree<'_>, state: &ProcessState, key: &str) -> bool {
    matches!(tree.producer(key), Some(Producer::Work(item))
        if work_status(state, item.work) == WorkStatus::Skipped)
}

/// Its work is behind it: a leaf done, a checkpoint decided.
fn produced(state: &ProcessState, producer: &Producer<'_>) -> bool {
    match producer {
        Producer::Work(item) => work_status(state, item.work) == WorkStatus::Done,
        Producer::Checkpoint(checkpoint) => checkpoint_decision(state, &checkpoint.key).is_some(),
    }
}

fn is_go(state: &ProcessState, checkpoint: &str) -> bool {
    matches!(
        checkpoint_decision(state, checkpoint),
        Some(CheckpointDecision::Go | CheckpointDecision::GoWithConditions)
    )
}

/// The checkpoints locking a phase or an activity and all the work below it: those it
/// is behind (see `WorkTree::behind`), not decided Go nor Go with conditions, in
/// process order. `needs` alone never lock anything.
pub fn locked_by<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    item: &WorkItem<'d>,
) -> Vec<&'d str> {
    tree.checkpoints_behind(&item.work.key)
        .into_iter()
        .filter(|c| !is_go(state, &c.key))
        .map(|c| c.checkpoint.key.as_str())
        .collect()
}

/// The checkpoints a checkpoint comes after through its `needs`, directly or through
/// other checkpoints, not decided Go nor Go with conditions, in process order. Work
/// it comes after never holds it.
fn awaited<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    checkpoint: &CheckpointItem<'d>,
) -> Vec<&'d str> {
    let upstream = tree.upstream(&checkpoint.key);
    let mut before: BTreeSet<&str> = BTreeSet::new();
    let mut stack = vec![checkpoint.checkpoint];
    while let Some(current) = stack.pop() {
        for need in &current.needs {
            if let Some(found) = tree
                .checkpoint(need)
                .filter(|_| upstream.contains(need.as_str()))
                && before.insert(found.checkpoint.key.as_str())
            {
                stack.push(found.checkpoint);
            }
        }
    }
    tree.checkpoints()
        .iter()
        .map(|c| c.checkpoint.key.as_str())
        .filter(|key| before.contains(key) && !is_go(state, key))
        .collect()
}

/// The checkpoints holding a checkpoint's decision: those locking the work holding
/// it, then those it comes after (see `awaited`).
pub fn checkpoint_locked_by<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    checkpoint: &CheckpointItem<'d>,
) -> Vec<&'d str> {
    let mut held = checkpoint
        .parent()
        .and_then(|parent| tree.item(&parent.key))
        .map(|parent| locked_by(tree, state, parent))
        .unwrap_or_default();
    for key in awaited(tree, state, checkpoint) {
        if !held.contains(&key) {
            held.push(key);
        }
    }
    held
}

/// A checkpoint's `requires` still to link: shown to its committee, never in its way.
pub fn missing_requires<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    checkpoint: &'d Checkpoint,
) -> Vec<&'d str> {
    checkpoint
        .requires
        .iter()
        .map(String::as_str)
        .filter(|key| !linked(state, key) && !excused(tree, state, key))
        .collect()
}

/// The documents `leaf` works from. Declared `inputs` narrow them and are owed: each
/// is listed, available or not. Without any, they are every available document: the
/// expected documents linked, then the deliverables linked of what is behind it
/// upstream: the done leaves of its own phase, at any depth, and of the phases it
/// comes after, directly or not, and the decided checkpoints on the way (see
/// `WorkTree::upstream_producers`). Agents and the project page read this one list.
pub fn work_inputs<'a>(
    tree: &WorkTree<'a>,
    state: &ProcessState,
    leaf: &WorkItem<'a>,
) -> Vec<InputView> {
    let done = |key: &str| tree.producer(key).is_some_and(|p| produced(state, p));
    if !leaf.work.inputs.is_empty() {
        return leaf
            .work
            .inputs
            .iter()
            .map(|reference| {
                // A deliverable's document shows once linked, and counts once its
                // leaf is done or its checkpoint decided.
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
    let expected = tree
        .definition()
        .expected
        .iter()
        .filter_map(|e| available("expected", &e.key));
    let upstream = tree
        .upstream_producers(leaf)
        .filter(|p| produced(state, p))
        .flat_map(|p| p.deliverables())
        .filter_map(|d| available("deliverable", &d.key));
    expected.chain(upstream).collect()
}

/// A parent's required activities done or skipped and its checkpoints decided, and how
/// many it has of both.
fn required_counts(state: &ProcessState, work: &Work) -> (u32, u32) {
    let required: Vec<&Activity> = work.activities.iter().filter(|a| a.required).collect();
    let done = required
        .iter()
        .filter(|a| work_status(state, a).is_complete())
        .count()
        + work
            .checkpoints
            .iter()
            .filter(|c| checkpoint_decision(state, &c.key).is_some())
            .count();
    let total = required.len() + work.checkpoints.len();
    (
        u32::try_from(done).unwrap_or(u32::MAX),
        u32::try_from(total).unwrap_or(u32::MAX),
    )
}

/// A phase or checkpoint a phase comes after is behind it: a phase done or passed
/// over, a checkpoint decided Go or Go with conditions.
fn behind(def: &ProcessDefinition, state: &ProcessState, key: &str) -> bool {
    match def.phase(key) {
        Some(phase) => work_status(state, phase).is_complete() || passed_over(state, phase),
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
    let tree = def.tree();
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
            if check_state(&tree, state, &request).is_err() {
                continue;
            }
            match check_actor(&tree, &request, actor) {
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
    let (mut done, mut total) = (0u32, 0u32);
    for phase in &def.phases {
        if work_status(state, phase).is_complete() {
            done += 1;
        }
        if !passed_over(state, phase) {
            total += 1;
        }
    }
    let work: Vec<WorkView> = tree
        .work()
        .iter()
        .map(|item| {
            let (required_done, required_total) = required_counts(state, item.work);
            let leaf = item.work.is_leaf();
            WorkView {
                key: item.work.key.clone(),
                number: item.number(),
                status: work_status(state, item.work),
                after: item.after().into_iter().map(|(number, _)| number).collect(),
                locked_by: locked_by(&tree, state, item)
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                required_done,
                required_total,
                actions: if leaf {
                    offer(&ACTIVITY_ACTIONS, &item.work.key).0
                } else {
                    Vec::new()
                },
                inputs: if leaf {
                    work_inputs(&tree, state, item)
                } else {
                    Vec::new()
                },
            }
        })
        .collect();
    let statuses: HashMap<&str, WorkStatus> =
        work.iter().map(|w| (w.key.as_str(), w.status)).collect();
    let status_of = |key: &str| statuses.get(key).copied();
    let current_phase = def
        .phases
        .iter()
        .find(|p| status_of(&p.key) == Some(WorkStatus::InProgress))
        .or_else(|| {
            def.phases.iter().find(|p| {
                status_of(&p.key) == Some(WorkStatus::Todo)
                    && p.needs.iter().all(|need| behind(def, state, need))
            })
        })
        .map(|p| p.key.clone());
    let checkpoints = tree
        .checkpoints()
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
                missing: missing_requires(&tree, state, checkpoint)
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                locked_by: checkpoint_locked_by(&tree, state, checkpoint)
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
    deliverables.extend(tree.deliverables().map(|(_, d)| DeliverableView {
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
        work,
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
/// action that would change nothing, a target that does not exist, a parent (its
/// status comes from its activities), or work of a locked phase.
pub fn check_action(
    def: &ProcessDefinition,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    check_state(&def.tree(), state, request)
}

fn check_state(
    tree: &WorkTree<'_>,
    state: &ProcessState,
    request: &ProcessAction,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    let def = tree.definition();
    match request.action {
        A::StartActivity | A::FinishActivity | A::SkipActivity | A::ReopenActivity => {
            let Some(item) = tree.item(target(request)?) else {
                return refuse(RefusalKind::NotFound, "Unknown phase or activity.");
            };
            if !item.work.is_leaf() {
                return conflict(
                    "Its status comes from its activities: act on them, one at a time.",
                );
            }
            unlocked(tree, state, item)?;
            let current = work_status(state, item.work);
            use WorkStatus as S;
            let ok = match request.action {
                A::StartActivity => current == S::Todo,
                A::FinishActivity | A::SkipActivity => matches!(current, S::Todo | S::InProgress),
                _ => matches!(current, S::Done | S::Skipped),
            };
            if ok {
                Ok(())
            } else {
                conflict("Its state does not allow this action.")
            }
        }
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let checkpoint = target_checkpoint(tree, request)?;
            if checkpoint_decision(state, &checkpoint.key).is_some() {
                return conflict(
                    "The checkpoint is already decided: reopen it to record another decision.",
                );
            }
            checkpoint_unlocked(tree, state, checkpoint)
        }
        A::ReopenCheckpoint => {
            let checkpoint = target_checkpoint(tree, request)?;
            if checkpoint_decision(state, &checkpoint.key).is_none() {
                return conflict("The checkpoint is not decided.");
            }
            checkpoint_unlocked(tree, state, checkpoint)
        }
        A::LinkDeliverable => {
            let key = target(request)?;
            match tree.producer(key) {
                Some(Producer::Work(item)) => unlocked(tree, state, item),
                Some(Producer::Checkpoint(checkpoint)) => {
                    checkpoint_unlocked(tree, state, checkpoint)
                }
                None if def.expected.iter().any(|e| e.key == key) => Ok(()),
                None => refuse(RefusalKind::NotFound, "Unknown deliverable."),
            }
        }
    }
}

/// A conflict naming the checkpoints that lock a phase or an activity, when some do.
fn unlocked<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    item: &WorkItem<'d>,
) -> Result<(), ActionRefusal> {
    let holding = locked_by(tree, state, item);
    if holding.is_empty() {
        return Ok(());
    }
    // Said of the highest work the first lock holds: its phase for a checkpoint
    // between phases, the work beside that checkpoint otherwise.
    let held = tree
        .checkpoint(holding[0])
        .and_then(|checkpoint| {
            let level = checkpoint.parent().map(|parent| parent.key.as_str());
            std::iter::once(item.work)
                .chain(item.ancestors.iter().copied().rev())
                .find(|work| {
                    tree.item(&work.key)
                        .is_some_and(|w| w.parent().map(|p| p.key.as_str()) == level)
                })
        })
        .unwrap_or(item.work);
    let what = if tree.item(&held.key).is_some_and(WorkItem::is_phase) {
        "Phase"
    } else {
        "Activity"
    };
    conflict(format!(
        "{what} `{}` is locked until checkpoint `{}` is decided Go or Go with conditions: its work and deliverables stay as they are until then.",
        held.key,
        holding.join("`, `")
    ))
}

/// A checkpoint between activities is decided within the work that holds it: while
/// that work is locked, so is its decision, its reopening and its deliverables. A
/// checkpoint that comes after checkpoints waits for them to be decided Go; otherwise
/// it never waits.
fn checkpoint_unlocked<'d>(
    tree: &WorkTree<'d>,
    state: &ProcessState,
    checkpoint: &CheckpointItem<'d>,
) -> Result<(), ActionRefusal> {
    if let Some(parent) = checkpoint
        .parent()
        .and_then(|parent| tree.item(&parent.key))
    {
        unlocked(tree, state, parent)?;
    }
    let waiting = awaited(tree, state, checkpoint);
    if waiting.is_empty() {
        return Ok(());
    }
    conflict(format!(
        "Checkpoint `{}` is locked until checkpoint `{}` is decided Go or Go with conditions.",
        checkpoint.key,
        waiting.join("`, `")
    ))
}

fn target_checkpoint<'t, 'd>(
    tree: &'t WorkTree<'d>,
    request: &ProcessAction,
) -> Result<&'t CheckpointItem<'d>, ActionRefusal> {
    match tree.checkpoint(target(request)?) {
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
    tree: &WorkTree<'_>,
    request: &ProcessAction,
    actor: &Actor<'_>,
) -> Result<(), ActionRefusal> {
    use ActionKind as A;
    match request.action {
        A::DecideGo | A::DecideGoWithConditions | A::DecideNoGo => {
            let by = &target_checkpoint(tree, request)?.by;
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
            let by = &target_checkpoint(tree, request)?.by;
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
    let tree = def.tree();
    check_state(&tree, state, request)?;
    check_actor(&tree, request, actor)?;
    let mut next = state.clone();
    let key = request.target.clone().unwrap_or_default();
    match request.action {
        A::StartActivity | A::FinishActivity | A::SkipActivity | A::ReopenActivity => {
            let entry = next.activities.entry(key).or_default();
            entry.status = match request.action {
                A::StartActivity => ActivityProgress::InProgress,
                A::FinishActivity => ActivityProgress::Done,
                A::SkipActivity => ActivityProgress::Skipped,
                // A finished leaf goes back to work; a skipped one to do, shown in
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
            let record = CheckpointRecord {
                recorded_by: actor.user.to_owned(),
                decided_on: details.decided_on,
                conditions: (request.action == A::DecideGoWithConditions)
                    .then(|| text(details.conditions.as_deref()))
                    .flatten(),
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
