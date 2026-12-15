//! One-way upgrades of stored processes to the current formalism, in steps run in
//! order. Phases and activities once held a short `context`, which no reader used: it
//! is `guidance` now, the full know-how, and only the key is renamed. Before
//! checkpoints stood on their own, a phase's `gate` becomes a top-level
//! checkpoint that needs that phase, and the phases that needed the phase need the
//! checkpoint instead. Before checkpoints were the only recorded decisions, activities
//! lose their `review_by` and the process its `completion.by`, and the state its
//! validations. Texts are edited in place, so comments and layout elsewhere stay.
//! Removable once no database holds a `context`, a `gate`, a `review_by` or a
//! validation.

use oneyaml::{Document, NodeRef};
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::model::ProcessDefinition;
use super::parse::settings;

/// The text with the `context` of its phases and activities, at any depth, renamed
/// `guidance`, or none when none has one or the text cannot be read. Only the key's
/// characters change: values, comments and layout stay byte for byte. An item already
/// holding a `guidance` keeps both keys, for its author to merge.
pub fn upgrade_guidance(yaml: &str) -> Option<String> {
    fn collect(node: NodeRef<'_>, keys: &mut Vec<std::ops::Range<usize>>) {
        let Some(mapping) = node.as_mapping() else {
            return;
        };
        let named = |name: &str| {
            mapping
                .iter()
                .find(|(key, _)| key.as_str().as_deref() == Some(name))
        };
        if let Some((key, _)) = named("context")
            && named("guidance").is_none()
        {
            let span = key.span();
            keys.push(span.start..span.end);
        }
        if let Some((_, activities)) = named("activities")
            && let Some(list) = activities.as_sequence()
        {
            for activity in list.iter() {
                collect(activity, keys);
            }
        }
    }
    let document = Document::parse_with(yaml, &settings()).ok()?;
    let mut keys = Vec::new();
    for phase in document.get_path("phases")?.as_sequence()?.iter() {
        collect(phase, &mut keys);
    }
    if keys.is_empty() {
        return None;
    }
    let mut upgraded = yaml.to_owned();
    keys.sort_by_key(|range| std::cmp::Reverse(range.start));
    for range in keys {
        // The key as written, plain or quoted: its word changes, its quotes stay.
        let written = &upgraded[range.clone()];
        let at = range.start + written.find("context")?;
        upgraded.replace_range(at..at + "context".len(), "guidance");
    }
    Document::parse_with(&upgraded, &settings()).ok()?;
    Some(upgraded)
}

/// A phase's gate, now the checkpoint `checkpoint`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MovedGate {
    pub phase: String,
    pub checkpoint: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GateUpgrade {
    pub yaml: String,
    pub moved: Vec<MovedGate>,
}

/// The upgraded text, or none when there is no gate to move or the text cannot be
/// read: an unreadable draft stays as its author left it.
pub fn upgrade_gates(yaml: &str) -> Option<GateUpgrade> {
    let root: Value = oneyaml::from_str_with(yaml, &settings()).ok()?;
    let phases = root.get("phases")?.as_array()?;
    // A text already listing checkpoints keeps them: the moved gates come after.
    let existing = root.get("checkpoints").and_then(Value::as_array);
    let mut taken: Vec<String> = phases
        .iter()
        .chain(existing.into_iter().flatten())
        .filter_map(|p| p.get("key")?.as_str().map(str::to_owned))
        .collect();
    let mut moved = Vec::new();
    let mut checkpoints = Vec::new();
    for phase in phases {
        let (Some(key), Some(gate)) = (
            phase.get("key").and_then(Value::as_str),
            phase.get("gate").and_then(Value::as_object),
        ) else {
            continue;
        };
        let checkpoint = unique(&format!("{key}_checkpoint"), &taken);
        taken.push(checkpoint.clone());
        checkpoints.push(checkpoint_of(&checkpoint, key, gate));
        moved.push(MovedGate {
            phase: key.to_owned(),
            checkpoint,
        });
    }
    if moved.is_empty() {
        return None;
    }
    let mut document = Document::parse_with(yaml, &settings()).ok()?;
    for (p, phase) in phases.iter().enumerate() {
        if phase.get("gate").is_some() {
            drop(
                document
                    .remove_path(format!("phases[{p}].gate").as_str())
                    .ok()?,
            );
        }
        let needs = phase.get("needs").and_then(Value::as_array);
        for (n, need) in needs.into_iter().flatten().enumerate() {
            if let Some(gate) = moved
                .iter()
                .find(|m| Some(m.phase.as_str()) == need.as_str())
            {
                document
                    .set_path(format!("phases[{p}].needs[{n}]").as_str(), &gate.checkpoint)
                    .ok()?;
            }
        }
    }
    match existing {
        Some(list) => {
            let mut node = document.get_path_mut("checkpoints").ok()?;
            for (i, checkpoint) in checkpoints.iter().enumerate() {
                node.insert_at(list.len() + i, checkpoint).ok()?;
            }
        }
        None => {
            document.set_path("checkpoints", &checkpoints).ok()?;
        }
    }
    Some(GateUpgrade {
        yaml: document.to_string(),
        moved,
    })
}

/// `wanted`, numbered when taken, within the 64 characters of a key.
fn unique(wanted: &str, taken: &[String]) -> String {
    // Keys are ASCII: cutting at a byte is cutting at a character.
    let wanted = &wanted[..wanted.len().min(60)];
    let mut candidate = wanted.to_owned();
    let mut n = 2;
    while taken.contains(&candidate) {
        candidate = format!("{wanted}_{n}");
        n += 1;
    }
    candidate
}

