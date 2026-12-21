---
schema: 1
title: "Add an Interface switch that formats OIDC user names"
impact: minor
configuration: none
configuration_reason: "The switch is a platform UI setting stored in the database and edited from the admin page; no chart value or configuration file changes."
---

## Applicability

Existing Fred deployments upgrading to this release. Only platforms whose
identity provider sends badly cased names, such as `DANIEL DUPONT`, gain from
enabling the switch.

## Prerequisites

Use the existing Control Plane database and ordinary migration process.

## Configuration

No configuration changes are required. The switch defaults to off.

## Upgrade

Run the ordinary Control Plane migration job before starting the upgraded
Control Plane. Revision `c3a9e51d7f20` follows `eb5a03c8df42` and adds the
`platform_ui_settings.capitalize_user_names` column, false by default.
With the switch off, names display exactly as before.

Optional activation: a platform administrator turns on **Format user names**
in Admin, Interface.

## Validation

With the switch off, sign in as a user whose OIDC `given_name` is `DANIEL`
and `name` is `DANIEL DUPONT`. Check that the home greeting and the profile
menu show them unchanged. Turn the switch on, reload the page and check that
they show `Daniel` and `Daniel Dupont`. A deliberate mixed-case name such as
`JoAnne` stays unchanged.

## Rollback

Restore the previous services and frontend. To remove the column, downgrade
the Control Plane to `eb5a03c8df42` with this build's migration tooling; the
saved switch value is lost.

## Limitations

Only the signed-in user's own names from the OIDC token are formatted. Member
lists and admin pages show other users' names as stored. Open pages apply a
change after a reload.
