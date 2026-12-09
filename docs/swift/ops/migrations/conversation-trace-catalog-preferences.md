---
schema: 1
title: "Conversation trace catalog filters and selection"
impact: none
configuration: none
configuration_reason: "The catalog uses existing trace storage and browser-local preferences."
no_action_reason: "No operator data or configuration migration is required."
---
## Applicability

Deployments with access to the conversation trace catalog.

## Prerequisites

Use the normal release artifacts for Control Plane and the frontend.

## Configuration

Existing trace capture settings and catalog permissions apply.

## Upgrade

Roll out Control Plane before the frontend so the new catalog queries and turn
error details are available to operators.

## Validation

Filter to personal spaces and the last 24 hours. Change the page size, select
all matching conversations and verify the selection on the next page. Choose
**Export selection** to export the chosen rows. Hover an error or content
block badge and check the recorded turns and badge colors. Verify that
**Last error** shows the start of the latest failed, interrupted, or blocked
turn and that sorting this column orders matches across pages. A completed
conversation with only recovered errors shows None in the column and offers
its diagnostics through the result badge. Reload the catalog and verify the
saved filter and page size.

## Rollback

Deploy the previous frontend before rolling back Control Plane. The previous
catalog continues to use its original API and defaults.

## Limitations

Turn details depend on the diagnostics already recorded for each conversation.
Browser-local preferences follow the user in the same browser.
