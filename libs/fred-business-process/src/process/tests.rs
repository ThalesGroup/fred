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
    checkpoint: { name: Go / No-Go, by: direction, requires: [synthese_dce] }
  - key: memoire
    name: Mémoire technique
    needs: [qualification]
    context: Répondre point par point au CCTP, citer nos références.
    activities:
      - key: rediger
        name: Rédiger le mémoire
        agent: team/redacteur-memoire
        inputs: [deliverable:synthese_dce, expected:dce]
        deliverables: [{ key: memoire, name: Mémoire technique }]
        review_by: chef_offre
    checkpoint:
      name: Revue du mémoire
      by: [direction, chef_offre]
      criteria: [Toutes les exigences du CCTP sont traitées]
      requires: [memoire]
  - key: chiffrage
    name: Chiffrage
    needs: [qualification]
    activities:
      - key: bpu
        name: Établir le BPU
        deliverables: [{ key: offre_financiere, name: Offre financière }]
        review_by: direction
    checkpoint: { name: Validation du prix, by: direction, criteria: [Prix cohérent avec la marge] }
  - key: depot
    name: Relecture et dépôt
    needs: [memoire, chiffrage]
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
    checkpoint: { name: Revue, by: lead, requires: [note] }
  - key: two
    name: Two
    needs: [one]
    optional: true
    activities:
      - key: use
        name: Use
        inputs: [deliverable:note]
    checkpoint: { name: Go }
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
            SMALL.replace("    needs: [one]\n", ""),
            "not_upstream",
            "phases[1].activities[0].inputs[0]",
        ),
        (
            SMALL.replace(
                "checkpoint: { name: Go }",
                "checkpoint: { name: Go, requires: [ghost] }",
            ),
            "unknown_reference",
            "phases[1].checkpoint.requires[0]",
        ),
        (
            SMALL.replace(
                "checkpoint: { name: Go }",
                "checkpoint: { name: Go, by: [lead, ghost] }",
            ),
            "unknown_reference",
            "phases[1].checkpoint.by[1]",
        ),
        (
            SMALL.replace("checkpoint: { name: Go }", "checkpoint: { name: ' ' }"),
            "empty_name",
            "phases[1].checkpoint.name",
        ),
        (
            SMALL.replace(
                "        review_by: lead\n",
                "        review_by: lead\n        required: false\n",
            ),
            "requires_unavailable",
            "phases[0].checkpoint.requires[0]",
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
        .replace("    checkpoint: { name: Go }\n", "")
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
    // The checkpoint requires the linked synthesis, and a checkpoint is decided, never
    // validated.
    let go = act(ActionKind::DecideGo, "qualification");
    assert_eq!(
        apply_action(&def, &state, &go, &boss).unwrap_err().kind,
        RefusalKind::Conflict
    );
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::ValidatePhase, "qualification"),
            &boss
        )
        .unwrap_err()
        .kind,
        RefusalKind::Invalid
    );
    let mut link = act(ActionKind::LinkDeliverable, "synthese_dce");
    link.document_id = Some("doc-1".into());
    state = apply_action(&def, &state, &link, &member).unwrap();
    assert_eq!(
        apply_action(
            &def,
            &state,
            &act(ActionKind::DecideNoGo, "qualification"),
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
    assert_eq!(view.phases[0].status, PhaseStatus::Go);
    assert_eq!(view.phases[1].status, PhaseStatus::Ready);
    assert_eq!((view.phases_done, view.phases_total), (1, 4));
    // One person records the committee's decision; there is no vote per member.
    assert_eq!(
        view.phases[0].checkpoint,
        Some(CheckpointRecord {
            recorded_by: "boss".into(),
            decided_on: "2026-12-14".into(),
            conditions: None,
            participants: vec!["a".into(), "b".into()],
            comment: Some("Bonne chance".into()),
            minutes_document_id: Some("minutes".into()),
        })
    );

    // Work in `memoire`, validate it, then reopen `qualification`: dependents lock again.
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::FinishActivity, "rediger"),
        &member,
    )
    .unwrap();
    let chef = BTreeSet::from(["chef_offre".to_owned(), "direction".to_owned()]);
    let chef = Actor {
        user: "chef",
        roles: &chef,
        is_owner: false,
    };
    state = apply_action(
        &def,
        &state,
        &act(ActionKind::ValidateActivity, "rediger"),
        &chef,
    )
    .unwrap();
    let mut link = act(ActionKind::LinkDeliverable, "memoire");
    link.document_id = Some("doc-2".into());
    state = apply_action(&def, &state, &link, &member).unwrap();
    // A committee: any of its roles records the decision; conditions are owed.
    let writer = BTreeSet::from(["chef_offre".to_owned()]);
    let writer = Actor {
        user: "writer",
        roles: &writer,
        is_owner: false,
    };
    let mut conditional = act(ActionKind::DecideGoWithConditions, "memoire");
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
    assert_eq!(view.phases[1].status, PhaseStatus::GoWithConditions);
    assert_eq!(
        view.phases[1]
            .checkpoint
            .as_ref()
            .and_then(|c| c.conditions.as_deref()),
        Some("Relire la partie sécurité")
    );
    // A Go with conditions opens the next phases like a Go.
    assert_eq!(view.phases[3].status, PhaseStatus::Locked);
    assert_eq!(view.phases_done, 2);
    let mut reopen = act(ActionKind::ReopenPhase, "qualification");
    assert_eq!(
        apply_action(&def, &state, &reopen, &boss).unwrap_err().kind,
        RefusalKind::Invalid
    );
    reopen.comment = Some("Nouveau DCE".into());
    assert_eq!(
        apply_action(&def, &state, &reopen, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    let owner = Actor {
        user: "owner",
        roles: &nobody,
        is_owner: true,
    };
    state = apply_action(&def, &state, &reopen, &owner).unwrap();
    let view = derive_view(&def, &state, &boss);
    assert_eq!(view.phases[0].status, PhaseStatus::InProgress);
    assert_eq!(view.phases[1].status, PhaseStatus::Locked);
    // Reopening drops the decisions and their records; work is kept.
    assert_eq!(view.phases[0].checkpoint, None);
    assert_eq!(view.phases[1].checkpoint, None);
    assert_eq!(view.phases[1].activities[0].status, ActivityStatus::Done);
    assert_eq!(
        apply_action(&def, &state, &act(ActionKind::DecideGo, "memoire"), &boss)
            .unwrap_err()
            .kind,
        RefusalKind::Conflict
    );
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
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "one"), &lead).unwrap();
    let skipped = apply_action(&def, &state, &act(ActionKind::SkipPhase, "two"), &lead).unwrap();
    assert_eq!(process_status(&def, &skipped), ProcessStatus::Done);
    state = apply_action(&def, &state, &act(ActionKind::FinishActivity, "use"), &lead).unwrap();
    let mut no_go = act(ActionKind::DecideNoGo, "two");
    no_go.comment = Some("Too expensive".into());
    state = apply_action(&def, &state, &no_go, &lead).unwrap();
    assert_eq!(derive_view(&def, &state, &lead).status, ProcessStatus::NoGo);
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
            ..PhaseState::default()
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
            ..PhaseState::default()
        },
    );
    working = apply_action(
        &applied,
        &working,
        &act(ActionKind::StartActivity, "use"),
        &lead,
    )
    .unwrap();
    let with_need = definition(&SMALL.replace(
        "  - key: two\n    name: Two\n    needs: [one]\n",
        "  - key: zero\n    name: Zero\n    activities: [{ key: z, name: Z }]\n  - key: two\n    name: Two\n    needs: [one, zero]\n",
    ));
    let plan = diff_for_apply(&applied, &with_need, &working);
    assert!(rules(&plan.to_confirm).contains(&"needs_added_relocks".to_owned()));
    assert!(rules(&plan.direct).contains(&"phase_added".to_owned()));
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
    // Its deliverable is no longer owed: the checkpoint's `requires` lets Go through.
    assert!(view.phases[0].actions.contains(&ActionKind::DecideGo));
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
                ..PhaseState::default()
            },
        );
    }
    apply_action(&def, &decided, &skip, &member).unwrap();

    // An optional phase is skipped by its checkpoint's roles or an owner.
    let small = definition(&SMALL.replace(
        "    checkpoint: { name: Go }\n",
        "    checkpoint: { name: Go, by: lead }\n",
    ));
    let mut one_done = ProcessState::default();
    one_done.phases.insert(
        "one".into(),
        PhaseState {
            decision: Some(PhaseDecision::Validated),
            ..PhaseState::default()
        },
    );
    let skip_two = act(ActionKind::SkipPhase, "two");
    assert_eq!(
        apply_action(&small, &one_done, &skip_two, &member)
            .unwrap_err()
            .kind,
        RefusalKind::Forbidden
    );
    apply_action(&small, &one_done, &skip_two, &owner).unwrap();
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
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "one"), &lead).unwrap();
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
                ..PhaseState::default()
            },
        );
    }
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
            ..PhaseState::default()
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
            ..PhaseState::default()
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
    let view = derive_view(&def, &state, &member);
    assert!(!view.phases[0].actions.contains(&ActionKind::DecideGo));
    for decision in [
        ActionKind::DecideGo,
        ActionKind::DecideGoWithConditions,
        ActionKind::DecideNoGo,
    ] {
        assert_eq!(
            denied_of(&view.phases[0].denied, decision),
            Some(role(DenialReason::RoleRequired, "lead"))
        );
    }
    // A checkpoint is decided, never validated.
    assert!(denied_of(&view.phases[0].denied, ActionKind::ValidatePhase).is_none());
    assert_eq!(view.deliverables[0].link_denied, None);
    // What the state refuses is neither offered nor denied: it is not a role matter.
    assert!(denied_of(&view.phases[1].denied, ActionKind::DecideGo).is_none());

    // A decided phase freezes its deliverables and reopens for its role or an owner.
    state = apply_action(&def, &state, &act(ActionKind::DecideGo, "one"), &lead).unwrap();
    let view = derive_view(&def, &state, &member);
    assert_eq!(
        view.deliverables[0].link_denied,
        Some(ActionDenial {
            reason: DenialReason::PhaseDecided,
            roles: Vec::new(),
            phase: Some("one".into()),
        })
    );
    assert_eq!(
        denied_of(&view.phases[0].denied, ActionKind::ReopenPhase),
        Some(role(DenialReason::DeciderRequired, "lead"))
    );
    assert!(
        derive_view(&def, &state, &owner).phases[0]
            .actions
            .contains(&ActionKind::ReopenPhase)
    );

    // A finished process takes nothing but a reopening.
    state = apply_action(&def, &state, &act(ActionKind::SkipPhase, "two"), &member).unwrap();
    let view = derive_view(&def, &state, &lead);
    assert_eq!(view.status, ProcessStatus::Done);
    assert_eq!(
        view.deliverables[0].link_denied,
        Some(ActionDenial {
            reason: DenialReason::ProcessFinished,
            roles: Vec::new(),
            phase: None,
        })
    );
    assert!(view.phases[1].activities[0].actions.is_empty());
    assert!(view.phases[0].actions.contains(&ActionKind::ReopenPhase));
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
