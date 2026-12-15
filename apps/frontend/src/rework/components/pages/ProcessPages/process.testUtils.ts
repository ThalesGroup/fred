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
    deliverables: [{ key: cr_revue, name: Compte rendu de la revue }]
completion:
  criteria: [Dépôt confirmé par la plateforme acheteur]
  deliverables: [synthese_dce, memoire, offre_financiere]
`;

// Nested activities, a phase without activities, guidance, owner, contributors and
// an order between activities.
export const NESTED_EXAMPLE_YAML = `schema: 2
key: capture
name: Capture
guidance: |
  ## Rules
  Every decision is written down.
roles:
  - { key: capture_lead, name: Capture lead, guidance: Owns the capture plan. }
  - { key: sales, name: Sales }
phases:
  - key: qualify
    name: Qualify
    owner: capture_lead
    activities:
      - key: customer
        name: Know the customer
        owner: sales
        contributors: [capture_lead]
        activities:
          - key: map_people
            name: Map the people
            deliverables: [{ key: org_chart, name: Org chart }]
          - key: meet
            name: Meet them
            needs: [map_people]
            agent: team/notes
      - key: review
        name: Capture review
        required: false
        guidance: Thirty minutes, every two weeks.
  - key: submit
    name: Submit
    needs: [qualify]
    agent: team/submitter
    deliverables: [{ key: offer, name: Offer }]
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

type WorkState = ProcessViewState["work"][string];
const leaf = (status: WorkState["status"]): WorkState => ({
  status,
  after: [],
  done: 0,
  total: 0,
  actions: [],
  inputs: [],
});
const parent = (status: WorkState["status"], done: number, total: number): WorkState => ({
  ...leaf(status),
  done,
  total,
});

export const DEMO_VIEW_STATE: ProcessViewState = {
  status: "running",
  current_phase: "memoire",
  phases: {
    qualification: { locked_by: [] },
    memoire: { locked_by: [] },
    chiffrage: { locked_by: [] },
    depot: { locked_by: ["revue_offre"] },
  },
  checkpoints: {
    go_no_go: {
      status: "go",
      actions: [],
      missing: [],
      record: {
        recorded_by: "Camille L.",
        decided_on: "2026-12-14",
        conditions: null,
        comment: null,
      },
    },
    revue_offre: { status: "pending", actions: [], missing: ["memoire"] },
  },
  work: {
    qualification: { ...parent("done", 1, 1) },
    analyser_dce: {
      ...leaf("done"),
      actions: ["reopen_activity"],
      inputs: [{ reference: "expected:dce", available: false, document_id: null }],
    },
    memoire: { ...parent("in_progress", 0, 1) },
    rediger: {
      ...leaf("in_progress"),
      actions: ["finish_activity", "skip_activity"],
      inputs: [
        { reference: "deliverable:synthese_dce", available: true, document_id: "doc-1" },
        { reference: "expected:dce", available: false, document_id: null },
      ],
    },
    chiffrage: { ...parent("done", 1, 1) },
    bpu: { ...leaf("done"), actions: ["reopen_activity"] },
    depot: { ...parent("todo", 0, 3) },
    verifier_ccap: {
      ...leaf("todo"),
      inputs: [{ reference: "expected:dce", available: false, document_id: null }],
    },
    relire: {
      ...leaf("todo"),
      inputs: [{ reference: "deliverable:note_juridique", available: false, document_id: null }],
    },
    deposer: {
      ...leaf("todo"),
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
};

// A group framing two phases and the checkpoint between them, numbered 2, 2.1 and 2.2;
// a phase with activities in sequence, and one holding activities of its own.
export const GROUPED_EXAMPLE_YAML = `schema: 2
key: grouped
name: Grouped
roles:
  - { key: lead, name: Lead }
groups:
  - key: prepare
    name: Prepare bid
    guidance: One team, one baseline.
phases:
  - key: qualify
    name: Qualify
    activities:
      - { key: read, name: Read the tender }
      - { key: decide, name: Decide, needs: [read] }
      - { key: brief, name: Brief }
  - key: baseline
    name: Baseline
    group: prepare
    needs: [go]
    activities:
      - key: solution
        name: Solution
        activities:
          - { key: architecture, name: Architecture }
          - { key: costing, name: Costing, needs: [architecture], guidance: Price from the baseline. }
  - key: define
    name: Define
    group: prepare
    needs: [bko]
    deliverables: [{ key: offer, name: Offer }]
  - key: submit
    name: Submit
    needs: [bbr]
checkpoints:
  - { key: go, name: Go, needs: [qualify], by: lead }
  - { key: bko, name: Bid kick-off, needs: [baseline], by: lead }
  - { key: bbr, name: Bid review, needs: [define], by: lead }
`;
