---
schema: 1
title: "Vision chat models see the newest attached images on every turn"
impact: minor
configuration: production
configuration_reason: "The bundled Helm model catalogue enables supports_vision for its existing multimodal chat profiles."
---
## Applicability

Existing Fred deployments upgrading to this release. Only ReAct agents whose
chat model profile declares `supports_vision` are affected.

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

## Validation

With a vision model, attach a chart and ask two follow-up questions: fred-agents
logs `[VISION] 1 image(s) selected for the model requests` on each turn, and
Knowledge Flow answers `GET /knowledge-flow/v1/fast/preview/...` with 200.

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
