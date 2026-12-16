---
schema: 1
title: "Use one OpenCV provider in Knowledge Flow workers"
impact: none
configuration: none
configuration_reason: "The worker dependency graph changes; application settings and Helm values are unchanged."
no_action_reason: "Normal worker image deployment installs the corrected dependency graph without an additional operator step."
---
## Applicability

Fresh Weaver Knowledge Flow worker images, including the optional PyMuPDF variant.

## Prerequisites

No additional prerequisites beyond the normal image build and deployment procedure.

## Configuration

No application or chart configuration changes are required.

## Upgrade

Deploy the rebuilt worker image normally. The worker retains PaddleX's pinned
opencv-contrib-python provider and excludes RapidOCR's redundant
opencv-python-headless distribution. Both supply the same cv2 namespace; installing
them together could mix incompatible binaries and Python files during image builds.

For an existing local development environment containing both distributions,
removing the headless package can also remove files shared with contrib. From
`apps/knowledge-flow-worker`, run `uv sync --extra dev --reinstall-package opencv-contrib-python`
to restore the retained provider. Fresh image builds need no repair step.

## Validation

Verify that the worker image build completes the existing Docling and Paddle model preparation
without an OpenCV import failure. The worker installation-boundary test also checks
the single provider and offline Docling, PaddleOCR and RapidOCR imports.

## Rollback

Restore the preceding worker image. No data migration is introduced.

## Limitations

The exclusion is scoped to the worker's uv project. RapidOCR's package metadata
still names the headless distribution; its cv2 APIs are supplied by the retained
contrib provider. Review this substitution when changing OCR dependencies.
Offline import checks do not validate model downloads or ingestion accuracy.
