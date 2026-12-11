---
schema: 1
title: "Search conversation messages in the current space"
impact: none
configuration: none
configuration_reason: "Search uses existing conversation permissions, runtime routes and SQL storage."
no_action_reason: "Search reads existing transcript rows and requires no indexing job or data backfill."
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

Open a personal or team space, select the search icon beside Conversations, and search for a phrase from an existing chat. Open a result and confirm that the matching message is highlighted. Continue through the results and check that the total is shown once the search is complete.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Search becomes available for a runtime once both it and the control plane have been updated through the normal deployment. The dialog indicates when some history is unreachable. Results from older runtimes without message details open at the conversation level during a rolling update.
