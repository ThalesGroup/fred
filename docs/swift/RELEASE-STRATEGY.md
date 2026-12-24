# Release Branch Strategy

## Principle

Fred uses **long-lived release branches** as its primary unit of delivery.
There is no `main` or `develop` branch. The branch _is_ the release.

```
swift ──────────────────────────────────── v2.1.0 ─── v2.2.0 ──► HEAD
eagle ──────────────────────────────────── v3.0.0 ──► HEAD
```

Each labeled point above is actually a pair of Git tags on the same commit
(`code/vX.Y.Z` + `chart/vX.Y.Z` — see "Tagging a release" below), not a single tag.

---

## Branch model

| Concept                        | Mechanism                                                          |
| ------------------------------- | ------------------------------------------------------------------- |
| Current release in development | `HEAD` of the release branch                                       |
| Shipped release                | A pair of Git tags on the release branch: `code/vX.Y.Z` + `chart/vX.Y.Z` |
| Previous release maintenance   | Commits and tags stay on their branch                              |
| Branch naming                  | Short codename: `swift`, `eagle`, `kea`, …                         |

**There are no merge-back flows between release branches.** Each branch is
fully autonomous. Bug fixes that apply to multiple releases are **cherry-picked**
(see Hotfix workflow below).

---

## Documentation is release-scoped

Every release branch carries its **complete documentation tree** under
`docs/<release>/`:

```
docs/swift/       ← all docs for the swift release
  WORKPLAN.md
  backlog/
  design/
  platform/
  rfc/
  ...

docs/eagle/       ← all docs for the eagle release (once created)
  WORKPLAN.md
  ...
```

This separation is the key to conflict-free hotfix cherry-picks: a commit
that touches `docs/swift/WORKPLAN.md` will never conflict with eagle's
`docs/eagle/WORKPLAN.md` because the paths are disjoint.

When creating a new release branch, also update the documentation paths in
`.github/migration-policy.json` and both release-attachment workflows. Preserve the
activation boundary's meaning; do not reset it to exempt already governed history.

### Why not a shared `docs/` at root?

A flat `docs/` at root becomes a merge conflict surface the moment two release
branches evolve in parallel. Their backlogs, sprint states, RFCs, and design
decisions diverge immediately — they must live in separate trees.

---

## Creating a new release branch

When cutting `eagle` from `swift`:

```bash
# 1. Branch from the current HEAD of swift
git checkout swift
git checkout -b eagle

# 2. Rename the doc tree to the new release name
git mv docs/swift docs/eagle

# 3. Update all doc-path references in root-level files
#    (CLAUDE.md, AGENTS.md, AGENT.md, GEMINI.md, README.md,
#     .github/copilot-instructions.md, .github/pull_request_template.md,
#     apps/*/CLAUDE.md, apps/*/AGENTS.md, knowledge-flow-backend/CLAUDE.md, etc.)
#    Replace every occurrence of  docs/swift/  →  docs/eagle/
sed -i 's|docs/swift/|docs/eagle/|g' CLAUDE.md AGENTS.md AGENT.md GEMINI.md README.md
sed -i 's|docs/swift/|docs/eagle/|g' .github/copilot-instructions.md .github/pull_request_template.md
find apps -name "CLAUDE.md" -o -name "AGENTS.md" | xargs sed -i 's|docs/swift/|docs/eagle/|g'
sed -i 's|docs/swift/|docs/eagle/|g' knowledge-flow-backend/CLAUDE.md knowledge-flow-backend/AGENTS.md

# 4. Commit
git add -A
git commit -m "cut eagle release branch from swift"
```

---

## Hotfix workflow — cherry-pick without doc conflicts

When a bug fixed on `swift` must also land on `eagle`:

```bash
# On swift — fix the bug and commit normally
git commit -m "fix: <description>"

# Switch to eagle — cherry-pick CODE ONLY
git checkout eagle
git cherry-pick -n <sha>          # -n = no auto-commit (staged only)
git restore --staged docs/        # drop all doc changes from the stage
git commit -m "fix: <description> (cherry-pick from swift)"
```

The `git restore --staged docs/` step drops any doc changes that came with
the cherry-picked commit. Since `docs/swift/` paths don't exist in eagle
(eagle has `docs/eagle/`), this is always the correct behaviour.

**If the doc change is meaningful for eagle too** (e.g. a design doc correction),
apply it manually to `docs/eagle/` in the same commit or a follow-up commit.

---

## Migration guides and version policy

Every PR provides an operator migration note, including an explicit no-operation
declaration. Follow [the migration workflow](ops/MIGRATION-GUIDES.md). The release
helper aggregates the actual release range and requires patch for none, minor for
operations including conditional activation, and major for substantial incompatible
changes. The maximum impact sets the minimum version for both tags.

Commit the generated `docs/swift/ops/releases/vX.Y.Z/migration.md` alongside the
user-facing release notes in a release-preparation PR targeting `swift`. Review the
Python package versions and synchronized `uv.lock` files in that PR and wait for
relevant CI before merging. Both publication workflows reject an
absent/stale guide, insufficient version or mismatched tag pair, and attach the
guide to the GitHub release. The shared push-release skill retains explicit
approval after merge and before tags; it no longer defaults blindly to a patch.

