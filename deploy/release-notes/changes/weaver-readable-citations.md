---
schema: 1
title: "Show recognizable filenames and governed citation origins"
impact: none
configuration: none
configuration_reason: "Citation presentation reuses the existing search and Control Plane read contracts."
no_action_reason: "Deploy matching packages normally; no schema change, re-ingestion or configuration is required."
---

## Applicability

Weaver's initial release with matching Knowledge Flow, runtime and frontend
packages. Upgrades from Swift or an older Weaver are unsupported.

## Prerequisites

The existing authorized document search and Control Plane reader grants.

## Configuration

No additional configuration, endpoint or service.

## Upgrade

Use the normal fresh-install deployment procedure. No SQL migration or document
re-ingestion is introduced by this change.

## Validation

Search a nested-folder document whose embedded title differs from its filename.
Check that answer and search-detail cards show the filename with its extension,
and the citation dialog retains the full name, title, author and folder path.
Check a conversation attachment, multiple chunks from one file, and a narrow
viewport. Internal storage references must not appear as source locations.

## Rollback

Redeploy the previous matching packages. No data rewrite is required.

## Limitations

Saved citations retain the metadata captured when retrieved; missing provenance
is not reconstructed in historical messages. An unavailable folder ancestor
produces no partial display path. Local fixtures do not establish deployed
end-to-end reception.
