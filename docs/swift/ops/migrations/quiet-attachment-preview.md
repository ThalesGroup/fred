---
schema: 1
title: "Remove shortened attachment preview warnings"
impact: none
configuration: none
configuration_reason: "The frontend uses the existing ingestion result to decide when to show a warning."
no_action_reason: "Normal frontend deployment applies the updated warning behavior to future uploads."
---

## Applicability

Swift deployments with conversation attachments.

## Prerequisites

Use an agent with the Attachments pack for validation.

## Configuration

Use the existing attachment settings.

## Upgrade

Deploy the updated frontend through the normal upgrade procedure.

## Validation

Attach a PDF with a shortened preview and verify that the upload completes
without an alert about its preview length. Attach a PDF exceeding the text
ingestion limit and verify that the missing-text warning appears.

## Rollback

Deploy the previous frontend version through the normal rollback procedure.

## Limitations

The change takes effect when a file is attached.
