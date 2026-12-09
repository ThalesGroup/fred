---
schema: 1
title: "Compute chat map zone contours automatically"
impact: none
configuration: none
configuration_reason: "The bundled map tool computes zone vertex order and the runtime corrects the wording of the signed-in user prompt."
no_action_reason: "Normal deployment updates both behaviors for new chat replies. Stored chat maps and the GeoJSON format are compatible."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Follow the normal deployment procedure.

## Configuration

The map tool uses the existing configuration.

## Upgrade

Deploy Fred normally. New map tool results use the computed contour.

## Validation

Send `geo` to the Test Assistant. On the second map, check that the contour
around Toulon harbor passes through all five markers without crossing itself.

## Rollback

Use the normal rollback procedure. The data format is compatible in both directions.

## Limitations

The tool infers one contour from the supplied coordinates. A zone requires at
least three distinct, non-collinear points.
