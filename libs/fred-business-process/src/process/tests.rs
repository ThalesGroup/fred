use std::collections::{BTreeMap, BTreeSet};

use super::*;

/// The view of a phase or an activity, by its number.
pub(super) fn work<'v>(view: &'v ProcessView, number: &str) -> &'v WorkView {
    view.work
        .iter()
        .find(|w| w.number == number)
        .unwrap_or_else(|| panic!("no work {number}"))
}

/// The example of the spec, verbatim.
const SPEC_EXAMPLE: &str = r#"schema: 2
key: reponse-appel-offres
name: Réponse à appel d'offres
roles:
  - { key: chef_offre, name: Chef d'offre }
  - { key: expert, name: Expert technique }
  - { key: direction, name: Direction commerciale }
expected:
  - { key: dce, name: Dossier de consultation (DCE) }
agents:
  - key: juriste_ccap
    name: Juriste marchés publics
    mission: Vérifier les clauses du CCAP et signaler les risques juridiques.
    instructions: |
      Tu relis le CCAP d'un appel d'offres public. Tu relèves les pénalités,
      les clauses de responsabilité et les écarts avec nos conditions générales.
    skills: [lecture_documents]
    knowledge: Nos conditions générales de vente et nos réponses passées.
phases:
  - key: qualification
    name: Qualification Go / No-Go
    activities:
      - key: analyser_dce
        name: Analyser le DCE
        agent: team/analyste-ao
        inputs: [expected:dce]
        deliverables: [{ key: synthese_dce, name: Synthèse du DCE }]
        guidance: Relever les critères de notation et les dates clés.
  - key: memoire
    name: Mémoire technique
    needs: [go_no_go]
    guidance: Répondre point par point au CCTP, citer nos références.
    activities:
      - key: rediger
        name: Rédiger le mémoire
        agent: team/redacteur-memoire
        inputs: [deliverable:synthese_dce, expected:dce]
        deliverables: [{ key: memoire, name: Mémoire technique }]
  - key: chiffrage
    name: Chiffrage
    needs: [go_no_go]
    activities:
      - key: bpu
        name: Établir le BPU
        deliverables: [{ key: offre_financiere, name: Offre financière }]
  - key: depot
    name: Relecture et dépôt
    needs: [revue_offre]
    activities:
      - key: verifier_ccap
        name: Vérifier les clauses du CCAP
        agent: process/juriste_ccap   # spécifié ci-dessus, créé dans le projet à l'application
        inputs: [expected:dce]
        deliverables: [{ key: note_juridique, name: Note juridique }]
      - key: relire
        name: Relire et ajuster le mémoire
        agent: team/relecteur
        inputs: [deliverable:note_juridique]
        updates: [memoire]
      - key: deposer
        name: Déposer sur la plateforme acheteur
        inputs: [deliverable:memoire, deliverable:offre_financiere]
checkpoints:
  - { key: go_no_go, name: Go / No-Go, needs: [qualification], by: direction, requires: [synthese_dce] }
  - key: revue_offre
    name: Revue de l'offre
    needs: [memoire, chiffrage]
    by: [direction, chef_offre]
    criteria: [Toutes les exigences du CCTP sont traitées, Prix cohérent avec la marge]
    requires: [memoire, offre_financiere]
completion:
  criteria: [Dépôt confirmé par la plateforme acheteur]
  deliverables: [synthese_dce, memoire, offre_financiere]
"#;

const EXAMPLE_FILE: &str = include_str!("../../examples/reponse-appel-offres.yaml");

const SMALL: &str = "schema: 2
key: small
name: Small
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    activities:
      - key: draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
        guidance: Draft carefully.
      - key: extra
        name: Extra
        required: false
  - key: two
    name: Two
    needs: [review]
    optional: true
    activities:
      - key: use
        name: Use
        inputs: [deliverable:note]
checkpoints:
  - { key: review, name: Revue, needs: [one], by: lead, requires: [note] }
  - { key: go, name: Go, needs: [two] }
";

pub(super) fn errors(report: &ProcessReport) -> Vec<&ProcessDiagnostic> {
    report
        .diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Error)
        .collect()
}

pub(super) fn find<'r>(report: &'r ProcessReport, rule: &str) -> &'r ProcessDiagnostic {
    report
        .diagnostics
        .iter()
        .find(|d| d.rule == rule)
        .unwrap_or_else(|| panic!("no {rule} in {:#?}", report.diagnostics))
}

pub(super) fn definition(yaml: &str) -> ProcessDefinition {
    let report = parse_process(yaml, ProcessScope::Project);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    report.definition.unwrap()
}

#[test]
fn spec_example_and_seed_parse_without_errors() {
    for yaml in [SPEC_EXAMPLE, EXAMPLE_FILE] {
        for scope in [ProcessScope::Team, ProcessScope::Project] {
            let report = parse_process(yaml, scope);
            assert!(errors(&report).is_empty(), "{:#?}", report.diagnostics);
            assert!(report.is_valid());
        }
    }
    let report = parse_process(SPEC_EXAMPLE, ProcessScope::Team);
    // `expert` decides at no checkpoint; `relire` reads a same-phase deliverable.
    assert_eq!(find(&report, "unused_role").path, "roles[1]");
    assert_eq!(find(&report, "unused_role").line, Some(6));
    assert_eq!(
        find(&report, "same_phase_input").path,
        "phases[3].activities[1].inputs[0]"
    );
    let def = report.definition.unwrap();
    assert_eq!(def.phases.len(), 4);
    assert_eq!(def.agents[0].key, "juriste_ccap");
}

#[test]
fn small_fixture_is_valid() {
    let report = parse_process(SMALL, ProcessScope::Team);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    assert!(report.diagnostics.is_empty(), "{:#?}", report.diagnostics);
}

#[test]
fn structural_names_reject_controls_but_guidance_and_descriptions_keep_lines() {
    for (name, path) in [
        ("Réponse à appel d'offres", "name"),
        ("Chef d'offre", "roles[0].name"),
        ("Dossier de consultation (DCE)", "expected[0].name"),
        ("Juriste marchés publics", "agents[0].name"),
        ("Qualification Go / No-Go", "phases[0].name"),
        ("Analyser le DCE", "phases[0].activities[0].name"),
        (
            "Synthèse du DCE",
            "phases[0].activities[0].deliverables[0].name",
        ),
    ] {
        for control in ["\\n", "\\t", "\\u007f"] {
            let yaml = SPEC_EXAMPLE.replacen(
                &format!("name: {name}"),
                &format!("name: \"Before{control}after\""),
                1,
            );
            let report = parse_process(&yaml, ProcessScope::Team);
            let diagnostic = find(&report, "invalid_name");
            assert_eq!(diagnostic.path, path);
            assert!(diagnostic.line.is_some());
            assert!(!report.is_valid());
        }
    }
    let yaml = SMALL.replace("name: Go, needs", "name: \"Go\\nNo-Go\", needs");
    assert_eq!(
        find(&parse_process(&yaml, ProcessScope::Team), "invalid_name").path,
        "checkpoints[1].name"
    );
    let yaml = SMALL.replace(
        "guidance: Draft carefully.",
        "guidance: \"Draft carefully.\\nThen check.\\tAgain.\"\n        description: \"First line.\\nSecond line.\"",
    );
    assert!(parse_process(&yaml, ProcessScope::Team).is_valid());
}

