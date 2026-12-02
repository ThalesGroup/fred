---
schema: 1
title: "Update cross-spawn in frontend development dependencies"
impact: none
configuration: none
configuration_reason: "This updates the locked version of a frontend development dependency. Deployment settings stay the same."
no_action_reason: "The patched dependency is installed during normal frontend builds, and deployments require no extra upgrade action."
---
## Applicability

Frontend builds of Fred and its frontend packages.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Deploy Fred normally. The frontend build installs the patched version from its lockfile.

## Validation

Run `npm ls cross-spawn --all` after a clean install in each frontend workspace and confirm that all copies resolve to version 7.1.2.

## Rollback

Use the normal rollback procedure. Older source revisions use the previous locked dependency version.

## Limitations

This update applies to the dependency versions installed by the two frontend workspaces.
