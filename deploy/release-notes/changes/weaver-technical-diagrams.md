---
schema: 1
title: "Create, revise and retain technical diagrams in conversations"
impact: minor
configuration: none
configuration_reason: "The installed capability uses existing agent tool selection, organization policies and conversation access."
---
## Applicability

Fresh Weaver installations using the native Agent Pod and frontend.

## Prerequisites

Deploy matching Agent Pod, SDK/runtime and frontend versions. The existing schema
initialization path includes the technical diagram capability's Alembic tree.

## Configuration

Select the capability through the existing agent controls. Organization tool
requirements and the creator's optional selections retain their current meaning;
the capability adds no separate default-activation policy.

## Upgrade

The capability owns two conversation-scoped tables for diagram heads and immutable
revisions. Tools prepare drafts; successful replies publish their final revisions
with the saved history. Existing conversation ownership, access checks, capability
objects and deletion paths remain responsible for their lifecycle.

Apply the installed migration trees through the standard schema initialization
path before starting the matching application versions. API startup verifies the
required revisions; it does not apply them. Upgrades from Swift or earlier Weaver
installations remain unsupported.

## Validation

Create a diagram, revise it several times in one response and undo successive
published changes. Check that failed or cancelled turns publish no partial result.
Pause before the first edit for human validation, reload, then resume or restart:
the original diagram and revision selection must be retained.
After a technical interruption following an edit, continue the turn and verify
that the initial draft is published once with the completed reply.

Reopen exact historical revisions, switch tabs and return to the latest version.
Verify keyboard navigation, zoom, fit and both draw.io and PNG downloads without
an external viewer connection. Fork an older reply, fork that copy again, delete
the source conversation and continue editing and undoing in the copies.

## Rollback

Use the normal application rollback procedure. Do not remove capability tables
or stored conversation objects as part of application rollback.

## Limitations

The capability creates single-page diagrams within its existing bounded graph,
payload and conversation limits. Arbitrary draw.io import and individual diagram
deletion are not part of this feature. Conversation deletion owns cleanup.
Automated checks do not establish browser, live-model or deployed acceptance.