#[test]
fn unreadable_and_unknown_keys_are_located() {
    let report = parse_process("schema: 2\nkey: [x\n", ProcessScope::Team);
    assert_eq!(report.definition, None);
    assert_eq!(report.diagnostics[0].rule, "yaml_syntax");
    assert!(report.diagnostics[0].line.is_some());

    let yaml = SMALL.replace(
        "        guidance: Draft carefully.",
        "        contxt: Draft carefully.",
    );
    let report = parse_process(&yaml, ProcessScope::Team);
    let unknown = find(&report, "unknown_key");
    assert_eq!(unknown.line, Some(13));
    assert!(unknown.path.contains("activities[0]"), "{unknown:?}");
    assert!(!report.is_valid());

    for (yaml, rule) in [
        ("", "empty"),
        ("schema: 2\n", "missing_key"),
        (&"x".repeat(MAX_TOTAL_CHARS + 1), "limit_total"),
    ] {
        assert_eq!(
            parse_process(yaml, ProcessScope::Team).diagnostics[0].rule,
            rule
        );
    }
}

#[test]
fn blocking_rules() {
    let cases: Vec<(String, &str, &str)> = vec![
        (
            SMALL.replace("schema: 2", "schema: 1"),
            "schema_version",
            "schema",
        ),
        (
            SMALL.replace("key: small", "key: Small!"),
            "invalid_key",
            "key",
        ),
        (
            SMALL.replace("key: use", "key: draft"),
            "duplicate_key",
            "phases[1].activities[0].key",
        ),
        (
            SMALL.replace("by: lead, requires", "by: leed, requires"),
            "unknown_reference",
            "checkpoints[0].by[0]",
        ),
        (
            SMALL.replace("    name: One\n", "    name: One\n    needs: [two]\n"),
            "needs_cycle",
            "phases[0].needs",
        ),
        (
            SMALL.replace("    needs: [review]\n", ""),
            "not_upstream",
            "phases[1].activities[0].inputs[0]",
        ),
        (
            SMALL.replace("needs: [two] }", "needs: [two], requires: [ghost] }"),
            "unknown_reference",
            "checkpoints[1].requires[0]",
        ),
        (
            SMALL.replace("needs: [two] }", "needs: [two], by: [lead, ghost] }"),
            "unknown_reference",
            "checkpoints[1].by[1]",
        ),
        (
            SMALL.replace("name: Go, needs", "name: ' ', needs"),
            "empty_name",
            "checkpoints[1].name",
        ),
        (
            SMALL.replace(
                "        guidance: Draft carefully.\n",
                "        guidance: Draft carefully.\n        required: false\n",
            ),
            "requires_unavailable",
            "checkpoints[0].requires[0]",
        ),
        (
            // A deliverable of a phase the checkpoint does not need is not presented.
            SMALL
                .replace("needs: [two] }", "needs: [two], requires: [note] }")
                .replace("    needs: [review]\n", ""),
            "requires_unavailable",
            "checkpoints[1].requires[0]",
        ),
        (
            SMALL.replace("needs: [two] }", "needs: [] }"),
            "checkpoint_without_needs",
            "checkpoints[1].needs",
        ),
        (
            SMALL.replace("needs: [two] }", "needs: [three] }"),
            "unknown_reference",
            "checkpoints[1].needs[0]",
        ),
        (
            SMALL.replace("key: go,", "key: two,"),
            "duplicate_key",
            "checkpoints[1].key",
        ),
        (
            SMALL.replace("needs: [one], by", "needs: [one, two], by"),
            "needs_cycle",
            "phases[1].needs",
        ),
        (
            SMALL.replace(
                "        inputs: [deliverable:note]\n",
                "        required: false\n",
            ),
            "no_required_activity",
            "phases[1].activities",
        ),
        (
            SMALL.replace(
                "deliverable:note]",
                "deliverable:note, document:0b6e3a52-4bd8-4a4c-9d39-6a0e1a7b2f10]",
            ),
            "document_scope",
            "phases[1].activities[0].inputs[1]",
        ),
        (
            SMALL.replace(
                "    name: One\n",
                &format!(
                    "    name: One\n    guidance: {}\n",
                    "c".repeat(MAX_GUIDANCE_CHARS + 1)
                ),
            ),
            "limit_text",
            "phases[0].guidance",
        ),
        (
            SMALL.replace(
                "    name: One\n",
                "    name: One\n    description: Use ${secret}\n",
            ),
            "template_syntax",
            "phases[0].description",
        ),
        (
            SMALL.replace(
                "        name: Use\n",
                "        name: Use\n        agent: robot\n",
            ),
            "invalid_agent",
            "phases[1].activities[0].agent",
        ),
        (
            SMALL.replace(
                "        name: Use\n",
                "        name: Use\n        agent: [team/a, process/ghost]\n",
            ),
            "unknown_reference",
            "phases[1].activities[0].agent[1]",
        ),
        (
            SMALL.replace("roles:\n  - { key: lead, name: Lead }\n", "roles: []\n"),
            "missing_roles",
            "roles",
        ),
    ];
    for (yaml, rule, path) in cases {
        let report = parse_process(&yaml, ProcessScope::Team);
        assert!(!report.is_valid(), "{rule}");
        let found = report
            .diagnostics
            .iter()
            .find(|d| d.rule == rule && d.severity == Severity::Error)
            .unwrap_or_else(|| panic!("no {rule} in {:#?}", report.diagnostics));
        assert_eq!(found.path, path, "{rule}");
        if path != "." {
            assert!(found.line.is_some(), "{found:?}");
        }
    }
    // A project copy may cite its documents.
    let yaml = SMALL.replace(
        "deliverable:note]",
        "deliverable:note, document:0b6e3a52-4bd8-4a4c-9d39-6a0e1a7b2f10]",
    );
    assert!(parse_process(&yaml, ProcessScope::Project).is_valid());
    let report = parse_process(
        &SMALL.replace("by: lead, requires", "by: leed, requires"),
        ProcessScope::Team,
    );
    assert_eq!(find(&report, "unknown_reference").suggestions, ["lead"]);
    assert_eq!(find(&report, "unknown_reference").line, Some(26));
}

#[test]
fn warnings() {
    let yaml = SMALL
        .replace(
            "roles:\n  - { key: lead, name: Lead }\n",
            "roles:\n  - { key: lead, name: Lead }\n  - { key: idle, name: Idle }\nagents:\n  - { key: bot, name: Bot, mission: Help }\n",
        )
        .replace("  - { key: go, name: Go, needs: [two] }\n", "")
        .replace(
            "        required: false\n",
            "        required: false\n        deliverables: [{ key: opt, name: Opt }]\n",
        )
        .replace("[deliverable:note]", "[deliverable:note, deliverable:opt]");
    let report = parse_process(&yaml, ProcessScope::Team);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    for rule in [
        "unused_role",
        "unused_agent",
        "phase_without_output",
        "optional_input",
    ] {
        assert_eq!(find(&report, rule).severity, Severity::Warning);
    }
    let message = &find(&report, "optional_input").message;
    assert!(message.contains("uses deliverable \"Opt\""), "{message}");
    assert!(
        message.ends_with("is optional: this input may be missing."),
        "{message}"
    );
    // Without declared inputs, an activity works from what upstream produces: only a
    // deliverable nothing downstream receives, requires or keeps is unused.
    let implicit = SMALL
        .replace("        inputs: [deliverable:note]\n", "")
        .replace(", requires: [note]", "")
        + "completion: { criteria: [Delivered] }\n";
    let report = parse_process(&implicit, ProcessScope::Team);
    assert!(
        report
            .diagnostics
            .iter()
            .all(|d| d.rule != "unused_deliverable"),
        "{:#?}",
        report.diagnostics
    );
    let unconsumed = implicit.replace(
        "        name: Use\n",
        "        name: Use\n        deliverables: [{ key: last, name: Last }]\n",
    );
    let report = parse_process(&unconsumed, ProcessScope::Team);
    assert_eq!(
        find(&report, "unused_deliverable").path,
        "phases[1].activities[0].deliverables[0]"
    );
    // Declared inputs narrow what an activity receives.
    let narrowed = unconsumed
        .replace(
            "phases:\n",
            "expected:\n  - { key: brief, name: Brief }\nphases:\n",
        )
        .replace(
            "        name: Use\n",
            "        name: Use\n        inputs: [expected:brief]\n",
        )
        .replace(
            "        name: Extra\n",
            "        name: Extra\n        inputs: [expected:brief]\n",
        );
    let report = parse_process(&narrowed, ProcessScope::Team);
    assert!(
        report
            .diagnostics
            .iter()
            .any(|d| d.rule == "unused_deliverable"
                && d.path == "phases[0].activities[0].deliverables[0]"),
        "{:#?}",
        report.diagnostics
    );
    // `updates` is reserved: accepted, but it uses no deliverable.
    let reserved = narrowed.replace(
        "        name: Extra\n",
        "        name: Extra\n        updates: [note]\n",
    );
    let report = parse_process(&reserved, ProcessScope::Team);
    assert!(errors(&report).is_empty(), "{:#?}", report.diagnostics);
    assert!(
        report
            .diagnostics
            .iter()
            .any(|d| d.rule == "unused_deliverable"
                && d.path == "phases[0].activities[0].deliverables[0]"),
        "{:#?}",
        report.diagnostics
    );
}

