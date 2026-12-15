use std::collections::{BTreeMap, BTreeSet};

use super::*;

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
        context: Relever les critères de notation et les dates clés.
        review_by: direction
  - key: memoire
    name: Mémoire technique
    needs: [go_no_go]
    context: Répondre point par point au CCTP, citer nos références.
    activities:
      - key: rediger
        name: Rédiger le mémoire
        agent: team/redacteur-memoire
        inputs: [deliverable:synthese_dce, expected:dce]
        deliverables: [{ key: memoire, name: Mémoire technique }]
        review_by: chef_offre
  - key: chiffrage
    name: Chiffrage
    needs: [go_no_go]
    activities:
      - key: bpu
        name: Établir le BPU
        deliverables: [{ key: offre_financiere, name: Offre financière }]
        review_by: direction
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
        review_by: direction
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
  by: direction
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
        context: Draft carefully.
        review_by: lead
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

fn errors(report: &ProcessReport) -> Vec<&ProcessDiagnostic> {
    report
        .diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Error)
        .collect()
}

fn find<'r>(report: &'r ProcessReport, rule: &str) -> &'r ProcessDiagnostic {
    report
        .diagnostics
        .iter()
        .find(|d| d.rule == rule)
        .unwrap_or_else(|| panic!("no {rule} in {:#?}", report.diagnostics))
}

fn definition(yaml: &str) -> ProcessDefinition {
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
    // `expert` validates nothing; `relire` reads a same-phase deliverable.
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
fn unreadable_and_unknown_keys_are_located() {
    let report = parse_process("schema: 2\nkey: [x\n", ProcessScope::Team);
    assert_eq!(report.definition, None);
    assert_eq!(report.diagnostics[0].rule, "yaml_syntax");
    assert!(report.diagnostics[0].line.is_some());

    let yaml = SMALL.replace(
        "        context: Draft carefully.",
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
            SMALL.replace("review_by: lead", "review_by: leed"),
            "unknown_reference",
            "phases[0].activities[0].review_by",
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
                "        review_by: lead\n",
                "        review_by: lead\n        required: false\n",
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
            SMALL.replace("needs: [two] }", "needs: [two, review] }"),
            "checkpoint_needs_checkpoint",
            "checkpoints[1].needs[1]",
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
                &format!("    name: One\n    context: {}\n", "c".repeat(4001)),
            ),
            "limit_text",
            "phases[0].context",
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
        &SMALL.replace("review_by: lead", "review_by: leed"),
        ProcessScope::Team,
    );
    assert_eq!(find(&report, "unknown_reference").suggestions, ["lead"]);
    assert_eq!(find(&report, "unknown_reference").line, Some(14));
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
        + "completion: { by: lead }\n";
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
}

fn act(action: ActionKind, target: &str) -> ProcessAction {
    let decision = matches!(
        action,
        ActionKind::DecideGo | ActionKind::DecideGoWithConditions | ActionKind::DecideNoGo
    )
    .then(|| DecisionDetails {
        decided_on: "2026-12-15".into(),
        conditions: None,
        participants: Vec::new(),
    });
    ProcessAction {
        action,
        target: Some(target.into()),
        comment: None,
        document_id: None,
        decision,
    }
}

