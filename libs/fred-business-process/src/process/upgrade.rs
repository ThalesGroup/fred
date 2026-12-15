//! One-way upgrade of processes written before checkpoints stood on their own: a
//! phase's `gate` becomes a top-level checkpoint that needs that phase, and the
//! phases that needed the phase need the checkpoint instead. The text is edited in
//! place, so comments and layout elsewhere stay. Removable once no database holds a
//! `gate`.

use oneyaml::Document;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::parse::settings;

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
            "participants": [],
            "comment": decided.comment,
            "minutes_document_id": null,
        });
        next["phases"][&gate.phase] = json!({ "decision": phase });
        if !next.get("checkpoints").is_some_and(Value::is_object) {
            next["checkpoints"] = json!({});
        }
        next["checkpoints"][&gate.checkpoint] = json!({ "decision": outcome, "record": record });
    }
    next
}
