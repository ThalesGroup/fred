# Migration guide - v3.22.0

Upgrade from: `code/v3.21.0`
Operational impact: **minor** (minimum version: `3.22.0`).

Review these procedures together in the listed dependency order before deployment. Customer-specific values remain in their private repositories; Fred chart values are the production reference. Configuration files named configuration_prod.yaml are for local development only.

No-operation declarations describe ordinary deployment only. Conditional activation steps still require preparation. Validate combined upgrade and rollback in staging before production.

## Require Help Center maintenance alongside behavior changes

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/3894-help-center-maintenance.md)

This documentation-only workflow rule changes no runtime behavior, APIs or data and requires no deployment action.

See the source note for applicability, validation and rollback.

## Erase generated Office files when deleting conversations

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/chat-office-erasure.md)

### Applicability

Managed conversations, including ordinary deletion and scheduled erasure.

### Prerequisites

Verify that Knowledge Flow trusts the Control Plane service client through
`security.conversation_fork_client_id` and that the API and worker can obtain
service credentials. This trust is now needed for ordinary managed chat purges.

### Configuration

Reuse the existing workload identity and retention policies. If the trusted
client was disabled, configure it for Control Plane before rollout.

### Upgrade

1. Upgrade Knowledge Flow first and verify all replicas accept ordinary session identifiers for Office deletion. Older Knowledge Flow pods reject ordinary IDs and leave erasure pending for retry.
2. Run the Control Plane and Runtime migration jobs before rolling out the remaining services. The Runtime job includes its capability migration trees. Verify both jobs completed successfully.
3. Roll out Control Plane, its lifecycle worker, all Runtime replicas and the frontend. After the rollout, check erasure and any optional activation separately.

### Validation

In a disposable conversation, generate a workbook. Confirm `/clear` and check
that a fresh chat opens with the same agent. After the retention window, verify
that the purge completes and that the workbook and preview are gone.

### Rollback

Roll back the frontend and Control Plane before Knowledge Flow. Check pending
erasures before rollback. Older versions can leave generated files behind.
Erased files cannot be recovered by rollback.

### Limitations

This change cannot identify orphaned outputs of sessions whose metadata was
already erased before upgrade. Copies downloaded to user devices are unaffected.

## Use managed chat commands from the composer

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/chat-slash-actions.md)

The frontend uses the existing conversation API and requires no service or data migration.

See the source note for applicability, validation and rollback.

## Search conversation messages in the current space

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/conversation-search.md)

Search reads existing transcript rows and requires no indexing job or data backfill.

See the source note for applicability, validation and rollback.

## Show document names in reading steps

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/document-name-in-read-trace.md)

The frontend uses the same conversation records and corpus metadata already available to authorized users.

See the source note for applicability, validation and rollback.

## Distinguish document reading steps in the conversation trace

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/document-read-progress-in-trace.md)

A normal frontend deployment adds the labels to chat and replay using the existing result format.

See the source note for applicability, validation and rollback.

## Invoke prompts and skills with a dollar sign

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/dollar-command-prefix.md)

Existing sessions and API payloads remain compatible with normal deployment.

See the source note for applicability, validation and rollback.

## Wait for model capacity on dedicated local evaluation pods

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/eval-model-retries.md)

Existing deployments retain bounded retries and require no changes to configuration, data, permissions or clients.

See the source note for applicability, validation and rollback.

## Restore streamed model reasoning in managed chat

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/fred-openai-streamed-reasoning.md)

The updated agent pod emits the existing thought events with the same history schema during new turns.

See the source note for applicability, validation and rollback.

## Prepare the Fred v3.22.0 release

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/fred-v3.22.0-preparation.md)

These release inputs introduce no upgrade steps. The reviewed filelock updates use the existing application setup, and the Go compression and toolchain updates affect only the developer benchmark.

See the source note for applicability, validation and rollback.

## Expand generated file panels in conversations

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/generated-file-panel-width.md)

The new control changes the conversation layout only.

See the source note for applicability, validation and rollback.

## Center the agent heading on the classic home

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/home-agent-heading-alignment.md)

The frontend layout takes effect with a normal deployment.

See the source note for applicability, validation and rollback.

## Cover all user-visible changes in patch note drafts

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/patch-note-user-visible-coverage.md)

The updated guidance takes effect the next time a contributor uses the patch-note skill.

See the source note for applicability, validation and rollback.

## Share capability preparation operations across executors

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/preparation-service.md)

The worker delegates existing operations to an internal service and consumes the same jobs and artifacts.

See the source note for applicability, validation and rollback.