/// `gate: {type, by, criteria, requires}` as a checkpoint. The formalism with gates
/// was only written in French, so are the names: "Go / No-Go" for a `go_no_go` gate,
/// "Validation de la phase" otherwise. Every gate becomes a checkpoint, approval gates
/// included: the role that validated the phase now decides after it.
fn checkpoint_of(key: &str, phase: &str, gate: &Map<String, Value>) -> UpgradedCheckpoint {
    let name = match gate.get("type").and_then(Value::as_str) {
        Some("go_no_go") => "Go / No-Go",
        _ => "Validation de la phase",
    };
    UpgradedCheckpoint {
        key: key.to_owned(),
        name: name.to_owned(),
        needs: vec![phase.to_owned()],
        by: gate.get("by").cloned(),
        criteria: gate.get("criteria").cloned(),
        requires: gate.get("requires").cloned(),
    }
}

/// A checkpoint in the order people read it: key and name first.
#[derive(Serialize)]
struct UpgradedCheckpoint {
    key: String,
    name: String,
    needs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    by: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    criteria: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    requires: Option<Value>,
}

/// Who decided at a gate, read from the journal: the person, the day `YYYY-MM-DD` and
/// their comment. The caller falls back on the instance's author and last change.
#[derive(Clone, Debug)]
pub struct GateDecision {
    pub recorded_by: String,
    pub decided_on: String,
    pub comment: Option<String>,
}

/// The instance state matching the upgraded text: a gated phase validated, decided
/// Go or No-Go stays validated, and its checkpoint holds the decision with its record.
/// A skipped gated phase stays skipped and its checkpoint records a Go by whoever
/// skipped it: the phases after it had already opened, and keep going.
pub fn upgrade_gate_state(
    state: &Value,
    moved: &[MovedGate],
    recorded: impl Fn(&str) -> GateDecision,
) -> Value {
    let mut next = state.clone();
    for gate in moved {
        let decision = state
            .pointer(&format!("/phases/{}/decision", gate.phase))
            .and_then(Value::as_str);
        let (outcome, phase) = match decision {
            Some("validated" | "go") => ("go", "validated"),
            Some("no_go") => ("no_go", "validated"),
            Some("skipped") => ("go", "skipped"),
            _ => continue,
        };
        let decided = recorded(&gate.phase);
        let record = json!({
            "recorded_by": decided.recorded_by,
            "decided_on": decided.decided_on,
            "conditions": null,
            "comment": decided.comment,
        });
        next["phases"][&gate.phase] = json!({ "decision": phase });
        if !next.get("checkpoints").is_some_and(Value::is_object) {
            next["checkpoints"] = json!({});
        }
        next["checkpoints"][&gate.checkpoint] = json!({ "decision": outcome, "record": record });
    }
    next
}

/// The text without `review_by` on its activities nor `completion.by`, or none when it
/// has neither or cannot be read: an unreadable draft stays as its author left it.
pub fn upgrade_reviews(yaml: &str) -> Option<String> {
    let root: Value = oneyaml::from_str_with(yaml, &settings()).ok()?;
    let mut paths = Vec::new();
    let phases = root.get("phases").and_then(Value::as_array);
    for (p, phase) in phases.into_iter().flatten().enumerate() {
        let activities = phase.get("activities").and_then(Value::as_array);
        for (a, activity) in activities.into_iter().flatten().enumerate() {
            if activity.get("review_by").is_some() {
                paths.push(format!("phases[{p}].activities[{a}].review_by"));
            }
        }
    }
    // A completion holding only its validating role goes with it.
    if let Some(completion) = root.get("completion").and_then(Value::as_object)
        && completion.contains_key("by")
    {
        paths.push(if completion.len() == 1 {
            "completion".to_owned()
        } else {
            "completion.by".to_owned()
        });
    }
    if paths.is_empty() {
        return None;
    }
    let mut document = Document::parse_with(yaml, &settings()).ok()?;
    for path in paths {
        drop(document.remove_path(path.as_str()).ok()?);
    }
    Some(document.to_string())
}

/// The state matching the upgraded text, or none when it holds no validation. Done
/// activities stay done, whether validated or awaiting it. A decided phase, validated
/// or skipped, no longer is a fact: what it left undone is skipped, so it still reads
/// done. A completed process needs nothing more.
pub fn upgrade_review_state(def: &ProcessDefinition, state: &Value) -> Option<Value> {
    let validated = state
        .get("activities")
        .and_then(Value::as_object)
        .is_some_and(|all| all.values().any(|a| a.get("validated_by").is_some()));
    if !validated && state.get("phases").is_none() && state.get("completion").is_none() {
        return None;
    }
    let mut next = state.clone();
    let object = next.as_object_mut()?;
    let decided: Vec<&str> = state
        .get("phases")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(_, phase)| phase.get("decision").is_some_and(|d| !d.is_null()))
        .map(|(key, _)| key.as_str())
        .collect();
    object.remove("phases");
    object.remove("completion");
    if !object.get("activities").is_some_and(Value::is_object) {
        object.insert("activities".into(), json!({}));
    }
    let activities = object.get_mut("activities")?.as_object_mut()?;
    for activity in activities.values_mut() {
        if let Some(activity) = activity.as_object_mut() {
            activity.remove("validated_by");
        }
    }
    for phase in def
        .phases
        .iter()
        .filter(|p| decided.contains(&p.key.as_str()))
    {
        for activity in &phase.activities {
            let status = activities
                .get(&activity.key)
                .and_then(|a| a.get("status"))
                .and_then(Value::as_str);
            if !matches!(status, Some("done" | "skipped")) {
                activities.insert(activity.key.clone(), json!({ "status": "skipped" }));
            }
        }
    }
    Some(next)
}
