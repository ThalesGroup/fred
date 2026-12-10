---
schema: 1
title: "Cover all user-visible changes in patch note drafts"
impact: none
configuration: none
configuration_reason: "This change updates only the contributor instructions for writing patch notes."
no_action_reason: "The updated guidance takes effect the next time a contributor uses the patch-note skill."
---
## Applicability

Contributors drafting release announcements for regular users.

## Prerequisites

Review the merged changes in the release window.

## Configuration

Use the existing patch-note editor settings.

## Upgrade

Use the updated `write-patch-note` skill for the next draft.

## Validation

Compare both locales with the merged release inventory. Check that the draft
covers each ordinary user-visible feature, improvement, and fix and leaves
operator and admin changes out of the announcement.

## Rollback

Revert the skill wording to restore the previous drafting guidance.

## Limitations

The guidance applies to the authoring of new patch note drafts.