pub(super) fn act(action: ActionKind, target: &str) -> ProcessAction {
    let decision = matches!(
        action,
        ActionKind::DecideGo | ActionKind::DecideGoWithConditions | ActionKind::DecideNoGo
    )
    .then(|| DecisionDetails {
        decided_on: "2026-12-15".into(),
        conditions: None,
    });
    ProcessAction {
        action,
        target: Some(target.into()),
        comment: None,
        document_id: None,
        decision,
    }
}

pub(super) fn linking(key: &str, document: &str) -> ProcessAction {
    ProcessAction {
        document_id: Some(document.into()),
        ..act(ActionKind::LinkDeliverable, key)
    }
}

fn with_comment(request: ProcessAction, comment: &str) -> ProcessAction {
    ProcessAction {
        comment: Some(comment.into()),
        ..request
    }
}

pub(super) fn actor<'a>(user: &'a str, roles: &'a BTreeSet<String>) -> Actor<'a> {
    Actor {
        user,
        roles,
        is_owner: false,
    }
}

fn owner_of(roles: &BTreeSet<String>) -> Actor<'_> {
    Actor {
        user: "owner",
        roles,
        is_owner: true,
    }
}

/// Records a Go at `checkpoint`, as its committee would.
fn decide(state: &mut ProcessState, checkpoint: &str) {
    state.checkpoints.insert(
        checkpoint.into(),
        CheckpointState {
            decision: CheckpointDecision::Go,
            record: CheckpointRecord {
                recorded_by: "lead".into(),
                decided_on: "2026-12-15".into(),
                ..CheckpointRecord::default()
            },
        },
    );
}