## Keep attachment previews without upload truncation alerts

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/quiet-attachment-preview.md)

Normal frontend deployment applies the updated upload feedback to future attachments.

See the source note for applicability, validation and rollback.

## Show readable tool details in conversation traces

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/readable-tool-trace-details.md)

The new detail panels use existing conversation messages, and the extraction tool adds counts to its recorded text.

See the source note for applicability, validation and rollback.

## Copy only the files needed for indexing

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/selective-indexing-input-copy.md)

The stored document layout and Temporal activity inputs use the existing format.

See the source note for applicability, validation and rollback.

## Use one SQLite database for the development stack

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/shared-development-sqlite.md)

### Applicability

Control Plane, Knowledge Flow and fred-agents running on one workstation
with the default development configuration. PostgreSQL deployments are
unaffected.

### Prerequisites

Stop any older development services before switching checkouts. Keep the
old files if you need to return to the previous workspace.

### Configuration

Run all three services under the same OS user. Each development configuration
sets `storage.postgres.sqlite_path` to `~/.fred/fred.sqlite3`. Remove unrelated
`DATABASE_URL` and `ALEMBIC_CONFIG_FILE` overrides. Set `OPENSEARCH_PASSWORD`
in the Knowledge Flow `.env` file for its configured OpenSearch block.

### Upgrade

From the repository root, run:

```bash
export CONFIG_FILE=./config/configuration.yaml
make run HOST=127.0.0.1
```

The root command creates the shared database if missing and runs each
service's migrations in order before starting the APIs. An existing shared
database is upgraded in place. If starting services separately, run
`make db-upgrade` at the root first and export the same `CONFIG_FILE` in
every terminal.

Run the root command above for shared SQLite. The VS Code tasks **All Services
[env local]** and **All Services [env server]** use the profiles selected in the
backend `.env` files and start the APIs, workers and frontend without migrations.
Those profiles use shared PostgreSQL with Temporal.

**The first startup with no shared database starts a fresh SQL workspace.**
Previous conversations, agents and metadata in the following files are not
imported. Startup leaves these files untouched even if they contain
overlapping tables.

- `~/.fred/control-plane/control_plane.sqlite3`
- `~/.fred/knowledge-flow/knowledge-flow.db`
- `~/.fred/fred-agents/runtime.sqlite3`

### Validation

Check that all three services start. Create a conversation and check that
its history is available after restarting with the same configuration.

### Rollback

Stop the services and return to the previous checkout and configuration to
use the old databases. Changes made in the shared database stay there.

### Limitations

There is no synchronization between the old and new databases. Changing
the SQL path does not move or reset generated files, object storage or
vector indexes. Use PostgreSQL for replicated deployments.

## Support styled Excel sheets and matching previews

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/spreadsheet-cell-layout.md)

The updated runtime can read existing workbook specs and previews. The file store and database schema require no changes.

See the source note for applicability, validation and rollback.

## Record architecture decisions in PRs during the Weaver transition

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/weaver-pr-decisions.md)

The notes guide code review and porting without changing any deployed service or stored data.

See the source note for applicability, validation and rollback.

## Advanced home V3 layout with admin switches for trends and responsible AI

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/3842-home-visibility-settings.md)

### Applicability
Existing deployments upgrading the control-plane and frontend.

### Prerequisites
Normal control-plane database migration privileges.

### Configuration
No configuration changes are required. Themes may optionally set
`--home-section-title-color`, `--home-chart-bar` and `--home-chart-current-bar`.
Themes that customized the advanced home heading through `rework.home.greeting`
must override `rework.home.advanced.welcome` and `welcomeNamed` instead.

### Upgrade
Verify the Control Plane upgrade from the [rollout procedure](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/chat-office-erasure.md).
Revision `f5e04a172b32` adds `platform_ui_settings.home_show_trends` and
`platform_ui_settings.home_show_responsible_ai` (boolean, not null, default
true). Existing deployments keep both home sections visible until an admin
turns them off.

### Validation
In Administration > Interface, turn off "Show most used prompts" and save:
the Trends tab and button disappear from both home layouts. Do the same with
the responsible AI switch. Without a KPI store, the home shows no activity view.

### Rollback
Roll back application code normally; old code ignores the new columns. If
explicitly downgrading the schema, stop the new application first, then run the
ordinary Alembic downgrade. Both visibility choices are lost and the sections
show again.

### Limitations
The trends ranking counts recorded prompt uses (context attach, agent form and
marketplace copy), not slash-command runs, and lists published prompts only.

