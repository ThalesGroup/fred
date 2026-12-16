---
schema: 1
title: "Enable technical diagrams in chat"
after: [chat-office-erasure]
impact: minor
configuration: none
configuration_reason: "The capability uses the existing Runtime PostgreSQL pool and serves its viewer with the frontend."
---

## Applicability

Runtime deployments that offer the technical diagram capability.

## Prerequisites

Use the Runtime migration image that includes the technical diagram capability.

## Configuration

Use the existing Runtime database configuration and capability administration.

## Upgrade

In the [rollout procedure](chat-office-erasure.md), verify the Runtime migration job applied revision `7f657fd0cd6b` under `cap_technical_diagram_alembic_version`. Grant the capability only after all Runtime replicas and frontends have been upgraded. Every replica that handles conversation erasure must be able to erase the diagram rows.

## Validation

Grant Technical diagrams to a test space from the Capabilities tab of
platform administration. Create an agent and check that its diagram switch starts on
under Tools > Advanced. Create a diagram, edit its blocks and connectors, and
undo the latest change. Check that the restored version has its own reply
card. Fork from an earlier reply, check both downloads and edit the fork after
erasing the source. The preview loads with external network access blocked.

## Rollback

Disable the capability and drain diagram turns before rolling back the
application. Keep the upgraded database schema to preserve retained diagrams.
Downgrading the capability's Alembic tree removes its diagram data.

## Limitations

Technical diagrams require managed conversations backed by Runtime PostgreSQL.
