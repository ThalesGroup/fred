---
schema: 1
title: "Unify document reads and search citations in Weaver"
impact: none
configuration: none
configuration_reason: "Document citations reuse the existing Sources panel, document viewer and authenticated attachment downloads."
no_action_reason: "The change uses existing document metadata and transport; normal deployment requires no configuration or data migration."
---
## Applicability

Fresh Weaver installations using document reads and document search in chat.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. No additional operator action or data migration is required.

## Validation

Read a document and search it within the same conversation. Check that the Sources
panel preserves distinct search passages without duplicating a generic document
read, and that citations remain available after reloading the conversation.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Read-only traces do not open source documents. Removed or inaccessible documents
remain subject to the existing access checks. Upgrades from Swift or older Weaver
installations are not supported.
