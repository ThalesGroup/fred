---
schema: 1
title: "Business context of organizations, teams and projects in agent prompts"
impact: minor
configuration: local
configuration_reason: "The platform instructions file shipped in the agent image names the new business_context block in its precedence rule; it is not an operator setting, and no configuration key, default or chart value changes."
---
## Applicability

Fresh Weaver installations with matching Control Plane, agent runtimes and
frontend. Upgrades from Swift or earlier Weaver installations are not supported.

## Prerequisites

Use the normal schema-owner procedure.

## Configuration

No configuration changes are required. The shipped platform instructions now
list five system-prompt blocks, `business_context` ranking between `tools` and
`agent_instructions`.

## Upgrade

Run `control-plane initialize-schema` with the schema-owner identity to apply
the immutable migration chain through `0068_space_context.sql`. Deploy matching
Control Plane, agent runtime and frontend versions. Contexts are initially empty.

An organization, team or project Owner writes the space's context in its
settings, under **Context** (at most 3,000 characters); a person writes their
personal space's context from its gear, next to Usage. Every agent turn in the
space receives the chain organization → team → project in a `business_context`
block, fixed at admission and retained when an interrupted turn resumes. A
delegated call uses the conversation's space, even when the agent belongs to
its team. Members read the current chain in the chat's **Business context** panel.

New routes: `GET`/`PUT /control-plane/v1/spaces/{space_id}/context` and
`GET /control-plane/v1/spaces/{space_id}/context-chain`. The runtime binding
gains `space_contexts`, sent only when a level has a context. Agent pods must
use the matching SDK and runtime. `business_context` becomes a reserved
prompt tag: an agent, prompt or setting text that writes it as a tag is refused.

## Validation

As an organization Owner, write a context under the organization's settings
gear, **Context**. In a team of that organization, open a conversation: the
**Business context** button shows it. Ask the agent what it knows about the
organization: the answer uses the context.

## Rollback

Deploy matching binaries and schema together. An older Control Plane binary
rejects the newer SQLx migration history. Do not remove migration receipts or
change migration checksums.

## Limitations

The embedded Control Plane agent receives no business context. The chat panel
shows current settings; it does not reconstruct the context of earlier turns.
