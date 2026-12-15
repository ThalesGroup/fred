---
schema: 1
title: "Add the administration compliance inventory export"
impact: none
configuration: none
configuration_reason: "The download uses the configured user directory and Analytics store."
no_action_reason: "The existing team and agent inventory provides the workbook rows without a database change."
---

## Applicability

Existing Fred deployments upgrading to this release.

## Prerequisites

The downloader needs the platform administrator role.

## Configuration

The rollout uses the existing runtime catalogues and the configured KPI store.

## Upgrade

Deploy the control plane, agent runtimes and frontend normally.

## Validation

Open Administration > Compliance as a platform administrator and download
the ZIP. Open both workbooks and check the monthly usage tab. Check that the
download is unavailable to a user who only has an observer role.

## Rollback

Use the normal rollback procedure. No storage migration is involved.

## Limitations

Monthly activity follows the configured KPI store and its retained coverage.
Tool declarations appear once each runtime advertises them.