Both GitHub release descriptions include an Alembic head section generated from
their shared tagged commit. It lists the head revision of each backend, runtime
and capability Alembic tree. It describes the tagged source, not the state of a
deployed database. Review it with the operator guide during release preparation;
the guide remains the source of upgrade and rollback steps. A tree's head remains
listed when it has not changed since earlier releases.

## Tagging a release

A release uses **two Git tags on the same commit**. Each triggers its own CI jobs.

- `code/vX.Y.Z` — triggers `.github/workflows/Build-and-push-docker.yml`, which
  builds and pushes `fred-agents`, `knowledge-flow-backend`, `control-plane-backend`,
  and `frontend` images to `ghcr.io/thalesgroup/fred-agent/*`, tagged `vX.Y.Z`.
  Stable code tags also trigger the independent package workflow below.
- `chart/vX.Y.Z` — triggers `.github/workflows/Package-and-push-charts.yml`, which
  injects `version`/`appVersion: vX.Y.Z` into `deploy/charts/fred/Chart.yaml` at
  build time (the value committed in `Chart.yaml` itself is not used and does not
  need to be bumped by hand), packages the chart, and pushes it to
  `oci://ghcr.io/thalesgroup/fred-helm/fred`.

A bare `vX.Y.Z` publishes nothing.

Both workflows also publish `compatibility-matrix.yaml`, which lists the server
versions the release supports. It is derived from the locked client libraries; see
[`deploy/compatibility/README.md`](../../deploy/compatibility/README.md).

After the release-preparation PR is reviewed and merged, verify its contents on
`swift` and obtain explicit tag approval:

```bash
git checkout swift
git pull --ff-only origin swift
git tag -a code/v2.1.0 -m "Release v2.1.0 — images"
git tag -a chart/v2.1.0 -m "Release v2.1.0 — chart"
git push origin code/v2.1.0 chart/v2.1.0
```

Tags live on the branch they were created from. No promotion to `main` is needed
or expected.

---

## Publishing packages from CI

