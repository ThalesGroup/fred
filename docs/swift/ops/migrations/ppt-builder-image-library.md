---
schema: 1
title: "Add an image library to the presentation builder"
impact: none
configuration: none
configuration_reason: "The library is uploaded from the UI and prepared by the existing capability preparation; no configuration key or default changes."
no_action_reason: "Nothing changes until an administrator or an agent owner uploads a ZIP of images."
---
## Applicability

Existing Fred deployments with capability preparation enabled on the runtime
that serves `ppt_builder`. Without it, the image library is not offered.

## Prerequisites

The `fred-agents` image ships a new Python dependency, `resvg-py` (self-contained
wheel, no system library), used to rasterise SVG files.

## Configuration

No configuration changes are required. When the preparation's vision model is
available, preparing a library makes one vision call per image (four at a time)
to describe it; an agent saved with `use_vision` off skips it. A refused call is
retried after 5, 15, 30 then 60 seconds, within 15 minutes for the whole library:
a provider quota per minute slows the preparation down instead of leaving images
undescribed. Knowledge Flow's vision endpoint now answers `429` when the provider
rate-limits it (it answered `503`).

## Upgrade

Deploy Fred normally. The platform library is a new preparation slot
(`ppt_builder` / `images`) next to the platform template; agents keep their
current preparation until their next save.

## Validation

In Features > Generate a presentation > Platform settings, upload a ZIP of
images: the card shows the image count once prepared. In a chat with an agent
that has no template of its own, ask for a deck that needs one of those images,
worded differently from its file name: the agent finds it with `search_presentation_images`.

## Rollback

Use the normal rollback procedure. Uploaded libraries stay in the asset store
and are ignored by the previous version.

## Limitations

Without a vision model, images are searched by their file name only, like the
images still undescribed when the 15-minute budget runs out. SVG files
lose embedded or external images and scripts when sanitised.
