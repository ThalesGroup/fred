---
schema: 1
title: "Explain folder deletion refusals in team resources"
impact: none
configuration: none
configuration_reason: "The frontend uses the existing deletion response to display an actionable message in English and French."
no_action_reason: "The change uses the existing Resources page and deletion API. Operators can deploy the frontend normally."
---
## Applicability

Weaver deployments using the team resources page.

## Prerequisites

Use the normal frontend deployment procedure.

## Configuration

The existing frontend configuration applies.

## Upgrade

Deploy the updated frontend through the normal procedure.

## Validation

In a test space, select only a folder containing a test document and choose
**Delete**. The notification explains that documents remain in the folder or
its subfolders.

## Rollback

Redeploy the previous frontend version through the normal rollback procedure.

## Limitations

The deletion confirmation applies to the selected rows. A folder containing
documents must be emptied before it can be deleted.
