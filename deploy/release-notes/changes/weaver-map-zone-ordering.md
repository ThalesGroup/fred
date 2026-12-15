---
schema: 1
title: "Build chat map zones from unordered points"
impact: none
configuration: none
configuration_reason: "The existing map tool and renderer accept the same configuration."
no_action_reason: "Deploy the matching SDK and frontend normally; no schema or configuration changes are required."
---

## Applicability

Fresh Weaver installations using the built-in map capability.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the matching SDK and frontend through the normal procedure.

## Validation

Request a zone from unordered, non-collinear GPS points. Check that the outline
does not cross itself and that the individual point markers remain visible.

## Rollback

Restore the previous matching SDK and frontend versions; no data rollback is needed.

## Limitations

A zone needs at least three distinct, non-collinear points. Its outline is a
convex envelope, not a reconstruction of a concave boundary.
