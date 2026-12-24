---
schema: 1
title: "Refresh access in the background, edit process plans and manage projects in Weaver"
impact: none
configuration: none
configuration_reason: "Access notifications use the existing Control Plane and PostgreSQL connection pool. Project deletion uses the configured retention policy."
no_action_reason: "The frontend and Control Plane ship together with no schema changes, new settings or role assignments."
---
## Applicability

Weaver deployments with team and project workspaces.

## Prerequisites

The existing Control Plane database and authentication services are sufficient.

## Configuration

No changes are required. The frontend keeps a five-minute fallback refresh for access checks when event streaming is unavailable.

## Upgrade

Deploy the Control Plane and frontend through the usual rollout. Direct project owners and parent team owners can now request project deletion under normal retention. Only direct project owners can rename a project. Platform administrators retain their existing deletion permissions.

## Validation

Open a process draft and leave it open during a permission refresh. With unchanged access, the editor should keep the draft. Check that the rename action appears for a direct project owner and stays hidden for a team owner without project ownership.

## Rollback

Roll back both components normally. A rollback does not undo saved edits, project renames or previously accepted deletion requests.

## Limitations

Proxies that buffer server-sent events can delay updates to visible actions. The Control Plane checks permissions on each operation.