#[test]
fn lifecycle_with_roles_and_reopening() {
    let def = definition(SPEC_EXAMPLE);
    let direction = BTreeSet::from(["direction".to_owned()]);
    let nobody = BTreeSet::new();
    let boss = Actor {
        user: "boss",
        roles: &direction,
        is_owner: false,
    };
    let member = Actor {
        user: "member",
        roles: &nobody,
        is_owner: false,
    };
    let mut state = ProcessState::default();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!(view.current_phase.as_deref(), Some("qualification"));
    assert_eq!(view.phases[0].status, PhaseStatus::Ready);
    assert_eq!(view.phases[1].status, PhaseStatus::Locked);
    assert!(
        view.phases[0].activities[0]
            .actions
            .contains(&ActionKind::StartActivity)
    );

    state = apply_action(
        &def,
        &state,
        &act(ActionKind::StartActivity, "analyser_dce"),
        &member,
    )
    .unwrap();
    // Cancel takes the start back, keeping nothing but "to do"; a second cancel conflicts.
    let cancel = act(ActionKind::CancelActivity, "analyser_dce");
    let cancelled = apply_action(&def, &state, &cancel, &member).unwrap();
    assert_eq!(
        derive_view(&def, &cancelled, &boss).phases[0].activities[0].status,
        ActivityStatus::Todo
    );
    assert_eq!(
        apply_action(&def, &cancelled, &cancel, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "analyser_dce"),
        &member,
    )
    .unwrap();
    assert_eq!(
        derive_view(&def, &state, &boss).phases[0].activities[0].status,
        ActivityStatus::AwaitingValidation
    );
    let validate = act(ActionKind::ValidateActivity, "analyser_dce");
    assert_eq!(
        apply_action(&def, &state, &validate, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    state = apply_action(&def, &state, &validate, &boss).unwrap();
    // The checkpoint opens once the phase it needs is validated, by any member.
    let go = act(ActionKind::DecideGo, "go_no_go");
    assert_eq!(
        derive_view(&def, &state, &boss).checkpoints[0].status,
        CheckpointStatus::Locked
    );
    assert_eq!(
        apply_action(&def, &state, &go, &boss).unwrap_err().kind,
        RefusalKind::Conflict
    );
    // What the checkpoint is presented is linked before the phase closes.
    let close = act(ActionKind::ValidatePhase, "qualification");
    assert_eq!(
        apply_action(&def, &state, &close, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
    let mut link = act(ActionKind::LinkDeliverable, "synthese_dce");
    link.document_id = Some("doc-1".into());
    state = apply_action(&def, &state, &link, &member).unwrap();
    state = apply_action(&def, &state, &close, &member).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Ready);
    assert_eq!(view.phases[1].status, PhaseStatus::Locked);
    // A checkpoint is decided, a phase validated: each action names its own kind.
    for (action, target) in [
        (ActionKind::ValidatePhase, "go_no_go"),
        (ActionKind::DecideGo, "qualification"),
    ] {
        assert_eq!(
            apply_action(&def, &state, &act(action, target), &boss)
                .unwrap_err()
                .kind,
            RefusalKind::NotFound
        );
    }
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
    let mut undated = go.clone();
    undated.decision = None;
    assert_eq!(
        apply_action(&def, &state, &undated, &boss)
            .unwrap_err()
            .kind,
        RefusalKind::Invalid,
        "A decision states its day"
    );
    let mut go = go;
    go.comment = Some("  Bonne chance  ".into());
    go.document_id = Some("minutes".into());
    go.decision = Some(DecisionDetails {
        decided_on: "2026-12-14".into(),
        conditions: Some("ignored on a plain Go".into()),
        participants: vec!["b".into(), "a".into(), "b".into()],
    });
    state = apply_action(&def, &state, &go, &boss).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Go);
    assert_eq!(view.phases[1].status, PhaseStatus::Ready);
    assert_eq!(view.phases[2].status, PhaseStatus::Ready);
    assert_eq!((view.phases_done, view.phases_total), (1, 4));
    // One person records the committee's decision; there is no vote per member.
    assert_eq!(
        view.checkpoints[0].record,
        Some(CheckpointRecord {
            recorded_by: "boss".into(),
            decided_on: "2026-12-14".into(),
            conditions: None,
            participants: vec!["a".into(), "b".into()],
            comment: Some("Bonne chance".into()),
            minutes_document_id: Some("minutes".into()),
        })
    );

    // `memoire` and `chiffrage` converge on one checkpoint.
    let chef = BTreeSet::from(["chef_offre".to_owned(), "direction".to_owned()]);
    let chef = Actor {
        user: "chef",
        roles: &chef,
        is_owner: false,
    };
    for (activity, deliverable, phase) in [
        ("rediger", "memoire", "memoire"),
        ("bpu", "offre_financiere", "chiffrage"),
    ] {
        state = apply_action(
            &def,
            &state,
            &act(ActionKind::FinishActivity, activity),
            &member,
        )
        .unwrap();
        state = apply_action(
            &def,
            &state,
            &act(ActionKind::ValidateActivity, activity),
            &chef,
        )
        .unwrap();
        let mut link = act(ActionKind::LinkDeliverable, deliverable);
        link.document_id = Some(format!("doc-{deliverable}"));
        state = apply_action(&def, &state, &link, &member).unwrap();
        let view = derive_view(&def, &state, &boss);
        assert_ne!(
            view.checkpoints[1].status,
            CheckpointStatus::Ready,
            "{phase}"
        );
        state = apply_action(
            &def,
            &state,
            &act(ActionKind::ValidatePhase, phase),
            &member,
        )
        .unwrap();
    }
    assert_eq!(
        derive_view(&def, &state, &boss).checkpoints[1].status,
        CheckpointStatus::Ready
    );
    // A committee: any of its roles records the decision; conditions are owed.
    let writer = BTreeSet::from(["chef_offre".to_owned()]);
    let writer = Actor {
        user: "writer",
        roles: &writer,
        is_owner: false,
    };
    let mut conditional = act(ActionKind::DecideGoWithConditions, "revue_offre");
    assert_eq!(
        apply_action(&def, &state, &conditional, &writer)
            .unwrap_err()
            .kind,
        RefusalKind::Invalid,
        "A Go with conditions states them"
    );
    if let Some(details) = conditional.decision.as_mut() {
        details.conditions = Some("Relire la partie sécurité".into());
    }
    let refused = apply_action(&def, &state, &conditional, &member).unwrap_err();
    assert_eq!(refused.kind, RefusalKind::Forbidden);
    assert_eq!(
        refused.denial.map(|d| d.roles),
        Some(vec!["direction".to_owned(), "chef_offre".to_owned()])
    );
    state = apply_action(&def, &state, &conditional, &writer).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(
        view.checkpoints[1].status,
        CheckpointStatus::GoWithConditions
    );
    assert_eq!(
        view.checkpoints[1]
            .record
            .as_ref()
            .and_then(|c| c.conditions.as_deref()),
        Some("Relire la partie sécurité")
    );
    // A Go with conditions opens the next phases like a Go.
    assert_eq!(view.phases[3].status, PhaseStatus::Ready);
    assert_eq!(view.phases_done, 3);
    // A decided checkpoint freezes what was presented to it.
    let mut relink = act(ActionKind::LinkDeliverable, "offre_financiere");
    relink.document_id = Some("other".into());
    let frozen = apply_action(&def, &state, &relink, &owner_of(&nobody)).unwrap_err();
    assert_eq!(
        frozen.denial.and_then(|d| d.phase.or(d.checkpoint)),
        Some("chiffrage".to_owned())
    );
    let mut relink = act(ActionKind::LinkDeliverable, "synthese_dce");
    relink.document_id = Some("other".into());
    let frozen = apply_action(&def, &state, &relink, &owner_of(&nobody)).unwrap_err();
    assert_eq!(
        frozen.denial.map(|d| d.reason),
        Some(DenialReason::PhaseDecided)
    );

    let mut reopen = act(ActionKind::ReopenPhase, "qualification");
    assert_eq!(
        apply_action(&def, &state, &reopen, &boss).unwrap_err().kind,
        RefusalKind::Invalid
    );
    reopen.comment = Some("Nouveau DCE".into());
    // Reopening cancels the checkpoints after it: their deciders, or an owner, reopen.
    assert_eq!(
        apply_action(&def, &state, &reopen, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    state = apply_action(&def, &state, &reopen, &owner_of(&nobody)).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.phases[0].status, PhaseStatus::InProgress);
    assert_eq!(view.phases[1].status, PhaseStatus::Locked);
    assert_eq!(view.checkpoints[0].status, CheckpointStatus::Locked);
    // Reopening drops the decisions and their records; work is kept.
    assert!(view.checkpoints.iter().all(|c| c.record.is_none()));
    assert_eq!(view.phases[1].activities[0].status, ActivityStatus::Done);
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::DecideGo, "revue_offre"),
            &boss
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
}

fn owner_of(roles: &BTreeSet<String>) -> Actor<'_> {
    Actor {
        user: "owner",
        roles,
        is_owner: true,
    }
}

#[test]
fn completion_and_no_go_are_final() {
    let def = definition(SMALL);
    let lead = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "lead",
        roles: &lead,
        is_owner: false,
    };
    let mut state = ProcessState::default();
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::ValidateActivity, "draft"),
            &lead
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::StartActivity, "draft"),
        &lead,
    )
    .unwrap();
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::ValidateActivity, "draft"),
        &lead,
    )
    .unwrap();
    let mut link = act(ActionKind::LinkDeliverable, "note");
    link.document_id = Some("doc".into());
    state = apply_action(&def, &state, &link, &lead).unwrap();
    state = apply_action(&def, &state, &act(ActionKind::ValidatePhase, "one"), &lead).unwrap();
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "review"), &lead).unwrap();
    // A skipped phase opens the checkpoint after it; the process waits for its decision.
    let skipped = apply_action(&def, &state, &act(ActionKind::SkipPhase, "two"), &lead).unwrap();
    assert_eq!(process_status(&def, &skipped), ProcessStatus::Running);
    let decided = apply_action(&def, &skipped, &act(ActionKind::DecideGo, "go"), &lead).unwrap();
    assert_eq!(process_status(&def, &decided), ProcessStatus::Done);
    state = apply_action(&def, &state, &act(ActionKind::FinishActivity, "use"), &lead).unwrap();
    state = apply_action(&def, &state, &act(ActionKind::ValidatePhase, "two"), &lead).unwrap();
    let mut no_go = act(ActionKind::DecideNoGo, "go");
    no_go.comment = Some("Too expensive".into());
    state = apply_action(&def, &state, &no_go, &lead).unwrap();
    assert_eq!(derive_view(&def, &state, &lead).status, ProcessStatus::NoGo);
    // A No-Go is reopened by its deciders, with a reason, to decide again.
    let mut reopen = act(ActionKind::ReopenCheckpoint, "go");
    reopen.comment = Some("New budget".into());
    let reopened = apply_action(&def, &state, &reopen, &lead).unwrap();
    let view = derive_view(&def, &reopened, &lead);
    assert_eq!(view.status, ProcessStatus::Running);
    assert_eq!(view.checkpoints[1].status, CheckpointStatus::Ready);
    assert_eq!(view.phases[1].status, PhaseStatus::Validated);
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::StartActivity, "extra"),
            &lead
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
}

