//! YAML reading and validation rules of the process formalism (schema 2).
//! Every diagnostic carries its key path and, through a position-keeping
//! reading of the text, its 1-based line.

use std::collections::{BTreeMap, BTreeSet};

use oneyaml::{Document, Limits, NodeRef, Settings};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;

pub const SCHEMA: u32 = 2;
pub const MAX_TOTAL_CHARS: usize = 100_000;
pub const MAX_PHASES: usize = 30;
pub const MAX_CHECKPOINTS: usize = 30;
/// Activities directly under one phase or one activity.
pub const MAX_ACTIVITIES: usize = 30;
/// Levels of activities below a phase: phase 1 > activity 1.1 > activity 1.1.1.
pub const MAX_ACTIVITY_DEPTH: usize = 2;
/// An agent's brief or knowledge.
pub const MAX_BRIEF_CHARS: usize = 4_000;
/// One `guidance`: about 3,000 words, the full know-how of a phase or a role (a
/// playbook section of several pages), while one element still holds at most a fifth
/// of the whole text (`MAX_TOTAL_CHARS`). An agent reads an element with its ancestors
/// and roles in one call, bounded by the whole text anyway.
pub const MAX_GUIDANCE_CHARS: usize = 20_000;
pub const MAX_DESCRIPTION_CHARS: usize = 1_000;
pub const MAX_INSTRUCTIONS_CHARS: usize = 8_000;
const AGENT_SCOPES: [&str; 4] = ["organization", "team", "project", "process"];

