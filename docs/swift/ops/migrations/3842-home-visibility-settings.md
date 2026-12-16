---
schema: 1
title: "Advanced home V3 layout with admin switches for trends and responsible AI"
after: [chat-office-erasure]
impact: minor
configuration: none
configuration_reason: "Both switches live in the control-plane database and are edited in Administration > Interface; no chart or application setting changes."
---
## Applicability
Existing deployments upgrading the control-plane and frontend.

## Prerequisites
Normal control-plane database migration privileges.

## Configuration
No configuration changes are required. Themes may optionally set
`--home-section-title-color`, `--home-chart-bar` and `--home-chart-current-bar`.
Themes that customized the advanced home heading through `rework.home.greeting`
must override `rework.home.advanced.welcome` and `welcomeNamed` instead.

## Upgrade
Verify the Control Plane upgrade from the [rollout procedure](chat-office-erasure.md).
Revision `f5e04a172b32` adds `platform_ui_settings.home_show_trends` and
`platform_ui_settings.home_show_responsible_ai` (boolean, not null, default
true). Existing deployments keep both home sections visible until an admin
turns them off.

## Validation
In Administration > Interface, turn off "Show most used prompts" and save:
the Trends tab and button disappear from both home layouts. Do the same with
the responsible AI switch. Without a KPI store, the home shows no activity view.

## Rollback
Roll back application code normally; old code ignores the new columns. If
explicitly downgrading the schema, stop the new application first, then run the
ordinary Alembic downgrade. Both visibility choices are lost and the sections
show again.

## Limitations
The trends ranking counts recorded prompt uses (context attach, agent form and
marketplace copy), not slash-command runs, and lists published prompts only.
