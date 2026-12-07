---
schema: 1
title: "Preview images attached to chat messages"
impact: none
configuration: none
configuration_reason: "The chat UI displays image previews using the existing Knowledge Flow preview endpoint."
no_action_reason: "The UI reuses stored attachment metadata and existing preview files, so the normal deployment is sufficient."
after: [chat-image-pixels-every-turn]
---

## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

The chat image preview endpoint included in this release must be available.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. No additional operator action is required.

## Validation

Send a message with four images. Verify that the fan shows three thumbnails.
Open it and select the fourth image using the thumbnail row. Verify that the
preview dialog closes when you click outside it. Reopen the conversation and
check that the fan appears on the same message.

## Rollback

Use the normal rollback procedure. This UI change introduces no data migration.

## Limitations

Previews are available for uploads with stored preview bytes and a recorded
attachment reference on the sent message.
