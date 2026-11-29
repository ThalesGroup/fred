# Release And Versioning Policy

This document defines Fred release delivery and versioning conventions.

We follow [Semantic Versioning 2.0.0](https://semver.org/).

## Delivery Flow

Fred uses a **long-lived release branch** model. See [`BRANCH_STRATEGY.md`](BRANCH_STRATEGY.md)
for the full branching workflow. This document covers only the tag convention and
what each tag triggers in CI.

### Integration

Features are merged into the current long-lived release branch (currently `swift`)
via pull requests. The branch is continuously deployed to the integration environment
for validation. There is no separate `develop` or `main` branch.

### Release tags

We use two tag families, applied directly on the release branch:

- Code release tag: `code/vX.Y.Z`
- Chart release tag: `chart/vX.Y.Z`

#### Code tag (`code/vX.Y.Z`)

Tagging the release branch with `code/vX.Y.Z` builds and publishes every image
marked `publish: true` in the [image manifest](../../../.github/docker-images.json),
all with the `vX.Y.Z` tag:

- `agent-pod-base:vX.Y.Z`
- `fred-agents:vX.Y.Z`
- `knowledge-flow-backend:vX.Y.Z`
- `knowledge-flow-backend-pymupdf:vX.Y.Z`
- `control-plane-backend:vX.Y.Z`
- `frontend:vX.Y.Z`

`fred-agents` is built after its matching base. `ws-bench` is never published;
PR and manual checks can build it.
Every push to `swift` republishes the six images above as `swift-dev`, even if
their inputs did not change. PRs ready for review build only affected images
and do not publish them.

#### Chart tag (`chart/vX.Y.Z`)

Tagging the same commit with `chart/vX.Y.Z` packages and publishes the `fred`,
`agent-pod`, and `knowledge-base` charts under version `X.Y.Z`. The `fred` chart
uses `appVersion: vX.Y.Z`; the generic charts keep the library versions in their
own `appVersion` fields.

The `fred` chart defaults to the corresponding release image tag. Generic pod
charts require the deployer to provide their own image reference.

## Customer Forks

Many production deployments are done from customer forks of Fred.

The expected pattern remains the same:

- integration branch auto-deployed for validation,
- promotion to production branch,
- release tags for code and charts,
- production rollout from images/charts generated from that production branch.

For rules on how to structure a fork so that merging from the release branch remains permanently conflict-free, see [FORKING_GUIDE.md](./FORKING_GUIDE.md).

## Tagging Sequence (Recommended)

1. Validate on the release branch (currently `swift`).
2. Prepare the release migration guide and create `code/vX.Y.Z` on the release branch.
3. Create `chart/vX.Y.Z` on the same commit.
4. Deploy production from the released chart/images.

## Versioning Rules (`major.minor.patch`)

### Patch (`X.Y.Z -> X.Y.Z+1`)

Use patch for backward-compatible corrections:

- bug fixes,
- security fixes,
- non-breaking reliability/performance fixes,
- internal refactors without user-visible behavior changes.

### Minor (`X.Y.Z -> X.Y+1.0`)

Use minor when user-visible behavior changes but remains backward-compatible:

- new features,
- visible behavior evolution,
- small configuration additions that do not require migration,
- no mandatory operator action.

### Major (`X.Y.Z -> X+1.0.0`)

Use major when operators must review release notes before upgrade:

- potential breaking changes,
- mandatory deployment or configuration migration,
- required data/process migration,
- compatibility contract updates.

Major releases must include explicit upgrade guidance in release notes.

## Notes

- Publication requires a matching `code/vX.Y.Z` and `chart/vX.Y.Z` pair on the
  same commit. A bare `vX.Y.Z` tag triggers neither publication workflow.
- See [Release Branch Strategy](../RELEASE-STRATEGY.md) for preparation and
  approval steps.
