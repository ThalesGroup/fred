# Developer Contract (Humans + AI Assistants)

This document defines the mandatory working rules for this repository.

If you use an AI assistant in VS Code (Codex, Claude, Copilot, Gemini), this is the reference it must follow first.

## 1) Read Order Before Any Code Change

Read these files in this order:

1. [`README.md`](../README.md)
2. [`docs/PLATFORM_RUNTIME_MAP.md`](./PLATFORM_RUNTIME_MAP.md)
3. [`docs/CONFIGURATION_AND_POLICY_CONVENTIONS.md`](./CONFIGURATION_AND_POLICY_CONVENTIONS.md)
4. [`docs/REBAC.md`](./REBAC.md) for access-control related work
5. [`docs/CONTRIBUTING.md`](./CONTRIBUTING.md)

This document is code conventions, not a setup guide — for a runnable local stack
(infra, demo data, and the validation suite), start at
[`docs/swift/TESTING.md`](../TESTING.md) instead.

## Local reload and debugging

From a backend directory, use `make rrun` or `make rrun-prod` for hot reload.
These targets watch the app's Python package, importable packages in local
`[tool.uv.sources]` paths, and the app's `config/` directory (including YAML).
They exclude sibling tests, virtual environments and build outputs by watching
package directories rather than entire project roots. Keep local dependencies
in the existing inline `path = "..."` source format so Make can discover them.
`rrun-prod` selects the production-like configuration for local development;
deployed services and `make run-prod` do not enable the reloader.

VS Code's **All Services [env local]** and **All Services [env prod]** tasks
run the root migration target before starting any service. The local task
uses `rrun` and backend dotenv profiles. The prod task uses `rrun-prod` and
the corresponding `configuration_prod.yaml` for migrations and workers too.
The Python launch configurations run a single worker without reload for stable breakpoints;
restart the debug session after edits. Use the tasks when hot reload is needed.
Debugger ports are unchanged.

The reload workflow requires Uvicorn 0.35 or later: older versions add the
whole working directory even when explicit watch directories are supplied.
Fred agents installs `watchfiles` with its development dependencies so YAML
reloads work.

## 2) Platform CLI Convention

**Every Fred backend exposes `make cli`** — the primary tool for validating and operating the service from a terminal.

- Use `make cli` to validate a backend change before frontend integration.
- Any phase gate that says "backend is ready" must be reachable from `make cli`.
- Full specification: [`CLI-CONVENTION.md`](./CLI-CONVENTION.md)

## 3) Frontend Work

Read [`FRONTEND_CODING_GUIDELINES.md`](./FRONTEND_CODING_GUIDELINES.md) before touching any `.tsx`, `.css`, or `.scss` file under `src/rework/`. Key rules that have caused production bugs:

- Never use hardcoded color values (`rgba`, `#hex`) in CSS modules — use tokens only.
- Never use `var(token, #fallback)` — fallbacks mask missing tokens silently.
- Every component with its own background must set `color` explicitly using the M3 pairing rule.
- Verify a token exists in the token files before using it. If missing, add it.
- No experimental browser APIs (`CSS Anchor Positioning`, `popover` on `<div>`) as the primary implementation path.

## 4) Non-Negotiable Engineering Rules

- Keep changes minimal and direct.
  - Do not redesign unrelated parts.
  - Do not introduce abstractions without a clear immediate need.
- Every new feature should reduce complexity, not increase it.
  - Prefer deleting/replacing duplicated code over adding parallel logic.
  - If code is added, remove obsolete code in the same change whenever possible.
  - When touching shared runtime/SDK seams, prefer collapsing transitional
    bridges or duplicate request/state models instead of threading one more
    field through every copy.
  - Do not solve a cross-cutting problem with a use-case-specific side channel
    if one existing typed contract can be strengthened instead.
- Respect existing Fred conventions.
  - Same environment variable names and startup behavior across backends.
  - Same Make targets and expected developer workflow.
- Keep code strongly typed end-to-end.
  - Prefer explicit types (`Enum`/`Literal`/typed models) over magic strings.
  - Shared runtime choices (like scheduler backends) must use one typed definition from `fred_core`, not duplicated string literals.
  - `Any` and `dict[str, Any]` are not acceptable at contract, service, CLI, or persistence boundaries. If an external payload is genuinely opaque, keep it local to the adapter and mark it with a short `# opaque` or `# open bag` comment.
  - If a package uses a `basedpyright` baseline, do not treat the baseline as proof the package is type-clean. Run raw `basedpyright` as well and report whether the baseline still masks errors in the touched area.
