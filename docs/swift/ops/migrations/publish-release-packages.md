---
schema: 1
title: "Publish Python and npm packages on stable Fred releases"
impact: none
configuration: none
configuration_reason: "Only GitHub Actions and repository release tooling change. The chart and deployed services use no registry publishing credentials."
no_action_reason: "Existing deployments keep their installed versions. Release maintainers manage registry access independently of platform upgrades."
---

## Applicability

Release maintainers and consumers of the public Python and npm packages.

## Prerequisites

Before tagging, maintainers check registry access and the tag restrictions in
the [release strategy](../../RELEASE-STRATEGY.md#publishing-packages-from-ci).

## Configuration

Store publishing tokens in GitHub environments only. No deployment values change.

## Upgrade

Deploy normally. A stable code tag now authorizes package publication with the
reviewed package versions. Installing those versions remains a consumer choice.

## Validation

Check PyPI, the selected npm versions on `next` and the approved capability
tags against the release commit. A manual simulation must leave both registries
and all Git references unchanged.

## Rollback

A deployment rollback does not withdraw public packages. Supersede incorrect
versions and restore the previous pins in affected consumers.

## Limitations

The two registries can succeed or fail independently. Check the original run
and registry state before retrying a failed upload.
