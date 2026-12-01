---
schema: 1
title: "Page header subtitles take at most two lines; the team agents page explains itself"
impact: none
configuration: none
configuration_reason: "Only frontend layout and wording change; no configuration key, default or chart value changes."
no_action_reason: "A normal deployment applies the new header layout; no data, API or stored format changes."
---
## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally; no additional operator or user action is required.

## Validation

Open a team's agents page: a short sentence describing the page sits under the title, and the create, search and sort controls stay on the title's line. On an administration page with a long subtitle, the subtitle stops after two lines with an ellipsis.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Subtitles longer than two lines are cut; their full text is not shown elsewhere on the page.
