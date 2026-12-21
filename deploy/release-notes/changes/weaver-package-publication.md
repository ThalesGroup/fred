---
schema: 1
title: "Publish Python and npm packages on stable Weaver 5.x releases"
impact: none
configuration: none
configuration_reason: "Registry credentials belong to GitHub release environments. Deployed services and charts consume no publishing secrets."
no_action_reason: "Only the repository release process changes. Fresh installations need no extra setup."
---

## Applicability

Release maintainers and consumers of public Python and npm packages.

## Prerequisites

Before tagging, maintainers review the versions and registry access in the
[release procedure](../README.md#weaver-package-publication).

## Configuration

No application configuration or chart values change.

## Upgrade

Use the normal fresh installation procedure. No extra operator action is required.

## Validation

For stable releases, verify the PyPI files, selected npm versions on `next`
and the approved capability tags against the release commit.

## Rollback

Stopping a release workflow cannot withdraw public versions. Supersede
incorrect packages and pin known working versions in affected consumers.

## Limitations

Alpha and RC tags skip package publication. Registry uploads and Git tags
can fail independently. Inspect the original run before retrying.
