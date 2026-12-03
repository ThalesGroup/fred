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
Plane and frontend images. It adds tour progress, the announced Discover tour
IDs and onboarding state to `users_preferences`, and the default-off setting
to `platform_ui_settings`. Roll out the new Control Plane before the frontend.

## Validation

- Open Fred with an existing test account while the setting is off. Enable it as
  an administrator and confirm the tutorial stays closed, including after reload.
- For a release that adds a Discover tour, reload an existing test account and
  check that **Discover** lists the new tour and the other available tours.
  Close the dialog and reload again. Discover stays closed.
- Sign in with a new test account and accept the terms for the first
  time with the setting enabled. Check that the welcome starts after the startup
  notes. Reload during the tutorial to check the resume path. Complete it or
  use **Skip**, then reload to check that the welcome stays closed.
- Turn the setting off, reload, and open **Tutorial** from the profile menu.

## Rollback

Roll back the frontend and Control Plane images normally. Keep the new columns
to preserve tour progress, automatic offer history and the platform setting.

## Limitations

Progress and Discover announcements are stored per account. An account can
start Getting started on its first terms acceptance with the switch enabled
and no prior recorded use. Accounts on deployments without terms acceptance
can receive Discover announcements when new tours are added.
