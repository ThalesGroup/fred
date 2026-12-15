use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Typed reading of a process YAML document (schema 2). Unknown keys are refused;
/// the stored text, with its comments, stays the single source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcessDefinition {
    pub schema: u32,
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// What applies to the whole process, in Markdown: see `Work::guidance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guidance: Option<String>,
    pub roles: Vec<ProcessRole>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub expected: Vec<ExpectedDocument>,
    /// Agents specified by the process, created in a project when it is applied.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<AgentSpec>,
    pub phases: Vec<Phase>,
    /// Decision points between phases, the only decisions the process records.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checkpoints: Vec<Checkpoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion: Option<Completion>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProcessRole {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// What the role does and answers for, in Markdown: see `Work::guidance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guidance: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ExpectedDocument {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AgentSpec {
    pub key: String,
    pub name: String,
    /// One sentence, shown when a person confirms the creation.
    pub mission: String,
    /// One paragraph saying precisely what the process expects from this agent: its
    /// role and phases, its inputs, its deliverables and their form, tone and
    /// constraints, who uses it and the main risks. Process apply writes the agent's
    /// instructions, description and Engagement from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    /// Logical name of an existing agent of the team, used instead of creating one:
    /// process apply adds that agent to the project. Never with `brief`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_agent: Option<String>,
    /// Explicit instructions; they win over the ones written from `brief`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub knowledge: Option<String>,
}

/// The fields a phase and an activity share: one shape of work at every level. A
/// work with `activities` is a parent: its status is read from them and it carries
/// no inputs, deliverables, updates nor agent of its own. A work without any is a
/// leaf, the one people finish, skip or reopen, phase or activity alike.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Work {
    /// Unique across the process: phases, checkpoints and activities at any depth.
    pub key: String,
    pub name: String,
    /// One or two sentences, shown on its card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The know-how, in Markdown: expectations, pitfalls, quality criteria, who does
    /// what. Shown folded in its detail and given in full to an agent working on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guidance: Option<String>,
    /// What it comes after. A phase names phases or checkpoints: they order the flow
    /// and give it its implicit inputs; a checkpoint it comes after, directly or
    /// through other phases, locks it until decided Go. An activity names activities
    /// beside it, under the same parent: they say the order the work is meant to
    /// follow, and lock nothing. Without `needs`, the activities of a parent run in
    /// parallel.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub needs: Vec<String>,
    /// The role key in charge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// Role keys taking part.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contributors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentRefs>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<Deliverable>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub updates: Vec<String>,
    /// Its own activities, numbered under its number: `1.2` under phase 1, `1.2.1`
    /// under activity 1.2. Two levels at most below a phase.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub activities: Vec<Activity>,
}

impl Work {
    pub fn is_leaf(&self) -> bool {
        self.activities.is_empty()
    }

    /// Its own fields, without its activities: what a change to its card compares.
    pub fn own_fields(&self) -> Work {
        Work {
            activities: Vec::new(),
            ..self.clone()
        }
    }
}

/// A top-level step of the flow: the only work `needs` orders against checkpoints.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Phase {
    #[serde(flatten)]
    pub work: Work,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
}

/// A phase is a work with its place in the flow: its work fields read through it.
impl std::ops::Deref for Phase {
    type Target = Work;

    fn deref(&self) -> &Work {
        &self.work
    }
}

/// A decision point of its own between phases: a committee decides Go, Go with
/// conditions or No-Go on the work of the phases it needs, and one person records the
/// decision on its behalf, whenever the committee meets. The phases after it, directly
/// or through other phases, stay locked until it is decided Go or Go with conditions; a
/// No-Go stops the process and keeps them locked. Nothing else waits for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Checkpoint {
    /// Unique across the process, like a phase's: both are `needs` targets.
    pub key: String,
    /// What people call the decision, e.g. "Comité d'engagement".
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// How the committee prepares and decides, in Markdown: see `Work::guidance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guidance: Option<String>,
    /// Phase keys whose work the committee decides on; at least one.
    pub needs: Vec<String>,
    /// Role keys of the deciders, one or a list; none means every project member who
    /// can write decides.
    #[serde(
        default,
        deserialize_with = "one_or_many",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub by: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub criteria: Vec<String>,
    /// Deliverable or expected document keys presented to the deciders; the decision
    /// lists those still missing, and never waits for them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<String>,
    /// What the decision produces, such as its minutes: filed and linked like an
    /// activity's deliverables, and inputs of the phases after it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<Deliverable>,
}

/// What produces a deliverable: a leaf of a phase (an activity, or the phase itself
/// when it has none), or a checkpoint.
#[derive(Clone, Debug)]
pub enum Producer<'a> {
    Work(WorkItem<'a>),
    Checkpoint(&'a Checkpoint),
}

impl<'a> Producer<'a> {
    /// The phase or checkpoint `needs` orders it by.
    pub fn step(&self) -> &'a str {
        match self {
            Self::Work(item) => &item.phase.key,
            Self::Checkpoint(checkpoint) => &checkpoint.key,
        }
    }

    pub fn deliverables(&self) -> &'a [Deliverable] {
        match self {
            Self::Work(item) => &item.work.deliverables,
            Self::Checkpoint(checkpoint) => &checkpoint.deliverables,
        }
    }
}