#[test]
fn checkpoints_lock_the_work_after_them_until_a_go() {
    let def = definition(SPEC_EXAMPLE);
    let direction = BTreeSet::from(["direction".to_owned()]);
    let nobody = BTreeSet::new();
    let boss = actor("boss", &direction);
    let member = actor("member", &nobody);
    let mut state = ProcessState::default();
    let view = derive_view(&def, &state, &member);
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!(view.current_phase.as_deref(), Some("qualification"));
    assert_eq!(work(&view, "1").status, WorkStatus::Todo);
    // Locked directly or through the phases in between, in process order.
    assert!(work(&view, "1").locked_by.is_empty());
    assert_eq!(work(&view, "2").locked_by, ["go_no_go"]);
    assert_eq!(work(&view, "4").locked_by, ["go_no_go", "revue_offre"]);
    assert_eq!((view.phases_done, view.phases_total), (0, 4));
    // An activity card offers finishing and skipping; starting is the card's own move.
    assert_eq!(
        work(&view, "1.1").actions,
        [ActionKind::FinishActivity, ActionKind::SkipActivity]
    );
    // A locked phase offers nothing on its activities, and refuses each action plainly.
    assert!(work(&view, "2.1").actions.is_empty());
    for request in [
        act(ActionKind::StartActivity, "rediger"),
        act(ActionKind::FinishActivity, "rediger"),
        act(ActionKind::SkipActivity, "rediger"),
        linking("offre_financiere", "doc-of"),
    ] {
        let refused = apply_action(&def, &state, &request, &member).unwrap_err();
        assert_eq!(refused.kind, RefusalKind::Conflict, "{request:?}");
        assert!(
            refused.message.contains("`go_no_go`"),
            "{}",
            refused.message
        );
    }
    // An expected document belongs to no phase: it is linked whenever it comes.
    state = apply_action(&def, &state, &linking("dce", "doc-dce"), &member).unwrap();

    // Opening an agent conversation from the card starts the activity, once.
    let start = act(ActionKind::StartActivity, "analyser_dce");
    state = apply_action(&def, &state, &start, &member).unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(work(&view, "1.1").status, WorkStatus::InProgress);
    assert_eq!(
        apply_action(&def, &state, &start, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
    // A document filed in a deliverables folder shows the work started, locked or not.
    let mut filed = state.clone();
    filed.filed.insert("verifier_ccap".into());
    let view = derive_view(&def, &filed, &member);
    assert_eq!(work(&view, "4.1").status, WorkStatus::InProgress);

    // A checkpoint is decidable at any time; what it requires is listed, never awaited.
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Pending);
    assert_eq!(view.checkpoints[0].missing, ["synthese_dce"]);
    assert!(view.checkpoints[0].actions.contains(&ActionKind::DecideGo));
    let go = act(ActionKind::DecideGo, "go_no_go");
    let refused = apply_action(&def, &state, &go, &member).unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Forbidden);
    assert_eq!(
        refused.denial,
        Some(ActionDenial {
            reason: DenialReason::RoleRequired,
            roles: vec!["direction".into()]
        })
    );
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::DecideNoGo, "go_no_go"),
            &boss
        )
        .unwrap_err()
        .kind,
        RefusalKind::Invalid,
        "No-Go requires a comment"
    );
    let undated = ProcessAction {
        decision: None,
        ..go.clone()
    };
    assert_eq!(
        apply_action(&def, &state, &undated, &boss)
            .unwrap_err()
            .kind,
        RefusalKind::Invalid,
        "A decision states its day"
    );
    // Minutes are a deliverable of the checkpoint, never a document of the decision.
    let with_minutes = ProcessAction {
        document_id: Some("minutes".into()),
        ..go.clone()
    };
    assert_eq!(
        apply_action(&def, &state, &with_minutes, &boss)
            .unwrap_err()
            .kind,
        RefusalKind::Invalid
    );
    // A checkpoint is decided, an activity finished: each action names its own kind.
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::DecideGo, "qualification"),
            &boss
        )
        .unwrap_err()
        .kind,
        RefusalKind::NotFound
    );
    let go = ProcessAction {
        comment: Some("  Bonne chance  ".into()),
        decision: Some(DecisionDetails {
            decided_on: "2026-12-14".into(),
            conditions: Some("ignored on a plain Go".into()),
        }),
        ..go
    };
    state = apply_action(&def, &state, &go, &boss).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Go);
    // The Go unlocks the phases right after it; the one after the next checkpoint waits.
    assert!(work(&view, "2").locked_by.is_empty());
    assert_eq!(work(&view, "4").locked_by, ["revue_offre"]);
    // One person records the committee's decision; there is no vote per member.
    assert_eq!(
        view.checkpoints[0].record,
        Some(CheckpointRecord {
            recorded_by: "boss".into(),
            decided_on: "2026-12-14".into(),
            conditions: None,
            comment: Some("Bonne chance".into()),
        })
    );
    assert_eq!(
        apply_action(&def, &state, &go, &boss).unwrap_err().kind,
        RefusalKind::Conflict,
        "a decided checkpoint is reopened first"
    );
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "rediger"),
        &member,
    )
    .unwrap();
    state = apply_action(
        &def,
        &state,
        &linking("offre_financiere", "doc-of"),
        &member,
    )
    .unwrap();

    // Reopening a decision locks the work after it again, done work included.
    let reopen_go = with_comment(act(ActionKind::ReopenCheckpoint, "go_no_go"), "Revoir");
    let relocked = apply_action(&def, &state, &reopen_go, &boss).unwrap();
    let view = derive_view(&def, &relocked, &member);
    assert_eq!(work(&view, "2").locked_by, ["go_no_go"]);
    assert_eq!(work(&view, "2").status, WorkStatus::Done);
    assert!(work(&view, "2.1").actions.is_empty());

    // A committee: any of its roles records the decision; conditions are owed.
    let chef = BTreeSet::from(["chef_offre".to_owned()]);
    let chef = actor("chef", &chef);
    let conditional = act(ActionKind::DecideGoWithConditions, "revue_offre");
    assert_eq!(
        apply_action(&def, &state, &conditional, &chef)
            .unwrap_err()
            .kind,
        RefusalKind::Invalid,
        "A Go with conditions states them"
    );
    let mut conditional = conditional;
    if let Some(details) = conditional.decision.as_mut() {
        details.conditions = Some("Relire la partie sécurité".into());
    }
    let committee = apply_action(&def, &state, &conditional, &member).unwrap_err();
    assert_eq!(
        committee.denial.map(|d| d.roles),
        Some(vec!["direction".to_owned(), "chef_offre".to_owned()])
    );
    let conditioned = apply_action(&def, &state, &conditional, &chef).unwrap();
    let view = derive_view(&def, &conditioned, &boss);
    assert_eq!(
        view.checkpoints[1]
            .record
            .as_ref()
            .and_then(|c| c.conditions.as_deref()),
        Some("Relire la partie sécurité")
    );
    // A Go with conditions unlocks as a Go does.
    assert!(work(&view, "4").locked_by.is_empty());

    // A No-Go stops the process and keeps the work after it locked; its deciders or an
    // owner reopen it, with a reason. Reopening cancels that decision only.
    let no_go = with_comment(act(ActionKind::DecideNoGo, "revue_offre"), "Trop cher");
    state = apply_action(&def, &state, &no_go, &chef).unwrap();
    assert_eq!(process_status(&def, &state), ProcessStatus::NoGo);
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::FinishActivity, "deposer"),
            &member,
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
    let reopen = act(ActionKind::ReopenCheckpoint, "revue_offre");
    assert_eq!(
        apply_action(&def, &state, &reopen, &chef).unwrap_err().kind,
        RefusalKind::Invalid,
        "a reopening says why"
    );
    let reopen = with_comment(reopen, "Nouveau budget");
    let refused = apply_action(&def, &state, &reopen, &member).unwrap_err();
    assert_eq!(
        refused.denial.map(|d| d.reason),
        Some(DenialReason::DeciderRequired)
    );
    state = apply_action(&def, &state, &reopen, &owner_of(&nobody)).unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!(view.checkpoints[1].status, CheckpointStatus::Pending);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Go);

    // Done once every phase is done and every checkpoint decided; still open to work.
    for activity in ["analyser_dce", "bpu"] {
        state = apply_action(
            &def,
            &state,
            &act(ActionKind::FinishActivity, activity),
            &member,
        )
        .unwrap();
    }
    state = apply_action(&def, &state, &conditional, &chef).unwrap();
    for activity in ["verifier_ccap", "relire", "deposer"] {
        state = apply_action(
            &def,
            &state,
            &act(ActionKind::FinishActivity, activity),
            &member,
        )
        .unwrap();
    }
    let view = derive_view(&def, &state, &member);
    assert_eq!(view.status, ProcessStatus::Done);
    assert_eq!((view.phases_done, view.phases_total), (4, 4));
    assert_eq!(view.current_phase, None);
    let reopened = apply_action(
        &def,
        &state,
        &act(ActionKind::ReopenActivity, "deposer"),
        &member,
    )
    .unwrap();
    assert_eq!(process_status(&def, &reopened), ProcessStatus::Running);
}

/// A process whose checkpoint files its minutes, worked from after it.
const WITH_MINUTES: &str = "schema: 2
key: minutes
name: Minutes
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    activities:
      - key: draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
  - key: two
    name: Two
    needs: [review]
    activities:
      - key: use
        name: Use
  - key: three
    name: Three
    needs: [two]
    activities:
      - key: close
        name: Close
        inputs: [deliverable:review_minutes]
checkpoints:
  - key: review
    name: Revue
    needs: [one]
    by: lead
    requires: [note]
    deliverables: [{ key: review_minutes, name: Compte rendu, description: Décision et réserves. }]
  - key: final
    name: Final
    needs: [three]
    requires: [review_minutes]
";

#[test]
fn a_checkpoint_files_its_own_deliverables() {
    let def = definition(WITH_MINUTES);
    let tree = def.tree();
    assert_eq!(tree.document_name("review_minutes"), "Compte rendu");
    assert!(matches!(
        tree.producer("review_minutes"),
        Some(Producer::Checkpoint(c)) if c.key == "review"
    ));
    let lead = BTreeSet::from(["lead".to_owned()]);
    let lead = actor("lead", &lead);
    let mut state = ProcessState::default();
    // Its minutes are linked before or after the decision, while the work after it is
    // locked.
    state = apply_action(&def, &state, &linking("review_minutes", "doc-cr"), &lead).unwrap();
    state = apply_action(&def, &state, &linking("note", "doc-n"), &lead).unwrap();
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &lead,
    )
    .unwrap();
    let view = derive_view(&def, &state, &lead);
    assert!(
        view.deliverables
            .iter()
            .any(|d| d.key == "review_minutes" && d.document_id.as_deref() == Some("doc-cr"))
    );
    // Upstream deliverables reach the phases after it only once it is decided.
    assert!(
        work(&view, "2.1")
            .inputs
            .iter()
            .all(|i| i.reference != "deliverable:review_minutes")
    );
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "review"), &lead).unwrap();
    let view = derive_view(&def, &state, &lead);
    let inputs: Vec<&str> = work(&view, "2.1")
        .inputs
        .iter()
        .map(|i| i.reference.as_str())
        .collect();
    assert_eq!(inputs, ["deliverable:note", "deliverable:review_minutes"]);
    assert_eq!(
        work(&view, "3.1").inputs,
        [InputView {
            reference: "deliverable:review_minutes".into(),
            available: true,
            document_id: Some("doc-cr".into()),
        }]
    );
    // A later checkpoint presents them; its own deliverables it cannot.
    assert!(view.checkpoints[1].missing.is_empty());
    let own = WITH_MINUTES.replace("requires: [note]", "requires: [note, review_minutes]");
    let report = parse_process(&own, ProcessScope::Team);
    assert_eq!(
        find(&report, "requires_unavailable").path,
        "checkpoints[0].requires[1]"
    );
    // Their keys share the deliverables' namespace and need a name.
    let taken = WITH_MINUTES.replace(
        "key: review_minutes, name: Compte rendu",
        "key: note, name: \" \"",
    );
    let report = parse_process(&taken, ProcessScope::Team);
    assert_eq!(
        find(&report, "duplicate_key").path,
        "checkpoints[0].deliverables[0].key"
    );
    assert_eq!(
        find(&report, "empty_name").path,
        "checkpoints[0].deliverables[0].name"
    );
    // An input downstream of nothing that produces it is refused.
    let early = WITH_MINUTES.replace(
        "      - key: draft\n        name: Draft\n",
        "      - key: draft\n        name: Draft\n        inputs: [deliverable:review_minutes]\n",
    );
    let report = parse_process(&early, ProcessScope::Team);
    assert_eq!(
        find(&report, "not_upstream").path,
        "phases[0].activities[0].inputs[0]"
    );
    // Unused, it is said like an activity's; worked from downstream, it is used.
    let unused = WITH_MINUTES
        .replace(
            "    requires: [review_minutes]\n",
            "    deliverables: [{ key: final_note, name: Note finale }]\n",
        )
        .replace(
            "name: Minutes\n",
            "name: Minutes\ncompletion: { deliverables: [note] }\n",
        );
    let report = parse_process(&unused, ProcessScope::Team);
    assert!(report.is_valid(), "{:#?}", report.diagnostics);
    let unused_paths: Vec<&str> = report
        .diagnostics
        .iter()
        .filter(|d| d.rule == "unused_deliverable")
        .map(|d| d.path.as_str())
        .collect();
    assert_eq!(unused_paths, ["checkpoints[1].deliverables[0]"]);
}

