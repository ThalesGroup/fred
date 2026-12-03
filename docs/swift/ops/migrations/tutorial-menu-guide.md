---
schema: 1
title: "Introduce the platform guide and direct conversation renaming"
impact: none
configuration: none
configuration_reason: "The existing automatic offer setting controls the menu guidance."
no_action_reason: "The guide uses stored announcement history, and the conversation title uses the existing rename action."
---

## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

The existing Interface setting for automatic offers also enables this guide.

## Upgrade

Deploy Fred normally.

## Validation

With automatic offers enabled, load the app as an existing user who has
never received Getting started or the menu guide. Click the highlighted
profile button and then **Discover**. The **Discover** tab opens, and reloading
the page keeps the guide dismissed. Open a conversation, click its title, edit it
in place and press Enter to save.

## Rollback

Use the normal rollback procedure.

## Limitations

No additional migration limitations identified for this change.
