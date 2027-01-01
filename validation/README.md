# Validation in Weaver

Demo data and automated test data are separate. Changing a demo roster, its
roles, prompts or spaces must not change test fixtures or expected results.
Tests exercise the provisioning contract and shared packager with their own
inputs; they never import a distributed demo ZIP.

| Purpose | Data and execution |
| --- | --- |
| Manual demo and functional reception | Control Plane [`demos/`](../apps/control-plane/demos/acme/README.md), such as `acme.zip`. Imported deliberately by the operator. |
| Unit tests (`make test-unit` at the root) | In-memory stubs or temporary synthetic files. No demo accounts or running deployment required. Includes every component's unit target, the Rust SDK, monitor and offline script checks. |
| Standalone integration tests (`make test-integration-standalone` at the root) | Each suite owns its data and local dependencies. Includes the Control Plane, Temporal, Python standalone scenarios, Knowledge Flow contracts and browser/package journeys. |
| Tests against supplied infrastructure | Python PostgreSQL/OpenSearch cases that require an explicit test URL, and functional reception on a deployed platform. Not selected by either root command. |
| Automated browser journeys (`make test-provisioning-browser` in the frontend) | The same test-only provisioning input, or a scenario's inline fixture. Disposable services; no dependency on the operator's Acme installation. |
| UI self-tests | Explicitly selected current account and authorized spaces. They test that installation; no hardcoded demo username or organization is required. |

A unit-test stub named `alice` is local test data, not the Acme login. Test
identities need no correspondence with the demo roster. Cross-organization and
restricted-role tests create their own actors and grants. Do not add people to
a demo to satisfy automated tests.

## Commands and cross-component checks

The root exposes two explicit commands, with no `test` or `test-integration`
alias. Component-level commands remain available for targeted work.

`make test-unit` runs the existing offline targets. Python excludes `integration`;
Rust leaves service-backed tests marked `ignore` unexecuted. Frontend component
tests use local fixtures. It does not start Docker services.

`make test-integration-standalone` runs these suites sequentially, continues to
the next suite after a failure, prints the failed suites, and exits nonzero if
any failed. Interrupting the command stops the run. Individual runners report
skipped tests; a successful command does not mean skipped tests passed.

Wiki SQL latency sampling is opt-in through the [Control Plane command](../apps/control-plane/README.md#develop).
Its functional cardinality checks remain in standalone reception on smaller corpora.

| Standalone suite | Preparation and ownership |
| --- | --- |
| Control Plane | Temporary PostgreSQL/pgvector, Keycloak and object storage. Includes ignored library/SQL-contract tests and enables the Python processing-worker scenarios. |
| Control Plane lifecycle | Its own PostgreSQL and Temporal containers. |
| Python core, runtime and Knowledge Flow worker | Only tests explicitly marked both `integration` and `integration_standalone`. Local HTTP stubs, generated documents and a disposable Temporal server for runtime recovery; no supplied database URLs. |
| Knowledge Flow contracts | Worker/API source contracts with their own local fixtures. |
| Frontend journeys | Installs Chromium, then runs provisioning, prompts and documents separately with disposable services. No repeated backend suite. |
| Frontend packages | Builds local packages, prepares dependency caches, exercises isolated consumers, the actual host page and local browser checks. No registry publication. |

Prerequisites are the normal development toolchain (Make, Rust/Cargo, `protoc`,
Python/uv, Node/npm), Docker running, and the `psql` client. LibreOffice is
needed for real Office conversions; without it those tests report skips.
Chromium needs its host system libraries. Dependency preparation may download
packages, container images, Chromium and processor model assets. No Fred,
Keycloak, PostgreSQL, organization or role needs to be created manually first.

Python tests that need `FRED_PG_DSN`, `FRED_TEST_POSTGRES_URL`,
`FRED_WORD_TEMPLATE_TEST_POSTGRES_URL`, `FRED_PGVECTOR_DSN`,
`KF_TREE_TEST_POSTGRES` or `FRED_CORE_IT_OPENSEARCH` remain outside this standalone
selection. Their infrastructure and role setup are a separate validation step.
Do not pass deployment credentials to standalone tests. The standalone command
sets `ENV_FILE=/dev/null` rather than reading a developer's deployment `.env`.

When adding an autonomous Python test, keep the `integration` marker so it stays
out of unit runs, add `integration_standalone`, and include its owning component
in the root list if it is new. A supplied-infrastructure test must not receive
that marker. Adding a demo never changes this selection.

There is no `make validation` or `make validation-report` target on Weaver.
The old black-box authorization suite logged in as Swift demo users and targeted
Swift teams and `/knowledge-flow/v1` routes. It was removed from this branch and
remains on `swift`; it is not the Weaver release gate.

Use the owning component's commands for narrower runs. A deployed-platform
validation runner must also keep its test identities separate from demo bundles.

This directory retains cross-component material that belongs to no single app:

- [`knowledge_flow/`](knowledge_flow/README.md): Knowledge Flow worker/API
  contracts, run from the root with `make test-knowledge-flow-contracts`.
- [`fixtures/oidc_uid_vector.json`](fixtures/oidc_uid_vector.json): the shared OIDC
  user-identifier vector read by fred-core and frontend authentication tests.

`fred-corpus/scripts/validate.py` checks corpus structure and frozen snapshots.
It neither logs into Weaver nor tests its accounts or permissions.
