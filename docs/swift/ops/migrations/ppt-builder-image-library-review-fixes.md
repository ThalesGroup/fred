---
schema: 1
title: "Presentation builder image library: review fixes"
impact: none
configuration: none
configuration_reason: "No configuration key or default changes; the longer agent preparation deadline is declared by the capability itself."
no_action_reason: "The fixes ship with the fred-agents image and need no operator step beyond the image library rollout in this release."
after: [ppt-builder-image-library]
---
## Applicability

Fred deployments using the [presentation image library](ppt-builder-image-library.md)
introduced in v3.23.0.

## Prerequisites

Follow the presentation image library rollout. This release includes the
original library and its review fixes together.

## Configuration

No configuration changes are required. A `ppt_builder` preparation now has up
to 2,100 seconds (it had 1,200): an agent's images are described first, within
their 900-second vision budget, then its template is analysed.

## Upgrade

Deploy Fred normally. A build now takes one of the pod's four heavy-job slots
only once its plan has been read and checked, and an image library search no
longer runs on the event loop.

## Validation

Save an agent with a template and an image ZIP and check that its preparation
becomes ready. Ask for a deck with a library picture and check that it is placed.

## Rollback

Roll back to the previous image. Preparations created meanwhile stay readable.

## Limitations

A search still reads the whole catalogue; it only moves off the event loop.
Transient errors on Resources images are still reported as unknown ids.
