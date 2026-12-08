---
schema: 1
title: "Add Handoff to the English and French space skill packs"
impact: none
configuration: none
configuration_reason: "The distributed language packs and demo provisioning fixture gain one skill through the existing importer."
no_action_reason: "Fresh demo provisioning includes Handoff through its normal bundle, and custom space content remains opt-in."
---
## Applicability

Fresh Weaver installations using the distributed English or French space skills.

## Prerequisites

Provision the intended space with the matching language pack and ensure the
chat can read that space.

## Configuration

The demo bundle selects `handoff` in both organizations. For custom bundles,
include the package in the desired space through the existing skill selection.

## Upgrade

Use normal fresh installation and provisioning.

## Validation

In a managed ReAct or Deep chat with access to the provisioned skill, select
`/handoff`. Send it with an optional focus and check that the reply is a
concise Markdown note with the current state, open work, and a next step.

## Rollback

Omit the package in future provisioning. A space writer can remove a previously
imported package through the space's Skills page.

## Limitations

The note reflects the context available to the current session.
