---
schema: 1
title: "Presentation builder image library: upload status, MiB wording and load failures"
impact: none
configuration: none
configuration_reason: "No configuration key, default or chart value changes; the fixes are in the frontend and the ppt_builder capability."
no_action_reason: "Normal deployment of the frontend and fred-agents images applies the fixes; nothing is migrated."
---
## Applicability

Fred deployments running the PowerPoint builder (`ppt_builder`) with its image library.

## Prerequisites

The image library release must already be deployed; these fixes add no
dependency of their own.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. The platform image card shows a status while a ZIP
uploads. Image library sizes read in MiB. A Resources picture that fails to
load for a transient reason (timeout, server error, quota) is left out with a
note instead of being reported as an unknown id.

## Validation

Upload a platform image ZIP and check that the card shows the uploading status.
Ask for a deck with a valid Resources picture while Knowledge Flow is slow and
check that the agent is not asked to search for another id.

## Rollback

Roll back to the previous images. Nothing is stored differently.

## Limitations

A refused document id (Knowledge Flow answers 403 or 404) is still treated as an unknown id.