/// A phase or an activity at any depth, where the process places it.
#[derive(Clone, Debug)]
pub struct WorkItem<'a> {
    /// Positions from 0 in YAML order: the phase's, then each activity's below it.
    pub position: Vec<usize>,
    /// The phase it belongs to: itself for a phase.
    pub phase: &'a Phase,
    pub work: &'a Work,
    /// The works above it, its phase first; none for a phase.
    pub ancestors: Vec<&'a Work>,
    /// Owed within its phase: it and every activity above it are required.
    pub required: bool,
}

impl<'a> WorkItem<'a> {
    /// `1` for a phase, `1.2` for its second activity, `1.2.1` for the first below
    /// that one: what people and agents designate it by.
    pub fn number(&self) -> String {
        self.position
            .iter()
            .map(|p| (p + 1).to_string())
            .collect::<Vec<_>>()
            .join(".")
    }

    /// Its YAML path, as diagnostics write it: `phases[0].activities[1]`.
    pub fn path(&self) -> String {
        let mut path = format!("phases[{}]", self.position[0]);
        for p in &self.position[1..] {
            path.push_str(&format!(".activities[{p}]"));
        }
        path
    }

    pub fn is_phase(&self) -> bool {
        self.ancestors.is_empty()
    }

    /// The activities beside it it comes after, as its `needs` names them, with their
    /// number, in YAML order; none for a phase, whose `needs` order the flow instead.
    pub fn after(&self) -> Vec<(String, &'a Work)> {
        let Some(parent) = self.parent() else {
            return Vec::new();
        };
        let prefix = &self.position[..self.position.len() - 1];
        parent
            .activities
            .iter()
            .enumerate()
            .filter(|(_, sibling)| self.work.needs.contains(&sibling.key))
            .map(|(index, sibling)| {
                let number = prefix
                    .iter()
                    .chain([&index])
                    .map(|p| (p + 1).to_string())
                    .collect::<Vec<_>>()
                    .join(".");
                (number, &sibling.work)
            })
            .collect()
    }

    /// The work just above it; none for a phase.
    pub fn parent(&self) -> Option<&'a Work> {
        self.ancestors.last().copied()
    }
}

/// `by: role` or `by: [role, other]`, as `agent:` accepts one reference or a list.
fn one_or_many<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(String),
        Many(Vec<String>),
    }
    Ok(match OneOrMany::deserialize(deserializer)? {
        OneOrMany::One(one) => vec![one],
        OneOrMany::Many(many) => many,
    })
}

fn yes() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

/// Work inside a phase or inside another activity.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Activity {
    #[serde(flatten)]
    pub work: Work,
    /// Owed by its parent; an optional activity nobody started is not.
    #[serde(default = "yes", skip_serializing_if = "is_true")]
    pub required: bool,
}

/// An activity is a work owed or not by its parent: its work fields read through it.
impl std::ops::Deref for Activity {
    type Target = Work;

    fn deref(&self) -> &Work {
        &self.work
    }
}

/// `agent: team/a` or `agent: [team/a, project/b]`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum AgentRefs {
    One(String),
    Many(Vec<String>),
}

impl AgentRefs {
    pub fn refs(&self) -> Vec<&str> {
        match self {
            Self::One(one) => vec![one.as_str()],
            Self::Many(many) => many.iter().map(String::as_str).collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Deliverable {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Completion {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub criteria: Vec<String>,
    /// Final deliverables: deliverable or expected document keys.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<String>,
}

impl ProcessDefinition {
    /// Every phase and activity, depth first in YAML order: a phase, then its
    /// activities, each followed by its own.
    pub fn work(&self) -> Vec<WorkItem<'_>> {
        fn below<'a>(
            out: &mut Vec<WorkItem<'a>>,
            phase: &'a Phase,
            parent: &WorkItem<'a>,
            activities: &'a [Activity],
        ) {
            for (index, activity) in activities.iter().enumerate() {
                let mut position = parent.position.clone();
                position.push(index);
                let mut ancestors = parent.ancestors.clone();
                ancestors.push(parent.work);
                let item = WorkItem {
                    position,
                    phase,
                    work: &activity.work,
                    ancestors,
                    required: parent.required && activity.required,
                };
                out.push(item.clone());
                below(out, phase, &item, &activity.activities);
            }
        }
        let mut out = Vec::new();
        for (index, phase) in self.phases.iter().enumerate() {
            let item = WorkItem {
                position: vec![index],
                phase,
                work: &phase.work,
                ancestors: Vec::new(),
                required: true,
            };
            out.push(item.clone());
            below(&mut out, phase, &item, &phase.activities);
        }
        out
    }

    /// The phases and activities without activities of their own: the work people
    /// finish, skip or reopen, and the only one that produces deliverables.
    pub fn leaves(&self) -> impl Iterator<Item = WorkItem<'_>> {
        self.work().into_iter().filter(|item| item.work.is_leaf())
    }

    /// A phase or an activity at any depth, by key.
    pub fn work_item(&self, key: &str) -> Option<WorkItem<'_>> {
        self.work().into_iter().find(|item| item.work.key == key)
    }

