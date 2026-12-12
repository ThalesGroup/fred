---
schema: 1
title: "Rename documents from the Documents page"
impact: none
configuration: none
configuration_reason: "A new Control Plane route and its Documents page action use existing tables, permissions and search facts; no setting is added."
no_action_reason: "No schema migration or data change: a rename updates the existing document name column, and search reads the current name from the existing Control Plane reader view."
---
## Applicability

Weaver deployments using the Documents page and agent document search.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the Control Plane, Knowledge Flow backend and frontend normally. Until
the frontend is updated, the rename action stays unavailable for documents.

## Validation

As an editor of a test space, open a stored document's actions and choose
**Rename**. The new name appears in the list, the document keeps its links,
and a search hit from that document shows the new name. A `document.renamed`
audit event names the actor.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.
Names already changed stay as renamed.

## Limitations

The file extension cannot change. A document being processed or replaced can
be renamed once that work is done. Two documents of one folder cannot share a
name.
