//! Targeted edits of a process draft by key path (set, add, remove, move), applied
//! to the YAML text itself: order, layout and comments of untouched entries stay.
//! An edit is refused only when the text cannot be read, a path names nothing, or
//! the result holds an unknown key; otherwise it is kept, with its diagnostics.

use oneyaml::{Document, NodeKind, NodeRef, Path, PathSegment};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::{Checkpoint, ProcessDefinition};
use super::parse::{
    MAX_TOTAL_CHARS, ProcessReport, ProcessScope, closest, parse_process, settings,
};
use super::references::{self, Added, Batch, ReferenceChange, Repointed};
use super::summary::{DraftChanges, describe};

/// At most this many operations per call.
pub const MAX_OPERATIONS: usize = 100;

/// The process format, as a writer of process YAML needs it. Rules are enforced by
/// the parser; this text only guides.
pub const FORMAT_REFERENCE: &str = "\
Process YAML, schema 2. Every `key` is English snake_case (a-z, 0-9, _ or -, at most 64); \
phase, checkpoint and activity keys are unique across the whole process, other keys in \
their list. Names, descriptions, guidance and criteria are written in the team's language.

schema: 2
key: bid_response                  # the process key
name: Réponse à appel d'offres
description: ...                   # optional, 1000 characters at most
guidance: |                        # optional Markdown, 20000 characters at most: what applies
  ...                              # to the whole process
roles:                             # at least one; who owns, contributes to and decides
  - key: bid_manager
    name: Chef d'offre
    description: ...               # optional, short
    guidance: ...                  # optional Markdown: responsibilities, who does what
priorities:                        # optional, ordered display levels, never dependencies
  - { key: high, name: Haute, color: '#b42318' }  # unique name and quoted #RRGGBB
expected:                          # optional: documents the project brings
  - { key: tender_file, name: Dossier de consultation }
agents:                            # optional: agents the process creates in a project
  - key: tender_analyst
    name: Analyste DCE
    mission: One sentence shown when a person confirms the creation.
    brief: ...                     # one paragraph, 4000 characters at most: role and phases,
                                   # inputs, deliverables and their form, tone and constraints,
                                   # who uses it, main risks; the agent is written from it
    instructions: ...              # optional override of the written instructions, 8000 at most
  - key: reviewer                  # or an existing team agent, added to the project instead
    name: Relecteur                # of creating one; never with a brief
    mission: ...
    team_agent: legal-reviewer     # the team agent's logical name
