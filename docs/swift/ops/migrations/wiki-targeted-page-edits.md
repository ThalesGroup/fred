---
schema: 1
title: "Team wiki agents edit only the passages they change"
impact: none
configuration: none
configuration_reason: "The team wiki capability's agent tools are renamed and the approval card shows changed lines inline; no configuration key or default changes."
no_action_reason: "No data, schema or API change: the tools reuse the existing proposal endpoint and ship with a normal deployment."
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

With an agent whose team wiki capability is in read-write mode, ask it to add
one line to an existing page: the approval card reports one added line and no
removed line, and the published page keeps every other line unchanged.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The team wiki write tools are renamed. `wiki_propose_page_text` becomes
`wiki_edit_page`, whose edits act on passages inside one page
(`insert_passage`, `replace_passage`, `delete_passage`, `move_passage`) or, as a
last resort, replace the whole content (`replace_page_content`).
`wiki_propose_page` becomes `wiki_create_page`; `wiki_publish_proposal` is
unchanged. Agent instructions written by hand that name the old tools should be
updated to the new names.

The model still picks the passages it quotes; with smaller models a wrong
anchor can target the wrong lines. The approval card shows every changed or
removed line before anything is published.