- Keep logging uniform.
  - Reuse the existing logger families and channel split already documented for the component.
  - Prefer deferred formatting (`logger.info("...", value)`) over eager f-strings in log calls.
  - Avoid one-off prefixes or ad hoc log shapes when a component already has a visible convention.
- Keep module size intentional.
  - If a file is already very large (around `600+` lines), do not add another concern to it without extracting a focused module first or in the same change.
- Keep unit tests infrastructure-free.
  - Unit/default tests must not require Docker or external services.
  - No dependency on running Keycloak, Temporal, OpenFGA, MinIO, Postgres, etc.
  - Tests needing external services must be marked `@pytest.mark.integration`.
- Documentation style must be developer-operational and concrete.
  - Every new or modified function must document:
    - Why it exists.
    - How to use it.
  - Prefer short usage examples for shared helpers/public utility functions.
  - Do not write conceptual or design-pattern prose that does not help direct usage.
- Function shape must stay intentional.
  - A function should be either:
    - a clear business function, or
    - a strictly necessary shared helper used to remove duplication.
  - Avoid one-off helper layering that adds indirection without reuse.
- Validate every change before proposing merge.
  - Run `make code-quality` in each modified Python project.
  - Run `make test` in each modified project.
  - When a touched Python project has a non-empty `basedpyright` baseline, also run raw `basedpyright` and include the result in the close-out / PR notes.

## 3) Expected Test Behavior

- `make test`: offline/default test suite only (CI baseline).
- `make test-integration` (or equivalent): external-service tests only.

Example:

- If a test downloads models from internet or needs running services, it is an integration test.
- If a test can run from a clean laptop with no services started, it belongs to default `make test`.

## 5) Required PR Checks

Each PR must explicitly confirm:

- Scope kept minimal (no over-engineering).
- `make code-quality` executed on touched projects.
- `make test` executed on touched projects.
- Raw `basedpyright` executed for any touched package that keeps a non-empty baseline file, with the result stated explicitly.
- New external dependency tests marked as integration.
- Documentation updated when behavior/rules changed.

## 6) Python Dependency Version Pins

Third-party packages sometimes ship a major version with no upper bound in
their own dependency declaration — a fresh `uv lock`/`uv sync` can then pull
a breaking release without any change on our side. This has bitten this repo
once already (`mcp` 2.0.0, 2026-08-01, #2194 — `langchain-mcp-adapters`
declared `mcp>=1.24.0` unbounded, and `mcp` 2.0.0 broke import at boot
before any upstream release supported it).

Fred now requires `langchain[mcp]` 1.4.6+, FastMCP 4.1.3+, and MCP SDK 2.3+
within their current major versions. The former `mcp<2` cap and
`langchain-mcp-adapters` dependency have been removed.

- If a module's `pyproject.toml` needs to cap a **transitive** dependency
  (one it doesn't import directly), add it as an explicit direct dependency
  with the bound, not a comment-only note - the resolver only respects
  declared constraints. Check the current package manifests before adding a cap.
- State the reason and link the tracking issue/upstream issue in a comment
  directly above the pin — the next reader (human or assistant) must be able
  to tell whether the cap is still needed without archaeology.
- Regenerating the module's `uv.lock` and running `make code-quality` /
  `make test` after touching a pin is required before merge — pinning alone
  does not prove the resolution still installs cleanly.
- Before lifting a cap, confirm the upstream package that forced it has an
  actual released (not draft/unmerged) version compatible with the newer
  major — check the linked upstream issue/PR state, don't assume time alone
  fixed it.

## 7) AI Assistant Instructions

When prompting an assistant, start with:

`Follow docs/DEVELOPER_CONTRACT.md strictly.`

Short prompt template:

`Read docs/DEVELOPER_CONTRACT.md first. Keep changes minimal, keep default tests fully offline (no third-party services), document each changed function with why/how (example for shared helpers), avoid new Any/dict[str, Any] at boundaries, run raw basedpyright when a baseline exists, and prefer shrinking/reusing code instead of growing it.`
