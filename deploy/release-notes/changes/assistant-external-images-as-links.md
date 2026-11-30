---
schema: 1
title: "Show external images in assistant answers as links instead of loading them"
impact: none
configuration: none
configuration_reason: "Only how the chat renders images in assistant answers changes; no configuration key, default or chart value changes."
no_action_reason: "The change is in the frontend rendering only; it adds no migration, stored format or API change."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Ask an assistant to answer with the Markdown image `![logo](https://example.com/logo.png)`: the answer shows a "logo" link that opens the image in a new tab, and the browser does not load the image until it is clicked. An image on a wiki page is still displayed.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Images served from Fred's own origin still display in assistant answers, agent questions, reasoning and trace views. Wiki, help and announcement pages are unchanged. In those views, a Mermaid diagram that names an external address is shown as its source instead of being drawn.
