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
        tasks: [Lister les critères de notation, Relever les dates clés]
        review_by: direction
    gate: { type: go_no_go, by: direction, requires: [synthese_dce] }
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
    gate:
      by: direction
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
    gate: { by: direction, criteria: [Prix cohérent avec la marge] }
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
    qualification: { status: "go", done: 1, total: 1, actions: [], comment: "Marge visée 18 %" },
    memoire: { status: "in_progress", done: 0, total: 1, actions: [] },
    chiffrage: { status: "in_progress", done: 1, total: 1, actions: ["validate_phase"] },
    depot: { status: "locked", done: 0, total: 3, actions: [] },
  },
  activities: {
    analyser_dce: { status: "done", tasks: [true, true], actions: [], validated_by: "Camille L." },
    rediger: { status: "in_progress", tasks: [], actions: ["validate_activity"] },
    bpu: { status: "done", tasks: [], actions: ["reopen_activity"], validated_by: "Camille L." },
    verifier_ccap: { status: "todo", tasks: [], actions: [] },
    relire: { status: "todo", tasks: [], actions: [] },
    deposer: { status: "todo", tasks: [], actions: [] },
  },
  deliverables: {
    synthese_dce: { document_id: "doc-1", document_name: "Synthese_DCE.docx" },
    offre_financiere: { document_id: "doc-2", document_name: "BPU.xlsx" },
  },
  completion_actions: [],
};
