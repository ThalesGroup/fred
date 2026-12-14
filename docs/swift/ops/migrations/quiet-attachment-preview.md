---
schema: 1
title: "Keep attachment previews without upload truncation alerts"
impact: none
configuration: none
configuration_reason: "The frontend displays the preview supplied by the existing attachment ingestion API."
no_action_reason: "Normal frontend deployment applies the updated upload feedback to future attachments."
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

Attach a PDF with a shortened preview and a PDF exceeding the text ingestion
limit. Verify that both uploads reach the ready state without a truncation
alert and that their shortened previews open in the attachment drawer.

## Rollback

Deploy the previous frontend version through the normal rollback procedure.

## Limitations

The change takes effect when a file is attached.
