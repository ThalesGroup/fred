---
schema: 1
title: "Publish only changed swift-dev images"
impact: none
configuration: none
configuration_reason: "Image names, release tags, chart values, and runtime configuration stay the same."
no_action_reason: "CI now selects swift-dev images from changes since the last successful swift publication. A manual run on swift can still republish all images."
---
## Applicability

Maintainers publishing Fred images from the `swift` branch.

## Prerequisites

No preparation is needed because the existing `swift` workflow and GHCR permissions are reused.

## Configuration

No deployment configuration changes.

## Upgrade

A `swift` push republishes only images whose build inputs changed since the last successful `swift` publication. Agent capability or application changes reuse `agent-pod-base:swift-dev`; shared base changes rebuild both the base and `fred-agents`. The same input selection applies to frontend and backend images. Documentation and Docker-excluded test changes need no image build. If CI cannot verify the previous successful publication, it rebuilds all images. Release tags still publish every image.

Pull request image checks select known consumers from the same build-input manifest. A `fred-sdk` change builds the agent base, `fred-agents`, and `control-plane-backend`; it does not build the frontend or `ws-bench`. Unclassified paths still build every image for safety.
Changes to the PDF smoke scripts rebuild the knowledge-flow variants for PR validation, but do not rebuild `ws-bench` or republish any image on `swift` because those scripts are absent from their image contents.

## Validation

Read the Docker image selection summary in the workflow run. To refresh all `swift-dev` images for security updates without a source change, run "Build and Push Docker Images" manually on `swift`.

## Rollback

Revert the selective-build change to publish every image on each `swift` push.

## Limitations

Unknown changed paths conservatively select every published image. Image vulnerability scans remain advisory.
