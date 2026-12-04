---
schema: 1
title: "Show the Discover menu guide on the first offer to existing users"
impact: none
configuration: none
configuration_reason: "The existing Interface switch still controls automatic offers."
no_action_reason: "The first offer uses the existing onboarding state and announcement history."
---

## Applicability

Existing deployments with automatic tutorial offers enabled.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally. Users receive automatic offers when they next load the app.

## Validation

Load the app as an existing user who has never received an automatic offer.
Verify that the guide highlights the profile, then Discover, even when a new
tour is already available. Reload and verify that the guide stays dismissed.

## Rollback

Use the normal rollback procedure. Announcement history remains intact.

## Limitations

The priority applies once all control-plane replicas are updated. Previous
versions can record the menu guide as offered while opening Discover for a new
tour. Accounts affected by that behavior keep their existing announcement
history.
