---
schema: 1
title: "Format badly cased OIDC user names in the interface"
impact: none
configuration: none
configuration_reason: "Frontend display change only; no chart value, configuration file or database change."
no_action_reason: "Operators deploy the new frontend as usual; nothing to configure, migrate or enable."
---

## Applicability

Existing Fred deployments upgrading to this release. Platforms whose identity
provider sends badly cased names, such as `DANIEL DUPONT`, see them formatted.

## Prerequisites

None: the change ships in the frontend bundle and depends on no backend,
database or identity provider change.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the new frontend. There is no database migration.

## Validation

Sign in as a user whose OIDC `given_name` is `DANIEL` and `name` is
`DANIEL DUPONT`. Check that the home greeting and the profile menu show
`Daniel` and `Daniel Dupont`. A deliberate mixed-case name such as `JoAnne`
stays unchanged, and particles stay lowercase (`Jean de la Fontaine`).

## Rollback

Restore the previous frontend; names display exactly as the identity provider
sends them again.

## Limitations

Only the signed-in user's own names from the OIDC token are formatted. Member
lists and admin pages show other users' names as stored.
