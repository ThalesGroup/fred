---
schema: 1
title: "Prepare Fred v3.24.0 and refresh file matching dependencies"
impact: none
configuration: none
configuration_reason: "Release notes, package versions, lockfiles and pod chart appVersions introduce no configuration keys or defaults."
no_action_reason: "The lockfile updates to wcmatch 13.0 and bracex 3.4 retain the existing file permission patterns. No stored data, user settings or deployment procedures change."
covers: [0925b9ba8866586e7c76ad8fe59af4da09253e89]
---
## Applicability

Fred v3.24.0 release preparation and the dependency update in twelve Python
lockfiles. The Runtime uses glob patterns to check conversation file access.

## Prerequisites

Use the component procedures in the release guide for the Helm upgrade and
any optional database separation.

## Configuration

Keep the existing file access rules. No new settings are required.

## Upgrade

Deploy the release normally. The dependency update requires no re-indexing
or data migration.

## Validation

Verify that an agent can write an allowed conversation file and that writes
to protected paths are still denied. Check the release guide and package
selection against the previous stable tag.

## Rollback

Restore the previous images and chart together. Follow the agent pod rollback
instructions if a separate runtime database was enabled.

## Limitations

The lockfiles govern installations from this repository. External package
consumers resolve dependencies in their own environments.
