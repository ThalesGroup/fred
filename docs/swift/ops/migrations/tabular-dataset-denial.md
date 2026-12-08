---
schema: 1
title: "Keep delegated runs active after an explicit tool resource refusal"
impact: none
configuration: none
configuration_reason: "Dataset resolution and run authorization retain their existing permissions, configuration keys and defaults."
no_action_reason: "The existing tool error format carries the resource refusal; no data backfill or deployment ordering is required."
---

## Applicability

Deployments that use Knowledge Flow MCP tools or direct document similarity
search. The terminal authorization message applies to delegated runs.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. The existing tool failure path reports when an explicit
resource check denied access.

## Validation

Ask a tabular agent about an attachment, remove it from the conversation, and
ask a follow-up that refers to the same file. The tool should fail and the turn
should continue. A genuine delegated authorization refusal should still stop
the run and show the authorization message.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

Resource permissions and scope checks still apply to every tool call.
