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

Open Home and check that its short salutation matches the browser's local day and time. Open an
empty chat and check that it invites a first message. Refresh the chat in the same tab and check
that it displays a different invitation.

## Rollback

Use the normal rollback procedure.

## Limitations

Avoiding an immediate repeat depends on session storage and distinct greetings being available.