#[test]
fn adjustments_are_classified() {
    let applied = definition(SMALL);
    let lead = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "lead",
        roles: &lead,
        is_owner: false,
    };
    let mut state = ProcessState::default();
    state = apply_action(
        &applied,
        &state,
        &act(ActionKind::StartActivity, "extra"),
        &lead,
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
    assert!(plan.refused.is_empty());
    assert_eq!(plan.agents_to_create[0].key, "bot");

    // A decided phase cannot change.
    state.phases.insert(
        "one".into(),
        PhaseState {
            decision: Some(PhaseDecision::Validated),
        },
    );
    let plan = diff_for_apply(&applied, &draft, &state);
    assert_eq!(rules(&plan.refused), ["validated_phase_modified"]);
    // A new prerequisite on a phase in progress relocks it after confirmation.
    let mut working = ProcessState::default();
    working.phases.insert(
        "one".into(),
        PhaseState {
            decision: Some(PhaseDecision::Validated),
        },
    );
    decide(&mut working, "review");
    working = apply_action(
        &applied,
        &working,
        &act(ActionKind::StartActivity, "use"),
        &lead,
    )
    .unwrap();
    let with_need = definition(&SMALL.replace(
        "  - key: two\n    name: Two\n    needs: [review]\n",
        "  - key: zero\n    name: Zero\n    activities: [{ key: z, name: Z }]\n  - key: two\n    name: Two\n    needs: [review, zero]\n",
    ));
    let plan = diff_for_apply(&applied, &with_need, &working);
    assert!(rules(&plan.to_confirm).contains(&"needs_added_relocks".to_owned()));
    assert!(rules(&plan.direct).contains(&"phase_added".to_owned()));
    // A decided checkpoint cannot change; an undecided one changes directly.
    let renamed = definition(
        &SMALL
            .replace("name: Revue,", "name: Revue finale,")
            .replace("name: Go,", "name: Feu vert,"),
    );
    let plan = diff_for_apply(&applied, &renamed, &working);
    assert_eq!(rules(&plan.refused), ["decided_checkpoint_modified"]);
    assert!(rules(&plan.direct).contains(&"checkpoint_changed".to_owned()));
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
fn state_reconciliation_drops_removed_links() {
    let def = definition(SMALL);
    let mut state = ProcessState::default();
    state.deliverables.insert(
        "gone".into(),
        DeliverableLink {
            document_id: Some("d".into()),
        },
    );
    state.activities.insert(
        "draft".into(),
        ActivityState {
            status: ActivityProgress::InProgress,
            validated_by: None,
        },
    );
    let next = reconcile_state(&def, &state);
    assert!(next.deliverables.is_empty());
    assert_eq!(
        next.activities["draft"].status,
        ActivityProgress::InProgress
    );
}

#[test]
fn any_activity_can_be_skipped_with_a_reason() {
    let def = definition(SPEC_EXAMPLE);
    let direction = BTreeSet::from(["direction".to_owned()]);
    let boss = Actor {
        user: "boss",
        roles: &direction,
        is_owner: false,
    };
    let state = ProcessState::default();
    // A required activity: skipping asks for a reason, as No-Go does.
    let bare = act(ActionKind::SkipActivity, "analyser_dce");
    assert_eq!(
        apply_action(&def, &state, &bare, &boss).unwrap_err().kind,
        RefusalKind::Invalid
    );
    let skip = ProcessAction {
        comment: Some("Déjà analysé lors de la consultation précédente".into()),
        ..bare
    };
    let skipped = apply_action(&def, &state, &skip, &boss).unwrap();
    let view = derive_view(&def, &skipped, &boss);
    assert_eq!(view.phases[0].activities[0].status, ActivityStatus::Skipped);
    // Its deliverable is no longer owed: the checkpoint's `requires` lets the phase
    // close and the Go through.
    assert!(view.phases[0].actions.contains(&ActionKind::ValidatePhase));
    let closed = apply_action(
        &def,
        &skipped,
        &act(ActionKind::ValidatePhase, "qualification"),
        &boss,
    )
    .unwrap();
    let view = derive_view(&def, &closed, &boss);
    assert!(view.checkpoints[0].actions.contains(&ActionKind::DecideGo));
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
            "a".repeat(MAX_CONTEXT_CHARS + 1)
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
fn skipping_and_reopening_belong_to_the_deciding_role_or_an_owner() {
    let def = definition(SPEC_EXAMPLE);
    let nobody = BTreeSet::new();
    let direction = BTreeSet::from(["direction".to_owned()]);
    let member = Actor {
        user: "member",
        roles: &nobody,
        is_owner: false,
    };
    let boss = Actor {
        user: "boss",
        roles: &direction,
        is_owner: false,
    };
    let owner = Actor {
        user: "owner",
        roles: &nobody,
        is_owner: true,
    };
    let state = ProcessState::default();
    let mut skip = act(ActionKind::SkipActivity, "analyser_dce");
    skip.comment = Some("Déjà fait".into());
    assert_eq!(
        apply_action(&def, &state, &skip, &member).unwrap_err().kind,
        RefusalKind::Forbidden
    );
    apply_action(&def, &state, &skip, &owner).unwrap();
    let skipped = apply_action(&def, &state, &skip, &boss).unwrap();
    let reopen = act(ActionKind::ReopenActivity, "analyser_dce");
    assert_eq!(
        apply_action(&def, &skipped, &reopen, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    apply_action(&def, &skipped, &reopen, &boss).unwrap();
    // An activity nobody reviews stays open to every writer.
    let mut skip = act(ActionKind::SkipActivity, "deposer");
    skip.comment = Some("Dépôt papier".into());
    let mut decided = state.clone();
    for phase in ["qualification", "memoire", "chiffrage"] {
        decided.phases.insert(
            phase.into(),
            PhaseState {
                decision: Some(PhaseDecision::Validated),
            },
        );
    }
    apply_action(&def, &decided, &skip, &member).unwrap();

    // An optional phase is skipped by any member who can write; reopening it once the
    // checkpoint after it decided belongs to that checkpoint's deciders or an owner.
    let small = definition(SMALL);
    let mut one_done = ProcessState::default();
    one_done.phases.insert(
        "one".into(),
        PhaseState {
            decision: Some(PhaseDecision::Validated),
        },
    );
    decide(&mut one_done, "review");
    let skipped = apply_action(
        &small,
        &one_done,
        &act(ActionKind::SkipPhase, "two"),
        &member,
    )
    .unwrap();
    let mut reopen_one = act(ActionKind::ReopenPhase, "one");
    reopen_one.comment = Some("Again".into());
    assert_eq!(
        apply_action(&small, &skipped, &reopen_one, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    apply_action(&small, &skipped, &reopen_one, &owner).unwrap();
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
fn links_of_a_decided_phase_are_frozen_until_it_reopens() {
    let def = definition(SMALL);
    let lead = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "lead",
        roles: &lead,
        is_owner: false,
    };
    let mut state = ProcessState::default();
    let mut link = act(ActionKind::LinkDeliverable, "note");
    link.document_id = Some("doc".into());
    state = apply_action(&def, &state, &link, &lead).unwrap();
    state = apply_action(
        &def,
        &state,
        &ProcessAction {
            comment: Some("Raison".into()),
            ..act(ActionKind::SkipActivity, "extra")
        },
        &lead,
    )
    .unwrap();
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &lead,
    )
    .unwrap();
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::ValidateActivity, "draft"),
        &lead,
    )
    .unwrap();
    state = apply_action(&def, &state, &act(ActionKind::ValidatePhase, "one"), &lead).unwrap();
    let unlink = act(ActionKind::LinkDeliverable, "note");
    for request in [&unlink, &link] {
        assert_eq!(
            apply_action(&def, &state, request, &lead).unwrap_err().kind,
            RefusalKind::Conflict
        );
    }
    let mut reopen = act(ActionKind::ReopenPhase, "one");
    reopen.comment = Some("Note à refaire".into());
    state = apply_action(&def, &state, &reopen, &lead).unwrap();
    apply_action(&def, &state, &unlink, &lead).unwrap();
}

#[test]
fn a_finished_process_only_takes_a_reopening() {
    let def = definition(SMALL);
    let lead = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "lead",
        roles: &lead,
        is_owner: false,
    };
    let mut state = ProcessState::default();
    for phase in ["one", "two"] {
        state.phases.insert(
            phase.into(),
            PhaseState {
                decision: Some(PhaseDecision::Validated),
            },
        );
    }
    assert_eq!(process_status(&def, &state), ProcessStatus::Running);
    decide(&mut state, "review");
    decide(&mut state, "go");
    assert_eq!(process_status(&def, &state), ProcessStatus::Done);
    let mut link = act(ActionKind::LinkDeliverable, "note");
    link.document_id = Some("doc".into());
    assert_eq!(
        apply_action(&def, &state, &link, &lead).unwrap_err().kind,
        RefusalKind::Conflict
    );
    // Applying a changed draft is refused, never a silent revival.
    let draft = definition(&SMALL.replace("    name: Two\n", "    name: Two renamed\n"));
    let plan = diff_for_apply(&def, &draft, &state);
    assert!(plan.refused.iter().any(|c| c.rule == "process_finished"));
    let mut reopen = act(ActionKind::ReopenPhase, "two");
    reopen.comment = Some("Encore un tour".into());
    let reopened = apply_action(&def, &state, &reopen, &lead).unwrap();
    assert_eq!(process_status(&def, &reopened), ProcessStatus::Running);
}

#[test]
fn a_skipped_phase_changes_only_once_reopened() {
    let def = definition(SMALL);
    let mut state = ProcessState::default();
    state.phases.insert(
        "two".into(),
        PhaseState {
            decision: Some(PhaseDecision::Skipped),
        },
    );
    let required = definition(&SMALL.replace("    optional: true\n", ""));
    let plan = diff_for_apply(&def, &required, &state);
    assert!(
        plan.refused
            .iter()
            .any(|c| c.rule == "validated_phase_modified" && c.target == "two")
    );
}

#[test]
fn facts_of_removed_keys_do_not_come_back() {
    let def = definition(SMALL);
    let mut state = ProcessState::default();
    state.activities.insert(
        "gone".into(),
        ActivityState {
            status: ActivityProgress::Done,
            validated_by: Some("lead".into()),
        },
    );
    state.phases.insert(
        "gone_phase".into(),
        PhaseState {
            decision: Some(PhaseDecision::Skipped),
        },
    );
    let next = reconcile_state(&def, &state);
    assert!(next.activities.is_empty());
    assert!(next.phases.is_empty());
}

#[test]
fn the_view_says_what_the_person_can_do_and_why_not() {
    let def = definition(SMALL);
    let nobody = BTreeSet::new();
    let lead_roles = BTreeSet::from(["lead".to_owned()]);
    let member = Actor {
        user: "member",
        roles: &nobody,
        is_owner: false,
    };
    let lead = Actor {
        user: "lead",
        roles: &lead_roles,
        is_owner: false,
    };
    let owner = Actor {
        user: "owner",
        roles: &nobody,
        is_owner: true,
    };
    let role = |reason, role: &str| ActionDenial {
        reason,
        roles: vec![role.into()],
        phase: None,
        checkpoint: None,
    };
    let denied_of = |denied: &[DeniedAction], action| {
        denied
            .iter()
            .find(|d| d.action == action)
            .map(|d| d.denial.clone())
    };

    // Any writer works; skipping a reviewed activity belongs to its reviewer or an owner.
    let mut state = ProcessState::default();
    let draft = &derive_view(&def, &state, &member).phases[0].activities[0];
    assert!(draft.actions.contains(&ActionKind::StartActivity));
    assert!(!draft.actions.contains(&ActionKind::SkipActivity));
    assert_eq!(
        denied_of(&draft.denied, ActionKind::SkipActivity),
        Some(role(DenialReason::DeciderRequired, "lead"))
    );
    let draft = &derive_view(&def, &state, &owner).phases[0].activities[0];
    assert!(draft.actions.contains(&ActionKind::SkipActivity));
    assert!(draft.denied.is_empty());

    // Awaiting validation: the reviewer validates, others see why not.
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "draft"),
        &member,
    )
    .unwrap();
    let draft = &derive_view(&def, &state, &member).phases[0].activities[0];
    assert!(draft.actions.is_empty());
    assert_eq!(
        denied_of(&draft.denied, ActionKind::ValidateActivity),
        Some(role(DenialReason::RoleRequired, "lead"))
    );
    assert_eq!(
        denied_of(&draft.denied, ActionKind::ReopenActivity),
        Some(role(DenialReason::DeciderRequired, "lead"))
    );
    let draft = &derive_view(&def, &state, &lead).phases[0].activities[0];
    assert!(draft.actions.contains(&ActionKind::ValidateActivity));

    // The checkpoint's roles decide; a denied decision is listed, never offered.
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::ValidateActivity, "draft"),
        &lead,
    )
    .unwrap();
    let mut link = act(ActionKind::LinkDeliverable, "note");
    link.document_id = Some("doc".into());
    state = apply_action(&def, &state, &link, &member).unwrap();
    // Any writer validates a phase whose required work is done.
    assert!(
        derive_view(&def, &state, &member).phases[0]
            .actions
            .contains(&ActionKind::ValidatePhase)
    );
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::ValidatePhase, "one"),
        &member,
    )
    .unwrap();
    let view = derive_view(&def, &state, &member);
    assert!(view.checkpoints[0].actions.is_empty());
    for decision in [
        ActionKind::DecideGo,
        ActionKind::DecideGoWithConditions,
        ActionKind::DecideNoGo,
    ] {
        assert_eq!(
            denied_of(&view.checkpoints[0].denied, decision),
            Some(role(DenialReason::RoleRequired, "lead"))
        );
    }
    // A validated phase freezes its deliverables.
    assert_eq!(
        view.deliverables[0].link_denied,
        Some(ActionDenial {
            reason: DenialReason::PhaseDecided,
            roles: Vec::new(),
            phase: Some("one".into()),
            checkpoint: None,
        })
    );
    // What the state refuses is neither offered nor denied: it is not a role matter.
    assert!(denied_of(&view.checkpoints[1].denied, ActionKind::DecideGo).is_none());

    // Once the checkpoint decided, reopening before it cancels its decision: its
    // deciders or an owner reopen.
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "review"), &lead).unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(
        denied_of(&view.phases[0].denied, ActionKind::ReopenPhase),
        Some(role(DenialReason::DeciderRequired, "lead"))
    );
    assert_eq!(
        denied_of(&view.checkpoints[0].denied, ActionKind::ReopenCheckpoint),
        Some(role(DenialReason::DeciderRequired, "lead"))
    );
    assert!(
        derive_view(&def, &state, &owner).phases[0]
            .actions
            .contains(&ActionKind::ReopenPhase)
    );

    // A finished process takes nothing but a reopening.
    state = apply_action(&def, &state, &act(ActionKind::SkipPhase, "two"), &member).unwrap();
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "go"), &member).unwrap();
    let view = derive_view(&def, &state, &lead);
    assert_eq!(view.status, ProcessStatus::Done);
    assert_eq!(
        view.deliverables[0].link_denied,
        Some(ActionDenial {
            reason: DenialReason::ProcessFinished,
            roles: Vec::new(),
            phase: None,
            checkpoint: None,
        })
    );
    assert!(view.phases[1].activities[0].actions.is_empty());
    assert!(view.phases[0].actions.contains(&ActionKind::ReopenPhase));
    assert!(
        view.checkpoints[1]
            .actions
            .contains(&ActionKind::ReopenCheckpoint)
    );
}