## Prepare conversation forks on a single-user SQLite workstation

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/local-conversation-forks.md)

### Applicability

For developers using Control Plane, fred-agents and Knowledge Flow on one
workstation. Shared deployments continue to follow the
[Temporal procedure](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/conversation-fork-file-inheritance.md).

### Prerequisites

Run the services on loopback under one OS user with a private home directory
and a filesystem supporting POSIX permissions and hard links. Use a disposable
home for a fresh demo. Keep the workstation services private.

### Configuration

Use the development `configuration.yaml` files. They select
`security.conversation_fork_client_id: local-dev`, SQLite and disabled user,
M2M and ReBAC security without a security profile. Control Plane must bind to
loopback. As in Knowledge Flow, the development config sets
`scheduler.enabled: true` and `scheduler.backend: memory`. This also enables
the existing in-process lifecycle pass after team member removal. Disabling
the scheduler disables branching. The Temporal worker requires M2M credentials.
The fred-agents catalog entry must use `preparation_client_id: local-dev`.
Keep the three service URLs on loopback. Control Plane creates
`~/.fred/local-fork.key` with owner-only permissions on first use.

You can keep the `config/.delegation.local.json` files generated for Keycloak.
The single-user profile ignores files discovered by Make. If you also exported
`FRED_LOCAL_DELEGATION_FILE` explicitly, unset it before switching profiles.
See [local delegation](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/scripts/README-local-delegation.md).

### Upgrade

1. Use the same home directory and development `configuration.yaml` files.
   Knowledge Flow checks session ownership in the [shared SQLite database](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/shared-development-sqlite.md).
   The first launch creates it if missing. Old per-service data stays separate.
2. Run `CONFIG_FILE=./config/configuration.yaml make run HOST=127.0.0.1`. The root
   command upgrades all schemas before starting the services. For custom
   paths, use one database for all three services.

### Validation

Send a managed message with fred-agents. Use the branch button or send
`/fork`. Check the 202 response and the spinner in the chat during copying.
Verify that the composer becomes available when the branch is ready and send another
message. The source stays unchanged. With a queued message, check that the
branch includes the last completed reply. A browser credential alone must
receive 403 on the private copy route. For an Office export, verify that
the copy matches the source and that erasing the branch keeps the original.

### Rollback

Stop the services and restore the previous code and configuration together.
No database rollback is needed for this change.
Removing the local client ID disables local forks. Rotate the key by removing
it while all three services are stopped.

### Limitations

FastAPI runs a local copy after the HTTP response. A process stopped mid-copy
leaves a reservation that expires five minutes after the attempt started.
Open that branch and retry preparation. Unlinked replies and unsupported
runtimes remain ineligible. Use Temporal and workload identities for shared
or replicated deployments.

## Prepare PowerPoint and Word templates on a local workstation

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/local-template-preparation.md)

### Applicability

For developers running Control Plane, fred-agents and Knowledge Flow on one
workstation. Shared deployments continue to use the
[Temporal preparation worker](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/reusable-capability-preparation.md).

### Prerequisites

Keep the original PPTX and DOCX files before upgrading. Back up the shared
development database and storage directories. Use one OS user and private
loopback services. Install LibreOffice for PowerPoint preview PDFs. Configure
a Knowledge Flow text model for Word and a vision model for optional PowerPoint
slide labelling.

### Configuration

Use the development `configuration.yaml` files. Control Plane and fred-agents
enable the scheduler with `backend: memory`. The fred-agents catalog source in
Control Plane uses `preparation_enabled: true` and `preparation_client_id: local-dev`.
The Runtime lists `ppt_builder` and `word_template` in
`preparation.enabled_capabilities`. Keep user security, M2M and ReBAC disabled
without a security profile. Use loopback URLs for all three APIs.

Knowledge Flow's development `chat_model` (Word) and `vision_model`
(PowerPoint) use `mistral-small-latest` at `https://api.mistral.ai/v1` through
the OpenAI-compatible client. These settings also apply to other local text
and vision tasks. The agent's chat catalog does not configure Knowledge Flow.
Set `OPENAI_API_KEY` for Knowledge Flow to a Mistral key. If set,
`KNOWLEDGE_FLOW_CHAT_API_KEY` and `KNOWLEDGE_FLOW_VISION_API_KEY` take
precedence for their respective roles. To keep another provider, configure
its model, endpoint and key together. Restart Knowledge Flow after changes.

### Upgrade

1. Complete the [shared SQLite upgrade](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/shared-development-sqlite.md) if needed.
   No further database migration is required.
