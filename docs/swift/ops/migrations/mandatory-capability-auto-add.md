---
schema: 1
title: "Require auto-added capabilities on eligible agents"
after: [capability-agent-defaults]
impact: none
configuration: none
configuration_reason: "The existing admin auto-add setting now requires eligible tools in spaces where they can be used."
no_action_reason: "Existing policy rows, agent selections, settings and assets are reused without a data migration."
---
## Applicability

Deployments upgrading from opt-out capability auto-add.

## Prerequisites

Use the normal release deployment procedure.

## Configuration

Existing auto-add settings take effect as mandatory policy after the upgrade.
An old opt-out no longer prevents a tool from being active in an eligible space.

## Upgrade

Deploy normally. Review the existing auto-add settings before upgrading if you
want some tools to remain optional. Each open conversation applies the policy
on its next turn.

## Validation

Turn auto-add on for an eligible capability. On an existing agent in a space
with access, open Tools and verify the capability is active and only its
settings can be changed. Turn auto-add off and manually reactivate it. Verify
that the saved settings and any uploaded asset are still available.

## Rollback

Deploy the previous version to restore opt-out behavior. The upgrade does not
rewrite existing opt-outs or explicit selections.

## Limitations

The old editor saved a customized inherited tool as an explicit selection.
Those existing selections are kept because they are indistinguishable from
manual selections. While rolling back, the previous editor has its original
save behavior for capabilities whose new configuration was saved through
auto-add.

Agent duplication and marketplace publication carry manually selected tools.
Configuration and assets saved on an inherited tool remain on the source
agent.
