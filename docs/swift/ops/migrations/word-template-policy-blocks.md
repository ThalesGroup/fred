---
schema: 1
title: "Identify Word templates blocked during analysis"
impact: none
configuration: none
configuration_reason: "Text completion and preparation use the existing provider, worker and permissions."
no_action_reason: "The optional status field uses existing preparation storage. No schema change or reprocessing is required."
---

## Applicability

Deployments with Word template preparation.

## Prerequisites

No additional prerequisites.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the services and frontend normally. Older workers may still report
generic failures during rollout.

## Validation

With a test provider, block one of two templates. Check that the editor names
the blocked file and offers removal without a retry. Remove it, save and verify
that the remaining library can become ready.

## Rollback

Roll back normally. Older versions can show generic failures and offer retries
for blocked templates.

## Limitations

Existing generic failures cannot be classified retrospectively.