phases:                            # at least one, 30 at most
  - key: qualification
    name: Qualification
    description: ...               # optional, the short text of its card
    guidance: |                    # optional Markdown, 20000 characters at most: the full
      ...                          # know-how (expectations, pitfalls, quality criteria)
    owner: bid_manager             # optional role key in charge
    contributors: [expert]         # optional role keys taking part
    needs: [other_phase]           # optional: phases or checkpoints it comes after (no cycle)
    optional: true                 # optional, default false
    activities:                    # optional, 30 at most, at least one required
      - key: analyse_tender
        name: Analyser le DCE
        priority: high             # optional priority key on any phase or activity
        description: ...
        guidance: ...
        owner: bid_manager
        contributors: [expert]
        agent: team/analyst        # or a list; organization/, team/, project/ or process/<agents key>
        inputs: [expected:tender_file, deliverable:summary]   # optional, see below
        deliverables:
          - { key: summary, name: Synthèse }
        required: false            # optional, default true
      - key: risks
        name: Analyser les risques
        needs: [analyse_tender]    # optional: activities or checkpoints beside it (same
                                   # parent) it comes after; an activity is a meant order,
                                   # a checkpoint locks it until decided Go
      - key: solution
        name: Solution technique   # an activity may hold activities, one level deeper
        needs: [bid_kickoff]
        activities:                # at most: phase 1 > activity 1.2 > activity 1.2.1
          - { key: architecture, name: Architecture, deliverables: [{ key: archi, name: Dossier d'architecture }] }
    checkpoints:                   # optional, on a phase or activity with activities:
      - key: bid_kickoff           # decision points between its activities, same fields
        name: Lancement de l'offre # as the checkpoints between phases below
        needs: [risks]             # activities or checkpoints beside it, at least one
        by: bid_manager
  - key: submission                # a phase without activities is worked on itself: it takes
    name: Dépôt                    # the activity fields (agent, inputs, deliverables...)
    needs: [commitment_review]
    deliverables:
      - { key: receipt, name: Accusé de dépôt }
checkpoints:                       # optional: decision points between phases
  - key: commitment_review
    name: Comité d'engagement      # a committee decides Go, Go with conditions or No-Go
    description: ...               # optional
    guidance: ...                  # optional Markdown: how the committee prepares and decides
    needs: [qualification]         # what it comes after, at least one: phases, or checkpoints
                                   # between phases for decisions in a row
    by: [bid_manager, sales_director]  # deciding role keys, one or a list; absent:
                                   # any member who can write
    criteria: [Budget validé]
    requires: [summary]            # documents presented to it: expected documents, or
                                   # deliverables of required work of phases it needs
                                   # (or of an earlier checkpoint)
    deliverables:                  # optional: what the decision produces, e.g. its minutes
      - { key: commitment_minutes, name: Compte rendu du comité }
completion:                        # optional
  criteria: [...]
  deliverables: [summary]          # the final deliverables

`description` is the short text of a card; `guidance` holds the know-how an agent and a \
person read when working on the element. Work nests: a phase holds activities, an \
activity may hold activities, two levels at most below a phase; numbers follow the \
order (phase 1, activity 1.2, activity 1.2.1). Activities of one parent run in \
parallel unless `needs` names the activities beside them they come after: write steps \
the person describes in order as a chain of `needs`, the earlier step first; this \
order guides and never locks. Work without activities is a leaf: any \
member who can write finishes, skips or reopens it, and only a leaf has an agent, \
inputs and deliverables. Work with activities reads its status from them and \
owes at least one required activity; a phase is done once the activities it owes are. \
`needs` orders the phases and gives a leaf its inputs; a phase never waits for another \
phase. A phase or an activity with activities may declare `checkpoints` between them: \
the same decision as a checkpoint between phases, one level down. Their `needs` name \
activities or checkpoints beside them, and an activity beside them that names one in its `needs` stays \
locked, with its own activities, until it is decided Go; a parent is done once its \
activities and its checkpoints are. Without `inputs`, a leaf works from every expected document and every \
deliverable upstream (the other work of its phase at any depth, the phases it comes \
after, the checkpoints on the way, between phases or between activities before it): the deliverables of the first work evolve into the \
final ones. Leave `inputs` out unless the person wants a leaf to require or narrow its \
documents; the first activities usually name the documents the project brings. A \
declared input refers to a deliverable produced upstream, an expected document, or in a \
project `document:<uuid>`. Checkpoints are the only decisions the process records, and \
the only thing that waits: propose one where a committee decides whether the work goes \
on, possibly over several parallel phases at once (one checkpoint needing them all). \
The phases after it, directly or through other phases, stay locked with all their work \
until it is decided Go or Go with conditions; a No-Go stops the process. Decisions in \
a row are checkpoints that need the one before them: each is decided once the ones it \
comes after are decided Go. A checkpoint's \
own deliverables (its minutes, a decision note) are filed and linked like a leaf's and \
are inputs of the phases after it. A review that only records its minutes is no \
checkpoint: it is an activity named like the meeting, whose deliverable is the minutes; \
a committee inside a phase that decides whether the next activities go on is a \
checkpoint between them. Text values hold no \
template markers ({{, {%, ${).

People designate a phase or an activity by the number they see (phase 3, activity \
3.1, activity 3.1.2, from the order of the text) or by its name, and a checkpoint by \
its name: find it in the `outline`, which gives each one's number, name and path.

Operations (edit_process): a path is a key path from the root. List items are named \
by their key (phases.qualification.activities.analyse_tender.name), by their text in a \
list of references (phases.chiffrage.needs.qualification), or by position from 0 \
(phases[0].activities[1]): write a position only as a diagnostic gives it.
- {op: set, path, value}: sets a field, creating it when missing. Setting the key \
of a phase, activity or checkpoint renames it: the `needs` beside it follow.
- {op: add, path, value, before?}: adds an item to a list (created when missing), \
before the item `before` names, or at the end.
- {op: remove, path}: removes a field or a list item. What came after a removed \
phase, activity or checkpoint comes after what it came after, and references to its \
deliverables are dropped.
- {op: move, path, to?, before?}: moves a list item with its comments into the list \
`to` (default: its own list), before the item `before` names, or at the end. Moved \
to another parent, what came after it there comes after what it came after, and it \
keeps only the `needs` beside it.
- {op: add_checkpoint, after, before?, value}: adds a checkpoint right after the \
phase, activity or checkpoint at `after`, at its level: it needs it. `before` lists \
the work or checkpoints beside it, by key or path, that come after the checkpoint (a \
checkpoint between X and Y: after X, before [Y]); without it, the work that came \
after X does, and after a checkpoint X, the checkpoints that came after X too. `value` \
holds its fields (name, by, criteria, requires...); its key is made when absent.
Whatever the operations, an edit fixes the references they leave dangling, once for \
the whole batch, and lists them in `changes.references`.
";

/// One change to a process draft. A path is a key path from the root: list items
/// are named by their `key` (`phases.chiffrage.activities.bpu.name`), by their
/// text for a list of references (`phases.depot.needs.memoire`), or by position
/// (`phases[2].activities[0]`, as in diagnostics).
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, ToSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProcessOperation {
    /// Sets the value at `path`; a missing field is created.
    Set {
        path: String,
        #[schema(value_type = Object)]
        value: serde_json::Value,
    },
    /// Adds `value` to the list at `path` (created when missing), before the item
    /// `before` names, or at the end.
    Add {
        path: String,
        #[schema(value_type = Object)]
        value: serde_json::Value,
        #[serde(default)]
        before: Option<String>,
    },
    /// Removes the field or list item at `path`.
    Remove { path: String },
    /// Moves the list item at `path`, with its comments, into the list `to`
    /// (default: its own list), before the item `before` names, or at the end.
    Move {
        path: String,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        before: Option<String>,
    },
    /// Adds a checkpoint right after the phase or activity at `after`, beside it: it
    /// needs that work. Without `before`, the work beside it that needed it needs the
    /// checkpoint instead; with `before`, the work it names beside it (by key) comes
    /// after the checkpoint, in place of that work when it named it. `value` holds
    /// its fields; its `needs` is set, its key made from the work's when absent.
    AddCheckpoint {
        after: String,
        #[serde(default)]
        before: Option<Vec<String>>,
        #[schema(value_type = Object)]
        value: serde_json::Value,
    },
}

/// Why nothing was written.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct EditRefusal {
    /// `unreadable_yaml`, `unknown_key`, `unknown_path`, `not_empty`, `invalid_operation`.
    pub rule: String,
    /// The path concerned; `.` for the document.
    pub path: String,
    pub message: String,
    /// Closest valid names, for an unknown path segment or key.
    pub suggestions: Vec<String>,
    /// Index of the refused operation, when one is.
    #[schema(required = true)]
    pub operation: Option<usize>,
}

#[derive(Debug)]
pub struct EditOutcome {
    pub yaml: String,
    pub report: ProcessReport,
    /// What the edit changed, for the person following the conversation.
    pub changes: DraftChanges,
}

fn refusal(rule: &str, path: &str, message: String) -> EditRefusal {
    EditRefusal {
        rule: rule.into(),
        path: if path.is_empty() {
            ".".into()
        } else {
            path.into()
        },
        message,
        suggestions: Vec::new(),
        operation: None,
    }
}

/// The text of a scalar, or the `key` field of a mapping: what names a list item.
fn item_name(node: NodeRef<'_>) -> Option<String> {
    match node.kind() {
        NodeKind::Scalar => node.as_str().map(|s| s.into_owned()),
        NodeKind::Mapping => node
            .get("key")
            .and_then(|key| key.as_str())
            .map(|s| s.into_owned()),
        _ => None,
    }
}

fn names(list: NodeRef<'_>) -> Vec<String> {
    list.as_sequence()
        .map(|seq| seq.iter().filter_map(item_name).collect())
        .unwrap_or_default()
}

/// The position a segment names in a list: an index, or the item so named.
fn position(list: NodeRef<'_>, segment: &PathSegment, at: &str) -> Result<usize, EditRefusal> {
    let len = list.as_sequence().map_or(0, |seq| seq.len());
    match segment {
        PathSegment::Index(index) if *index < len => Ok(*index),
        PathSegment::Index(index) => Err(refusal(
            "unknown_path",
            at,
            format!("The list has {len} items; there is no item {index}."),
        )),
        PathSegment::Key(name) => {
            let all = names(list);
            all.iter().position(|n| n == name).ok_or_else(|| {
                let mut error = refusal(
                    "unknown_path",
                    at,
                    format!("No item `{name}` in this list."),
                );
                error.suggestions = closest(name, all.iter().map(String::as_str));
                error
            })
        }
        _ => Err(refusal(
            "unknown_path",
            at,
            "Unsupported path segment.".into(),
        )),
    }
}

/// Resolves a key path to the positional path the document understands. Fields
/// that do not exist yet are kept as written: `set` creates them.
fn resolve(doc: &Document, path: &str) -> Result<Path, EditRefusal> {
    let parsed = Path::parse(path.trim()).map_err(|error| {
        refusal(
            "invalid_operation",
            path,
            format!("Unreadable path: {}.", error.reason()),
        )
    })?;
    let mut resolved = Path::new();
    for segment in parsed.segments() {
        let node = doc.get_path(&resolved);
        match node.map(NodeRef::kind) {
            Some(NodeKind::Sequence) => {
                let list = node.expect("checked above");
                resolved.push_index(position(list, segment, &resolved.to_string())?);
            }
            Some(NodeKind::Mapping) | None => match segment {
                PathSegment::Key(key) => resolved.push_key(key.clone()),
                _ => {
                    return Err(refusal(
                        "unknown_path",
                        &resolved.to_string(),
                        "This is not a list.".into(),
                    ));
                }
            },
            Some(_) => {
                return Err(refusal(
                    "unknown_path",
                    &resolved.to_string(),
                    "A plain value has no fields.".into(),
                ));
            }
        }
    }
    Ok(resolved)
}

fn existing<'d>(doc: &'d Document, path: &Path, written: &str) -> Result<NodeRef<'d>, EditRefusal> {
    doc.get_path(path).ok_or_else(|| {
        let mut error = refusal("unknown_path", written, "Nothing at this path.".into());
        let mut parent = path.clone();
        parent.pop();
        if let Some(PathSegment::Key(key)) = path.segments().last()
            && let Some(mapping) = doc.get_path(&parent).and_then(NodeRef::as_mapping)
        {
            let fields: Vec<String> = mapping
                .iter()
                .filter_map(|(k, _)| k.as_str().map(|s| s.into_owned()))
                .collect();
            error.suggestions = closest(key, fields.iter().map(String::as_str));
        }
        error
    })
}

fn list_index(
    doc: &Document,
    list: &Path,
    before: Option<&str>,
    written: &str,
) -> Result<usize, EditRefusal> {
    let node = doc.get_path(list);
    let len = node
        .and_then(NodeRef::as_sequence)
        .map_or(0, |seq| seq.len());
    match (before, node) {
        (None, _) => Ok(len),
        (Some(name), Some(node)) => {
            let segment = name
                .parse::<usize>()
                .map_or_else(|_| PathSegment::Key(name.into()), PathSegment::Index);
            position(node, &segment, written)
        }
        (Some(_), None) => Ok(0),
    }
}

fn edit_error(error: impl std::fmt::Display, path: &str) -> EditRefusal {
    refusal("invalid_operation", path, error.to_string())
}

/// Removes a list of activities, checkpoints or deliverables left empty: the work
/// reads the same without it.
fn drop_emptied(doc: &mut Document, list: &Path) -> Result<(), oneyaml::EditError> {
    let structural = matches!(
        list.segments().last(),
        Some(PathSegment::Key(field)) if ["activities", "checkpoints", "deliverables"].contains(&field.as_str())
    );
    let empty = doc
        .get_path(list)
        .and_then(NodeRef::as_sequence)
        .is_some_and(|seq| seq.is_empty());
    if structural && empty {
        drop(doc.remove_path(list)?);
    }
    Ok(())
}

/// Every `key` written anywhere: a new key is made unique against all of them.
fn taken_keys(node: NodeRef<'_>, out: &mut std::collections::HashSet<String>) {
    match node.kind() {
        NodeKind::Mapping => {
            for (key, value) in node.as_mapping().into_iter().flat_map(|m| m.iter()) {
                if key.as_str().as_deref() == Some("key")
                    && let Some(text) = value.as_str()
                {
                    out.insert(text.into_owned());
                }
                taken_keys(value, out);
            }
        }
        NodeKind::Sequence => {
            for item in node.as_sequence().into_iter().flat_map(|s| s.iter()) {
                taken_keys(item, out);
            }
        }
        _ => {}
    }
}

/// The positions in `beside` of the work `named`, by key or by path, for an added
/// checkpoint's `before`: work beside the one at `after`, never work it comes after.
fn named_followers(
    doc: &Document,
    beside: &[String],
    work_key: &str,
    named: &[String],
    after: &str,
) -> Result<Vec<usize>, EditRefusal> {
    let def = references::definition_of(doc);
    let upstream = def.as_ref().map(|def| {
        def.tree()
            .upstream(work_key)
            .iter()
            .map(|k| (*k).to_owned())
            .collect::<std::collections::HashSet<_>>()
    });
    // An entry is a key, or a path to the item like `after`.
    let key_of = |entry: &String| {
        resolve(doc, entry)
            .ok()
            .filter(|_| entry.contains(['.', '[']))
            .and_then(|path| doc.get_path(&path))
            .filter(|node| node.kind() == NodeKind::Mapping)
            .and_then(item_name)
            .unwrap_or_else(|| entry.clone())
    };
    let example = beside
        .iter()
        .find(|b| *b != work_key && !upstream.as_ref().is_some_and(|up| up.contains(*b)))
        .map_or_else(String::new, |b| format!(", e.g. `{b}`"));
    named
        .iter()
        .map(|entry| {
            let key = &key_of(entry);
            let Some(index) = beside.iter().position(|b| b == key && b != work_key) else {
                let mut error = refusal(
                    "invalid_operation",
                    after,
                    format!("`{entry}` is not beside `{work_key}`: `before` names, by key or by path, the work at its level that comes after the checkpoint{example}."),
                );
                error.suggestions =
                    closest(key, beside.iter().map(String::as_str).filter(|b| *b != work_key));
                return Err(error);
            };
            if upstream.as_ref().is_some_and(|up| up.contains(key)) {
                return Err(refusal(
                    "invalid_operation",
                    after,
                    format!("`{work_key}` comes after `{key}`: `{key}` cannot come after a checkpoint on `{work_key}`."),
                ));
            }
            Ok(index)
        })
        .collect()
}

/// The editor's "add a checkpoint after": see [`ProcessOperation::AddCheckpoint`].
fn add_checkpoint(
    doc: &mut Document,
    after: &str,
    before: Option<&[String]>,
    value: &serde_json::Value,
    batch: &mut Batch,
) -> Result<(), EditRefusal> {
    let target = resolve(doc, after)?;
    let work = existing(doc, &target, after)?;
    let mut list = target.clone();
    let placed = matches!(list.pop(), Some(PathSegment::Index(_)))
        && matches!(list.segments().last(), Some(PathSegment::Key(field)) if matches!(field.as_str(), "phases" | "activities" | "checkpoints"));
    let after_checkpoint =
        matches!(list.segments().last(), Some(PathSegment::Key(field)) if field == "checkpoints");
    let work_key = item_name(work).filter(|_| placed && work.kind() == NodeKind::Mapping);
    let Some(work_key) = work_key else {
        return Err(refusal(
            "invalid_operation",
            after,
            "A checkpoint comes after a phase, an activity or a checkpoint.".into(),
        ));
    };
    let mut holder = list.clone();
    holder.pop();
    let mut works = holder.clone();
    works.push_key(if holder.is_empty() {
        "phases"
    } else {
        "activities"
    });
    let mut checkpoints = holder.clone();
    checkpoints.push_key("checkpoints");
    let Some(mut fields) = value.as_object().cloned() else {
        return Err(refusal(
            "invalid_operation",
            after,
            "Give the checkpoint's fields as an object.".into(),
        ));
    };
    let key = match fields.get("key").and_then(serde_json::Value::as_str) {
        Some(key) => key.to_owned(),
        None => {
            let mut taken = std::collections::HashSet::new();
            if let Some(root) = doc.get_path(Path::new()) {
                taken_keys(root, &mut taken);
            }
            // Keys are at most 64 characters: room is kept for `_review_<n>`.
            let base: String = work_key.chars().take(MAX_KEY_CHARS - 10).collect();
            let base = base.trim_end_matches(['_', '-']);
            let mut key = format!("{base}_review");
            let mut n = 2;
            while taken.contains(&key) {
                key = format!("{base}_review_{n}");
                n += 1;
            }
            key
        }
    };
    fields.insert("key".into(), key.clone().into());
    fields.insert("needs".into(), serde_json::json!([work_key]));
    let checkpoint: Checkpoint = serde_json::from_value(serde_json::Value::Object(fields))
        .map_err(|e| {
            let message = e.to_string();
            match message
                .strip_prefix("unknown field `")
                .and_then(|rest| rest.split('`').next())
            {
                Some(field) => {
                    let mut error = refusal(
                        "unknown_key",
                        after,
                        format!("A checkpoint has no field `{field}`."),
                    );
                    error.suggestions = closest(field, CHECKPOINT_FIELDS.iter().copied());
                    error
                }
                None => refusal(
                    "invalid_operation",
                    after,
                    format!("Unreadable checkpoint: {message}."),
                ),
            }
        })?;
    // What comes after the checkpoint: what is named in `before`, else the work beside
    // it that came after that element and, after a checkpoint, the checkpoints that did.
    let mut places: Vec<(Path, usize)> = Vec::new();
    let mut beside: Vec<String> = Vec::new();
    for (list, listed) in [
        (&works, true),
        (&checkpoints, after_checkpoint || before.is_some()),
    ] {
        if !listed {
            continue;
        }
        for (index, name) in doc
            .get_path(list)
            .map(names)
            .unwrap_or_default()
            .into_iter()
            .enumerate()
        {
            places.push((list.clone(), index));
            beside.push(name);
        }
    }
    let followers: Vec<usize> = match before {
        None => (0..beside.len()).collect(),
        Some(named) => named_followers(doc, &beside, &work_key, named, after)?,
    };
    for index in followers {
        let (list, at) = &places[index];
        let mut needs = (*list).clone();
        needs.push_index(*at);
        needs.push_key("needs");
        let entries = doc.get_path(&needs).map(names).unwrap_or_default();
        let named = before.is_some();
        let from = entries.contains(&work_key).then(|| work_key.clone());
        if from.is_some() {
            references::rewrite(doc, &needs.to_string(), &entries, false, |need| {
                (need == work_key).then(|| vec![key.clone()])
            })
            .map_err(|e| edit_error(e, after))?;
        } else if !named || entries.contains(&key) {
            continue;
        } else if entries.is_empty() {
            doc.set_path(&needs, vec![&key])
                .map_err(|e| edit_error(e, after))?;
        } else {
            doc.get_path_mut(&needs)
                .and_then(|mut node| node.push(&key).map(|_| ()))
                .map_err(|e| edit_error(e, after))?;
        }
        batch.repointed.push(Repointed {
            holder: beside[index].clone(),
            from,
            to: key.clone(),
        });
    }
    let parent = (!holder.is_empty())
        .then(|| doc.get_path(&holder).and_then(item_name))
        .flatten();
    if doc.get_path(&checkpoints).map(NodeRef::kind) == Some(NodeKind::Sequence) {
        doc.get_path_mut(&checkpoints)
            .and_then(|mut node| node.push(&checkpoint).map(|_| ()))
            .map_err(|e| edit_error(e, after))?;
    } else {
        doc.set_path(&checkpoints, vec![&checkpoint])
            .map_err(|e| edit_error(e, after))?;
        // A new list of checkpoints comes right after the work it sits between.
        place_after_work(doc, &holder).map_err(|e| edit_error(e, after))?;
    }
    batch.added.push(Added {
        key,
        name: checkpoint.name,
        needs: vec![work_key],
        parent,
    });
    Ok(())
}

const MAX_KEY_CHARS: usize = 64;

const CHECKPOINT_FIELDS: [&str; 9] = [
    "key",
    "name",
    "description",
    "guidance",
    "needs",
    "by",
    "criteria",
    "requires",
    "deliverables",
];

/// Moves the `checkpoints` entry of the mapping at `holder` right after its
/// `phases` or `activities`, as the editor writes it.
fn place_after_work(doc: &mut Document, holder: &Path) -> Result<(), oneyaml::EditError> {
    let Some(fields) = doc.get_path(holder).and_then(NodeRef::as_mapping) else {
        return Ok(());
    };
    let keys: Vec<Option<String>> = fields
        .iter()
        .map(|(key, _)| key.as_str().map(|k| k.into_owned()))
        .collect();
    let at = |name: &str| keys.iter().position(|k| k.as_deref() == Some(name));
    let (Some(from), Some(work)) = (at("checkpoints"), at("phases").or_else(|| at("activities")))
    else {
        return Ok(());
    };
    if from > work + 1 {
        doc.get_path_mut(holder)?.move_entry(from, work + 1)?;
    }
    Ok(())
}

/// A `set` of the key of a phase, an activity or a checkpoint renames it: the
/// `needs` beside it name the new key.
fn rename(
    doc: &mut Document,
    target: &Path,
    old: Option<String>,
    batch: &mut Batch,
) -> Result<(), oneyaml::EditError> {
    let segments = target.segments();
    let [
        ..,
        PathSegment::Key(list),
        PathSegment::Index(_),
        PathSegment::Key(field),
    ] = segments
    else {
        return Ok(());
    };
    if field != "key" || !matches!(list.as_str(), "phases" | "activities" | "checkpoints") {
        return Ok(());
    }
    let new = doc
        .get_path(target)
        .and_then(|n| n.as_str().map(|t| t.into_owned()));
    let (Some(old), Some(new)) = (old, new) else {
        return Ok(());
    };
    if old == new {
        return Ok(());
    }
    let mut holder = target.clone();
    for _ in 0..3 {
        holder.pop();
    }
    let work = if holder.is_empty() {
        "phases"
    } else {
        "activities"
    };
    for (list, required) in [(work, false), ("checkpoints", true)] {
        let mut items = holder.clone();
        items.push_key(list);
        let count = doc
            .get_path(&items)
            .and_then(NodeRef::as_sequence)
            .map_or(0, |s| s.len());
        for index in 0..count {
            let mut needs = items.clone();
            needs.push_index(index);
            needs.push_key("needs");
            let entries = doc.get_path(&needs).map(names).unwrap_or_default();
            references::rewrite(doc, &needs.to_string(), &entries, required, |need| {
                (need == old).then(|| vec![new.clone()])
            })?;
        }
    }
    batch.renamed.push((old, new));
    Ok(())
}

fn apply_one(
    doc: &mut Document,
    operation: &ProcessOperation,
    batch: &mut Batch,
) -> Result<(), EditRefusal> {
    match operation {
        ProcessOperation::Set { path, value } => {
            let target = resolve(doc, path)?;
            if target.is_empty() {
                return Err(refusal(
                    "invalid_operation",
                    path,
                    "Set a field, not the whole process.".into(),
                ));
            }
            let old = doc
                .get_path(&target)
                .and_then(|n| n.as_str().map(|t| t.into_owned()));
            doc.set_path(&target, value)
                .map_err(|e| edit_error(e, path))?;
            rename(doc, &target, old, batch).map_err(|e| edit_error(e, path))?;
        }
        ProcessOperation::Add {
            path,
            value,
            before,
        } => {
            let list = resolve(doc, path)?;
            match doc.get_path(&list).map(NodeRef::kind) {
                None => {
                    doc.set_path(&list, vec![value])
                        .map_err(|e| edit_error(e, path))?;
                }
                Some(NodeKind::Sequence) => {
                    let index = list_index(doc, &list, before.as_deref(), path)?;
                    doc.get_path_mut(&list)
                        .and_then(|mut node| node.insert_at(index, value).map(|_| ()))
                        .map_err(|e| edit_error(e, path))?;
                }
                // `agent` and a checkpoint's `by` take one value or a list: adding to the
                // single value turns it into a list of both.
                Some(NodeKind::Scalar) if value.is_string() => {
                    let existing = doc
                        .get_path(&list)
                        .and_then(|node| node.as_str().map(|text| text.into_owned()))
                        .ok_or_else(|| {
                            refusal("invalid_operation", path, "This is not a list.".into())
                        })?;
                    let both = if before.as_deref() == Some(existing.as_str()) {
                        vec![value.clone(), serde_json::Value::String(existing)]
                    } else {
                        vec![serde_json::Value::String(existing), value.clone()]
                    };
                    doc.set_path(&list, both).map_err(|e| edit_error(e, path))?;
                }
                Some(_) => {
                    return Err(refusal(
                        "invalid_operation",
                        path,
                        "This is not a list.".into(),
                    ));
                }
            }
        }
        ProcessOperation::Remove { path } => {
            let target = resolve(doc, path)?;
            existing(doc, &target, path)?;
            // The removed entry and its comments are dropped on purpose.
            drop(doc.remove_path(&target).map_err(|e| edit_error(e, path))?);
            let mut list = target.clone();
            list.pop();
            drop_emptied(doc, &list).map_err(|e| edit_error(e, path))?;
        }
        ProcessOperation::Move { path, to, before } => {
            let source = resolve(doc, path)?;
            existing(doc, &source, path)?;
            if !matches!(source.segments().last(), Some(PathSegment::Index(_))) {
                return Err(refusal(
                    "invalid_operation",
                    path,
                    "Only a list item can be moved.".into(),
                ));
            }
            let mut destination = source.clone();
            destination.pop();
            if let Some(to) = to {
                destination = resolve(doc, to)?;
                if doc.get_path(&destination).map(NodeRef::kind) != Some(NodeKind::Sequence) {
                    return Err(refusal(
                        "invalid_operation",
                        to,
                        "The destination is not a list.".into(),
                    ));
                }
            }
            let mut from = source.clone();
            from.pop();
            // Item names stay valid after the removal; positions are read after it.
            let destination_text = destination.to_string();
            let removed = doc.remove_path(&source).map_err(|e| edit_error(e, path))?;
            if from != destination {
                drop_emptied(doc, &from).map_err(|e| edit_error(e, path))?;
            }
            let index = list_index(doc, &destination, before.as_deref(), &destination_text)?;
            doc.get_path_mut(&destination)
                .map_err(|e| edit_error(e, path))?
                .insert_removed_at(index, removed)
                .map_err(|e| edit_error(e.into_parts().0, path))?;
        }
        ProcessOperation::AddCheckpoint {
            after,
            before,
            value,
        } => {
            add_checkpoint(doc, after, before.as_deref(), value, batch)?;
        }
    }
    Ok(())
}

/// The edited draft, checked, with what changed since `previous`: the draft before
/// the edit, read as a process (none when it did not read), or nothing when the
/// draft was empty.
fn finish(
    previous: Option<Option<&ProcessDefinition>>,
    yaml: String,
    scope: ProcessScope,
    references: Vec<ReferenceChange>,
) -> Result<EditOutcome, EditRefusal> {
    if yaml.chars().count() > MAX_TOTAL_CHARS {
        return Err(refusal(
            "limit_total",
            ".",
            format!("The process would exceed {MAX_TOTAL_CHARS} characters."),
        ));
    }
    let report = parse_process(&yaml, scope);
    if let Some(unknown) = report
        .diagnostics
        .iter()
        .find(|d| matches!(d.rule.as_str(), "unknown_key" | "yaml_syntax"))
    {
        let rule = if unknown.rule == "yaml_syntax" {
            "unreadable_yaml"
        } else {
            "unknown_key"
        };
        let mut error = refusal(rule, &unknown.path, unknown.message.clone());
        error.suggestions = unknown.suggestions.clone();
        return Err(error);
    }
    // An unreadable earlier draft has nothing to compare with: no change is listed.
    let mut changes = match previous {
        None => describe(None, report.definition.as_ref()),
        Some(Some(previous)) => describe(Some(previous), report.definition.as_ref()),
        Some(None) => DraftChanges::default(),
    };
    changes.references = references;
    Ok(EditOutcome {
        yaml,
        report,
        changes,
    })
}

/// Applies `operations` in order, all or nothing.
pub fn apply_operations(
    yaml: &str,
    scope: ProcessScope,
    operations: &[ProcessOperation],
) -> Result<EditOutcome, EditRefusal> {
    if operations.is_empty() || operations.len() > MAX_OPERATIONS {
        return Err(refusal(
            "invalid_operation",
            ".",
            format!("Give between 1 and {MAX_OPERATIONS} operations."),
        ));
    }
    if yaml.trim().is_empty() {
        return Err(refusal(
            "empty_draft",
            ".",
            "The draft is empty: write the whole process first.".into(),
        ));
    }
    let mut doc = Document::parse_with(yaml, &settings()).map_err(|error| {
        refusal(
            "unreadable_yaml",
            ".",
            format!("The current draft cannot be read ({error}); it must be corrected first."),
        )
    })?;
    let start = references::definition(yaml);
    let mut batch = Batch::default();
    for (index, operation) in operations.iter().enumerate() {
        apply_one(&mut doc, operation, &mut batch).map_err(|mut error| {
            error.operation = Some(index);
            error
        })?;
    }
    // References are fixed once, from what the whole batch changed: an element
    // removed and added back, or a deliverable moved to another producer, is kept.
    let references = references::fix(&mut doc, start.as_ref(), batch)
        .map_err(|e| refusal("invalid_operation", ".", e.to_string()))?;
    finish(Some(start.as_ref()), doc.to_string(), scope, references)
}

/// Writes a whole process, only over an empty draft (creation, conversion).
pub fn write_whole(
    current: &str,
    yaml: &str,
    scope: ProcessScope,
) -> Result<EditOutcome, EditRefusal> {
    if !current.trim().is_empty() {
        return Err(refusal(
            "not_empty",
            ".",
            "The draft is not empty: change it with targeted operations.".into(),
        ));
    }
    finish(None, yaml.to_owned(), scope, Vec::new())
}