/// Where the process lives: only a project's own copy may cite its documents.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProcessScope {
    Team,
    Project,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ProcessDiagnostic {
    pub severity: Severity,
    /// Key path such as `phases[1].activities[0].inputs[0]`; `.` for the document.
    pub path: String,
    /// 1-based line of the path in the YAML text, when it exists there.
    #[schema(required = true)]
    pub line: Option<u32>,
    pub rule: String,
    pub message: String,
    /// Closest valid values, for an unknown reference.
    pub suggestions: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessReport {
    /// Absent when the text is unreadable or does not match the format.
    pub definition: Option<ProcessDefinition>,
    pub diagnostics: Vec<ProcessDiagnostic>,
}

impl ProcessReport {
    /// A valid process can be published or applied.
    pub fn is_valid(&self) -> bool {
        self.definition.is_some()
            && self
                .diagnostics
                .iter()
                .all(|d| d.severity != Severity::Error)
    }

    pub fn valid_definition(&self) -> Option<&ProcessDefinition> {
        self.is_valid()
            .then_some(self.definition.as_ref())
            .flatten()
    }
}

pub(super) fn settings() -> Settings {
    Settings::new().limits(Limits::untrusted())
}

fn line_of(src: &str, offset: usize) -> u32 {
    let end = offset.min(src.len());
    let lines = src.as_bytes()[..end]
        .iter()
        .filter(|b| **b == b'\n')
        .count();
    u32::try_from(lines + 1).unwrap_or(u32::MAX)
}

/// Reads and validates a process. Never fails: problems are diagnostics.
pub fn parse_process(yaml: &str, scope: ProcessScope) -> ProcessReport {
    let mut report = ProcessReport {
        definition: None,
        diagnostics: Vec::new(),
    };
    let fail = |report: &mut ProcessReport, path: String, line, rule: &str, message: String| {
        report.diagnostics.push(ProcessDiagnostic {
            severity: Severity::Error,
            path,
            line,
            rule: rule.into(),
            message,
            suggestions: Vec::new(),
        });
    };
    if yaml.chars().count() > MAX_TOTAL_CHARS {
        fail(
            &mut report,
            ".".into(),
            None,
            "limit_total",
            format!("The process exceeds {MAX_TOTAL_CHARS} characters."),
        );
        return report;
    }
    if yaml.trim().is_empty() {
        fail(
            &mut report,
            ".".into(),
            None,
            "empty",
            "The process is empty.".into(),
        );
        return report;
    }
    let document = match Document::parse_with(yaml, &settings()) {
        Ok(document) => document,
        Err(error) => {
            let line = error.location().and_then(|l| u32::try_from(l.line()).ok());
            fail(
                &mut report,
                error.path().map_or(".".into(), ToString::to_string),
                line,
                "yaml_syntax",
                error.to_string(),
            );
            return report;
        }
    };
    let definition: ProcessDefinition = match oneyaml::from_str_with(yaml, &settings()) {
        Ok(definition) => definition,
        Err(error) => {
            let message = error.to_string();
            let rule = if message.contains("unknown field") {
                "unknown_key"
            } else if message.contains("missing field") {
                "missing_key"
            } else {
                "invalid_value"
            };
            let mut path = error.path().map_or(".".into(), ToString::to_string);
            let mut line = error.location().and_then(|l| u32::try_from(l.line()).ok());
            // A phase or an activity reads its fields through a buffer, which places an
            // error at the phase: the activity at fault and the unknown key itself are
            // found in the text.
            if let Some(item) = failing_work(&document, &path) {
                let field = (rule == "unknown_key")
                    .then(|| message.split('`').nth(1))
                    .flatten()
                    .map(|field| format!("{item}.{field}"))
                    .filter(|at| document.get_path(at.as_str()).is_some());
                path = field.unwrap_or(item);
                line = document
                    .get_path(path.as_str())
                    .map(|node| line_of(yaml, node.span().start))
                    .or(line);
            }
            fail(&mut report, path, line, rule, retired(unplaced(&message)));
            return report;
        }
    };
    let mut checker = Checker {
        src: yaml,
        document: &document,
        scope,
        diagnostics: Vec::new(),
    };
    checker.check(&definition);
    report.diagnostics = checker.diagnostics;
    report.definition = Some(definition);
    report
}

/// The deepest phase or activity at or below `path` that does not read on its own:
/// where a reading error placed at a phase really is. None outside the phases.
fn failing_work(document: &Document, path: &str) -> Option<String> {
    let mut at = path.strip_suffix(".activities").unwrap_or(path).to_owned();
    if !at.starts_with("phases[") {
        return None;
    }
    // A path inside a phase's own lists (`phases[0].needs`) stops at its item.
    while document
        .get_path(at.as_str())
        .is_none_or(|node| node.get("key").is_none())
    {
        at.truncate(at.rfind(['.', '['])?);
    }
    loop {
        let node = document.get_path(at.as_str())?;
        let failing = node.get("activities").and_then(|list| {
            list.as_sequence()?
                .iter()
                .position(|activity| activity.deserialize::<Activity>().is_err())
        });
        match failing {
            Some(index) => at = format!("{at}.activities[{index}]"),
            None => break,
        }
    }
    // Its deliverables and checkpoints read through the same buffer: the one at
    // fault is found too.
    let node = document.get_path(at.as_str())?;
    let failing = failing_in::<Deliverable>(node, "deliverables")
        .map(|index| format!("{at}.deliverables[{index}]"))
        .or_else(|| {
            failing_in::<Checkpoint>(node, "checkpoints")
                .map(|index| format!("{at}.checkpoints[{index}]"))
        });
    Some(failing.unwrap_or(at))
}

/// The position of the first item of the list `field` that does not read as a `T`.
fn failing_in<T: serde::de::DeserializeOwned>(node: NodeRef<'_>, field: &str) -> Option<usize> {
    node.get(field)?
        .as_sequence()?
        .iter()
        .position(|item| item.deserialize::<T>().is_err())
}

/// The message without the place serde appends (` at phases[0] (11:5)`): the
/// diagnostic carries its own path and line, which may be more precise.
fn unplaced(message: &str) -> &str {
    let Some(open) = message.strip_suffix(')').and_then(|m| m.rfind(" (")) else {
        return message;
    };
    let position = &message[open + 2..message.len() - 1];
    let numeric = position.split_once(':').is_some_and(|(l, c)| {
        !l.is_empty() && !c.is_empty() && (l.to_owned() + c).bytes().all(|b| b.is_ascii_digit())
    });
    match message[..open].rfind(" at ") {
        Some(at) if numeric => &message[..at],
        _ => message,
    }
}

/// Keys of earlier versions of the format, said plainly: a text pasted from an older
/// process names them. Stored processes were upgraded when the format changed.
const RETIRED: [(&str, &str); 5] = [
    (
        "unknown field `review_by`",
        "Activities no longer have a reviewer: remove `review_by`. Every member who can write finishes an activity; a decision between phases is a checkpoint.",
    ),
    (
        "unknown field `by`, expected `criteria` or `deliverables`",
        "The process no longer waits for a final validation: remove `completion.by`. A last decision is a checkpoint after the last phases.",
    ),
    (
        "unknown field `context`",
        "`context` is now `guidance`: rename the key. Guidance holds the full know-how in Markdown, up to 20000 characters; `description` stays the short text of the card.",
    ),
    (
        "unknown field `groups`",
        "A process has no groups: remove `groups`. A stage that gathers several steps is a phase whose activities are those steps.",
    ),
    (
        "unknown field `group`",
        "A phase belongs to no group: remove `group`. To gather steps under one stage, make them activities of one phase.",
    ),
];

fn retired(message: &str) -> String {
    RETIRED
        .iter()
        .find(|(found, _)| message.contains(found))
        .map_or_else(|| message.to_owned(), |(_, said)| (*said).to_owned())
}

/// A warning found outside the text rules (an agent unavailable in a space),
/// located like the others.
pub fn warning_at(yaml: &str, path: &str, rule: &str, message: String) -> ProcessDiagnostic {
    let line = Document::parse_with(yaml, &settings())
        .ok()
        .and_then(|document| {
            Checker {
                src: yaml,
                document: &document,
                scope: ProcessScope::Project,
                diagnostics: Vec::new(),
            }
            .line(path)
        });
    ProcessDiagnostic {
        severity: Severity::Warning,
        path: path.into(),
        line,
        rule: rule.into(),
        message,
        suggestions: Vec::new(),
    }
}

struct Checker<'a> {
    src: &'a str,
    document: &'a Document,
    scope: ProcessScope,
    diagnostics: Vec<ProcessDiagnostic>,
}

fn is_slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn levenshtein(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut previous = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let current = row[j + 1];
            row[j + 1] = if ca == *cb {
                previous
            } else {
                1 + previous.min(row[j]).min(current)
            };
            previous = current;
        }
    }
    row[b.len()]
}

/// Up to three valid values, closest first; a value containing the other ranks first.
pub(super) fn closest<'v>(value: &str, valid: impl IntoIterator<Item = &'v str>) -> Vec<String> {
    let mut ranked: Vec<(bool, usize, &str)> = valid
        .into_iter()
        .map(|v| {
            let related = v.contains(value) || value.contains(v);
            (!related, levenshtein(value, v), v)
        })
        .collect();
    ranked.sort();
    ranked.dedup();
    ranked
        .into_iter()
        .take(3)
        .map(|(_, _, v)| v.to_owned())
        .collect()
}

