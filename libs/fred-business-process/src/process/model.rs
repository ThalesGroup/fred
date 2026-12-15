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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Phase {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Phase or checkpoint keys this phase comes after: they order the flow and give it
    /// its implicit inputs. A phase never waits for another phase; a checkpoint it comes
    /// after, directly or through other phases, locks it until decided Go.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub needs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    pub activities: Vec<Activity>,
}

/// A decision point of its own between phases: a committee decides Go, Go with
/// conditions or No-Go on the work of the phases it needs, and one person records the
/// decision on its behalf, whenever the committee meets. The phases after it, directly
/// or through other phases, stay locked until it is decided Go or Go with conditions; a
/// No-Go stops the process and keeps them locked. Nothing else waits for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Checkpoint {
    /// Unique across phases and checkpoints: both are `needs` targets.
    pub key: String,
    /// What people call the decision, e.g. "Comité d'engagement".
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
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

/// What produces a deliverable: an activity of a phase, or a checkpoint.
#[derive(Clone, Copy, Debug)]
pub enum Producer<'a> {
    Activity(&'a Phase, &'a Activity),
    Checkpoint(&'a Checkpoint),
}

impl<'a> Producer<'a> {
    /// The phase or checkpoint `needs` orders it by.
    pub fn step(&self) -> &'a str {
        match self {
            Self::Activity(phase, _) => &phase.key,
            Self::Checkpoint(checkpoint) => &checkpoint.key,
        }
    }

    pub fn deliverables(&self) -> &'a [Deliverable] {
        match self {
            Self::Activity(_, activity) => &activity.deliverables,
            Self::Checkpoint(checkpoint) => &checkpoint.deliverables,
        }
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Activity {
    pub key: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentRefs>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<Deliverable>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub updates: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    #[serde(default = "yes", skip_serializing_if = "is_true")]
    pub required: bool,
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
    pub fn activities(&self) -> impl Iterator<Item = (&Phase, &Activity)> {
        self.phases
            .iter()
            .flat_map(|phase| phase.activities.iter().map(move |a| (phase, a)))
    }

    pub fn phase(&self, key: &str) -> Option<&Phase> {
        self.phases.iter().find(|phase| phase.key == key)
    }

    pub fn checkpoint(&self, key: &str) -> Option<&Checkpoint> {
        self.checkpoints
            .iter()
            .find(|checkpoint| checkpoint.key == key)
    }

    /// What a phase or checkpoint waits for; nothing for an unknown key.
    pub fn needs_of(&self, key: &str) -> &[String] {
        self.phase(key)
            .map(|phase| phase.needs.as_slice())
            .or_else(|| self.checkpoint(key).map(|c| c.needs.as_slice()))
            .unwrap_or_default()
    }

    pub fn activity(&self, key: &str) -> Option<(&Phase, &Activity)> {
        self.activities().find(|(_, a)| a.key == key)
    }

    /// Every producer of deliverables: the activities in process order, then the
    /// checkpoints.
    pub fn producers(&self) -> impl Iterator<Item = Producer<'_>> {
        self.activities()
            .map(|(phase, activity)| Producer::Activity(phase, activity))
            .chain(self.checkpoints.iter().map(Producer::Checkpoint))
    }

    /// Every deliverable, with what produces it.
    pub fn deliverables(&self) -> impl Iterator<Item = (Producer<'_>, &Deliverable)> {
        self.producers()
            .flat_map(|producer| producer.deliverables().iter().map(move |d| (producer, d)))
    }

    /// The activity or checkpoint producing a deliverable.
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

    /// What produces the deliverables an activity works from when it declares no
    /// `inputs`: the other activities of its phase, those of every phase it comes after
    /// through `needs`, directly or not, and the checkpoints on the way, in process order.
    pub fn upstream_producers<'a>(
        &'a self,
        phase: &'a Phase,
        activity: &'a str,
    ) -> impl Iterator<Item = Producer<'a>> + 'a {
        let upstream = self.upstream(&phase.key);
        self.producers().filter(move |producer| match producer {
            Producer::Activity(p, a) if p.key == phase.key => a.key != activity,
            other => upstream.contains(other.step()),
        })
    }

    /// Every agent reference of an activity, with its YAML path.
    pub fn agent_refs(&self) -> Vec<(String, &str)> {
        let mut refs = Vec::new();
        for (p, phase) in self.phases.iter().enumerate() {
            for (a, activity) in phase.activities.iter().enumerate() {
                match &activity.agent {
                    Some(AgentRefs::One(one)) => {
                        refs.push((format!("phases[{p}].activities[{a}].agent"), one.as_str()));
                    }
                    Some(AgentRefs::Many(many)) => {
                        for (i, one) in many.iter().enumerate() {
                            refs.push((
                                format!("phases[{p}].activities[{a}].agent[{i}]"),
                                one.as_str(),
                            ));
                        }
                    }
                    None => {}
                }
            }
        }
        refs
    }
}
