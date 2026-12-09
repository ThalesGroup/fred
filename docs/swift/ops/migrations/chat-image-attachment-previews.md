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

Send a message with four images and a document. Verify that the fan shows three
thumbnails and the message bubble shows the document chip. Open the fan and
select the fourth image using the thumbnail row. Verify that the preview dialog
closes when you click outside it. Reopen the conversation and check that the fan
appears on the same message. Open an image from the conversation documents
panel and check that the image appears above its description. Delete an image
and check that its thumbnail shows a broken-image icon. Delete the remaining
images and check that the fan indicates all images were deleted.

## Rollback

Use the normal rollback procedure. This UI change introduces no data migration.

## Limitations

Displaying an image requires stored preview bytes. The message fan uses the
attachment references recorded on that message. The conversation documents panel
also lists ingested images waiting to be sent.