#[test]
fn finishing_skipping_and_reopening_belong_to_every_writer() {
    let def = definition(SMALL);
    let nobody = BTreeSet::new();
    let member = actor("member", &nobody);
    let state = ProcessState::default();
    // Finishing is never refused for a missing deliverable: the card shows it missing.
    let finished = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &member,
    )
    .unwrap();
    let view = derive_view(&def, &finished, &member);
    assert_eq!(work(&view, "1.1").status, WorkStatus::Done);
    assert_eq!(work(&view, "1.1").actions, [ActionKind::ReopenActivity]);
    assert_eq!(view.deliverables[0].document_id, None);
    // A reopened finished activity goes back to work.
    let reopened = apply_action(
        &def,
        &finished,
        &act(ActionKind::ReopenActivity, "draft"),
        &member,
    )
    .unwrap();
    assert_eq!(
        work_status(&reopened, &def.phases[0].activities[0]),
        WorkStatus::InProgress
    );
    // Skipping needs no reason; a reopened skipped activity goes back to do, or to work
    // when a deliverable of it is already there.
    let skipped = apply_action(
        &def,
        &state,
        &act(ActionKind::SkipActivity, "draft"),
        &member,
    )
    .unwrap();
    let view = derive_view(&def, &skipped, &member);
    assert_eq!(work(&view, "1.1").status, WorkStatus::Skipped);
    // Its deliverable is no longer missing at the checkpoint.
    assert!(view.checkpoints[0].missing.is_empty());
    let reopen = act(ActionKind::ReopenActivity, "draft");
    let back = apply_action(&def, &skipped, &reopen, &member).unwrap();
    assert_eq!(
        work_status(&back, &def.phases[0].activities[0]),
        WorkStatus::Todo
    );
    let linked = apply_action(&def, &skipped, &linking("note", "doc"), &member).unwrap();
    let back = apply_action(&def, &linked, &reopen, &member).unwrap();
    assert_eq!(
        work_status(&back, &def.phases[0].activities[0]),
        WorkStatus::InProgress
    );
    for (state, action) in [
        (&state, ActionKind::ReopenActivity),
        (&finished, ActionKind::FinishActivity),
        (&finished, ActionKind::SkipActivity),
    ] {
        assert_eq!(
            apply_action(&def, state, &act(action, "draft"), &member)
                .unwrap_err()
                .kind,
            RefusalKind::Conflict,
            "{action:?}"
        );
    }
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::FinishActivity, "ghost"),
            &member
        )
        .unwrap_err()
        .kind,
        RefusalKind::NotFound
    );
}

#[test]
fn phases_read_their_status_from_their_activities() {
    let def = definition(SMALL);
    let nobody = BTreeSet::new();
    let member = actor("member", &nobody);
    let mut state = ProcessState::default();
    // An optional phase nobody started is not owed.
    let view = derive_view(&def, &state, &member);
    assert_eq!((view.phases_done, view.phases_total), (0, 1));
    // An optional activity nobody started is not owed either.
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &member,
    )
    .unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(work(&view, "1").status, WorkStatus::Done);
    assert_eq!(
        (
            work(&view, "1").required_done,
            work(&view, "1").required_total
        ),
        (1, 1)
    );
    assert_eq!((view.phases_done, view.phases_total), (1, 1));
    // The decisions are still awaited: the phase after one is locked, not current.
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!(work(&view, "2").locked_by, ["review"]);
    assert_eq!(view.current_phase, None);
    // Once started, the optional activity is owed until done or skipped.
    let started = apply_action(
        &def,
        &state,
        &act(ActionKind::StartActivity, "extra"),
        &member,
    )
    .unwrap();
    assert_eq!(
        work_status(&started, &def.phases[0]),
        WorkStatus::InProgress
    );
    decide(&mut state, "review");
    let view = derive_view(&def, &state, &member);
    assert_eq!(view.current_phase.as_deref(), Some("two"));
    decide(&mut state, "go");
    assert_eq!(process_status(&def, &state), ProcessStatus::Done);
    // Started, the optional phase is owed.
    let mut filed = state.clone();
    filed.filed.insert("use".into());
    let view = derive_view(&def, &filed, &member);
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!((view.phases_done, view.phases_total), (1, 2));
}

#[test]
fn the_view_says_who_decides() {
    let def = definition(SMALL);
    let nobody = BTreeSet::new();
    let lead_roles = BTreeSet::from(["lead".to_owned()]);
    let member = actor("member", &nobody);
    let lead = actor("lead", &lead_roles);
    let role = |reason| ActionDenial {
        reason,
        roles: vec!["lead".into()],
    };
    let denied_of = |denied: &[DeniedAction], action| {
        denied
            .iter()
            .find(|d| d.action == action)
            .map(|d| d.denial.clone())
    };
    let mut state = ProcessState::default();
    let view = derive_view(&def, &state, &member);
    assert!(view.checkpoints[0].actions.is_empty());
    for decision in [
        ActionKind::DecideGo,
        ActionKind::DecideGoWithConditions,
        ActionKind::DecideNoGo,
    ] {
        assert_eq!(
            denied_of(&view.checkpoints[0].denied, decision),
            Some(role(DenialReason::RoleRequired))
        );
    }
    // Without deciding roles, every writer decides.
    assert_eq!(
        view.checkpoints[1].actions,
        [
            ActionKind::DecideGo,
            ActionKind::DecideGoWithConditions,
            ActionKind::DecideNoGo
        ]
    );
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "review"), &lead).unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(
        denied_of(&view.checkpoints[0].denied, ActionKind::ReopenCheckpoint),
        Some(role(DenialReason::DeciderRequired))
    );
    // What the state refuses is neither offered nor denied: it is not a role matter.
    assert!(denied_of(&view.checkpoints[0].denied, ActionKind::DecideGo).is_none());
    assert_eq!(
        derive_view(&def, &state, &owner_of(&nobody)).checkpoints[0].actions,
        [ActionKind::ReopenCheckpoint]
    );
}

