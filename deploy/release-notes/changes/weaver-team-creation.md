---
schema: 1
title: "Create teams in the active organization"
impact: none
configuration: none
configuration_reason: "The frontend reuses the existing space creation API and organization permissions."
no_action_reason: "Normal frontend deployment exposes team creation; no configuration or schema changes are required."
---
## Applicability

Weaver frontends using the Rust Control Plane.

## Prerequisites

An organization owner and at least one member to select as the team's initial owner.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally. The organization team-list header replaces the legacy team creation action.

## Validation

As an organization owner, create a team and select another organization member as its owner, removing yourself. Creation succeeds without granting you membership in the new team. Organization administrators without Owner cannot create teams.

## Rollback

Restore the previous frontend. Existing teams and their roles remain unchanged.

## Limitations

This change does not establish deployed journey acceptance. Teams start visible within their organization and invitation-only; their owners can change these settings afterwards.
