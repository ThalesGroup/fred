---
schema: 1
title: "Detailed descriptions for direct image uploads in chat and Resources"
impact: none
configuration: none
configuration_reason: "Knowledge Flow reuses the existing vision_model setting and its LibreOffice and PDFium SVG renderers; no configuration key or default changes."
no_action_reason: "New uploads receive detailed descriptions after deployment. Existing chat attachments keep their stored text; existing Resources images receive new descriptions only when manually reindexed."
---
## Applicability

Existing Fred deployments upgrading to this release. Applies to images and SVG
uploaded directly to chat or Resources. Images embedded in PDF, DOCX and PPTX
retain their existing extraction path.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. New direct image imports in Resources use the same
bounded PNG preparation and detailed vision prompt as chat attachments. The
description is limited to 6,000 characters; SVGs also contribute exact markup
facts. Each SVG render uses LibreOffice and PDFium.

Existing Resources images are not reprocessed automatically. Reindex an image
manually to refresh its indexed description.

## Validation

Attach a chart in chat and ask about one of its values. Import the same chart
directly into Resources, then search for its visible title or a value described
by the vision model. Without a usable vision description, the indexed text
states that the visual content is unknown.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Descriptions of previously imported images stay unchanged until a manual
reindex. The description is a one-time observation and may omit details.
