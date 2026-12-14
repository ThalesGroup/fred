---
schema: 1
title: "Show document reading progress in the conversation trace"
impact: none
configuration: none
configuration_reason: "The frontend derives the passage position from the recorded document reading result."
no_action_reason: "A normal frontend deployment adds the indicator to chat and replay using the existing result format."
---

## Applicability

Swift deployments with document reading enabled in chat.

## Prerequisites

Use an agent with the document reading tool and a document longer than one read.

## Configuration

Use the existing document reading settings.

## Upgrade

Deploy the updated frontend through the normal upgrade procedure.

## Validation

Ask the agent to read the entire document. Open the execution trace and verify
that each completed reading step shows where its passage sits in the text.
Reopen the conversation to verify the marker can be reconstructed from history.

## Rollback

Deploy the previous frontend bundle through the normal rollback procedure.

## Limitations

The indicator requires a saved result with document reading pagination details.
