---
schema: 1
title: "Simplify Weaver navigation and close functional gaps"
impact: none
configuration: none
configuration_reason: "Space navigation, configuration forms and Wiki import reuse existing settings and permissions; no environment variable or chart value is added."
no_action_reason: "Deploy the matching frontend and Control Plane normally. These changes add no schema migration, data conversion or mandatory setup step."
---
## Applicability

Fresh Weaver installations preparing the first official release. Upgrades from
Swift or earlier Weaver installations remain unsupported.

## Prerequisites

No additional infrastructure prerequisites. Existing space permissions and
organization feature configuration still apply.

## Configuration

Existing Home layout and feature settings are retained. The space selector
includes Home; login resumes the last accessible space, while explicit Home
navigation opens the dashboard. Knowledge bases and applications appear when
available; authorized users can create the first knowledge base from settings.

## Upgrade

Deploy the matching frontend and Control Plane through the normal Weaver
installation procedure. Wiki bundle import is an optional user action and writes
ordinary Wiki pages through the existing access checks and transaction.

## Validation

Check login, explicit Home navigation and switching between accessible spaces.
Verify document actions, model/offer settings and Wiki import with authorized and
unauthorized users. Frontend automated checks have passed; functional acceptance
remains tracked in issue #4007.

## Rollback

Roll back frontend and Control Plane together through the normal deployment
procedure. No database schema change is introduced. Imported Wiki pages are user
content and are not removed by rolling back application images.

## Limitations

Automated frontend checks do not certify backend behavior or deployed acceptance.
Larger dashboard redesigns are outside this change.
