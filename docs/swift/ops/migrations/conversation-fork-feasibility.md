---
schema: 1
title: "Document and test conversation fork feasibility"
impact: none
configuration: none
configuration_reason: "The RFC and test probe change no deployment settings or defaults."
no_action_reason: "The probe uses disposable test tables. Shipped application code and data schemas are unchanged."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

Use the normal deployment prerequisites.

## Configuration

Use the existing deployment configuration.

## Upgrade

Deploy Fred normally.

## Validation

Run the normal deployment smoke checks. Developers can run the checkpoint
feasibility probe against a disposable database.

## Rollback

Use the normal rollback procedure. This change introduces no data migration.

## Limitations

The fork action remains a proposal. The probe covers checkpoint restoration
with deterministic models and a disposable database.
