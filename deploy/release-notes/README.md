# Operator release reports

This workflow records operator impact and produces release reports. It does not
serve as an architectural specification. Current architecture lives in the
[arc42 dossier](../../docs/architecture/README.md).

## For a pull request

Copy [TEMPLATE.md](TEMPLATE.md) to `changes/<unique-slug>.md`, replace the
placeholders, and describe the actual configuration, data, rollout and rollback
impact. All non-Dependabot PRs require a note, including documentation changes.

| Impact | Minimum release increment | Meaning |
| --- | --- | --- |
| `none` | patch | Normal deployment suffices; include a specific `no_action_reason`. |
| `minor` | minor | Extra operator action, including optional activation, is required. |
| `major` | major | Substantial incompatible change. |

Keep the required headings from the template. Set `configuration` to `none`,
`local` or `production`, with a specific `configuration_reason`. Production
configuration changes must include the corresponding chart changes. Notes must
not contain credentials or private deployment values.

The increments above apply after a stable release. Between prereleases of the
same version, advance the prerelease identifier (for example `alpha.1` to
`alpha.2`), then promote to the stable version when appropriate.

Validate from the repository root using the Python environment for fred-pod:

```bash
libs/fred-pod/.venv/bin/python scripts/migration_guides.py check-pr --base <base-ref> --worktree
```

CI validates the committed version. Published notes are immutable; add corrections
as new notes. Optional `after` entries order dependent notes; `covers` records
reviewed contributions lacking their own note.

## Prepare a release

```bash
libs/fred-pod/.venv/bin/python scripts/migration_guides.py plan --version X.Y.Z --worktree
libs/fred-pod/.venv/bin/python scripts/migration_guides.py generate --version X.Y.Z --worktree
libs/fred-pod/.venv/bin/python scripts/migration_guides.py verify --version X.Y.Z --worktree
```

Resolve coverage blockers before generating a report. Review and commit the
result in `releases/vX.Y.Z/migration.md`. Publication verifies the saved guide,
version impact and paired code/chart tags before publishing images or charts.
The workflow files and `scripts/migration_guides.py` define these checks. Both tagged
release descriptions also include the source Alembic heads from
`python3 scripts/alembic_release_inventory.py --version X.Y.Z`; this does not
report deployed database state or the Control Plane SQLx schema.

## Weaver's initial release

Weaver starts a new release history at the existing policy's `activation_base`
(`f50b9a8ea8b88cac99205e7cffd2bd9eee8eef0b`). The first target is
`5.0.0-alpha.1`: use that version in the commands above. No retrospective Swift
audit or historical contribution coverage is required. Existing notes remain in
the repository, but the first report includes only notes added after this boundary.
It describes the delivered scope, fresh-install requirements and known limits.
Upgrades from Swift or earlier Weaver installations are not supported.

Before the first tag, the report uses this fixed commit as its baseline and an
explicit version is required. Later reports use the most recent first-parent
`code/v*` release in this history, including prereleases. Tags from Swift history
before the boundary or from merged side branches are not baselines. The boundary
cannot be selected again once an earlier release exists in this line.

New contributions still need notes. Published notes remain immutable; version
progression, report freshness and paired code/chart tags on the same commit remain
publication requirements. The attached filename stays `migration.md` for the
existing workflows. These changes are scoped to the Weaver checkout; Swift keeps
its own release policy and history.

## Weaver package publication

Only a newly created stable `code/v5.X.Y` on Weaver history can publish packages.
[Publish release packages](../../.github/workflows/Publish-packages.yml) verifies
the paired code and chart tags, operator report, Alembic heads and commit on
`origin/weaver`. It runs independently of the image and chart workflows.
Branches, pull requests, tag updates, alphas and release candidates never upload.

The report uses the preceding Weaver release, including prereleases. The package
baseline is the previous **stable** 5.x tag on the first-parent history. Before
the first stable release it is `initial`, even if an alpha or the activation
commit already contains the same versions. Preview from a clean checkout with
the full history and tags.

```bash
BASE=$(uv run --project libs/fred-pod --locked --no-dev python scripts/migration_guides.py baseline)
make publish-libs-dry-run BASE_TAG="$BASE"
make plan-capability-tags BASE_TAG="$BASE"
make -C libs/frontend node_modules
node libs/frontend/scripts/release-selection.mjs "$BASE"
```

The first stable release includes all 19 Python distributions in
`PYPI_PACKAGES` and all three public npm packages. Later releases compare Python
artifacts with PyPI within their major, including missed uploads, and select
only increased npm versions for `next`. Keep internal Python requirements within
5.x, with the reviewed lower bound and `<6`. Use the independent package versions.
The [npm release procedure](../../libs/frontend/RELEASE.md#stable-weaver-releases)
covers the initial UI preview, registry checks, retries and manual promotion.

Before creating any tags, the release skill requests developer approval of
the merged commit, exact tag names and package versions. The stable code tag
then authorizes the uploads without an additional environment review. Manual
dispatch runs a simulation without publishing credentials or tag writes.

### GitHub environment setup

The public contact for PyPI and npm is `maintainers@fredlab.dev`. Restrict
creation and changes of `code/v*` tags to release maintainers. Use selected
tags matching `code/v*` on both environments and scope keys to upload steps.

| Environment | Secret | Access |
| --- | --- | --- |
| `pypi` | `PYPI_TOKEN` | Upload all 19 distributions and create missing projects. |
| `npm-release` | `NPM_TOKEN` | [Granular CI token](https://docs.npmjs.com/using-private-packages-in-a-ci-cd-workflow/) with write access to the three public `@fred-oss` packages and Bypass 2FA. |

After PyPI succeeds, a separate job with Git write permission atomically pushes
missing annotated `fred-capability-<name>/v5.X.Y` tags for the 14 capability
distributions. Each uses its own `pyproject.toml` version. Individual
`CapabilityManifest.version` values describe saved configuration contracts.
Unchanged versions retain their original tag. Inspect conflicting or lightweight
tags before retrying. Never replace them automatically.

On failure, check which files reached each registry. Reconcile an incomplete
PyPI version from the retained archives before rerunning a failed job. A
matching wheel and existing source archive allow a retry to skip that version.
If the tag job alone failed, retry it on the original release commit.
