// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

import type { ProcessViewState, ResolvedProcessAgent } from "./processTypes";

// The spec example ("réponse à un appel d'offres"), with a few optional
// descriptions so the views show them. Used by the tests.

export const SPEC_EXAMPLE_YAML = `schema: 2
key: reponse-appel-offres
name: Réponse à appel d'offres
description: De la qualification Go / No-Go au dépôt sur la plateforme acheteur.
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
    description: Décider si l'on répond, à partir de l'analyse du dossier de consultation.
    activities:
      - key: analyser_dce
        name: Analyser le DCE
        description: Lire le dossier de consultation, lister les critères de notation et les dates clés.
        agent: team/analyste-ao
        inputs: [expected:dce]
        deliverables: [{ key: synthese_dce, name: Synthèse du DCE }]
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
`;

// Demo data around the example, shaped like the view props.

export const DEMO_AGENTS: Record<string, ResolvedProcessAgent> = {
  "team/analyste-ao": {
    ref: "team/analyste-ao",
    display_name: "Analyste AO",
    description: "Extrait critères, dates et exigences d'un DCE",
    origin: "team",
  },
  "team/redacteur-memoire": {
    ref: "team/redacteur-memoire",
    display_name: "Rédacteur mémoire",
    description: "Rédige les réponses à partir de nos références",
    origin: "team",
  },
  "team/relecteur": {
    ref: "team/relecteur",
    display_name: "Relecteur",
    description: "Relit et harmonise un document long",
    origin: "team",
  },
};

export const DEMO_VIEW_STATE: ProcessViewState = {
  status: "running",
  current_phase: "memoire",
  phases: {
    qualification: { status: "validated", done: 1, total: 1, actions: [], comment: "Marge visée 18 %" },
    memoire: { status: "in_progress", done: 0, total: 1, actions: [] },
    chiffrage: { status: "in_progress", done: 1, total: 1, actions: ["validate_phase"] },
    depot: { status: "locked", done: 0, total: 3, actions: [] },
  },
  checkpoints: {
    go_no_go: {
      status: "go",
      actions: [],
      record: {
        recorded_by: "Camille L.",
        decided_on: "2026-12-14",
        conditions: null,
        participants: [],
        comment: null,
        minutes_document_id: null,
      },
    },
    revue_offre: { status: "locked", actions: [] },
  },
  activities: {
    analyser_dce: {
      status: "done",
      actions: [],
      validated_by: "Camille L.",
      inputs: [{ reference: "expected:dce", available: false, document_id: null }],
    },
    rediger: {
      status: "in_progress",
      actions: ["validate_activity"],
      inputs: [
        { reference: "deliverable:synthese_dce", available: true, document_id: "doc-1" },
        { reference: "expected:dce", available: false, document_id: null },
      ],
    },
    bpu: { status: "done", actions: ["reopen_activity"], validated_by: "Camille L.", inputs: [] },
    verifier_ccap: {
      status: "todo",
      actions: [],
      inputs: [{ reference: "expected:dce", available: false, document_id: null }],
    },
    relire: {
      status: "todo",
      actions: [],
      inputs: [{ reference: "deliverable:note_juridique", available: false, document_id: null }],
    },
    deposer: {
      status: "todo",
      actions: [],
      inputs: [
        { reference: "deliverable:memoire", available: false, document_id: null },
        { reference: "deliverable:offre_financiere", available: true, document_id: "doc-2" },
      ],
    },
  },
  deliverables: {
    synthese_dce: { document_id: "doc-1", document_name: "Synthese_DCE.docx" },
    offre_financiere: { document_id: "doc-2", document_name: "BPU.xlsx" },
  },
  completion_actions: [],
};
