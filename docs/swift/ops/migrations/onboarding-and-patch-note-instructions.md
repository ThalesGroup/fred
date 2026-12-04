---
schema: 1
title: "Maintain guided tours and standardize patch note drafts"
impact: none
configuration: none
configuration_reason: "This PR updates repository guidance for guided tours and the skill used to draft patch notes."
no_action_reason: "The changes take effect when contributors read the repository guidance or invoke the updated drafting skill."
---

## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Follow the normal deployment prerequisites.

## Configuration

Use the existing deployment configuration.

## Upgrade

Deploy Fred through the normal upgrade procedure.

## Validation

Check that `AGENTS.md` requires replaying affected guided tours and that the
`write-patch-note` skill specifies the title, heading, and emoji placement for
both locales.

## Rollback

Use the normal rollback procedure.

## Limitations

The changes apply to the contributor workflow and patch-note drafting.
