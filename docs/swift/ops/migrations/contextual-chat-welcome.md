---
schema: 1
title: "Show time-aware home and empty chat greetings"
impact: none
configuration: none
configuration_reason: "Greeting selection and translation run in the browser."
no_action_reason: "The frontend uses the browser's local clock and stores the last chat greeting ID in the tab."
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

Open Home and check that a weekday salutation names the browser's current day. When Home greets
you with the time of day, open an empty chat through the app and check that a contextual invitation
uses the local weekday. Refresh the chat in the same tab and check that it picks a different
invitation, with contextual prompts now using the time of day.

With a given name set, move between Home and an empty chat in either order. Once one greeting
shows the name, check that the other screen uses its unnamed wording.

## Rollback

Use the normal rollback procedure.

## Limitations

Avoiding an immediate repeat depends on session storage and distinct greetings being available.
