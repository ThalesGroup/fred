---
schema: 1
title: "Keep external diagram images, context notes and prompt sizes consistent with the model-context rules"
impact: none
configuration: none
configuration_reason: "Only frontend rendering, the agent runtime's turn boundaries and its model-call log fields change; no configuration key, default or chart value changes."
no_action_reason: "The fixes apply after a normal deployment; they add no migration, stored format, metric or API change."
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

Ask an assistant to answer with a Mermaid diagram containing `A@{ img: "https://example.com/x.png" }`: the answer shows the diagram's source and the browser requests nothing from example.com. While an agent runs tools, edit an open writable document: the agent keeps its reasoning and earlier tool results for the turn in progress.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

A diagram that names any external address, even a link, is shown as source in assistant answers, agent questions, reasoning and trace views.
