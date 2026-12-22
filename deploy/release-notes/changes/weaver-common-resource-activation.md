---
schema: 1
title: "Common organization resource activation and explicit personal-space access"
impact: minor
configuration: none
configuration_reason: "Reuses the existing Control Plane, organization governance and frontend configuration; no environment variable, secret or Helm value is added."
---
## Applicability

Fred v5 Weaver fresh installations. Upgrades from Swift or earlier Weaver
installations remain unsupported.

## Prerequisites

Deploy matching Control Plane and frontend versions. Run the normal schema
initialization before starting Control Plane.

## Configuration

No deployment configuration changes are required. Organization Owners use the
shared Availability editor for agent templates, capabilities, MCP connections,
applications, Knowledge Base types and models. Choose all teams or selected teams;
projects follow their parent team. Personal spaces require the separate option,
off by default, and never inherit team permissions. Applications do not support
personal spaces. Technical MCP activation remains separate from usage permission.

## Upgrade

Normal fresh initialization applies migration `0024_resource_activation.sql`.
It replaces the four previous activation/permission stores with typed common
activation records and team selections. No permission backfill is provided.
The retired permission endpoints and model-access matrix are removed; deploy
the frontend and Control Plane together. Existing model choices and capability
settings remain separate from resource activation.

## Validation

As an organization Owner, enable a resource for one team and verify it is available
in that team's project but not another team or a personal space. Enable the
personal-space option explicitly and verify the change. Revoke the resource and
verify a new admission is refused. Confirm that team membership alone grants no
personal-space access and a technical Admin alone cannot edit availability.

## Rollback

Reverting application images does not restore the removed tables or APIs.
Recreate a compatible disposable environment, or restore a matching database
backup and component versions together. Database recreation requires explicit
operator authorization.

## Limitations

This delivery has targeted local PostgreSQL, frontend and contract verification;
browser acceptance and deployed reception remain pending. An already admitted
turn retains its existing authority boundary; new admissions observe revocation.
This change does not add the deferred MCP OAuth feature set.
