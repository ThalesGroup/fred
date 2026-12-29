---
schema: 1
title: "Review agent proposals and manage priority levels in Weaver project processes"
impact: minor
configuration: none
configuration_reason: "The existing project process capability and agent action endpoints handle reviewed changes. No new settings or grants are needed."
---
## Applicability

Fresh Weaver installations using team or project processes and managed agents.

## Prerequisites

Use the matching Control Plane, frontend and Fred Agents builds. Chat proposals require an agent with the project process capability.

## Configuration

Keep existing permissions. Project editors can define optional named colors for priorities and assign them to phases and activities. Existing plans start without levels.

## Upgrade

Run the standard Control Plane schema initialization through SQLx migration 0027 before starting the API. It extends the existing agent action constraint to allow process.change. Deploy the matching components together. This release targets fresh installations.

## Validation

Assign a colored level to a nested activity and apply the plan. Check that the label appears in the project checklist without changing completion. As an editor, review and decline a chat proposal, then confirm that the process is unchanged. Check that a read-only member cannot submit the same change.

## Rollback

Stop the affected services and restore the previous matching builds and a compatible database snapshot. Older readers cannot interpret process.change proposals or the new priority fields. Preserve later work before restoring any snapshot.

## Limitations

Manual agent creation requires explicit review of the usage statement. Agents provisioned by a process still require review before activation. A pending manual draft must be resolved before a chat proposal can edit the plan. Upgrades from Swift or earlier Weaver installations remain unsupported.