#[test]
fn inputs_are_every_validated_upstream_deliverable_unless_declared() {
    let lead_roles = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "lead",
        roles: &lead_roles,
        is_owner: false,
    };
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
        derive_view(def, state, &lead).phases[phase].activities[activity]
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
        let mut link = act(ActionKind::LinkDeliverable, key);
        link.document_id = Some(document.into());
        state = apply_action(&implicit, &state, &link, &lead).unwrap();
    }
    // A linked deliverable counts once its activity is validated; expected documents
    // count once linked.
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
        &lead,
    )
    .unwrap();
    state = apply_action(
        &implicit,
        &state,
        &act(ActionKind::ValidateActivity, "draft"),
        &lead,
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
completion: { by: lead }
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
    let next: ProcessState = serde_json::from_value(next).unwrap();
    assert_eq!(next.phases["one"].decision, Some(PhaseDecision::Validated));
    assert_eq!(
        next.phases["one_checkpoint"].decision,
        Some(PhaseDecision::Skipped)
    );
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
    assert_eq!(view.phases[2].status, PhaseStatus::Ready);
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
fn a_skipped_phase_neither_bypasses_nor_blocks_a_checkpoint() {
    let roles = BTreeSet::from(["lead".to_owned()]);
    let lead = Actor {
        user: "u1",
        roles: &roles,
        is_owner: false,
    };
    // Skipping waits for the decision upstream, like working does.
    let small = definition(SMALL);
    assert_eq!(
        apply_action(
            &small,
            &ProcessState::default(),
            &act(ActionKind::SkipPhase, "two"),
            &lead
        )
        .unwrap_err()
        .kind,
        RefusalKind::Conflict
    );
    // A skipped phase owes the deliverables a checkpoint after it requires.
    let def = definition(
        "schema: 2
key: skip
name: Skip
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    optional: true
    activities:
      - key: draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
  - key: two
    name: Two
    needs: [review]
    activities: [{ key: use, name: Use }]
checkpoints:
  - { key: review, name: Revue, needs: [one], requires: [note] }
",
    );
    let skipped = apply_action(
        &def,
        &ProcessState::default(),
        &act(ActionKind::SkipPhase, "one"),
        &lead,
    )
    .unwrap();
    let decided =
        apply_action(&def, &skipped, &act(ActionKind::DecideGo, "review"), &lead).unwrap();
    assert_eq!(
        derive_view(&def, &decided, &lead).phases[1].status,
        PhaseStatus::Ready
    );
}
