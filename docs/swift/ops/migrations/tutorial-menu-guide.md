---
schema: 1
title: "Guide existing users to the Tutorial menu"
impact: none
configuration: none
configuration_reason: "The existing automatic tutorial setting also controls the menu guidance."
no_action_reason: "The guide uses stored announcement history and takes effect on a normal page load."
---

## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

The existing Interface setting for the automatic tutorial also enables this guide.

## Upgrade

Deploy Fred normally.

## Validation

With the automatic tutorial enabled, load the app as an existing user who has
never received Getting started or the menu guide. Click the highlighted
profile button and then Tutorial. Discover opens, and reloading the page keeps
the guide dismissed.

## Rollback

Use the normal rollback procedure.

## Limitations

No additional migration limitations identified for this change.
