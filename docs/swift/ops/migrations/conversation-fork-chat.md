---
schema: 1
title: "Enable conversation branching in chat"
impact: minor
configuration: none
configuration_reason: "The chat uses the existing fork preparation and Knowledge Flow APIs. No schema or deployment settings change in this step."
---

## Applicability

Deployments enabling the branch action on completed assistant replies.

## Prerequisites

Apply the [Runtime checkpoint migration](conversation-fork-feasibility.md)
and the [Control Plane preparation migration](conversation-fork-preparation.md).
The Control Plane worker must consume the fork task queue.

## Configuration

Use the Runtime catalog and Temporal worker configuration from the server
preparation step.

## Upgrade

Update all Knowledge Flow pods and the Runtime before rolling out the chat UI.
Knowledge Flow enforces the fork's attachment session and resolves inherited
selections against its current corpus. Older instances ignore the attachment
session header.

## Validation

Branch a completed reply and verify preparation, continuation and provenance.
Try a reply before the checkpoint rollout and check that it offers no action.
Verify that the branched chat cannot read an attachment that stayed in the
source and that a current shared corpus selection carries over.

## Rollback

Roll back the chat UI first. Keep upgraded Knowledge Flow and Runtime services
while any managed clients can continue existing forks.

## Limitations

The action is available on replies with a retained checkpoint link. The
branch carries the conversation text and eligible settings, and starts with
empty conversation file stores.
