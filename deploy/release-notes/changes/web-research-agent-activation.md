---
schema: 1
title: "Make agent selection sufficient to activate web research"
impact: minor
configuration: production
configuration_reason: "Remove web_research.enabled from Agent Pod configuration and the generated Fred and Agent Pod chart schemas; the runtime initializes the engine automatically."
---

## Applicability

Weaver Agent Pods offering the native web research capability.

## Prerequisites

Initialize the normal runtime SQL schema, including the web research activity
and settings tables, before starting the pod.

## Configuration

Remove `web_research.enabled` from custom pod configuration or Helm values if
present. Select the capability on the agent to use it; there is no second
deployment activation switch. Provider, proxy, quotas and retention settings
remain available. The runtime and Fred chart default to DuckDuckGo, which requires
no API key. To use Brave, select that provider and configure its key environment
variable explicitly.

## Upgrade

Deploy the matching SDK, runtime, capability and frontend together and restart
the Agent Pod. Its web research engine initializes with the normal runtime.
Initialization does not send a web search; only an agent using the capability does.

## Validation

With no `web_research` section in deployment configuration, select Search the web
while creating an agent and save it. Verify the platform settings panel loads.
Then ask the agent to search public sources and inspect the resulting citations.

## Rollback

Restore the previous application versions and their configuration. The previous
runtime requires `web_research.enabled: true` to use the capability. This change
adds no database migration.

## Limitations

External searches still depend on provider and network availability. Existing
access controls, outbound destination checks, quotas and activity logging apply.
