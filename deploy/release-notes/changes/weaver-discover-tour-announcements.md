---
schema: 1
title: "Announce newly available Discover tours"
impact: none
configuration: none
configuration_reason: "The existing Discover tours and profile guidance need no new settings."
no_action_reason: "Normal frontend deployment enables the guidance; no schema or operator action is required."
---

## Applicability

Fresh Weaver installations with guided tours enabled.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend through the normal procedure.

## Validation

Check that new tours are announced through the profile guidance and remain
available under Discover, in both English and French.

## Rollback

Restore the previous frontend version; no data rollback is needed.

## Limitations

This changes tour discovery and guidance, not the available business permissions.
