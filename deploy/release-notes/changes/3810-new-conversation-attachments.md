---
schema: 1
title: "Allow the first chat message before the attachment list exists"
impact: none
configuration: none
configuration_reason: "The frontend treats an attachment-list HTTP 404 as an empty list; no configuration keys or defaults change."
no_action_reason: "This frontend correction uses the existing conversation and attachment APIs and requires no data migration or operator action beyond normal deployment."
---

## Applicability

Weaver deployments with the managed chat interface.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Start a new conversation and send its first message without an attachment.
An attachment-list HTTP 404 before the conversation is created must not show
an attachment verification error or require Retry before sending. Errors other
than 404, such as HTTP 500, must still be reported.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

The correction only handles HTTP 404 from the attachment list. It does not
suppress upload or processing failures or change backend access checks.
