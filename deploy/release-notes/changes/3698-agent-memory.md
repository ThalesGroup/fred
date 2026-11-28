---
schema: 1
title: "Contribute collective knowledge through Wiki proposals"
impact: minor
configuration: none
configuration_reason: "The existing team_wiki capability and read_write mode cover collective knowledge; no environment variable, secret or chart value is added."
---
## Applicability

Fresh Weaver installations with matching Control Plane, fred-agents and frontend.

## Prerequisites

The Wiki capability is authorized for the space and selected in read_write mode
for the contributing ReAct agent.

## Configuration

Use existing Wiki capability governance. The separate memory capability and its
agent-settings tab are retired.

## Upgrade

Only fresh initialization is supported. The immutable migration chain includes
0061 and 0062; the latter removes the unused agent_memory_note table. No note
import or upgrade from an earlier Weaver installation is supported.

## Validation

Functional reception remains to be performed. Ask an agent to retain a team
fact. Verify that it proposes an addition to a relevant existing page, or a short
page when none fits. The compact card must show the space and content before
confirmation and retain full diff inspection. Confirm as a member: it must await
an editor. Confirm as an editor: it must publish. Another authorized agent of the
same space must find the published fact through Wiki search. Refusal publishes
nothing. Check that no separate Memory capability or management tab remains.

## Rollback

Deploy matching binaries and schema together. Do not edit migration receipts.

## Limitations

Personal memory and dedicated note-editing/deletion workflows are deferred.
Published knowledge is retrieved through the Wiki, not injected into every turn.
