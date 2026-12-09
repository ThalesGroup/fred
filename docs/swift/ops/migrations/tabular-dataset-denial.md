---
schema: 1
title: "Keep conversation turns active after a tool returns HTTP 403"
impact: none
configuration: none
configuration_reason: "Tool authorization retains its existing permissions, configuration keys and defaults."
no_action_reason: "A 403 uses the existing tool error format; no data backfill or extra upgrade step is required."
---

## Applicability

Deployments that use MCP tools, direct Knowledge Flow tools or the team wiki.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. Knowledge Flow and the runtime each apply the change at
their own HTTP boundary.

## Validation

Ask a tabular agent about an attachment, remove it from the conversation, and
ask a follow-up that refers to the same file. The tool should fail and the turn
should continue. Repeat with a 403 from the MCP receiver without a denial header.
Confirm the refused operation stays blocked and any subsequent tool call still
uses the run's credentials.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

An older Knowledge Flow MCP bridge can still report an inner HTTP 403 in its
legacy `authority_lost` result until Knowledge Flow is updated.
