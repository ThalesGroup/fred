---
schema: 1
title: "Add a company image library to the presentation builder"
impact: none
configuration: none
configuration_reason: "The library is uploaded from the UI and prepared by the existing capability preparation; no configuration key or default changes."
no_action_reason: "Existing PowerPoint results stay current until the next validated agent save."
---
## Applicability

Existing Fred deployments with capability preparation enabled on the runtime
that serves `ppt_builder`. Without it, the image library is not offered.

## Prerequisites

The `fred-agents` image ships a new Python dependency, `resvg-py` (self-contained
wheel, no system library), used to rasterise SVG files.

## Configuration

No configuration changes are required.

## Upgrade

The platform library is a separate slot (`ppt_builder` / `images`) next to the
template. The runtime declares a new preparation rules version. Update the
Control Plane and finish rolling out the preparation workers before routing
agent requests to the new runtime. The updated workers can finish work
created under the previous numeric template rules version. If a preparation
was rejected during a mixed rollout, retry after the workers are current.
Existing successful preparations remain readable.

## Validation

In Features > Generate a presentation > Platform settings, upload a ZIP of
images. Then try a second ZIP with only an invalid entry. The replacement
shows its ignored-file report. Discarding it keeps the original catalogue
available to agents that inherit the platform library. In the agent form,
save and remove a private ZIP, then verify the effective library in chat.

## Rollback

Use the normal rollback procedure. Uploaded libraries stay in the asset store
and are ignored by the previous version.

## Limitations

Images are listed by path. SVG sources are sanitised and rasterised to fit
within 1,024 pixels. The ZIP can be up to 64 MiB. An agent's PPTX and ZIP
share the existing 64 MiB total preparation limit.
