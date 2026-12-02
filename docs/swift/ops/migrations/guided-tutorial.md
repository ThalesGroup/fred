---
schema: 1
title: "Guided tutorial with per-user progress and a platform switch"
impact: minor
configuration: none
configuration_reason: "The automatic tutorial setting defaults to off and lives on the admin Interface page. Deployment configuration stays the same."
---
## Applicability

Existing Fred deployments upgrading to a release that includes the guided tutorial.

## Prerequisites

Back up the Control Plane PostgreSQL database using the normal deployment procedure.

## Configuration

The setting defaults to off. Platform administrators can enable it under
**Interface → Offer the tutorial automatically**. Users pick up the setting
when they open or reload the page and can always open **Tutorial** from their
profile menu.

## Upgrade

Apply the Control Plane Alembic migration before rolling out the new Control
Plane and frontend images. It adds tour progress and onboarding state to
`users_preferences`, and the default-off setting and rollout date to
`platform_ui_settings`. Roll out the new Control Plane before the frontend.

## Validation

- Open Fred with an existing test account while the setting is off. Enable it as
  an administrator and confirm the open tab stays as it is. Reload the test
  account's tab and close **Discover**. Reload again and check that the dialog
  stays closed.
- Sign in with a verifiably new test account and accept the terms for the first
  time with the setting enabled. Check that the welcome starts after the startup
  notes. Reload during the tutorial to check the resume path. Complete it or
  use **Skip**, then reload to check that the welcome stays closed.
- Turn the setting off, reload, and open **Tutorial** from the profile menu.

## Rollback

Roll back the frontend and Control Plane images normally. Keep the new columns
to preserve tour progress, automatic offer history and the platform setting.
Older images may show an initial save date for a platform that has never
saved its Interface settings.

## Limitations

Progress and the Discover offer are stored per account. Existing and unverified
accounts, including accounts on deployments without terms acceptance, are
eligible for Discover. A verified account can start Getting started only when
its first terms acceptance occurs with the snapshot enabled.
