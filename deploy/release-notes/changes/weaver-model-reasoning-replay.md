---
schema: 1
title: "Configure model request parameters and test reasoning replay"
impact: minor
configuration: none
configuration_reason: "Organization administrators manage per-model settings in the existing catalogue. No Helm values, environment variables or secrets change."
---
## Applicability

Weaver organizations using managed chat with one or more inference providers.

## Prerequisites

Deploy matching versions of the Control Plane, Agent Pod and frontend.
Live checks require an authorized model and a configured provider connection.

## Configuration

Review the model's request parameters and Thinking tab before enabling replay.
If the connector defaults are unsuitable, select the response field, the
assistant history field and the replay policy, then save the model. Check the
intended audience separately when enabling a model for the first time.

## Upgrade

Follow the normal Weaver fresh installation procedure. This change uses existing
organization model settings and adds no schema migration.

## Validation

Open a model's properties and check the JSON preview and effective Thinking
fields. With approval for billable calls, test the connection and replay.
For readable reasoning, check whether the model recovers the marker only when
reasoning is included. For encrypted Responses items, check transport only.

## Rollback

Reset any new model overrides before reverting the frontend, Control Plane and
Agent Pod together. No database rollback is required for this change.

## Limitations

Detection observes the response format. A provider can accept an assistant
history field and ignore its contents. Signed or encrypted reasoning stays
bound to its origin.
