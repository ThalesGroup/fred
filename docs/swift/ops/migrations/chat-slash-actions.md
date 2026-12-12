---
schema: 1
title: "Reset conversations and erase generated Office files"
impact: minor
configuration: none
configuration_reason: "The purge uses the existing Control Plane workload and Knowledge Flow trust settings. No keys or defaults change."
---
## Applicability

Managed conversations, including ordinary deletion and scheduled erasure.

## Prerequisites

Verify that Knowledge Flow trusts the Control Plane service client through
`security.conversation_fork_client_id` and that the API and worker can obtain
service credentials. This trust is now needed for ordinary managed chat purges.

## Configuration

Reuse the existing workload identity and retention policies. If the trusted
client was disabled, configure it for Control Plane before rollout.

## Upgrade

Upgrade Knowledge Flow first so its internal Office deletion route accepts
ordinary session identifiers. Then deploy Control Plane, its lifecycle worker
and the frontend. Older Knowledge Flow pods reject ordinary IDs and leave
erasure pending for retry.

## Validation

Submit `/fork` while a reply is streaming and verify the branch includes
the completed reply. Check that the source conversation is still available.

In a disposable conversation, generate a workbook. Confirm `/clear` and check
that a fresh chat opens with the same agent. After the retention window, verify
that the purge completes and that the workbook and preview are gone.

## Rollback

Roll back the frontend and Control Plane before Knowledge Flow. Check pending
erasures before rollback. Older versions can leave generated files behind.
Erased files cannot be recovered by rollback.

## Limitations

This change cannot identify orphaned outputs of sessions whose metadata was
already erased before upgrade. Copies downloaded to user devices are unaffected.
