---
schema: 1
title: "Show team projects as rows with counts and sorting"
impact: none
configuration: none
configuration_reason: "Project rows use the existing project directory, permissions and stored activity; no deployment setting changes."
no_action_reason: "The project endpoint supplies counts and timestamps from existing data. Normal deployment of the matching Control Plane and frontend is sufficient; no schema or data migration is needed."
---

## Applicability

Fresh Weaver installations including the team Projects page.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the matching Control Plane and frontend together through the normal
deployment procedure. The frontend consumes the project counts and timestamps
returned by Control Plane. No database migration or manual data update is required
for this change.

## Validation

Open a team's Projects page. Check that each project appears as a row with agent,
resource document, wiki page and member counts. Verify the default newest-created
order and the recently active and alphabetical sorts. Existing project access and
join actions remain subject to the same permissions.

## Rollback

Restore the matching Control Plane and frontend versions together through the
normal rollback procedure. This change requires no data rollback.

## Limitations

Agent counts include instances owned by the project, not inherited team agents.
Document counts exclude conversation files and deleted resources. Wiki counts
exclude the rules page and attachments. The sort choice is not persisted.
Upgrades from Swift or earlier Weaver installations are not supported.
