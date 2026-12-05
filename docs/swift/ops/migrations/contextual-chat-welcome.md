---
schema: 1
title: "Make the empty chat greeting fit the local day and time"
impact: none
configuration: none
configuration_reason: "Greeting selection and translation run in the browser."
no_action_reason: "The updated empty chat greeting ships with the frontend and uses browser time and tab storage."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Follow the normal deployment procedure.

## Validation

Open an empty chat and refresh the page in the same tab. Check that the welcome displays a
different short greeting and that any weekday or time reference matches the browser's local time.

## Rollback

Use the normal rollback procedure.

## Limitations

Avoiding an immediate repeat depends on session storage and distinct greetings being available.