During preparation, review the [npm version plan](../../libs/frontend/RELEASE.md#stable-fred-releases)
against the same stable baseline as the Python packages. Include approved npm
version changes, changelogs and the producer lockfile in the preparation PR.

Before creating any tags, the release skill asks the developer to approve the
exact code, chart and capability tag names and the proposed package versions
on the reviewed commit. This single approval authorizes automatic uploads.
[Publish release packages](../../.github/workflows/Publish-packages.yml)
runs on creation of `code/vX.Y.Z` in `ThalesGroup/fred`. It checks the paired
tags, migration guide, Alembic inventory and commit ancestry on `swift`.
The guide must point to the nearest stable release on the first-parent history.
If another stable release landed during preparation, refresh the guide before
tagging. Branch pushes, PRs, chart tags,
tag updates and release candidates cannot start an upload.

Before tagging, use **Actions > Publish release packages > Run workflow** on
the release preparation branch. This simulates the selection, build and registry
checks against the latest stable ancestor without publishing credentials. On
a stable tag it reads the baseline recorded in the guide. A manual run never
uploads to either registry. Check the logs for pending PyPI distributions and
the summary for [npm selection and recovery](../../libs/frontend/RELEASE.md#stable-fred-releases).

### GitHub environment setup

The public contact for both PyPI and npm is `maintainers@fredlab.dev`.
GitHub Actions authenticates with the environment secrets below.

Restrict both environments to selected **tags** matching `code/v*`, without
required reviewers. Limit tag creation and changes to trusted release maintainers.
Anyone able to push a workflow on a matching tag could otherwise use its secrets.
Keep these keys out of repository-wide secrets, builds and application settings.

| Environment | Environment secret | Required access |
| --- | --- | --- |
| `pypi` | `PYPI_TOKEN` | Upload all distributions in `PYPI_PACKAGES` and create any missing PyPI projects. |
| `npm-release` | `NPM_TOKEN` | [Granular CI token](https://docs.npmjs.com/using-private-packages-in-a-ci-cd-workflow/) with write access to the three public `@fred-oss` packages and Bypass 2FA enabled. |

Rotate expiring tokens before a release. Keep the existing `npm-publish`
environment and its review policy for manual operations on `swift`.
The two registries, Docker and Helm can each succeed or fail independently.
Check all runs for the tagged commit before declaring the release complete.

## Publishing the Python libraries

Shared libraries and first-party capability packages use versions independent
of the Fred code/chart tag. Before every Fred release, prepare one patch increment
for `fred-core`, `fred-sdk` and `fred-runtime`. Bump a capability distribution
only when it changed since the previous stable code tag; bump each affected
`CapabilityManifest.version` separately after checking saved-config compatibility.
`fred-pod` advances only when its own package changed. The root targets require
`uv` on `PATH` and synchronize affected lockfiles:

```bash
make python-release-plan BASE_TAG=code/vX.Y.Z
# Review the changed packages and manifests, then select the affected ones.
make prepare-python-release BASE_TAG=code/vX.Y.Z \
  CAPABILITY_PACKAGES="fred-capability-documents" \
  CAPABILITY_MANIFESTS="libs/capabilities/fred-capability-documents/fred_capability_documents/document_summarize/capability.py"
make publish-libs-dry-run BASE_TAG=code/vX.Y.Z
make plan-capability-tags BASE_TAG=code/vX.Y.Z
# Inspect the target/dist artifacts and the PyPI comparison before tag approval.
```

Prepare these versions and synchronized locks in the release-preparation PR.
Use the previous stable code tag as `BASE_TAG` for both publication checks so
packages still awaiting upload from an earlier release retain compatible older
dependency floors while newly prepared packages require the current floors.
The affected Python CI jobs install with `uv sync --locked`; review their results
before merge. Use the actual previous stable code tag from `make release-plan`, not the
placeholder above. Repeat `--capability` and `--manifest` selections through
the Make variables as needed, or leave them empty when no capability changed.
Set `POD_CHANGED=true` only when `fred-pod` changed. Preparation stops if a
changed package is omitted. It increments selected versions at most once for
that release, updates the shared-library dependency floors of selected packages,
and relocks projects resolving the new local versions. Review the `uv.lock` diff
for unrelated dependency churn. The agent-pod chart `appVersion` follows
`fred-runtime` and the knowledge-base chart `appVersion` follows `fred-sdk`.
Neither chart `version` is the Python package version.

The root [Makefile](../../Makefile) defines the inventory and dependency order
in `PYPI_PACKAGES`. CI builds the wheels and source archives once with
`make publish-libs-dry-run`. A separate job downloads that run's artifacts
and uses `make publish-built-libs` to recheck them against PyPI before upload.

Pending packages include earlier versions still missing from PyPI. Compare
against the latest stable PyPI version of the same major so Swift maintenance
can continue after Weaver 5.x ships. Swift's Fred dependencies require an
upper bound of `<5` in the project, wheel and source archive. When installing
older releases without this bound, keep all Fred dependencies constrained
below 5 in the consumer's lockfile. A higher version is eligible for upload.
An equal version must have both its source archive and wheel on PyPI and
must build the published wheel, entry for entry (only `WHEEL` and `RECORD`,
which stamp the build tool, may differ), or the release stops because a change
shipped without a version bump. A version below PyPI's latest, a version that is
not X.Y.Z, or any PyPI answer other than 200 or 404 also stops it. The target
validates internal dependency floors and archive metadata before uploading.

After a failure, check which files reached PyPI. If a version is incomplete,
reconcile its missing file with the exact retained archive before retrying.
Once the index is consistent, rerun the failed job. Already published matching
wheels are skipped. For authorized local recovery on the tagged checkout,
`make publish-libs BASE_TAG=code/vX.Y.Z` rebuilds and publishes with `PYPI_TOKEN`.
Use the guide's previous tag and avoid overlapping the CI upload.
Wait for every
`https://pypi.org/pypi/<name>/<version>/json` endpoint to return 200 before any
consumer resolves the new package coordinates because the index is not immediate.
Before publication, inspect each wheel's `METADATA` and contents under
`target/dist/`.

### Capability tags

`make plan-capability-tags BASE_TAG=code/vX.Y.Z` previews all missing tags
from the capability entries in `PYPI_PACKAGES`. Each tag uses the distribution
version from `pyproject.toml`, for example `fred-capability-documents/v4.5.7`.
Several capability manifests can share that distribution.

After the full PyPI job succeeds, only the tag job gets `contents: write`.
It creates annotated tags on the release commit and pushes them atomically.
Previously tagged versions stay on their original commits. A conflicting tag
blocks publication at preflight or fails the final push if it appeared during
the run. Check the remote targets before rerunning a failed job. Never force
an existing tag. Simulations show the planned names without writing any refs.

External consumers such as `fred-samples`, DT Agents and Aegis may install with
local sources disabled, so every referenced FRED coordinate must exist on PyPI
before their lockfiles can resolve the new versions.

---

## Branch lifecycle

| Phase              | Action                                                          |
| ------------------ | ------------------------------------------------------------------ |
| Active development | Commits flow freely on the branch                               |
| Release candidate  | Tag `code/vX.Y.0-rc1` + `chart/vX.Y.0-rc1`, run full validation |
| Released           | Tag `code/vX.Y.0` + `chart/vX.Y.0`                              |
| Maintenance        | Bug fixes only; each fix tagged as `code/vX.Y.Z` + `chart/vX.Y.Z` |
| End of life        | Branch archived (no deletion — tags remain reachable)           |

---

## Current release branches

| Branch  | Status                    | Latest tag                        | Doc tree               |
| ------- | ------------------------- | ---------------------------------- | ---------------------- |
| `swift` | Active — v2.x development | `code/v2.1.2` + `chart/v2.1.2` (2026-07-16) | `docs/swift/`          |
| `eagle` | Not yet created           | —                                  | `docs/eagle/` (future) |
