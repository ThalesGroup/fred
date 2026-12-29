---
schema: 1
title: "Reuse unchanged images in manual Weaver publications"
impact: none
configuration: none
configuration_reason: "Image selection happens in GitHub Actions. The chart keeps its existing digest fields and platform overrides."
no_action_reason: "The two manual publication steps stay the same and the first run rebuilds all images automatically."
---

## Applicability

This change applies to manual development image and chart publications on Weaver.
Swift and tagged releases still build the full image set.

## Prerequisites

Use the existing GitHub Actions workflows with access to workflow artifacts and GHCR.

## Configuration

No cluster settings, credentials or application data need to change.

## Upgrade

Run the Docker workflow and then the Helm workflow on the same Weaver commit.
The first run creates a complete baseline for later selective builds.

## Validation

Compare the Docker selection summary with the digests and original source commits
in the packaged Fred chart's `files/image-digests.json`.

## Rollback

Select the previous accepted chart version to restore its image pins.
No data migration is involved.

## Limitations

Missing or expired build evidence triggers a full rebuild. Use
`force_rebuild_all` to refresh dependencies fetched inside Dockerfile commands.
