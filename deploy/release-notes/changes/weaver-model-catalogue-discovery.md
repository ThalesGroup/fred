---
schema: 1
title: "Load complete model catalogues with provider metadata"
impact: none
configuration: none
configuration_reason: "The Control Plane validates the provider response using the existing catalogue settings."
no_action_reason: "Normal deployment installs the updated parser for the existing catalogue refresh action."
---
## Applicability

Weaver organizations using model catalogue discovery through an OpenAI-compatible list endpoint.

## Prerequisites

Use the normal deployment procedure and a configured model catalogue.

## Configuration

Existing catalogue URLs, credentials and completeness settings apply.

## Upgrade

Deploy the updated Control Plane through the normal release procedure.

## Validation

Refresh an OpenAI catalogue whose response includes `first_id`, `last_id` and
`has_more: false`. Check that the Models page shows a successful load and the
returned models. A response that signals continuation preserves the last
successful inventory.

## Rollback

Use the normal Control Plane rollback procedure. This change uses the existing
schema and publication transaction.

## Limitations

The provider must return the complete inventory in one response. Fred rejects
responses that indicate another page.
