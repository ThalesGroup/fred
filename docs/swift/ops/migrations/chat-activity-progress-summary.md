---
schema: 1
title: "Show completed chat activity separately from upcoming file preparation"
impact: none
configuration: none
configuration_reason: "Only chat rendering and translations change. Existing stream events supply all activity data."
no_action_reason: "The frontend computes summaries from recorded calls and results. Existing conversations need no conversion."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally.

## Validation

Expand a completed activity above a progress message during file generation.
Check that the heading describes completed work and any preparation hint
appears only below the message.

## Rollback

Use the normal rollback procedure. No data migration is involved.

## Limitations

The preparation hint depends on the model announcing the tool before it starts.

Existing theme translation keys still work. A theme that overrides individual
words in `rework.chatTrace.activitySummary` can mix tenses or articles with
the new defaults. In those themes, check a mixed title such as "Read and wrote
files". English actions use the past tense. French actions follow "A" and
take subjects such as "des fichiers". The bundled themes use the defaults.
