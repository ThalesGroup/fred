---
schema: 1
title: "Distinguish document reading steps in the conversation trace"
impact: none
configuration: none
configuration_reason: "The frontend reads the existing document tool results to label paginated calls."
no_action_reason: "A normal frontend deployment adds the labels to chat and replay using the existing result format."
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

Ask the agent to read the entire document. Check the reading labels next to the
tool action and the file name on the line below. Reopen the conversation to
verify that the labels can be reconstructed from history. Read a shorter
document in one call to verify the usual trace row.

## Rollback

Deploy the previous frontend bundle through the normal rollback procedure.

## Limitations

The labels require saved results with document reading pagination details.
