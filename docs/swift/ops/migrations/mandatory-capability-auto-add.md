---
schema: 1
title: "Apply auto-add as a mandatory policy"
after: [capability-agent-defaults]
impact: none
configuration: none
configuration_reason: "Auto-add uses the policy and agent configuration described in the companion migration note."
no_action_reason: "The mandatory policy requires no extra operation beyond the Control Plane migration and rollout documented in the companion procedure."
---

## Applicability

Managed agents eligible for tools granted to their personal or team space.

## Prerequisites

Complete the rollout described in [Configure mandatory tools for eligible agents](capability-agent-defaults.md).

## Configuration

Review and manage Auto-add from Capabilities administration as described in the companion procedure.

## Upgrade

Use the companion procedure for the supported upgrade from v3.21.0.

## Validation

Turn Auto-add on for a tool and verify that an eligible agent inherits it on the next turn. Turn Auto-add off, activate the tool manually, and verify that its saved settings and files are available.

## Rollback

Use the companion procedure to roll back to v3.21.0. Rolling back to an intermediate build that supported opt-outs restores its original policy and editor behavior.

## Limitations

The release does not rewrite selections saved by intermediate builds. A customized inherited tool previously saved as a manual selection is still treated as manual.
