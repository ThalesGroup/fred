---
schema: 1
title: "Weaver Documents consolidation and bulk actions"
impact: none
configuration: none
configuration_reason: "The frontend reuses existing Control Plane directory, import and document APIs; no environment variable, chart setting or permission is added."
no_action_reason: "Normal frontend deployment suffices: there is no schema, data or API migration, and existing document identities and import receipts are retained."
---
## Applicability

Weaver frontends using the Control Plane document directory and durable import receipts.
This change does not add migration support from Swift or older Weaver schemas.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. Documents uses one canonical directory and import path.
Users can download multiple originals as a ZIP and explicitly include or exclude
a selection of documents or folders from search, subject to existing server rights.

## Validation

Check nested-folder upload, a conflicting name added as a new version, and import
retry after navigation. Download a mixed selection and verify its original content
and relative paths. Check inclusion/exclusion, including pending and refused
results, and verify that read-only knowledge-base views expose no write actions.
These connected checks remain functional acceptance work after deployment.

## Rollback

Redeploy the previous compatible frontend through the normal procedure. No data
rollback is required; already accepted imports and search commands remain owned
by the Control Plane and may complete independently of the frontend.

## Limitations

ZIP downloads allow at most 100 MiB of original content, one operation at a time.
The browser retains ZIP buffers; this is not a total browser-memory bound.
Recursive selections stop at 1,000 traversed entries, including folders. Separate
directory reads do not provide a transactional snapshot of a changing subtree.
Search inclusion/exclusion consists of individual commands with explicit partial
results. Navigation stops subsequent requests, but an accepted command may finish.
