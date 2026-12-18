---
schema: 1
title: "Redesigned organization home page with project progress and global search"
impact: none
configuration: none
configuration_reason: "The home page layout, the global search dialog and two read-only Control Plane responses are frontend and API changes; no setting, chart value or service is introduced."
no_action_reason: "The new home projects route reads existing process instances and journals, and the inactive conversation total reuses the existing cleanup query; no schema migration or activation step is needed."
---
## Applicability

Fresh Weaver installations using the organization home page.

## Prerequisites

Deploy matching Control Plane and frontend versions through the normal procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy normally. `GET /spaces/{organization_id}/home/projects` lists, for the
person, at most five projects of the organization that follow a business process,
the one whose process changed last first, each with its current phase and activity.
`GET /spaces/{organization_id}/inactive-sessions` now also returns `total`.
No SQL migration is introduced.

The classic home layout is replaced: recent agents, project progress, a patch
notes tile, a 30-day activity card and, when responsible AI is shown, an eco card
counting inactive conversations with bulk deletion. The advanced layout is
unchanged. A global search dialog opens with Ctrl/Cmd+K from any page, the
organization menu gains a Home item, and team and project navigation panels gain
a Home button next to the back link.

## Validation

As a member of a project following a process, open the organization home page and
check the project appears with its current phase and activity; act on another
project's process and check it moves to the top. With conversations untouched for
more than five days, check the home page shows their number.
Press Ctrl/Cmd+K anywhere and check the search dialog opens; from a project,
use the Home button and check it returns to the organization home page.

## Rollback

Use the normal application rollback procedure; this change introduces no data migration.

## Limitations

A document filed in a deliverables folder can move an activity in progress without
a process journal event: it does not reorder the list until the next process event.
