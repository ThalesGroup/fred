---
schema: 1
title: "Consolidate Weaver navigation, announcements, forks and frontend dependencies"
impact: minor
configuration: local
configuration_reason: "Local frontend installations must reinstall the locked npm dependencies and restart Vite; no environment variable, production value or chart setting changes."
covers:
  - 692476a82eca3dd151a1f5f01be7bd6ce67bbcbf
  - 37ca885dfaf3c3e95c8cd18a0131775dead582ac
  - 6f7fd2a4756f5e4d0e48ad11c067bcaa7a1ff633
  - b057b0a92303d7c0fe45f3dc2f811f202c2c02d2
  - 6ea78fa0fbdd83963c3a3b2a55e50eb25e1c6433
  - 8a58236c55e3a9aa727c25eea30dd06b402fac03
  - 9d6cd6f48512ce40204e42efc9a7c9809a1dee83
  - 9ef288acc65d24180c022d8d1ca80f84f8c91dcf
---
## Applicability

Fresh Weaver installations containing the frontend cleanup, scoped announcements,
fork fixes and npm dependency updates. This covers the assembled changes since
`e9c39b3fb18dd76029f308f2f5f9d0457aa8f5ef`. It is not an upgrade procedure from Swift
or an earlier Weaver database, nor a deployed acceptance or release-date decision.

## Prerequisites

Use the Control Plane, Python runtime/core/SDK/capabilities and frontend from this
revision together. Initialize an empty database through the normal migration hooks,
including Control Plane SQLx `0026_notices.sql` for announcements and personal
dismissals; do not edit migration fingerprints or apply this as an upgrade to an
existing Weaver installation. Mixed old and new components are not supported.

Local frontend development retains the repository's Node 24 and npm requirements.
The root unit-test target now reports component coverage and requires
`cargo-llvm-cov` and `llvm-tools-preview` as documented by `make rust-coverage-tool`.

## Configuration

No production configuration, chart value or new environment variable is required.
For an existing local frontend checkout, stop its own Vite process, run `npm ci`
in `apps/frontend`, then restart it with `make run`. The lock updates Vite and
related dependencies, removes the unused SVG plugin and uses one KaTeX version
for Markdown, Mermaid and editor rendering, including their fonts and styles.

## Upgrade

Deploy the matching components using the normal fresh-install procedure. Do not
reuse an incompatible development database; recreating any shared data requires
separate operator authorization.

Navigation and role administration use Weaver authority. Unused settings/dialogs,
the Swift preview gallery and unimplemented administration placeholders are removed.
Unsupported legacy announcements, user release notes, platform analytics and team
registry surfaces are retired; current build information remains. Announcements
are rebuilt for organization and platform audiences, with authorized publication
and durable per-person dismissal. Access changes refresh existing UI caches.

The partial runtime `DELETE /agents/sessions/{session_id}/filesystem` route under
the configured `app.base_url` is removed; use the existing Control Plane
conversation deletion lifecycle, which retains complete cleanup and ownership checks. Do not call the removed route from external clients.

Forks now retain bounded `delegation_snapshot` details and copied structured file
references in their own history. Archived panels are read-only and use verified
aliases for links to copied files; they do not execute child agents. These history
payloads require the matching runtime and frontend. Existing copies are not
backfilled. Python turn execution and SSE framing are separated without adding a
transport or configuration option. Certain terminal storage refusals release the
pending write token while retaining the manifest until normal object cleanup.

## Validation

After installation, check that organization and platform announcements respect
publication rights, dismissal persists and revoking access removes protected UI.
Create a fork containing a completed delegation and an attached structured file;
confirm the archived detail and its file links remain usable after the source is
removed. Confirm normal deletion cleans only the selected conversation or fork.
Check Markdown, Mermaid and editor math with the rebuilt frontend and its fonts.
Local targeted checks are not a substitute for this integrated deployment check.

## Rollback

For this fresh-install-only Weaver history, restore a mutually consistent previous
component set and its compatible database snapshot, or recreate a disposable
installation. Reading new fork payloads with older runtime/frontend revisions has not been
validated; keep the matched component set and do not rewrite SQLx history to force
a downgrade.
Reinstall the previous npm lock and restart the local Vite process when reverting.

## Limitations

No Swift or earlier Weaver data upgrade, rolling mixed-version compatibility or
production reception is claimed. Missing source delegation details/files cannot
be reconstructed by a fork. Ambiguous storage completion remains conservatively
pending; no new crash-recovery mechanism is introduced. The pre-existing Markdown
square-root radical filtering defect remains open; sanitation is unchanged.
Removed legacy surfaces await separately agreed reconstruction where needed.