#[test]
fn adjustments_are_classified_and_never_refused() {
    let applied = definition(SMALL);
    let nobody = BTreeSet::new();
    let member = actor("member", &nobody);
    let mut state = apply_action(
        &applied,
        &ProcessState::default(),
        &act(ActionKind::StartActivity, "extra"),
        &member,
    )
    .unwrap();
    let draft = definition(
        &SMALL
            .replace(
                "      - key: extra\n        name: Extra\n        required: false\n",
                "      - key: added\n        name: Added\n",
            )
            .replace("    name: Two\n", "    name: Two renamed\n")
            .replace(
                "roles:\n",
                "agents:\n  - { key: bot, name: Bot, mission: Help }\nroles:\n",
            ),
    );
    let plan = diff_for_apply(&applied, &draft, &state);
    let rules = |changes: &[ApplyChange]| -> Vec<String> {
        changes.iter().map(|c| c.rule.clone()).collect()
    };
    assert!(rules(&plan.to_confirm).contains(&"activity_removed_with_work".to_owned()));
    assert!(rules(&plan.to_confirm).contains(&"agent_to_create".to_owned()));
    assert!(rules(&plan.direct).contains(&"activity_added".to_owned()));
    assert!(rules(&plan.direct).contains(&"phase_changed".to_owned()));
    assert_eq!(plan.agents_to_create[0].key, "bot");
    // Changing what a phase comes after is direct: it locks nothing.
    let with_need = definition(&SMALL.replace(
        "  - key: two\n    name: Two\n    needs: [review]\n",
        "  - key: zero\n    name: Zero\n    activities: [{ key: z, name: Z }]\n  - key: two\n    name: Two\n    needs: [review, zero]\n",
    ));
    let plan = diff_for_apply(&applied, &with_need, &state);
    assert!(rules(&plan.direct).contains(&"needs_changed".to_owned()));
    assert!(rules(&plan.direct).contains(&"phase_added".to_owned()));
    // A decided checkpoint changes after confirmation; an undecided one directly.
    decide(&mut state, "review");
    let renamed = definition(
        &SMALL
            .replace("name: Revue,", "name: Revue finale,")
            .replace("name: Go,", "name: Feu vert,"),
    );
    let plan = diff_for_apply(&applied, &renamed, &state);
    assert_eq!(rules(&plan.to_confirm), ["decided_checkpoint_changed"]);
    assert!(rules(&plan.direct).contains(&"checkpoint_changed".to_owned()));
    // A finished process changes too.
    let mut done = ProcessState::default();
    for activity in ["draft", "use"] {
        done.activities.insert(
            activity.into(),
            ActivityState {
                status: ActivityProgress::Done,
            },
        );
    }
    decide(&mut done, "review");
    decide(&mut done, "go");
    assert_eq!(process_status(&applied, &done), ProcessStatus::Done);
    let plan = diff_for_apply(&applied, &draft, &done);
    assert!(rules(&plan.direct).contains(&"phase_changed".to_owned()));
}

#[test]
fn facts_of_removed_keys_do_not_come_back() {
    let def = definition(SMALL);
    let mut state = ProcessState::default();
    state.deliverables.insert(
        "gone".into(),
        DeliverableLink {
            document_id: Some("d".into()),
        },
    );
    for (key, status) in [
        ("draft", ActivityProgress::InProgress),
        ("gone", ActivityProgress::Done),
    ] {
        state
            .activities
            .insert(key.into(), ActivityState { status });
    }
    decide(&mut state, "gone_checkpoint");
    let next = reconcile_state(&def, &state);
    assert!(next.deliverables.is_empty());
    assert!(next.checkpoints.is_empty());
    assert_eq!(
        next.activities.keys().collect::<Vec<_>>(),
        [&"draft".to_owned()]
    );
}

#[test]
fn removing_a_link_is_journaled_as_unlinked() {
    let mut link = act(ActionKind::LinkDeliverable, "note");
    assert_eq!(link.event_kind(), "deliverable_unlinked");
    link.document_id = Some("doc".into());
    assert_eq!(link.event_kind(), "deliverable_linked");
    assert_eq!(
        act(ActionKind::StartActivity, "draft").event_kind(),
        "activity_started"
    );
}

#[test]
fn inputs_are_every_finished_upstream_deliverable_unless_declared() {
    let nobody = BTreeSet::new();
    let member = actor("member", &nobody);
    let implicit = definition(
        &SMALL
            .replace("        inputs: [deliverable:note]\n", "")
            .replace(
                "phases:\n",
                "expected:\n  - { key: brief, name: Brief }\nphases:\n",
            ),
    );
    let declared = definition(SMALL);
    let inputs = |def: &ProcessDefinition, state: &ProcessState, phase: usize, activity: usize| {
        work(
            &derive_view(def, state, &member),
            &format!("{}.{}", phase + 1, activity + 1),
        )
        .inputs
        .iter()
        .map(|i| (i.reference.clone(), i.available, i.document_id.clone()))
        .collect::<Vec<_>>()
    };
    let mut state = ProcessState::default();
    assert!(inputs(&implicit, &state, 1, 0).is_empty());
    // A declared input is listed while missing: it is owed.
    assert_eq!(
        inputs(&declared, &state, 1, 0),
        [("deliverable:note".to_owned(), false, None)]
    );
    for (key, document) in [("brief", "doc-brief"), ("note", "doc-note")] {
        state = apply_action(&implicit, &state, &linking(key, document), &member).unwrap();
    }
    // A linked deliverable counts once its activity is done; expected documents count
    // once linked.
    let brief = (
        "expected:brief".to_owned(),
        true,
        Some("doc-brief".to_owned()),
    );
    assert_eq!(
        inputs(&implicit, &state, 1, 0),
        std::slice::from_ref(&brief)
    );
    // A declared deliverable shows its document once linked, still unavailable.
    assert_eq!(
        inputs(&declared, &state, 1, 0),
        [(
            "deliverable:note".to_owned(),
            false,
            Some("doc-note".to_owned())
        )]
    );
    state = apply_action(
        &implicit,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &member,
    )
    .unwrap();
    let note = (
        "deliverable:note".to_owned(),
        true,
        Some("doc-note".to_owned()),
    );
    assert_eq!(
        inputs(&implicit, &state, 1, 0),
        [brief.clone(), note.clone()]
    );
    // The other activities of the phase receive it too, never its own activity.
    assert_eq!(
        inputs(&implicit, &state, 0, 1),
        [brief.clone(), note.clone()]
    );
    assert_eq!(inputs(&implicit, &state, 0, 0), [brief]);
    assert_eq!(inputs(&declared, &state, 1, 0), [note]);
}

