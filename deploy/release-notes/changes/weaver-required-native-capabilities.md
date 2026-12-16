---
schema: 1
title: "Require eligible native tools through organization policy"
impact: minor
configuration: none
configuration_reason: "The optional organization policy reuses the Features interface; no environment variable, pod setting or chart value is added."
---
## Applicability

Fresh Weaver installations including the matching Control Plane, Agent Pod and
frontend contracts.

## Prerequisites

Normal schema initialization, including additive SQLx migration 0006. Existing
migrations are unchanged. Earlier Weaver and Swift database upgrades are unsupported.

## Configuration

In organization Features, the Owner may require an authorized native tool on all
compatible agents. Automatic activation starts off. Required tools remain
configurable in the agent editor. Removing the rule preserves manual choices,
settings and files. Revoking permission removes the rule; reauthorization does
not restore it.

## Upgrade

Use the normal fresh-install procedure with matching component versions. Policy
changes apply on the next admitted turn without restarting the pod or rewriting
agents. Already admitted turns retain their decision.

## Validation

Require an eligible tool, reopen an existing compatible agent and verify that the
tool is active, cannot be deselected, and its settings remain editable. Remove
the rule: only prior manual selections remain active. Revoke and reauthorize the
tool and verify that automatic activation remains off.

## Rollback

Return to the previous version using a fresh installation. Database downgrade is
not supported.

## Limitations

Managed MCP and tools requiring configuration before use are not eligible. Fixed
templates retain their included tools. Marketplace packages contain manual choices
only; the destination applies its own policy. Refresh the existing capability
inventory after deploying new template-to-tool compatibility. Local automated
checks do not establish deployed UI acceptance.
