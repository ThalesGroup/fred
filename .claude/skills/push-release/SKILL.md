---
name: push-release
description: Prepare a reviewable Fred release PR, validate versions and operator notes, then request approval of the exact release and capability tags before publishing.
---

# Prepare and publish a Fred release

Read `AGENTS.md`, `deploy/release-notes/README.md`, the root release Make targets
and current CI workflows. Preserve this operational release-note workflow; it is
not the retired RFC or architecture documentation process. A request to prepare a
release authorizes preparing its release PR, not release tags or PyPI publication.
Existing explicit authorization for a precise publication remains valid.

## Establish the release

Inspect branch, status and selected remote. Resolve the intended release branch
from the user and current workflow, asking only if it remains ambiguous. Fetch its
ref and tags when possible. Use a suitable topic branch/worktree and preserve
unrelated work. The release-preparation PR is the only new GitHub work item; do not
create a tracking issue for release preparation. Never commit preparation directly
to the release branch or tag a preparation branch.

Run `make release-plan` (with `RELEASE_VERSION=5.0.0-alpha.1` for the first
Weaver prerelease) and use its ancestry-based baseline, maximum impact and
minimum eligible version; never choose the largest repository-wide tag. No new
commits means nothing to release. Resolve missing declarations with accurate
in-range notes. A historical coverage review must actually inspect the reported
range; do not invent acknowledgements to bypass it.

Inspect commit bodies, affected code and merged PR context across that range.
Group all intermediate changes to one subject into its final shipped behavior.
A bug that existed only between unpublished commits is not a user regression.
Keep internal changes out of user-facing notes, while declaring their operator
impact in the retained workflow.

Use the helper's minimum version (none -> patch, minor -> minor, major -> major).
Optional activation that needs operator work still affects impact. Validate an
explicit version through the helper; explain a deliberately larger version at
sign-off. Operator reports follow the previous Weaver release, including a
prerelease. Packages follow only stable Weaver 5.x tags.

## Prepare coherent release inputs

For a stable release, run the [package preview](../../../deploy/release-notes/README.md#weaver-package-publication).
If the package baseline is `initial`, keep the reviewed 5.0.0 versions for all
19 Python and three npm packages. Do not increment them against the report
boundary or an alpha. For later stable releases use the package baseline
from the preview, even when the operator report uses a prerelease.

- `make python-release-plan BASE_TAG="$BASE"` identifies changed
  shared packages, capabilities and manifests.
- `make prepare-python-release BASE_TAG="$BASE"` with the reviewed
  `CAPABILITY_PACKAGES`, `CAPABILITY_MANIFESTS` and `POD_CHANGED` selections applies
  the independent package patches and relocks affected projects. Inspect target
  arguments before use. Select only affected manifests; retain initial versions
  for new manifests. Do not blindly set every Python package to the Fred version.
- Check stored configuration compatibility for bumped manifests and any necessary
  upgrade path. Review dependency floors, chart appVersions and lockfile churn.
- Preserve the `<6` bounds on internal Fred requirements. Review the selected
  package versions, pending uploads, planned capability tags and npm changes.
  Keep the versions of individual capability manifests separate.

Prepend the verified release entry to `apps/frontend/public/release.md`, preserving
its current shape and using the actual date/version. Write concise user outcomes;
combine related changes and omit implementation trivia. Never edit dist copies.
Keep operator procedures in source notes under `deploy/release-notes/changes/`,
including a declaration for release preparation itself. Distinguish mandatory
upgrade, optional activation and user re-ingestion. Do not request private values.

Reconcile ordering/conflicting source notes and preserve already published notes.
Use `after` dependencies or correction notes as needed. Run
`make release-guide RELEASE_VERSION=<version>` and inspect the generated
`deploy/release-notes/releases/v<version>/migration.md`. Fix sources and regenerate;
do not hand-edit the generated guide. An all-none guide must clearly say that
normal deployment requires no extra action. Resolve coverage blockers first.

Preview `python3 scripts/alembic_release_inventory.py --version <version>` and
review every discovered Alembic head. Regenerate from the merged release commit
before tagging; both publication workflows insert the same inventory. This is
source inventory, not deployed database state; Control Plane uses SQLx and is
outside this Alembic-only section.

## Review and publication

Validate the worktree guide with `scripts/migration_guides.py verify --worktree
--version <version>` through the repository's configured Python environment.
Stage explicit release-input paths only, commit on the topic branch, then run
`make migration-check` and verify the committed guide. Push that topic and open
the release PR against the resolved target, using the PR template and a body file.
Attach the created PR to the chat when the tool supports it.

Report the proposed version and baseline, full new UI note, ordered operator
procedures, changed package/manifest versions, actual checks and limitations.
Wait for required PR CI and developer review; merge only when authorized. No
implicit vulnerability or load campaign belongs to preparation.

After merge, fetch current tags and verify the exact target commit, release inputs
and required checks. Repeat the package preview on the merged SHA for a stable
release, including `make plan-capability-tags BASE_TAG="$BASE"`. Show the full
code and chart tag names and a table with each package's previous and proposed
version, registry action and exact capability tag to create or retain. For
prereleases, show the pair and state that no packages or capability tags ship.

**Stop and ask for approval of the exact versions and tag names shown, including
automatic capability tags.** PR or merge approval alone is insufficient. Reuse
an explicit approval for that exact SHA and list. If either changes, present
the new plan for validation before creating any tag.

Publish two annotated tags on the same reviewed
commit: `code/v<version>` for images and `chart/v<version>` for Helm charts.
A bare `v<version>` does not trigger these workflows. Never overwrite an existing
tag; inspect its target if it already exists. Push only these two named tags,
never `git push --tags`. Do not promote to another branch implicitly.

Check the tag-triggered runs in `Build-and-push-docker.yml` and
`Package-and-push-charts.yml`. On stable 5.x releases also follow
`Publish-packages.yml` through completion. CI publishes the approved versions
and creates capability tags after PyPI succeeds. Verify the new annotated tags
against the reviewed SHA with `git ls-remote --tags origin 'refs/tags/fred-capability-*/v*^{}'`.
Report the tag commit, run links and any failures. Deployment and promotion
to npm `latest` require separate decisions.