#[test]
fn reviews_and_validations_are_upgraded() {
    let old = "schema: 2
key: old
name: Old
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    activities:
      - key: draft   # the first draft
        name: Draft
        review_by: lead
        deliverables: [{ key: note, name: Note }]
      - { key: extra, name: Extra, review_by: lead, required: false }
  - key: two
    name: Two
    needs: [one]
    optional: true
    activities: [{ key: use, name: Use }]
completion:
  by: lead   # the director
  deliverables: [note]
";
    let yaml = upgrade_reviews(old).unwrap();
    assert!(!yaml.contains("review_by"), "{yaml}");
    assert!(!yaml.contains("by:"), "{yaml}");
    assert!(
        yaml.contains("      - key: draft   # the first draft\n"),
        "{yaml}"
    );
    let def = definition(&yaml);
    assert_eq!(def.completion.as_ref().unwrap().deliverables, ["note"]);
    assert_eq!(upgrade_reviews(&yaml), None);
    assert_eq!(upgrade_reviews("not: [valid"), None);
    // A completion holding only its validating role goes with it.
    let only = old.replace("  deliverables: [note]\n", "");
    let yaml = upgrade_reviews(&only).unwrap();
    assert!(!yaml.contains("completion"), "{yaml}");
    assert!(definition(&yaml).completion.is_none());

    // Validated or awaiting validation, a finished activity is done; a decided phase
    // leaves what it did not do skipped.
    let state = serde_json::json!({
        "activities": {
            "draft": {"status": "done", "validated_by": null},
            "extra": {"status": "in_progress", "validated_by": null}
        },
        "phases": {"one": {"decision": "validated"}, "two": {"decision": null}},
        "checkpoints": {},
        "deliverables": {"note": {"document_id": "doc"}},
        "completion": "done"
    });
    let upgraded = upgrade_review_state(&def, &state).unwrap();
    assert_eq!(
        upgraded,
        serde_json::json!({
            "activities": {"draft": {"status": "done"}, "extra": {"status": "skipped"}},
            "checkpoints": {},
            "deliverables": {"note": {"document_id": "doc"}}
        })
    );
    assert_eq!(upgrade_review_state(&def, &upgraded), None);
    let state: ProcessState = serde_json::from_value(upgraded).unwrap();
    assert_eq!(process_status(&def, &state), ProcessStatus::Done);
}

#[test]
fn a_pasted_older_process_says_what_changed() {
    for (from, to, said) in [
        (
            "        guidance: Draft carefully.\n",
            "        guidance: Draft carefully.\n        review_by: lead\n",
            "no longer have a reviewer",
        ),
        (
            "checkpoints:\n",
            "completion: { by: lead }\ncheckpoints:\n",
            "no longer waits for a final validation",
        ),
        (
            "phases:\n",
            "groups:\n  - { key: stage, name: Stage }\nphases:\n",
            "A process has no groups",
        ),
        (
            "    name: Two\n",
            "    name: Two\n    group: stage\n",
            "A phase belongs to no group",
        ),
    ] {
        let report = parse_process(&SMALL.replace(from, to), ProcessScope::Team);
        let unknown = find(&report, "unknown_key");
        assert!(unknown.message.contains(said), "{unknown:?}");
        assert!(!report.is_valid());
    }
}

#[test]
fn created_agents_are_rewritten_keeping_comments() {
    let created = BTreeMap::from([("juriste_ccap".to_owned(), "project/juriste-ccap".to_owned())]);
    let rewritten = rewrite_agents(SPEC_EXAMPLE, &created, &BTreeSet::new()).unwrap();
    assert!(rewritten.contains("agent: project/juriste-ccap   # spécifié ci-dessus"));
    assert!(!rewritten.contains("agents:"));
    assert!(parse_process(&rewritten, ProcessScope::Project).is_valid());

    let dropped = BTreeSet::from(["juriste_ccap".to_owned()]);
    let rewritten = rewrite_agents(SPEC_EXAMPLE, &BTreeMap::new(), &dropped).unwrap();
    assert!(!rewritten.contains("process/"));
    assert!(!rewritten.contains("juriste_ccap"));
    let report = parse_process(&rewritten, ProcessScope::Project);
    assert!(report.is_valid(), "{rewritten}\n{:#?}", report.diagnostics);

    let list = SMALL
        .replace(
            "roles:\n",
            "agents:\n  - { key: bot, name: Bot, mission: Help }\n  - { key: keep, name: Keep, mission: Help }\nroles:\n",
        )
        .replace(
            "        name: Use\n",
            "        name: Use\n        agent: [team/a, process/bot, process/keep]\n",
        );
    let rewritten =
        rewrite_agents(&list, &BTreeMap::new(), &BTreeSet::from(["bot".to_owned()])).unwrap();
    let def = definition(&rewritten);
    assert_eq!(def.agents.len(), 1);
    assert_eq!(
        def.phases[1].activities[0].agent,
        Some(AgentRefs::Many(vec![
            "team/a".into(),
            "process/keep".into()
        ]))
    );
}

#[test]
fn agent_brief_is_optional_and_bounded() {
    let with_brief = SPEC_EXAMPLE.replace(
        "    instructions: |\n",
        "    brief: Relit le CCAP en phase de qualification et rend une note de risques.\n    instructions: |\n",
    );
    let def = definition(&with_brief);
    assert_eq!(
        def.agents[0].brief.as_deref(),
        Some("Relit le CCAP en phase de qualification et rend une note de risques.")
    );
    assert!(definition(SPEC_EXAMPLE).agents[0].brief.is_none());

    let long = SPEC_EXAMPLE.replace(
        "    instructions: |\n",
        &format!(
            "    brief: {}\n    instructions: |\n",
            "a".repeat(MAX_BRIEF_CHARS + 1)
        ),
    );
    let report = parse_process(&long, ProcessScope::Team);
    assert!(
        report
            .diagnostics
            .iter()
            .any(|d| d.path == "agents[0].brief"),
        "{:#?}",
        report.diagnostics
    );
}

#[test]
fn an_agent_entry_names_a_team_agent_or_a_brief_never_both() {
    let with = |entry: &str| {
        SMALL
            .replace("roles:\n", &format!("agents:\n  - {entry}\nroles:\n"))
            .replace(
                "        name: Use\n",
                "        name: Use\n        agent: process/reviewer\n",
            )
    };
    let team = definition(&with(
        "{ key: reviewer, name: Relecteur, mission: Relit, team_agent: legal-reviewer }",
    ));
    assert_eq!(team.agents[0].team_agent.as_deref(), Some("legal-reviewer"));
    // Definitions written before the field still parse.
    assert_eq!(
        definition(&with("{ key: reviewer, name: Relecteur, mission: Relit }")).agents[0]
            .team_agent,
        None
    );
    let both = parse_process(
        &with("{ key: reviewer, name: R, mission: M, brief: B, team_agent: legal-reviewer }"),
        ProcessScope::Team,
    );
    assert_eq!(
        find(&both, "team_agent_with_brief").path,
        "agents[0].team_agent"
    );
    assert!(!both.is_valid());
    let invalid = parse_process(
        &with("{ key: reviewer, name: R, mission: M, team_agent: Legal Reviewer }"),
        ProcessScope::Team,
    );
    find(&invalid, "invalid_team_agent");

    // Apply adds the team agent instead of creating one and rewrites to `team/`.
    let plan = diff_for_apply(&definition(SMALL), &team, &ProcessState::default());
    assert!(plan.agents_to_create.is_empty());
    assert_eq!(plan.team_agents[0].key, "reviewer");
    assert!(plan.direct.iter().any(|c| c.rule == "team_agent_added"));
    let created = BTreeMap::from([("reviewer".to_owned(), "team/legal-reviewer".to_owned())]);
    let rewritten = rewrite_agents(
        &with("{ key: reviewer, name: Relecteur, mission: Relit, team_agent: legal-reviewer }"),
        &created,
        &BTreeSet::new(),
    )
    .unwrap();
    let def = definition(&rewritten);
    assert!(def.agents.is_empty());
    assert_eq!(
        def.phases[1].activities[0].agent,
        Some(AgentRefs::One("team/legal-reviewer".into()))
    );
}

