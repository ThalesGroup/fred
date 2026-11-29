---
schema: 1
title: "Publish a shared Fred agent base image"
impact: none
configuration: none
configuration_reason: "The Fred agent chart and runtime configuration keep the same image reference, user, port, entrypoint, and environment variables."
no_action_reason: "The published fred-agents image now inherits a separate base containing shared system and Python dependencies. Deployments still pull only fred-agents. External agent pod maintainers can opt into the base image when rebuilding their own pods."
---
## Applicability

Fred deployments and maintainers of external agent pod images.

## Prerequisites

None for existing deployments. External pod builders need access to GHCR.
The font notice referenced by the published PPT Builder note has moved to
`images/agent-pod-base/THIRD_PARTY_FONT_NOTICES.md` with the shared image.

## Configuration

No deployment values change. External pods may build `FROM ghcr.io/thalesgroup/fred-agent/agent-pod-base:<version>` with the version matching their Fred release.

## Upgrade

Deploy the new `fred-agents` image normally. Its base supplies Ubuntu 24.04, Python 3.12, LibreOffice Writer and Impress, fonts, `fred-pod`, `fred-core`, `fred-sdk`, `fred-runtime`, and shared third-party Python packages. The final image installs Fred's default capabilities and application.

Every push to `weaver` publishes both images as `v5-dev`; every `code/v*` tag
publishes both with the same release version.

## Validation

Confirm the `fred-agents` pod starts, exposes `/fred/agents/v2`, and can render a document and presentation preview. Check the Trivy reports for both agent images when the base changes. Trivy remains advisory; investigate critical findings before using a new digest in production.

## Rollback

Redeploy the preceding `fred-agents` image. The base is part of the final image at build time, so no separate runtime image rollout is needed.

## Limitations

The base includes LibreOffice even for pods that do not use Office capabilities, as chosen for this first shared image. External pods must still install their own capabilities and application dependencies.
