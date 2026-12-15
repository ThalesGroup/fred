//! YAML reading and validation rules of the process formalism (schema 2).
//! Every diagnostic carries its key path and, through a position-keeping
//! reading of the text, its 1-based line.

use std::collections::{BTreeMap, BTreeSet};

use oneyaml::{Document, Limits, Settings};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::model::*;

pub const SCHEMA: u32 = 2;
pub const MAX_TOTAL_CHARS: usize = 100_000;
pub const MAX_PHASES: usize = 30;
pub const MAX_CHECKPOINTS: usize = 30;
pub const MAX_ACTIVITIES_PER_PHASE: usize = 30;
pub const MAX_CONTEXT_CHARS: usize = 4_000;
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
            let line = error.location().and_then(|l| u32::try_from(l.line()).ok());
            fail(
                &mut report,
                error.path().map_or(".".into(), ToString::to_string),
                line,
                rule,
                retired(&message),
            );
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

/// Keys of earlier versions of the format, said plainly: a text pasted from an older
/// process names them. Stored processes were upgraded when the format changed.
const RETIRED: [(&str, &str); 2] = [
    (
        "unknown field `review_by`",
        "Activities no longer have a reviewer: remove `review_by`. Every member who can write finishes an activity; a decision between phases is a checkpoint.",
    ),
    (
        "unknown field `by`, expected `criteria` or `deliverables`",
        "The process no longer waits for a final validation: remove `completion.by`. A last decision is a checkpoint after the last phases.",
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
        self.text(path, value, None);
    }

    fn description(&mut self, path: String, value: Option<&str>) {
        if let Some(value) = value {
            self.text(path, value, Some(MAX_DESCRIPTION_CHARS));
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
        self.check_texts(def);
        self.check_keys(def);
        self.check_references(def);
        self.check_cycles(def);
        self.check_flow(def);
        self.check_warnings(def);
    }

    fn check_texts(&mut self, def: &ProcessDefinition) {
        for (i, role) in def.roles.iter().enumerate() {
            self.name(format!("roles[{i}].name"), &role.name);
            self.description(
                format!("roles[{i}].description"),
                role.description.as_deref(),
            );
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
                self.text(format!("agents[{i}].brief"), brief, Some(MAX_CONTEXT_CHARS));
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
                    Some(MAX_CONTEXT_CHARS),
                );
            }
            for (s, skill) in agent.skills.iter().enumerate() {
                self.text(format!("agents[{i}].skills[{s}]"), skill, None);
            }
        }
        for (p, phase) in def.phases.iter().enumerate() {
            let at = format!("phases[{p}]");
            self.name(format!("{at}.name"), &phase.name);
            self.description(format!("{at}.description"), phase.description.as_deref());
            if let Some(context) = &phase.context {
                self.text(format!("{at}.context"), context, Some(MAX_CONTEXT_CHARS));
            }
            if phase.activities.len() > MAX_ACTIVITIES_PER_PHASE {
                self.error(
                    format!("{at}.activities"),
                    "limit_activities",
                    format!("At most {MAX_ACTIVITIES_PER_PHASE} activities per phase."),
                );
            }
            if !phase.activities.iter().any(|a| a.required) {
                self.error(
                    format!("{at}.activities"),
                    "no_required_activity",
                    "A phase needs at least one required activity.".into(),
                );
            }
            for (a, activity) in phase.activities.iter().enumerate() {
                let at = format!("{at}.activities[{a}]");
                self.name(format!("{at}.name"), &activity.name);
                self.description(format!("{at}.description"), activity.description.as_deref());
                if let Some(context) = &activity.context {
                    self.text(format!("{at}.context"), context, Some(MAX_CONTEXT_CHARS));
                }
                for (d, deliverable) in activity.deliverables.iter().enumerate() {
                    self.name(format!("{at}.deliverables[{d}].name"), &deliverable.name);
                    self.description(
                        format!("{at}.deliverables[{d}].description"),
                        deliverable.description.as_deref(),
                    );
                }
            }
        }
        for (c, checkpoint) in def.checkpoints.iter().enumerate() {
            let at = format!("checkpoints[{c}]");
            self.name(format!("{at}.name"), &checkpoint.name);
            self.description(
                format!("{at}.description"),
                checkpoint.description.as_deref(),
            );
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

    fn check_keys(&mut self, def: &ProcessDefinition) {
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
        // Phases and checkpoints share one namespace: `needs` cites both.
        self.keys(
            "phase or checkpoint",
            def.phases
                .iter()
                .enumerate()
                .map(|(i, r)| (format!("phases[{i}].key"), r.key.as_str()))
                .chain(
                    def.checkpoints
                        .iter()
                        .enumerate()
                        .map(|(i, c)| (format!("checkpoints[{i}].key"), c.key.as_str())),
                ),
        );
        let mut activities = Vec::new();
        // Deliverables and expected documents share one namespace: `requires`
        // and `completion.deliverables` cite both without a prefix.
        let mut documents: Vec<(String, &str)> = def
            .expected
            .iter()
            .enumerate()
            .map(|(i, r)| (format!("expected[{i}].key"), r.key.as_str()))
            .collect();
        for (p, phase) in def.phases.iter().enumerate() {
            for (a, activity) in phase.activities.iter().enumerate() {
                activities.push((
                    format!("phases[{p}].activities[{a}].key"),
                    activity.key.as_str(),
                ));
                for (d, deliverable) in activity.deliverables.iter().enumerate() {
                    documents.push((
                        format!("phases[{p}].activities[{a}].deliverables[{d}].key"),
                        deliverable.key.as_str(),
                    ));
                }
            }
        }
        for (c, checkpoint) in def.checkpoints.iter().enumerate() {
            for (d, deliverable) in checkpoint.deliverables.iter().enumerate() {
                documents.push((
                    format!("checkpoints[{c}].deliverables[{d}].key"),
                    deliverable.key.as_str(),
                ));
            }
        }
        self.keys("activity", activities);
        self.keys("deliverable or expected document", documents);
    }

    fn check_references(&mut self, def: &ProcessDefinition) {
        let roles: Vec<&str> = def.roles.iter().map(|r| r.key.as_str()).collect();
        let phases: Vec<&str> = def.phases.iter().map(|r| r.key.as_str()).collect();
        let steps: Vec<&str> = phases
            .iter()
            .copied()
            .chain(def.checkpoints.iter().map(|c| c.key.as_str()))
            .collect();
        let expected: Vec<&str> = def.expected.iter().map(|r| r.key.as_str()).collect();
        let agents: Vec<&str> = def.agents.iter().map(|r| r.key.as_str()).collect();
        let deliverables: Vec<&str> = def.deliverables().map(|(_, d)| d.key.as_str()).collect();
        let documents: Vec<&str> = deliverables.iter().chain(&expected).copied().collect();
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
            for (a, activity) in phase.activities.iter().enumerate() {
                let at = format!("phases[{p}].activities[{a}]");
                for (i, input) in activity.inputs.iter().enumerate() {
                    let path = format!("{at}.inputs[{i}]");
                    match input.split_once(':') {
                        Some(("deliverable", key)) => {
                            if !deliverables.contains(&key) {
                                self.unknown(
                                    path,
                                    "deliverable",
                                    key,
                                    deliverables.iter().copied(),
                                );
                            }
                        }
                        Some(("expected", key)) => {
                            if !expected.contains(&key) {
                                self.unknown(
                                    path,
                                    "expected document",
                                    key,
                                    expected.iter().copied(),
                                );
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
                            format!(
                                "`{input}` must start with deliverable:, expected: or document:."
                            ),
                        ),
                    }
                }
                for (u, key) in activity.updates.iter().enumerate() {
                    if !deliverables.contains(&key.as_str()) {
                        self.unknown(
                            format!("{at}.updates[{u}]"),
                            "deliverable",
                            key,
                            deliverables.iter().copied(),
                        );
                    }
                }
            }
        }
        for (c, checkpoint) in def.checkpoints.iter().enumerate() {
            let at = format!("checkpoints[{c}]");
            // A checkpoint decides on work: it needs phases. Two decisions in a row
            // are one decision, or have work between them.
            if checkpoint.needs.is_empty() {
                self.error(
                    format!("{at}.needs"),
                    "checkpoint_without_needs",
                    format!(
                        "Checkpoint `{}` needs at least one phase: the work it decides on.",
                        checkpoint.key
                    ),
                );
            }
            for (n, need) in checkpoint.needs.iter().enumerate() {
                if def.checkpoint(need).is_some() {
                    self.error(
                        format!("{at}.needs[{n}]"),
                        "checkpoint_needs_checkpoint",
                        format!(
                            "A checkpoint needs phases, not checkpoint `{need}`: merge the two decisions, or put the work between them in a phase."
                        ),
                    );
                } else if !phases.contains(&need.as_str()) {
                    self.unknown(
                        format!("{at}.needs[{n}]"),
                        "phase",
                        need,
                        phases.iter().copied(),
                    );
                }
            }
            for (b, by) in checkpoint.by.iter().enumerate() {
                role(self, format!("{at}.by[{b}]"), by);
            }
            for (r, key) in checkpoint.requires.iter().enumerate() {
                if !documents.contains(&key.as_str()) {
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
                if !documents.contains(&key.as_str()) {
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

    fn check_cycles(&mut self, def: &ProcessDefinition) {
        let phases = def
            .phases
            .iter()
            .enumerate()
            .map(|(p, phase)| (format!("phases[{p}].needs"), &phase.key, "Phase"));
        let checkpoints = def.checkpoints.iter().enumerate().map(|(c, checkpoint)| {
            (
                format!("checkpoints[{c}].needs"),
                &checkpoint.key,
                "Checkpoint",
            )
        });
        for (path, key, what) in phases.chain(checkpoints) {
            if reaches_itself(def, key) {
                self.error(
                    path,
                    "needs_cycle",
                    format!("{what} `{key}` depends on itself through needs."),
                );
            }
        }
    }

    fn check_flow(&mut self, def: &ProcessDefinition) {
        for (p, phase) in def.phases.iter().enumerate() {
            let upstream = def.upstream(&phase.key);
            for (a, activity) in phase.activities.iter().enumerate() {
                let at = format!("phases[{p}].activities[{a}]");
                let inputs = activity.inputs.iter().enumerate().filter_map(|(i, input)| {
                    input
                        .strip_prefix("deliverable:")
                        .map(|k| (format!("{at}.inputs[{i}]"), k))
                });
                let updates = activity
                    .updates
                    .iter()
                    .enumerate()
                    .map(|(u, k)| (format!("{at}.updates[{u}]"), k.as_str()));
                for (path, key) in inputs.chain(updates).collect::<Vec<_>>() {
                    let Some(producer) = def.producer(key) else {
                        continue;
                    };
                    if producer.step() == phase.key {
                        // The spec's own example reads a same-phase deliverable: kept as a
                        // warning, since activities of one phase have no order.
                        self.warn(
                            path,
                            "same_phase_input",
                            format!(
                                "`{key}` is produced in the same phase; activities of a phase have no order, split the phase to enforce one."
                            ),
                        );
                    } else if !upstream.contains(producer.step()) {
                        self.error(
                            path,
                            "not_upstream",
                            format!(
                                "`{key}` is produced by `{}`, which is not upstream of `{}` through needs.",
                                producer.step(),
                                phase.key
                            ),
                        );
                    }
                }
            }
        }
        for (c, checkpoint) in def.checkpoints.iter().enumerate() {
            let upstream = def.upstream(&checkpoint.key);
            for (r, key) in checkpoint.requires.iter().enumerate() {
                let available = match def.producer(key) {
                    None => continue,
                    Some(Producer::Activity(phase, activity)) => {
                        upstream.contains(&phase.key) && activity.required
                    }
                    Some(Producer::Checkpoint(earlier)) => upstream.contains(&earlier.key),
                };
                if !available {
                    self.error(
                        format!("checkpoints[{c}].requires[{r}]"),
                        "requires_unavailable",
                        format!(
                            "`{key}` must be produced by a required activity of a phase this checkpoint needs, directly or not, or by an earlier checkpoint."
                        ),
                    );
                }
            }
        }
    }

    fn check_warnings(&mut self, def: &ProcessDefinition) {
        let mut used_roles = BTreeSet::new();
        let mut consumed = BTreeSet::new();
        for checkpoint in &def.checkpoints {
            used_roles.extend(checkpoint.by.iter().map(String::as_str));
            consumed.extend(checkpoint.requires.iter().map(String::as_str));
        }
        for phase in &def.phases {
            for activity in &phase.activities {
                consumed.extend(activity.updates.iter().map(String::as_str));
                if activity.inputs.is_empty() {
                    // Without declared inputs, it works from what upstream produces.
                    consumed.extend(
                        def.upstream_producers(phase, &activity.key)
                            .flat_map(|p| p.deliverables().iter().map(|d| d.key.as_str())),
                    );
                } else {
                    consumed.extend(
                        activity
                            .inputs
                            .iter()
                            .filter_map(|i| i.strip_prefix("deliverable:")),
                    );
                }
            }
        }
        if let Some(completion) = &def.completion {
            consumed.extend(completion.deliverables.iter().map(String::as_str));
        } else {
            // Without completion, every deliverable is final.
            consumed.extend(def.deliverables().map(|(_, d)| d.key.as_str()));
        }
        for (i, role) in def.roles.iter().enumerate() {
            if !used_roles.contains(role.key.as_str()) {
                self.warn(
                    format!("roles[{i}]"),
                    "unused_role",
                    format!("Role `{}` decides at no checkpoint.", role.key),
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
        let mut optional_inputs = BTreeMap::new();
        for (p, phase) in def.phases.iter().enumerate() {
            let produces = phase.activities.iter().any(|a| !a.deliverables.is_empty());
            let decided_on = def.checkpoints.iter().any(|c| c.needs.contains(&phase.key));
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
            for (a, activity) in phase.activities.iter().enumerate() {
                for (d, deliverable) in activity.deliverables.iter().enumerate() {
                    if !consumed.contains(deliverable.key.as_str()) {
                        self.warn(
                            format!("phases[{p}].activities[{a}].deliverables[{d}]"),
                            "unused_deliverable",
                            format!(
                                "Deliverable `{}` is never consumed nor required.",
                                deliverable.key
                            ),
                        );
                    }
                }
                for (i, input) in activity.inputs.iter().enumerate() {
                    if let Some(key) = input.strip_prefix("deliverable:")
                        && let Some(Producer::Activity(producer, producing)) = def.producer(key)
                        && (producer.optional || !producing.required)
                    {
                        let deliverable = producing
                            .deliverables
                            .iter()
                            .find(|d| d.key == key)
                            .map_or(key, |d| d.name.as_str());
                        let source = if producer.optional {
                            format!("it is produced in optional phase \"{}\"", producer.name)
                        } else {
                            format!("activity \"{}\" is optional", producing.name)
                        };
                        optional_inputs.insert(
                            format!("phases[{p}].activities[{a}].inputs[{i}]"),
                            format!(
                                "Activity \"{}\" uses deliverable \"{deliverable}\", but {source}: this input may be missing.",
                                activity.name
                            ),
                        );
                    }
                }
            }
        }
        for (c, checkpoint) in def.checkpoints.iter().enumerate() {
            for (d, deliverable) in checkpoint.deliverables.iter().enumerate() {
                if !consumed.contains(deliverable.key.as_str()) {
                    self.warn(
                        format!("checkpoints[{c}].deliverables[{d}]"),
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

fn reaches_itself(def: &ProcessDefinition, key: &str) -> bool {
    let mut seen = BTreeSet::new();
    let mut frontier: Vec<&str> = def.needs_of(key).iter().map(String::as_str).collect();
    while let Some(current) = frontier.pop() {
        if current == key {
            return true;
        }
        if seen.insert(current) {
            frontier.extend(def.needs_of(current).iter().map(String::as_str));
        }
    }
    false
}

fn is_uuid(value: &str) -> bool {
    let groups: Vec<&str> = value.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(g, n)| g.len() == n && g.bytes().all(|b| b.is_ascii_hexdigit()))
}
