---
schema: 1
title: "Attribute generated Excel workbooks to the requesting user"
impact: none
configuration: none
configuration_reason: "Only the author written into generated .xlsx files changes; no configuration keys or defaults change."
no_action_reason: "New workbooks get the new author at creation; existing stored files are left as they are and nothing needs migrating."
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

Ask an agent with the spreadsheet capability for an Excel file, download it and
check that File > Info shows the requesting user as Author and Last Modified By.

## Rollback

Use the normal rollback procedure; this change introduces no data migration.

## Limitations

Workbooks created before the upgrade keep the author "Fred"; generate them
again to update it.