#[test]
fn gate_upgrade_keeps_listed_checkpoints_and_key_limits() {
    let long = "a".repeat(64);
    let old = format!(
        "schema: 2
key: old
name: Old
roles:
  - {{ key: lead, name: Lead }}
phases:
  - key: {long}
    name: Long
    activities: [{{ key: draft, name: Draft }}]
  - gate: {{ type: approval }}
    key: two
    name: Two
    needs: [{long}]
    activities: [{{ key: use, name: Use }}]
  - key: three
    name: Three
    needs: [two]
    activities: [{{ key: end, name: End }}]
checkpoints:
  - key: two_checkpoint   # kept
    name: Kept
    needs: [{long}]
"
    );
    let upgraded = upgrade_gates(&old).unwrap();
    assert!(upgraded.yaml.contains("  - key: two_checkpoint   # kept\n"));
    let def = definition(&upgraded.yaml);
    let keys: Vec<&str> = def.checkpoints.iter().map(|c| c.key.as_str()).collect();
    assert_eq!(keys, ["two_checkpoint", "two_checkpoint_2"]);
    assert_eq!(def.phase("three").unwrap().needs, ["two_checkpoint_2"]);
    // A long phase key still gives a valid checkpoint key.
    let base = "b".repeat(64);
    let taken = format!("{base}_checkpoint");
    let fitted = upgrade_gates(&format!(
        "schema: 2\nkey: k\nname: K\nroles:\n  - {{ key: lead, name: Lead }}\nphases:\n  - key: {base}\n    name: B\n    activities: [{{ key: x, name: X }}]\n    gate: {{ type: approval }}\n"
    ))
    .unwrap();
    assert!(fitted.moved[0].checkpoint.len() <= 64);
    assert!(taken.starts_with(&fitted.moved[0].checkpoint));
    definition(&fitted.yaml);
}

#[test]
fn gates_become_checkpoints_between_phases() {
    let old = "schema: 2
key: old
name: Old
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    activities:
      - key: draft   # the first draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
    gate:
      type: go_no_go
      by: lead
      requires: [note]
  - key: one_checkpoint
    name: Taken key
    needs: [one]
    activities: [{ key: use, name: Use }]
    gate: { type: approval, criteria: [Ok] }
  - key: three
    name: Three
    needs:
      - one
      - one_checkpoint
    activities: [{ key: end, name: End }]
";
    let upgraded = upgrade_gates(old).unwrap();
    assert_eq!(
        upgraded.moved,
        [
            MovedGate {
                phase: "one".into(),
                checkpoint: "one_checkpoint_2".into()
            },
            MovedGate {
                phase: "one_checkpoint".into(),
                checkpoint: "one_checkpoint_checkpoint".into()
            },
        ]
    );
    assert!(
        upgraded
            .yaml
            .contains("      - key: draft   # the first draft\n")
    );
    let def = definition(&upgraded.yaml);
    assert_eq!(
        def.phase("one_checkpoint").unwrap().needs,
        ["one_checkpoint_2"]
    );
    assert_eq!(
        def.phase("three").unwrap().needs,
        ["one_checkpoint_2", "one_checkpoint_checkpoint"]
    );
    let go = def.checkpoint("one_checkpoint_2").unwrap();
    assert_eq!(
        (go.name.as_str(), go.by.as_slice()),
        ("Go / No-Go", &["lead".to_owned()][..])
    );
    assert_eq!(go.requires, ["note"]);
    assert_eq!(go.needs, ["one"]);
    let approval = def.checkpoint("one_checkpoint_checkpoint").unwrap();
    assert_eq!(approval.name, "Validation de la phase");
    assert!(approval.by.is_empty());
    assert_eq!(approval.criteria, ["Ok"]);
    // Nothing to move: untouched.
    assert_eq!(upgrade_gates(&upgraded.yaml), None);
    assert_eq!(upgrade_gates("not: [valid"), None);

    // Decisions move to the checkpoints; a skipped phase keeps its skip, and the phases
    // that had opened after it stay open behind a Go.
    let state = serde_json::json!({
        "phases": {"one": {"decision": "go"}, "one_checkpoint": {"decision": "skipped"}},
        "activities": {}
    });
    let next = upgrade_gate_state(&state, &upgraded.moved, |phase| GateDecision {
        recorded_by: format!("{phase}-lead"),
        decided_on: "2026-12-01".into(),
        comment: Some("Allons-y".into()),
    });
    assert_eq!(next["phases"]["one"]["decision"], "validated");
    assert_eq!(next["phases"]["one_checkpoint"]["decision"], "skipped");
    // The next step drops the phases' decisions: what a skipped phase left undone is
    // skipped.
    let next = upgrade_review_state(&def, &next).unwrap();
    assert_eq!(next["activities"]["use"]["status"], "skipped");
    let next: ProcessState = serde_json::from_value(next).unwrap();
    let decided = &next.checkpoints["one_checkpoint_2"];
    assert_eq!(decided.decision, CheckpointDecision::Go);
    assert_eq!(decided.record.recorded_by, "one-lead");
    assert_eq!(decided.record.comment.as_deref(), Some("Allons-y"));
    let after_skip = &next.checkpoints["one_checkpoint_checkpoint"];
    assert_eq!(after_skip.decision, CheckpointDecision::Go);
    assert_eq!(after_skip.record.recorded_by, "one_checkpoint-lead");
    let view = derive_view(
        &def,
        &next,
        &Actor {
            user: "lead",
            roles: &BTreeSet::new(),
            is_owner: false,
        },
    );
    assert_eq!(view.checkpoints[1].status, CheckpointStatus::Go);
    // Every activity of it skipped, the phase reads skipped.
    assert_eq!(work(&view, "2").status, WorkStatus::Skipped);
    assert_eq!(view.current_phase.as_deref(), Some("three"));
}

#[test]
fn a_decision_stored_with_participants_still_reads() {
    // Decisions once listed their participants: the key is ignored on reading and
    // dropped on the next write.
    let stored = serde_json::json!({
        "checkpoints": {"go_no_go": {"decision": "go", "record": {
            "recorded_by": "boss", "decided_on": "2026-12-14", "conditions": null,
            "participants": ["a", "b"], "comment": "Bonne chance"
        }}}
    });
    let state: ProcessState = serde_json::from_value(stored).unwrap();
    let record = &state.checkpoints["go_no_go"].record;
    assert_eq!(record.recorded_by, "boss");
    assert_eq!(record.comment.as_deref(), Some("Bonne chance"));
    let written = serde_json::to_value(&state).unwrap();
    assert!(
        written["checkpoints"]["go_no_go"]["record"]
            .get("participants")
            .is_none()
    );
}

#[test]
fn priority_levels_validate_and_change_without_resetting_work() {
    let source = r##"schema: 2
key: migration
name: Migration
roles: [{key: lead, name: Lead}]
priorities: [{key: urgent, name: Urgent, color: '#A61b20'}]
phases:
  - key: review
    name: Review
    priority: urgent
    activities:
      - key: checks
        name: Checks
        activities: [{key: gc01, name: Access, priority: urgent}]
"##;
    let original = definition(source);
    let next = definition(&source.replace("#A61b20", "#123abc"));
    let state = ProcessState::default();
    let plan = diff_for_apply(&original, &next, &state);
    assert_eq!(plan.direct.len(), 1);
    assert!(plan.to_confirm.is_empty());
    let cleared = definition(&source.replace(", priority: urgent", ""));
    let change = diff_for_apply(&original, &cleared, &state);
    assert_eq!(change.direct[0].rule, "activity_changed");
    assert!(change.to_confirm.is_empty());
    for invalid in [
        source.replace("#A61b20", "red"),
        source.replace(", priority: urgent", ", priority: absent"),
        source.replace("priority: urgent", "priority: absent"),
        source.replace(
            "20'}]",
            "20'}, {key: other, name: URGENT, color: '#124522'}]",
        ),
        source.replace("20'}]", "20'}, {key: urgent, name: Low, color: '#124522'}]"),
    ] {
        assert!(!parse_process(&invalid, ProcessScope::Team).is_valid());
    }
}
