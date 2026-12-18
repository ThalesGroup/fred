---
schema: 1
title: "Verify internal answer links and preserve sanitized MCP diagnostics"
impact: none
configuration: none
configuration_reason: "Answer rendering and managed MCP diagnostics reuse existing configuration and failure contracts."
no_action_reason: "Normal deployment loads the renderer and runtime changes; no schema, credentials or configuration changes are required."
---
## Applicability

Weaver deployments using managed chat or external MCP connections.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

An internal link invented by the model remains plain text unless its exact
destination was emitted during the turn. An external MCP server-reported error
shows the connection name, category and credential-filtered message in the step
detail, with one diagnostic log per failed invocation.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Automatic retries and caching are unchanged. Knowledge Flow Tabular and native
Control Plane tools retain their existing trusted error handling.