impl Checker<'_> {
    /// The line of `path`, or of its nearest existing parent.
    fn line(&self, path: &str) -> Option<u32> {
        let mut current = path.to_owned();
        loop {
            if let Some(node) = self.document.get_path(current.as_str()) {
                return Some(line_of(self.src, node.span().start));
            }
            let cut = current.rfind(['.', '['])?;
            current.truncate(cut);
            if current.is_empty() {
                return None;
            }
        }
    }

    fn push(&mut self, severity: Severity, path: String, rule: &str, message: String) {
        self.push_with(severity, path, rule, message, Vec::new());
    }

    fn push_with(
        &mut self,
        severity: Severity,
        path: String,
        rule: &str,
        message: String,
        suggestions: Vec<String>,
    ) {
        let line = if path == "." { None } else { self.line(&path) };
        self.diagnostics.push(ProcessDiagnostic {
            severity,
            path,
            line,
            rule: rule.into(),
            message,
            suggestions,
        });
    }

    fn error(&mut self, path: String, rule: &str, message: String) {
        self.push(Severity::Error, path, rule, message);
    }

    fn warn(&mut self, path: String, rule: &str, message: String) {
        self.push(Severity::Warning, path, rule, message);
    }

    fn unknown<'v>(
        &mut self,
        path: String,
        what: &str,
        value: &str,
        valid: impl IntoIterator<Item = &'v str>,
    ) {
        let suggestions = closest(value, valid);
        self.push_with(
            Severity::Error,
            path,
            "unknown_reference",
            format!("Unknown {what} `{value}`."),
            suggestions,
        );
    }

    fn text(&mut self, path: String, value: &str, max: Option<usize>) {
        if let Some(max) = max
            && value.chars().count() > max
        {
            self.error(
                path.clone(),
                "limit_text",
                format!("At most {max} characters."),
            );
        }
        if ["{{", "{%", "${"]
            .iter()
            .any(|marker| value.contains(marker))
        {
            self.error(
                path,
                "template_syntax",
                "Template markers `{{`, `{%` and `${` are not allowed.".into(),
            );
        }
    }

    fn name(&mut self, path: String, value: &str) {
        if value.trim().is_empty() {
            self.error(path.clone(), "empty_name", "A name is required.".into());
        }
        if value.chars().any(char::is_control) {
            self.error(
                path.clone(),
                "invalid_name",
                "Names cannot contain control characters.".into(),
            );
        }
        self.text(path, value, None);
    }

    fn description(&mut self, path: String, value: Option<&str>) {
        if let Some(value) = value {
            self.text(path, value, Some(MAX_DESCRIPTION_CHARS));
        }
    }

    fn guidance(&mut self, path: String, value: Option<&str>) {
        if let Some(value) = value {
            self.text(path, value, Some(MAX_GUIDANCE_CHARS));
        }
    }

    fn keys<'k>(&mut self, level: &str, entries: impl IntoIterator<Item = (String, &'k str)>) {
        let mut seen = BTreeSet::new();
        for (path, key) in entries {
            if !is_slug(key) {
                self.error(
                    path.clone(),
                    "invalid_key",
                    format!("`{key}` must match [a-z0-9_-]{{1,64}}."),
                );
            }
            if !seen.insert(key) {
                self.error(
                    path,
                    "duplicate_key",
                    format!("The {level} key `{key}` is already used."),
                );
            }
        }
    }

    fn check(&mut self, def: &ProcessDefinition) {
        if def.schema != SCHEMA {
            self.error(
                "schema".into(),
                "schema_version",
                format!("Only schema {SCHEMA} is supported."),
            );
        }
        self.keys("process", [("key".to_owned(), def.key.as_str())]);
        self.name("name".into(), &def.name);
        self.description("description".into(), def.description.as_deref());
        self.guidance("guidance".into(), def.guidance.as_deref());
        if def.roles.is_empty() {
            self.error("roles".into(), "missing_roles", "At least one role.".into());
        }
        if def.phases.is_empty() {
            self.error(
                "phases".into(),
                "missing_phases",
                "At least one phase.".into(),
            );
        }
        if def.phases.len() > MAX_PHASES {
            self.error(
                "phases".into(),
                "limit_phases",
                format!("At most {MAX_PHASES} phases."),
            );
        }
        if def.checkpoints.len() > MAX_CHECKPOINTS {
            self.error(
                "checkpoints".into(),
                "limit_checkpoints",
                format!("At most {MAX_CHECKPOINTS} checkpoints."),
            );
        }
        let tree = def.tree();
        self.check_priorities(&tree);
        self.check_texts(&tree);
        self.check_keys(&tree);
        self.check_references(&tree);
        self.check_cycles(&tree);
        self.check_flow(&tree);
        self.check_warnings(&tree);
    }

    fn check_priorities(&mut self, tree: &WorkTree<'_>) {
        let levels = &tree.definition().priorities;
        self.keys(
            "priority",
            levels
                .iter()
                .enumerate()
                .map(|(i, level)| (format!("priorities[{i}].key"), level.key.as_str())),
        );
        let mut names = BTreeSet::new();
        for (i, level) in levels.iter().enumerate() {
            let path = format!("priorities[{i}].name");
            self.name(path.clone(), &level.name);
            if !names.insert(level.name.trim().to_lowercase()) {
                self.error(
                    path,
                    "duplicate_priority",
                    "Priority names must be distinct.".into(),
                );
            }
            if level.color.len() != 7
                || !level.color.starts_with('#')
                || !level.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
            {
                self.error(
                    format!("priorities[{i}].color"),
                    "invalid_color",
                    "Use a quoted hex color such as '#2563eb'.".into(),
                );
            }
        }
        let keys: BTreeSet<_> = levels.iter().map(|level| level.key.as_str()).collect();
        for item in tree.work() {
            if let Some(key) = &item.work.priority
                && !keys.contains(key.as_str())
            {
                self.unknown(
                    format!("{}.priority", item.path()),
                    "priority",
                    key,
                    keys.iter().copied(),
                );
            }
        }
    }

    fn check_texts(&mut self, tree: &WorkTree<'_>) {
        let def = tree.definition();
        for (i, role) in def.roles.iter().enumerate() {
            self.name(format!("roles[{i}].name"), &role.name);
            self.description(
                format!("roles[{i}].description"),
                role.description.as_deref(),
            );
            self.guidance(format!("roles[{i}].guidance"), role.guidance.as_deref());
        }
        for (i, doc) in def.expected.iter().enumerate() {
            self.name(format!("expected[{i}].name"), &doc.name);
            self.description(
                format!("expected[{i}].description"),
                doc.description.as_deref(),
            );
        }
        for (i, agent) in def.agents.iter().enumerate() {
            self.name(format!("agents[{i}].name"), &agent.name);
            self.text(
                format!("agents[{i}].mission"),
                &agent.mission,
                Some(MAX_DESCRIPTION_CHARS),
            );
            if let Some(brief) = &agent.brief {
                self.text(format!("agents[{i}].brief"), brief, Some(MAX_BRIEF_CHARS));
            }
            if let Some(team_agent) = &agent.team_agent {
                if !is_slug(team_agent) {
                    self.error(
                        format!("agents[{i}].team_agent"),
                        "invalid_team_agent",
                        "`team_agent` is the logical name of an agent of the team.".into(),
                    );
                }
                if agent.brief.is_some() {
                    self.error(
                        format!("agents[{i}].team_agent"),
                        "team_agent_with_brief",
                        "An agent is either an existing team agent or a brief, never both.".into(),
                    );
                }
            }
            if let Some(instructions) = &agent.instructions {
                self.text(
                    format!("agents[{i}].instructions"),
                    instructions,
                    Some(MAX_INSTRUCTIONS_CHARS),
                );
            }
            if let Some(knowledge) = &agent.knowledge {
                self.text(
                    format!("agents[{i}].knowledge"),
                    knowledge,
                    Some(MAX_BRIEF_CHARS),
                );
            }
            for (s, skill) in agent.skills.iter().enumerate() {
                self.text(format!("agents[{i}].skills[{s}]"), skill, None);
            }
        }
        for item in tree.work() {
            self.check_work(item);
        }
        for checkpoint in tree.checkpoints() {
            let at = &checkpoint.path;
            self.name(format!("{at}.name"), &checkpoint.name);
            self.description(
                format!("{at}.description"),
                checkpoint.description.as_deref(),
            );
            self.guidance(format!("{at}.guidance"), checkpoint.guidance.as_deref());
            for (i, criterion) in checkpoint.criteria.iter().enumerate() {
                self.text(format!("{at}.criteria[{i}]"), criterion, None);
            }
            for (d, deliverable) in checkpoint.deliverables.iter().enumerate() {
                self.name(format!("{at}.deliverables[{d}].name"), &deliverable.name);
                self.description(
                    format!("{at}.deliverables[{d}].description"),
                    deliverable.description.as_deref(),
                );
            }
        }
        if let Some(completion) = &def.completion {
            for (c, criterion) in completion.criteria.iter().enumerate() {
                self.text(format!("completion.criteria[{c}]"), criterion, None);
            }
        }
    }

    /// The texts and shape of one phase or activity: a parent does its work through its
    /// activities, owes at least one of them, and activities nest two levels at most.
    fn check_work(&mut self, item: &WorkItem<'_>) {
        let at = item.path();
        let work = item.work;
        self.name(format!("{at}.name"), &work.name);
        self.description(format!("{at}.description"), work.description.as_deref());
        self.guidance(format!("{at}.guidance"), work.guidance.as_deref());
        for (d, deliverable) in work.deliverables.iter().enumerate() {
            self.name(format!("{at}.deliverables[{d}].name"), &deliverable.name);
            self.description(
                format!("{at}.deliverables[{d}].description"),
                deliverable.description.as_deref(),
            );
        }
        if work.is_leaf() {
            if !work.checkpoints.is_empty() {
                self.error(
                    format!("{at}.checkpoints"),
                    "checkpoint_without_activities",
                    format!(
                        "`{}` has no activities: a checkpoint stands between activities. Give it activities, or move the checkpoint where the work it decides on is.",
                        work.key
                    ),
                );
            }
            return;
        }
        if work.checkpoints.len() > MAX_CHECKPOINTS {
            self.error(
                format!("{at}.checkpoints"),
                "limit_checkpoints",
                format!("At most {MAX_CHECKPOINTS} checkpoints in one phase or activity."),
            );
        }
        if item.ancestors.len() >= MAX_ACTIVITY_DEPTH {
            self.error(
                format!("{at}.activities"),
                "limit_depth",
                format!(
                    "Activities nest {MAX_ACTIVITY_DEPTH} levels at most below a phase (phase 1, activity 1.1, activity 1.1.1): make `{}` a phase of its own, or list these activities beside it.",
                    work.key
                ),
            );
        }
        if work.activities.len() > MAX_ACTIVITIES {
            self.error(
                format!("{at}.activities"),
                "limit_activities",
                format!("At most {MAX_ACTIVITIES} activities in one phase or activity."),
            );
        }
        if !work.activities.iter().any(|a| a.required) {
            self.error(
                format!("{at}.activities"),
                "no_required_activity",
                "At least one of its activities is required.".into(),
            );
        }
        // Inputs, deliverables and agents belong where the work is finished: a parent's
        // status is read from its activities, so nothing of its own could produce them.
        let own = [
            ("agent", work.agent.is_some()),
            ("inputs", !work.inputs.is_empty()),
            ("deliverables", !work.deliverables.is_empty()),
            ("updates", !work.updates.is_empty()),
        ];
        for (field, present) in own {
            if present {
                self.error(
                    format!("{at}.{field}"),
                    "parent_work_field",
                    format!(
                        "`{}` has activities: its `{field}` belong to the activity that does that work. Move them there, or make that work an activity of its own.",
                        work.key
                    ),
                );
            }
        }
    }

    fn check_keys(&mut self, tree: &WorkTree<'_>) {
        let def = tree.definition();
        self.keys(
            "role",
            def.roles
                .iter()
                .enumerate()
                .map(|(i, r)| (format!("roles[{i}].key"), r.key.as_str())),
        );
        self.keys(
            "agent",
            def.agents
                .iter()
                .enumerate()
                .map(|(i, r)| (format!("agents[{i}].key"), r.key.as_str())),
        );
        // Phases, checkpoints and activities at any depth share one namespace: `needs`
        // cites them, and anyone designates an element by its key.
        let work = tree.work();
        self.keys(
            "phase, checkpoint or activity",
            work.iter()
                .map(|item| (format!("{}.key", item.path()), item.work.key.as_str()))
                .chain(
                    tree.checkpoints()
                        .iter()
                        .map(|c| (format!("{}.key", c.path), c.key.as_str())),
                ),
        );
        // Deliverables and expected documents share one namespace: `requires`
        // and `completion.deliverables` cite both without a prefix.
        let mut documents: Vec<(String, &str)> = def
            .expected
            .iter()
            .enumerate()
            .map(|(i, r)| (format!("expected[{i}].key"), r.key.as_str()))
            .collect();
        for item in work {
            for (d, deliverable) in item.work.deliverables.iter().enumerate() {
                documents.push((
                    format!("{}.deliverables[{d}].key", item.path()),
                    deliverable.key.as_str(),
                ));
            }
        }
        for checkpoint in tree.checkpoints() {
            for (d, deliverable) in checkpoint.deliverables.iter().enumerate() {
                documents.push((
                    format!("{}.deliverables[{d}].key", checkpoint.path),
                    deliverable.key.as_str(),
                ));
            }
        }
        self.keys("deliverable or expected document", documents);
    }

    fn check_references(&mut self, tree: &WorkTree<'_>) {
        let def = tree.definition();
        let roles: Vec<&str> = def.roles.iter().map(|r| r.key.as_str()).collect();
        let phases: Vec<&str> = def.phases.iter().map(|r| r.key.as_str()).collect();
        let steps: Vec<&str> = phases
            .iter()
            .copied()
            .chain(def.checkpoints.iter().map(|c| c.key.as_str()))
            .collect();
        let expected: Vec<&str> = def.expected.iter().map(|r| r.key.as_str()).collect();
        let agents: Vec<&str> = def.agents.iter().map(|r| r.key.as_str()).collect();
        let deliverables: BTreeSet<&str> =
            tree.deliverables().map(|(_, d)| d.key.as_str()).collect();
        let documents: BTreeSet<&str> = deliverables.iter().chain(&expected).copied().collect();
        let role = |this: &mut Self, path: String, key: &str| {
            if !roles.contains(&key) {
                this.unknown(path, "role", key, roles.iter().copied());
            }
        };
        for (p, phase) in def.phases.iter().enumerate() {
            for (n, need) in phase.needs.iter().enumerate() {
                if !steps.contains(&need.as_str()) {
                    self.unknown(
                        format!("phases[{p}].needs[{n}]"),
                        "phase or checkpoint",
                        need,
                        steps.iter().copied(),
                    );
                }
            }
        }
        for item in tree.work() {
            let at = item.path();
            if let Some(parent) = item.parent() {
                // An activity is ordered among the activities and checkpoints beside it.
                let siblings: Vec<&str> = parent
                    .activities
                    .iter()
                    .map(|a| a.key.as_str())
                    .chain(parent.checkpoints.iter().map(|c| c.key.as_str()))
                    .collect();
                let what = if parent.checkpoints.is_empty() {
                    "activity beside it"
                } else {
                    "activity or checkpoint beside it"
                };
                for (n, need) in item.work.needs.iter().enumerate() {
                    let path = format!("{at}.needs[{n}]");
                    if *need == item.work.key {
                        self.error(
                            path,
                            "needs_cycle",
                            format!("Activity `{need}` cannot come after itself."),
                        );
                    } else if !siblings.contains(&need.as_str()) {
                        let valid = siblings.iter().copied().filter(|k| *k != item.work.key);
                        self.unknown(path, what, need, valid);
                    }
                }
            }
            if let Some(owner) = &item.work.owner {
                role(self, format!("{at}.owner"), owner);
            }
            for (c, contributor) in item.work.contributors.iter().enumerate() {
                role(self, format!("{at}.contributors[{c}]"), contributor);
            }
            for (i, input) in item.work.inputs.iter().enumerate() {
                let path = format!("{at}.inputs[{i}]");
                match input.split_once(':') {
                    Some(("deliverable", key)) => {
                        if !deliverables.contains(key) {
                            self.unknown(path, "deliverable", key, deliverables.iter().copied());
                        }
                    }
                    Some(("expected", key)) => {
                        if !expected.contains(&key) {
                            self.unknown(path, "expected document", key, expected.iter().copied());
                        }
                    }
                    Some(("document", id)) => {
                        if self.scope == ProcessScope::Team {
                            self.error(
                                path,
                                "document_scope",
                                "`document:` inputs are only allowed in a project.".into(),
                            );
                        } else if !is_uuid(id) {
                            self.error(
                                path,
                                "invalid_input",
                                format!("`{id}` is not a document identifier."),
                            );
                        }
                    }
                    _ => self.error(
                        path,
                        "invalid_input",
                        format!("`{input}` must start with deliverable:, expected: or document:."),
                    ),
                }
            }
            for (u, key) in item.work.updates.iter().enumerate() {
                if !deliverables.contains(key.as_str()) {
                    self.unknown(
                        format!("{at}.updates[{u}]"),
                        "deliverable",
                        key,
                        deliverables.iter().copied(),
                    );
                }
            }
        }
        for checkpoint in tree.checkpoints() {
            let at = &checkpoint.path;
            // A checkpoint comes after what is beside it: phases and checkpoints between
            // phases, activities and checkpoints between activities.
            let (beside, what): (Vec<&str>, &str) = match checkpoint.parent() {
                None => (
                    phases
                        .iter()
                        .copied()
                        .chain(def.checkpoints.iter().map(|c| c.key.as_str()))
                        .collect(),
                    "phase or checkpoint",
                ),
                Some(parent) => (
                    parent
                        .activities
                        .iter()
                        .map(|a| a.key.as_str())
                        .chain(parent.checkpoints.iter().map(|c| c.key.as_str()))
                        .collect(),
                    "activity or checkpoint beside it",
                ),
            };
            if checkpoint.needs.is_empty() {
                self.error(
                    format!("{at}.needs"),
                    "checkpoint_without_needs",
                    format!(
                        "Checkpoint `{}` needs at least one {what}: what it comes after.",
                        checkpoint.key
                    ),
                );
            }
            for (n, need) in checkpoint.needs.iter().enumerate() {
                if !beside.contains(&need.as_str()) {
                    self.unknown(
                        format!("{at}.needs[{n}]"),
                        what,
                        need,
                        beside.iter().copied(),
                    );
                }
            }
            for (b, by) in checkpoint.by.iter().enumerate() {
                role(self, format!("{at}.by[{b}]"), by);
            }
            for (r, key) in checkpoint.requires.iter().enumerate() {
                if !documents.contains(key.as_str()) {
                    self.unknown(
                        format!("{at}.requires[{r}]"),
                        "deliverable or expected document",
                        key,
                        documents.iter().copied(),
                    );
                }
            }
        }
        for (path, reference) in def.agent_refs() {
            match reference.split_once('/') {
                Some(("process", key)) => {
                    if !agents.contains(&key) {
                        let valid: Vec<String> =
                            agents.iter().map(|k| format!("process/{k}")).collect();
                        let suggestions = closest(reference, valid.iter().map(String::as_str));
                        self.push_with(
                            Severity::Error,
                            path,
                            "unknown_reference",
                            format!("Unknown process agent `{key}`."),
                            suggestions,
                        );
                    }
                }
                Some((scope, name)) if AGENT_SCOPES.contains(&scope) && is_slug(name) => {}
                _ => self.error(
                    path,
                    "invalid_agent",
                    format!(
                        "`{reference}` must be organization/, team/, project/ or process/ followed by a logical name."
                    ),
                ),
            }
        }
        if let Some(completion) = &def.completion {
            for (d, key) in completion.deliverables.iter().enumerate() {
                if !documents.contains(key.as_str()) {
                    self.unknown(
                        format!("completion.deliverables[{d}]"),
                        "deliverable or expected document",
                        key,
                        documents.iter().copied(),
                    );
                }
            }
        }
    }

    fn check_cycles(&mut self, tree: &WorkTree<'_>) {
        let phases = tree
            .work()
            .iter()
            .filter(|item| item.is_phase())
            .map(|item| (format!("{}.needs", item.path()), &item.work.key, "Phase"));
        let checkpoints = tree
            .checkpoints()
            .iter()
            .map(|c| (format!("{}.needs", c.path), &c.key, "Checkpoint"));
        for (path, key, what) in phases.chain(checkpoints) {
            if tree.is_cyclic(key) {
                self.error(
                    path,
                    "needs_cycle",
                    format!("{what} `{key}` depends on itself through needs."),
                );
            }
        }
        // Activities are ordered among the activities and checkpoints beside them.
        for item in tree.work() {
            let siblings = &item.work.activities;
            for (index, activity) in siblings.iter().enumerate() {
                let at = format!("{}.activities[{index}]", item.path());
                // Self needs are said with the references.
                if !activity.needs.contains(&activity.key) && tree.is_cyclic(&activity.key) {
                    self.error(
                        format!("{at}.needs"),
                        "needs_cycle",
                        format!(
                            "Activity `{}` comes after itself through needs.",
                            activity.key
                        ),
                    );
                }
                for (n, need) in activity.needs.iter().enumerate() {
                    if siblings[index + 1..].iter().any(|later| &later.key == need) {
                        self.warn(
                            format!("{at}.needs[{n}]"),
                            "needs_later_activity",
                            format!(
                                "`{}` comes after `{need}`, written below it: write `{need}` first so the numbers follow the order.",
                                activity.key
                            ),
                        );
                    }
                }
            }
        }
    }

    fn check_flow(&mut self, tree: &WorkTree<'_>) {
        for item in tree.leaves() {
            let at = item.path();
            let behind = tree.behind(&item.work.key);
            // The checkpoints between activities it waits for: what they come after
            // is held back from it.
            let held: Vec<BTreeSet<&str>> = tree
                .checkpoints_behind(&item.work.key)
                .into_iter()
                .filter(|c| c.is_nested())
                .map(|c| {
                    let mut held = tree.behind(&c.key);
                    held.insert(c.key.as_str());
                    held
                })
                .collect();
            let inputs = item
                .work
                .inputs
                .iter()
                .enumerate()
                .filter_map(|(i, input)| {
                    input
                        .strip_prefix("deliverable:")
                        .map(|k| (format!("{at}.inputs[{i}]"), k))
                });
            for (path, key) in inputs {
                let Some(producer) = tree.producer(key) else {
                    continue;
                };
                let same_phase = producer.step() == item.phase.key;
                if same_phase && matches!(producer, Producer::Work(_)) {
                    // The spec's own example reads a same-phase deliverable: kept as a
                    // warning, unless a checkpoint between activities holds this work
                    // back until its producer is behind it.
                    if !held.iter().any(|held| tree.reaches(producer, held)) {
                        self.warn(
                            path,
                            "same_phase_input",
                            format!(
                                "`{key}` is produced in the same phase, where nothing holds this work back: the activities beside it can say they come after its producer with `needs`, an order to follow; put a checkpoint between them, or split the phase around one, to make it wait."
                            ),
                        );
                    }
                } else if !tree.reaches(producer, &behind) {
                    // A checkpoint between activities of its own phase it does not come
                    // after decides later, or beside it: its deliverables are not there.
                    let (from, to) = if same_phase {
                        (producer.key(), item.work.key.as_str())
                    } else {
                        (producer.step(), item.phase.key.as_str())
                    };
                    self.error(
                        path,
                        "not_upstream",
                        format!("`{key}` is produced by `{from}`, which is not upstream of `{to}` through needs."),
                    );
                }
            }
        }
        for checkpoint in tree.checkpoints() {
            let behind = tree.behind(&checkpoint.key);
            for (r, key) in checkpoint.requires.iter().enumerate() {
                let available = match tree.producer(key) {
                    None => continue,
                    Some(producer @ Producer::Work(item)) => {
                        tree.reaches(producer, &behind) && item.required
                    }
                    Some(producer) => tree.reaches(producer, &behind),
                };
                if !available {
                    self.error(
                        format!("{}.requires[{r}]", checkpoint.path),
                        "requires_unavailable",
                        format!(
                            "`{key}` must be produced by required work this checkpoint needs, directly or not, or by an earlier checkpoint."
                        ),
                    );
                }
            }
        }
    }

    fn check_warnings(&mut self, tree: &WorkTree<'_>) {
        let def = tree.definition();
        let mut used_roles = BTreeSet::new();
        let mut consumed = BTreeSet::new();
        for checkpoint in tree.checkpoints() {
            used_roles.extend(checkpoint.by.iter().map(String::as_str));
            consumed.extend(checkpoint.requires.iter().map(String::as_str));
        }
        let work = tree.work();
        for item in work {
            used_roles.extend(item.work.owner.as_deref());
            used_roles.extend(item.work.contributors.iter().map(String::as_str));
        }
        // A leaf without declared inputs works from what upstream produces: the other
        // leaves of its phase, every phase and checkpoint its phase comes after, and the
        // checkpoints between activities it is behind. Counted per phase, so that each
        // producer is looked at once.
        let mut open_leaves: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for item in tree.leaves() {
            if item.work.inputs.is_empty() {
                open_leaves
                    .entry(item.phase.key.as_str())
                    .or_default()
                    .push(item.work.key.as_str());
            } else {
                consumed.extend(
                    item.work
                        .inputs
                        .iter()
                        .filter_map(|i| i.strip_prefix("deliverable:")),
                );
            }
        }
        // What each open leaf is behind, read once for the checkpoints between activities.
        let behind: BTreeMap<&str, BTreeSet<&str>> = open_leaves
            .values()
            .flatten()
            .map(|&leaf| (leaf, tree.behind(leaf)))
            .collect();
        let read_downstream: BTreeSet<&str> = open_leaves
            .keys()
            .flat_map(|phase| tree.upstream(phase).iter().copied())
            .collect();
        for (producer, deliverable) in tree.deliverables() {
            let read = read_downstream.contains(producer.step())
                || match producer {
                    Producer::Work(item) => open_leaves
                        .get(item.phase.key.as_str())
                        .is_some_and(|leaves| leaves.iter().any(|k| *k != item.work.key)),
                    Producer::Checkpoint(checkpoint) => {
                        checkpoint.is_nested()
                            && open_leaves.get(checkpoint.step()).is_some_and(|leaves| {
                                leaves.iter().any(|leaf| {
                                    behind
                                        .get(leaf)
                                        .is_some_and(|behind| tree.reaches(producer, behind))
                                })
                            })
                    }
                };
            if read {
                consumed.insert(deliverable.key.as_str());
            }
        }
        if let Some(completion) = &def.completion {
            consumed.extend(completion.deliverables.iter().map(String::as_str));
        } else {
            // Without completion, every deliverable is final.
            consumed.extend(tree.deliverables().map(|(_, d)| d.key.as_str()));
        }
        for (i, role) in def.roles.iter().enumerate() {
            if !used_roles.contains(role.key.as_str()) {
                self.warn(
                    format!("roles[{i}]"),
                    "unused_role",
                    format!(
                        "Role `{}` owns no work, contributes to none and decides at no checkpoint.",
                        role.key
                    ),
                );
            }
        }
        let referenced: BTreeSet<&str> = def
            .agent_refs()
            .into_iter()
            .filter_map(|(_, r)| r.strip_prefix("process/"))
            .collect();
        for (i, agent) in def.agents.iter().enumerate() {
            if !referenced.contains(agent.key.as_str()) {
                self.warn(
                    format!("agents[{i}]"),
                    "unused_agent",
                    format!("Agent `{}` is specified but never advised.", agent.key),
                );
            }
        }
        let producing_phases: BTreeSet<&str> = work
            .iter()
            .filter(|item| !item.work.deliverables.is_empty())
            .map(|item| item.phase.key.as_str())
            .collect();
        // A phase holding checkpoints between its activities is decided on inside.
        let deciding_phases: BTreeSet<&str> = tree
            .checkpoints()
            .iter()
            .filter(|c| c.is_nested())
            .map(|c| c.step())
            .collect();
        for (p, phase) in def.phases.iter().enumerate() {
            let produces = producing_phases.contains(phase.key.as_str());
            let decided_on = deciding_phases.contains(phase.key.as_str())
                || def.checkpoints.iter().any(|c| c.needs.contains(&phase.key));
            if !produces && !decided_on {
                self.warn(
                    format!("phases[{p}]"),
                    "phase_without_output",
                    format!(
                        "Phase `{}` has no deliverable and no checkpoint decides on it.",
                        phase.key
                    ),
                );
            }
        }
        // A checkpoint holds back what comes after it: while nothing does, the work
        // beside it it does not decide on goes on whatever the decision.
        for checkpoint in tree.checkpoints() {
            let (beside, checkpoints): (Vec<&Work>, &[Checkpoint]) = match checkpoint.parent() {
                None => (
                    def.phases.iter().map(|phase| &phase.work).collect(),
                    &def.checkpoints,
                ),
                Some(parent) => (
                    parent.activities.iter().map(|a| &a.work).collect(),
                    &parent.checkpoints,
                ),
            };
            if beside
                .iter()
                .any(|work| work.needs.contains(&checkpoint.key))
                || checkpoints
                    .iter()
                    .any(|c| c.needs.contains(&checkpoint.key))
            {
                continue;
            }
            let bypassing: Vec<String> = beside
                .iter()
                .filter(|work| work.needs.iter().any(|n| checkpoint.needs.contains(n)))
                .map(|work| format!("`{}`", work.key))
                .collect();
            // Work beside it that is not what it decides on, directly or not, and that
            // nothing makes wait: placed between two parallel activities, for one.
            let upstream = tree.upstream(&checkpoint.key);
            let parallel: Vec<String> = beside
                .iter()
                .filter(|work| !upstream.contains(work.key.as_str()))
                .map(|work| format!("`{}`", work.key))
                .collect();
            let key = &checkpoint.key;
            let message = if !bypassing.is_empty() {
                format!(
                    "Nothing comes after checkpoint `{key}`, and {} still come after the work it decides on: its decision holds nothing back. If they wait for it, have them need `{key}` instead.",
                    bypassing.join(", "),
                )
            } else if !parallel.is_empty() {
                format!(
                    "Nothing comes after checkpoint `{key}`: {} do not wait for its decision. If some of them wait for it, have them need `{key}`.",
                    parallel.join(", "),
                )
            } else {
                continue;
            };
            self.warn(checkpoint.path.clone(), "checkpoint_locks_nothing", message);
        }
        let mut optional_inputs = BTreeMap::new();
        for item in tree.leaves() {
            let at = item.path();
            for (d, deliverable) in item.work.deliverables.iter().enumerate() {
                if !consumed.contains(deliverable.key.as_str()) {
                    self.warn(
                        format!("{at}.deliverables[{d}]"),
                        "unused_deliverable",
                        format!(
                            "Deliverable `{}` is never consumed nor required.",
                            deliverable.key
                        ),
                    );
                }
            }
            for (i, input) in item.work.inputs.iter().enumerate() {
                if let Some(key) = input.strip_prefix("deliverable:")
                    && let Some(Producer::Work(producing)) = tree.producer(key)
                    && (producing.phase.optional || !producing.required)
                {
                    let deliverable = producing
                        .work
                        .deliverables
                        .iter()
                        .find(|d| d.key == key)
                        .map_or(key, |d| d.name.as_str());
                    let source = if producing.phase.optional {
                        format!(
                            "it is produced in optional phase \"{}\"",
                            producing.phase.name
                        )
                    } else {
                        format!("\"{}\" is optional", producing.work.name)
                    };
                    optional_inputs.insert(
                        format!("{at}.inputs[{i}]"),
                        format!(
                            "\"{}\" uses deliverable \"{deliverable}\", but {source}: this input may be missing.",
                            item.work.name
                        ),
                    );
                }
            }
        }
        for checkpoint in tree.checkpoints() {
            for (d, deliverable) in checkpoint.deliverables.iter().enumerate() {
                if !consumed.contains(deliverable.key.as_str()) {
                    self.warn(
                        format!("{}.deliverables[{d}]", checkpoint.path),
                        "unused_deliverable",
                        format!(
                            "Deliverable `{}` is never consumed nor required.",
                            deliverable.key
                        ),
                    );
                }
            }
        }
        for (path, message) in optional_inputs {
            self.warn(path, "optional_input", message);
        }
    }
}

fn is_uuid(value: &str) -> bool {
    let groups: Vec<&str> = value.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(g, n)| g.len() == n && g.bytes().all(|b| b.is_ascii_hexdigit()))
}
