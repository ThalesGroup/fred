---
schema: 1
title: "Business context of organizations, teams and projects in agent prompts"
impact: minor
configuration: local
configuration_reason: "The platform instructions file shipped in the agent image names the new business_context block in its precedence rule; it is not an operator setting, and no configuration key, default or chart value changes."
---
## Applicability

Weaver deployments upgrading Control Plane, agent runtimes and frontend. This is
not a Swift database migration.

## Prerequisites

Use the normal backup and schema-owner procedure.

## Configuration

No configuration changes are required. The shipped platform instructions now
list five system-prompt blocks, `business_context` ranking between `tools` and
`agent_instructions`.

## Upgrade

Run `control-plane init-schema` with the normal schema-owner identity to apply
SQLx migration `0068_space_context.sql`, then deploy matching Control Plane,
agent runtime and frontend versions. No space has a context after the upgrade,
so agent prompts are unchanged until an Owner writes one.

An organization, team or project Owner writes the space's context in its
settings, under **Context** (at most 3,000 characters). Every agent turn in the
space receives the chain organization → team → project in a `business_context`
block, fixed at admission. Members read the same chain in the chat's **Business
context** panel.

New routes: `GET`/`PUT /control-plane/v1/spaces/{space_id}/context` and
`GET /control-plane/v1/spaces/{space_id}/context-chain`. The runtime binding
gains `space_contexts`, sent only when a level has a context. Agent pods built
on an older `fred-sdk` reject a binding that carries it, so upgrade every agent
pod before writing the first context. `business_context` becomes a reserved
prompt tag: an agent, prompt or setting text that writes it as a tag is refused.

## Validation

As an organization Owner, write a context under the organization's settings
gear, **Context**. In a team of that organization, open a conversation: the
**Business context** button shows it. Ask the agent what it knows about the
organization: the answer uses the context.

## Rollback

Roll back Control Plane, agent runtimes and frontend together. An older Control
Plane binary rejects the newer SQLx migration history; restore a matching
pre-upgrade database backup with the prior binaries. Do not remove migration
receipts manually.

## Limitations

Personal spaces store a context through the API, but their settings do not
offer it yet. Agents called by another agent do not receive the caller's
conversation chain yet. The embedded Control Plane agent receives no business
context.
