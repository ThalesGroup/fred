---
schema: 1
title: "Vision chat models see the newest attached images on every turn"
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

Each model call in a vision turn can carry up to five eligible images from
that turn's attachment context. Image input token use depends on the model
and preview dimensions. Calls after tool results carry the previews again.
Input tokens are included in per-user and per-agent usage when the provider
reports them.

The local `read_image` tool can open an older sent image by document UID.
Requested images take priority within the same five-image limit. ReAct and
Deep offer the tool when an attachment is outside the visible previews. Graph
agents can call it through `GraphNodeContext` and use the preview in their
next model call. The tool result stores a reference, and the runtime adds
the pixels to the provider request as an image block.

## Validation

With a vision model, attach a chart and ask two follow-up questions: fred-agents
logs `[VISION] 1 image(s) selected for the model requests` on each turn, and
Knowledge Flow answers `GET /knowledge-flow/v1/fast/preview/...` with 200.
With at least six images attached, also ask for a visual detail from the
oldest image and check that the tool opens the corresponding UID.

## Rollback

Use the normal rollback procedure. The previous version does not delete
previews with their attachment: after a rollback, delete the
`chat-attachment-previews/` prefix in the Knowledge Flow content store.

## Limitations

Images attached before the upgrade have no preview: they answer from their
description, and each costs one 404 lookup per vision turn while it is among
the 5 newest images. A preview over 4 MiB is not kept. A preview of an
attachment never saved (browser closed between upload and save) is not deleted
with the session.