2. Run `CONFIG_FILE=./config/configuration.yaml make run HOST=127.0.0.1` from
   the repository root. The three APIs handle local preparation.
3. For templates saved through the legacy readers, re-upload the original
   files in platform defaults and in each affected agent. Restore the order
   and labels of Word templates and check any PowerPoint pattern overrides.
   A saved file hash alone cannot reconstruct a shared preparation. Templates
   that already have current shared results need no re-upload.

### Validation

Save an agent with a PPTX and a library of two DOCX files. Check that the save
returns before analysis finishes, then check the PowerPoint layouts, preview
and Word library order. Copy the agent and check that its own preparations
succeed. For a platform template, check that a failed replacement leaves the
previous template active. Retry the candidate after correcting the cause.

### Rollback

Stop the services and restore the previous code and configuration together.
The legacy readers use their previous data. Keep originals for any templates
added since the upgrade. There is no schema change to reverse.

### Limitations

FastAPI runs the delivery in the Control Plane process. The Runtime performs
the analysis in its API process. SQL retains status and input references.
An interrupted job has no automatic replay. If the status remains pending or
running, reopen the preparation after its deadline (20 minutes for PowerPoint,
60 minutes for Word) and retry. A failed request can be retried immediately.
A subsequent preparation triggers bounded cleanup of eligible obsolete files.
Use Temporal for durable recovery and replicated services.

## Enable technical diagrams in chat

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/technical-diagrams.md)

### Applicability

Runtime deployments that offer the technical diagram capability.

### Prerequisites

Use the Runtime migration image that includes the technical diagram capability.

### Configuration

Use the existing Runtime database configuration and capability administration.

### Upgrade

In the [rollout procedure](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/chat-office-erasure.md), verify the Runtime migration job applied revision `7f657fd0cd6b` under `cap_technical_diagram_alembic_version`. Grant the capability only after all Runtime replicas and frontends have been upgraded. Every replica that handles conversation erasure must be able to erase the diagram rows.

### Validation

Grant Technical diagrams to a test space from the Capabilities tab of
platform administration. Create an agent and check that its diagram switch starts on
under Tools > Advanced. Create a diagram, edit its blocks and connectors, and
undo the latest change. Check that the restored version has its own reply
card. Fork from an earlier reply, check both downloads and edit the fork after
erasing the source. The preview loads with external network access blocked.

### Rollback

Disable the capability and drain diagram turns before rolling back the
application. Keep the upgraded database schema to preserve retained diagrams.
Downgrading the capability's Alembic tree removes its diagram data.

### Limitations

Technical diagrams require managed conversations backed by Runtime PostgreSQL.

## Configure mandatory tools for eligible agents

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/capability-agent-defaults.md)

### Applicability

Deployments with managed agents and platform Capabilities administration.

### Prerequisites

Confirm the Control Plane migration job reached `eb5a03c8df42` and all Control Plane and Runtime replicas and frontends are updated before using the setting.

### Configuration

In Admin > Features > Capabilities, use **Auto-add** to require an eligible tool in spaces where it is granted. Agent editors can change the tool's settings and files. If an administrator turns off Auto-add, inherited tools become inactive and their settings and files are retained for manual activation. Manually selected tools stay active.

### Upgrade

On an upgrade from v3.21.0, Auto-add starts off. Enable it only once the team has reviewed the grants. Existing and new managed agents in eligible spaces use the policy on their next turn. If a pre-release build already used Auto-add with opt-outs, review those policies before upgrading because the opt-outs no longer apply.

### Validation

Use a tool granted to a test space, such as Spreadsheet, and enable Auto-add. A managed agent in that space should have the tool active with editable settings. Check an agent in a space without the grant. Disable Auto-add, manually enable the tool, and check its saved settings. For Technical diagrams, complete the capability rollout and grant checks first.

### Rollback

Turn Auto-add off before rolling back. When rolling back to v3.21.0, explicitly selected tools stay active. Preserve the upgraded Control Plane schema to retain policy and inherited settings. A schema downgrade removes the policies and exclusions.

### Limitations

Auto-add applies to eligible managed-agent templates. PPT Filler and Word Template require explicit selection and a template. Web Research and Platform Postgres require their configured runtime services. Duplicating an agent or publishing it to the marketplace copies manual selections and their settings. Settings and files for inherited tools stay with the source agent.

## Apply auto-add as a mandatory policy

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.22.0/docs/swift/ops/migrations/mandatory-capability-auto-add.md)

The mandatory policy requires no extra operation beyond the Control Plane migration and rollout documented in the companion procedure.

See the source note for applicability, validation and rollback.
