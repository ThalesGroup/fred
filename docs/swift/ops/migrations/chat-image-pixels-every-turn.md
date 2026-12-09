---
schema: 1
title: "Vision chat models can inspect chat attachments on demand"
impact: minor
configuration: production
configuration_reason: "The bundled Helm model catalogue enables supports_vision for its existing multimodal chat profiles."
---
## Applicability

Existing Fred deployments upgrading to this release. The change applies to
ReAct, Deep and Graph agents whose chat model profile declares `supports_vision`.

## Prerequisites

Review the token budget and provider rate limits of every model profile that
declares `supports_vision`: conversations with images now use more input tokens.

## Configuration

No changes are required for deployments using the bundled Helm catalogue. For
a custom catalogue, set `supports_vision: true` on compatible chat profiles to
enable previews. The default for an unspecified profile is `false`.

## Upgrade

Deploy Fred normally. Knowledge Flow now keeps a bounded preview of each new
chat image (long edge at most 1568 px, JPEG for photos, PNG otherwise, never the
original) at `chat-attachment-previews/{document_uid}` in its content store, and
deletes it with the attachment.

ReAct and the main Deep agent automatically receive previews of up to five
images newly attached or explicitly selected for the turn. Other images
appear in a short catalogue. The local `read_image` tool opens a sent image
by document UID, and model calls after the read carry only the requested
previews from that turn, up to five. Native Deep subagents open images on
demand. A Graph node can call the tool, pass explicit image UIDs, or opt in
to the turn's new and selected images with `include_turn_images=True`.

The tool result stores a reference. Pixels travel as image blocks and
stay out of history. Image token use depends on the model and preview
dimensions. Provider-reported input tokens are included in per-user and
per-agent usage.

## Validation

With a vision model, attach a chart, ask a follow-up that requires a new
visual detail, then send a message unrelated to the chart. The first turn
selects the new preview. The follow-up can reopen the chart with `read_image`
and the unrelated turn sends no pixels. With at least six images attached,
ask for details from two older images and check that the model receives
only those requested previews.

## Rollback

Use the normal rollback procedure. The previous version does not delete
previews with their attachment: after a rollback, delete the
`chat-attachment-previews/` prefix in the Knowledge Flow content store.

## Limitations

Images attached before the upgrade have only their stored description. A
preview requested for such an image returns 404. A preview over 4 MiB is not
kept. A preview of an attachment never saved (browser closed between upload
and save) is not deleted with the session.
