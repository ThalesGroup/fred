---
schema: 1
title: "Publish only changed swift-dev images"
impact: none
configuration: none
configuration_reason: "No deployment configuration changes; ws-bench now receives swift-dev and release tags."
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

Changes to the Go sources, module files, or Docker recipe of `ws-bench` publish `ghcr.io/thalesgroup/fred-agent/ws-bench:swift-dev`. Go test changes do not republish it. Release tags also include `ws-bench`.
This corrects the earlier `pr-image-trivy-scan.md` note: selected `ws-bench` PR builds now receive the standard Trivy scan.

Pull request image checks select known consumers from the same build-input manifest. A `fred-sdk` change builds the agent base, `fred-agents`, and `control-plane-backend`; it does not build the frontend or `ws-bench`. Unclassified paths still build every image for safety.
Changes to the PDF smoke scripts do not rebuild images in PRs or on `swift` because those scripts are absent from the images. Their smoke tests still run when a knowledge-flow image is selected. Docker-excluded backend and frontend tests do not rebuild images.

## Validation

Read the Docker image selection summary in the workflow run. To refresh all `swift-dev` images for security updates without a source change, run "Build and Push Docker Images" manually on `swift`.

## Rollback

Revert the selective-build change to publish every image on each `swift` push.

## Limitations

Unknown changed paths conservatively select every published image. Image vulnerability scans remain advisory.