    pub fn phase(&self, key: &str) -> Option<&Phase> {
        self.phases.iter().find(|phase| phase.key == key)
    }

    pub fn checkpoint(&self, key: &str) -> Option<&Checkpoint> {
        self.checkpoints
            .iter()
            .find(|checkpoint| checkpoint.key == key)
    }

    pub fn role(&self, key: &str) -> Option<&ProcessRole> {
        self.roles.iter().find(|role| role.key == key)
    }

    /// What a phase or checkpoint waits for; nothing for an unknown key.
    pub fn needs_of(&self, key: &str) -> &[String] {
        self.phase(key)
            .map(|phase| phase.needs.as_slice())
            .or_else(|| self.checkpoint(key).map(|c| c.needs.as_slice()))
            .unwrap_or_default()
    }

    /// Every producer of deliverables: the leaves in process order, then the
    /// checkpoints.
    pub fn producers(&self) -> impl Iterator<Item = Producer<'_>> {
        self.leaves()
            .map(Producer::Work)
            .chain(self.checkpoints.iter().map(Producer::Checkpoint))
    }

    /// Every deliverable, with what produces it.
    pub fn deliverables(&self) -> impl Iterator<Item = (Producer<'_>, &Deliverable)> {
        self.producers().flat_map(|producer| {
            producer
                .deliverables()
                .iter()
                .map(move |d| (producer.clone(), d))
        })
    }

    /// The leaf or checkpoint producing a deliverable.
    pub fn producer(&self, deliverable: &str) -> Option<Producer<'_>> {
        self.deliverables()
            .find(|(_, d)| d.key == deliverable)
            .map(|(producer, _)| producer)
    }

    /// The name people know a deliverable or expected document by; its key when unknown.
    pub fn document_name<'a>(&'a self, key: &'a str) -> &'a str {
        self.deliverables()
            .find(|(_, d)| d.key == key)
            .map(|(_, d)| d.name.as_str())
            .or_else(|| {
                self.expected
                    .iter()
                    .find(|e| e.key == key)
                    .map(|e| e.name.as_str())
            })
            .map_or(key, str::trim)
    }

    /// Roles that decide at a checkpoint; their decisions wait while no one holds them.
    pub fn deciding_roles(&self) -> std::collections::BTreeSet<&str> {
        self.checkpoints
            .iter()
            .flat_map(|checkpoint| checkpoint.by.iter().map(String::as_str))
            .collect()
    }

    /// Phases and checkpoints reachable upstream through `needs`, excluding `key`.
    pub fn upstream(&self, key: &str) -> std::collections::BTreeSet<String> {
        let mut found = std::collections::BTreeSet::new();
        let mut frontier = vec![key.to_owned()];
        while let Some(current) = frontier.pop() {
            for need in self.needs_of(&current) {
                if found.insert(need.clone()) {
                    frontier.push(need.clone());
                }
            }
        }
        found.remove(key);
        found
    }

    /// What produces the deliverables a leaf works from when it declares no `inputs`:
    /// the other leaves of its phase, whatever their depth, those of every phase it
    /// comes after through `needs`, directly or not, and the checkpoints on the way, in
    /// process order. Never the leaf itself: its own deliverables are its output.
    pub fn upstream_producers<'a>(
        &'a self,
        leaf: &WorkItem<'a>,
    ) -> impl Iterator<Item = Producer<'a>> + 'a {
        let upstream = self.upstream(&leaf.phase.key);
        let (phase, key) = (leaf.phase.key.as_str(), leaf.work.key.as_str());
        self.producers().filter(move |producer| match producer {
            Producer::Work(item) if item.phase.key == phase => item.work.key != key,
            other => upstream.contains(other.step()),
        })
    }

    /// Every agent reference of a phase or an activity, with its YAML path.
    pub fn agent_refs(&self) -> Vec<(String, &str)> {
        let mut refs = Vec::new();
        for item in self.work() {
            let path = item.path();
            match &item.work.agent {
                Some(AgentRefs::One(one)) => refs.push((format!("{path}.agent"), one.as_str())),
                Some(AgentRefs::Many(many)) => {
                    for (i, one) in many.iter().enumerate() {
                        refs.push((format!("{path}.agent[{i}]"), one.as_str()));
                    }
                }
                None => {}
            }
        }
        refs
    }
}
