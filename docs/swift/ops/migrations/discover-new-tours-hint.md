---
schema: 1
title: "Announce new Discover tours with profile guidance"
impact: none
configuration: none
configuration_reason: "The existing Interface switch still controls automatic offers."
no_action_reason: "The frontend reuses the existing offer and announcement history."
---

## Applicability

Deployments with automatic tutorial offers enabled.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally. The hint appears when an eligible user next loads the app.

## Validation

Load the app as an existing user whose profile guide was already offered and
who has an unannounced tour available. Check that the message announces new
tours and highlights the profile. Click the profile and then Discover to open
the catalogue. Reload and verify that the hint stays dismissed.

## Rollback

Use the normal rollback procedure. Announcement history remains intact.

## Limitations

The hint uses existing per-account announcement history. Tours already
announced remain in the catalogue.
