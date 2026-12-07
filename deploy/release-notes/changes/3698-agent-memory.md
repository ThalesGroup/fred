---
schema: 1
title: "Keep agent-specific notes with shared Wiki governance"
impact: minor
configuration: none
configuration_reason: "Select Agent notes through existing capability governance; no environment variable, secret or chart value is added."
---
## Applicability

Fresh Weaver installations with matching Control Plane, fred-agents and frontend.

## Prerequisites

Authorize and select the Agent notes capability for an eligible agent. The Wiki
capability remains independently selectable for the space's shared knowledge.

## Configuration

Agent notes use one Markdown document per agent, limited to 4,000 characters.
They share Wiki revisions and human publication decisions, but do not appear in
the shared Wiki tree or search. The runtime reads published notes directly for
the selected agent; it does not search for them or copy them into agent tuning.

Wiki navigation follows the enabled capability in team, project and personal
spaces. Each space retains its own Wiki; exposing a project's entry does not
copy or inherit its parent's pages. Notes reads are instructions, not documentary
citations. Source cards use readable labels rather than internal managed-source
identifiers.

## Upgrade

Only fresh initialization is supported. The immutable migration chain includes
0062 and 0063; the latter removes the unused agent_memory_note table. Migration
0064 adds agent ownership to Wiki pages, without another content store. No note
import or upgrade from an earlier Weaver installation is supported.

## Validation

Complete functional reception on the deployment to be accepted. Ask an agent to retain
a short instruction. Inspect the proposed change, confirm as a member and have
an editor publish it; an editor's own confirmation publishes immediately.
Verify that a new conversation with that agent receives the published notes,
while another agent in the same space does not. Pending and refused changes
must not enter either agent's instructions. Check direct editing, clearing,
history, stale-write conflicts (including withdrawing one conflicting proposal
after another in the same batch was published) and recovery after publication succeeds but chat
resume fails. Deleting the agent removes its notes and revisions. Also check the
ordinary Wiki contribution and search journey with both capabilities selected.

## Rollback

Deploy matching binaries and schema together. Do not edit migration receipts.

## Limitations

Notes are shared by the members of the agent's space, not private per person.
They supplement the agent's configured instructions. Shared Wiki knowledge is
still retrieved on demand; only this agent's published notes are loaded directly.
An unavailable notes read stops the turn instead of silently omitting instructions.
Human publication validates a sharing decision, not the factual accuracy of generated
content. Review the source and proposed diff. A prose request for approval does not
submit a proposal; the confirmation card and its recorded outcome remain authoritative.
