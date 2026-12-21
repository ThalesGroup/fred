---
schema: 1
title: "Weaver process and document stabilization, and organization deletion"
impact: none
configuration: none
configuration_reason: "Reuses existing process, document, projection and space-deletion configuration; no environment variable, secret or Helm value is added."
no_action_reason: "The normal coordinated Weaver deployment and schema initialization apply the changes; no separate operator command or data conversion is required."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver
installations remain unsupported.

## Prerequisites

Deploy matching Control Plane, frontend and document-processing components.
Run the normal schema initialization before starting the Control Plane.

## Configuration

No configuration changes. Organization deletion uses the existing enabled
space-deletion lifecycle and retention policy.

## Upgrade

The normal initialization applies migrations `0021` through `0023`: document
projection revisions, removal of the superseded Business Process workspace
register, and durable retrieval-dispatch scheduling. The current YAML process
journey remains in beta. Ordinary Wiki pages, folders and documents are retained
when the old register is removed.

## Validation

Check process editing across project navigation, role assignments and checkpoint
deliverables. A failed replacement document must leave its previous version usable
and require an explicit new deposit. Verify folder pagination and document search.
In the platform organization registry, cancel a deletion confirmation before
confirming deletion of an empty disposable organization; verify it leaves the list.

## Rollback

The retired workspace tables are dropped and cannot be restored by reverting
application images. For this fresh-install release, recreate a compatible disposable
environment or restore a matching database backup and component versions together.

## Limitations

Organization deletion is irreversible and refuses source documents or pending
uploads anywhere in the organization, including documents awaiting cleanup.
Retirement closes access immediately; physical cleanup follows the existing
retention periods, and the organization name remains reserved until cleanup ends.
User accounts and platform roles survive. No automatic document re-upload or
immediate organization purge is introduced.
