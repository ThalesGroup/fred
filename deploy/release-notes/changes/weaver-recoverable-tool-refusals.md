---
schema: 1
title: "Keep admitted turns active after a tool refuses access"
impact: none
configuration: none
configuration_reason: "Existing clients and tool result contracts handle HTTP 403 without new settings."
no_action_reason: "Deploy matching runtime, native agents, capabilities and Knowledge Flow packages normally; no schema or data changes are required."
---

## Applicability

Weaver's initial release. Upgrades from Swift or an older Weaver are unsupported.

## Prerequisites

The existing managed admission and authenticated tool connections.

## Configuration

No additional configuration, endpoint or service.

## Upgrade

Use the normal fresh-install deployment procedure. No migration or data rewrite
is introduced by this change.

## Validation

Within an admitted conversation turn, call a tool on a refused resource, then
call an allowed tool. The first call must remain denied with a sanitized error,
and the second must be able to succeed without new admission or credentials.
Check native tools, Knowledge Flow and outer MCP HTTP refusals. Authentication
failures, failed discovery and independent runtime stops must retain their effect.

## Rollback

Redeploy the previous matching packages. Conversation data is unchanged.

## Limitations

This changes handling of HTTP 403 during tool execution only; it grants no access
to the refused resource. Automated transport and runtime fixtures do not establish
deployed end-to-end reception.
