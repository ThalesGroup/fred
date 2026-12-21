---
schema: 1
title: "Classify local model-input budget rejections as context limits"
impact: none
configuration: none
configuration_reason: "The runtime uses the existing context_limit category and keeps the configured character budget."
no_action_reason: "Normal deployment applies the classification to new failures without changing stored traces or metric schemas."
---
## Applicability

Deployments that record chat turn failures.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally.

## Validation

For a new turn rejected locally after trimming, verify that the conversation
trace shows "Context limit" and the turn error metric reports `context_limit`.

## Rollback

Use the normal rollback procedure. No data migration is required.

## Limitations

Previously recorded failures keep their original categories.
