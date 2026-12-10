---
schema: 1
title: "Allow agents to inherit selected tool capabilities"
impact: minor
configuration: none
configuration_reason: "The platform default is set from Capabilities administration and stored in Control Plane."
---

## Applicability

Deployments with managed agents and platform Capabilities administration.

## Prerequisites

Use the Control Plane migration image containing revision `eb5a03c8df42`.

## Configuration

In Admin > Features > Capabilities, use **Auto-add** on eligible tools. Access
still follows the current team or personal-space grants. Editors can turn an
inherited tool off under Tools > Advanced on an agent. Saving custom settings
for an inherited tool makes it an explicit selection on that agent.

## Upgrade

Run the Control Plane migration job and deploy Control Plane, Runtime and the
frontend. Complete the Control Plane rollout before using the setting so agent
saves retain the exclusions on every replica. The setting starts off and
existing explicit tool selections are preserved. When an administrator enables inheritance, existing agents in
eligible spaces inherit the tool unless they have an exclusion.

## Validation

Grant Draw.io to a test space and turn on **Auto-add**. Use an existing
agent that has no explicit Draw.io selection, then turn the tool off and back
on in its advanced settings. Check another agent in the same space and a
space without a grant. For an eligible agent, create and edit a diagram in
chat. Check spreadsheet generation and PPT Builder with its stock template.
PPT Filler and Word Template still require a template on the agent.

## Rollback

Turn **Auto-add** off before rolling back the services. The migration
downgrade removes the platform policies. Explicit tool selections keep using
their existing storage.

## Limitations

The setting applies to selectable managed-agent templates. Eligible tools run
with their built-in settings. Optional templates and their preparation apply
when an editor customizes the tool. Open writable document is selected with the
document editor it depends on. Web Research and Platform Postgres require their
respective runtime services on the pod.
