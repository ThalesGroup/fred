---
schema: 1
title: "Distinguish unavailable tabular datasets from run authorization failures"
impact: none
configuration: none
configuration_reason: "Dataset resolution and run authorization retain their existing permissions, configuration keys and defaults."
no_action_reason: "Knowledge Flow reports a recoverable tool error in the existing MCP response format; no data backfill or deployment ordering is required."
---

## Applicability

Deployments that use Knowledge Flow tabular tools. The terminal authorization
message applies to delegated runs.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. Knowledge Flow returns the dataset failure, the runtime
supplies recovery guidance to the agent and the updated terminal authorization
message, and the trace drawer shows a localized cause.

## Validation

Ask a tabular agent about an attachment, remove it from the conversation, and
ask a follow-up that refers to the same file. The failed tool result should guide
the agent back to accessible files or to ask for the attachment again. A genuine
delegated authorization refusal should still stop the run.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

An unavailable dataset can be outside the current scope, inaccessible to the
user, or identified by an invalid UID. The recovery message does not distinguish
between these cases.
