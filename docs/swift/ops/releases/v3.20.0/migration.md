# Migration guide - v3.20.0

Upgrade from: `code/v3.19.0`
Operational impact: **minor** (minimum version: `3.20.0`).

Review these procedures together in the listed dependency order before deployment. Customer-specific values remain in their private repositories; Fred chart values are the production reference. Configuration files named configuration_prod.yaml are for local development only.

No-operation declarations describe ordinary deployment only. Conditional activation steps still require preparation. Validate combined upgrade and rollback in staging before production.

## Clarify and bound resource table column resizing

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/3741-table-column-resizing.md)

Normal deployment is sufficient. Column widths remain local UI state, with no stored data, API, permission or database changes.

See the source note for applicability, validation and rollback.

## Refresh bundled APIM and public GPT-6 model catalog

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/3749-apim-model-catalog.md)

Production catalogs are managed separately, so this change requires no release migration action. Local users of the bundled catalog may need to reassign retired profile selections.

See the source note for applicability, validation and rollback.

## Attribute generated Excel workbooks to the requesting user

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/3751-spreadsheet-author.md)

New workbooks get the new author at creation; existing stored files are left as they are and nothing needs migrating.

See the source note for applicability, validation and rollback.

## Name Word-template downloads after the document and attribute them to the downloader

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/3751-word-template-download-name.md)

The outgoing copy is changed at download time; stored templates and snapshots are untouched, so normal deployment applies it.

See the source note for applicability, validation and rollback.

## Use neutral product wording in the Help Center theme guide

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/3762-help-center-neutral-theme-name.md)

The wording ships with the frontend; data, APIs and deployment steps are unchanged.

See the source note for applicability, validation and rollback.

## Agents know the name and email of the signed-in user

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/agents-know-signed-in-user.md)

No data, schema or API migration: the pod adds one sentence to each model call's system prompt after a normal deployment.

See the source note for applicability, validation and rollback.

## Detailed descriptions for direct image uploads in chat and Resources

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/chat-image-descriptions.md)

New uploads receive detailed descriptions after deployment. Existing chat attachments keep their stored text; existing Resources images receive new descriptions only when manually reindexed.

See the source note for applicability, validation and rollback.

## Export conversation traces across all matching pages

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/conversation-trace-filtered-export.md)

Existing permissions, data and API contracts support the new action after a normal deployment.

See the source note for applicability, validation and rollback.

## Improve conversation trace inspection and monitoring

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/conversation-trace-operator-workflow.md)

Normal deployment enables the additive API and UI changes. Retained frame indexes are read in their existing storage format.

See the source note for applicability, validation and rollback.

## Guided tutorial with per-user progress and a platform switch

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/guided-tutorial.md)

### Applicability

Existing Fred deployments upgrading to a release that includes the guided tutorial.

### Prerequisites

Back up the Control Plane PostgreSQL database using the normal deployment procedure.

### Configuration

The setting defaults to off. Platform administrators can enable it under
**Interface → Offer the tutorial automatically**. Users pick up the setting
when they open or reload the page and can always open **Tutorial** from their
profile menu.

### Upgrade

Apply the Control Plane Alembic migration before rolling out the new Control
Plane and frontend images. It adds tour progress, the announced Discover tour
IDs and onboarding state to `users_preferences`, and the default-off setting
to `platform_ui_settings`. Roll out the new Control Plane before the frontend.

### Validation

- Open Fred with an existing test account while the setting is off. Enable it as
  an administrator and confirm the tutorial stays closed, including after reload.
- For a release that adds a Discover tour, reload an existing test account and
  check that **Discover** lists the new tour and the other available tours.
  Close the dialog and reload again. Discover stays closed.
- Sign in with a new test account and accept the terms for the first
  time with the setting enabled. Check that the welcome starts after the startup
  notes. Reload during the tutorial to check the resume path. Complete it or
  use **Skip**, then reload to check that the welcome stays closed.
- Turn the setting off, reload, and open **Tutorial** from the profile menu.

### Rollback

Roll back the frontend and Control Plane images normally. Keep the new columns
to preserve tour progress, automatic offer history and the platform setting.

### Limitations

Progress and Discover announcements are stored per account. An account can
start Getting started on its first terms acceptance with the switch enabled
and no prior recorded use. Accounts on deployments without terms acceptance
can receive Discover announcements when new tours are added.

## Replace the retired Mistral chat model in local Knowledge Flow configuration

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/knowledge-flow-mistral-chat-model.md)

Local configurations reload on start; production values and data are unchanged.

See the source note for applicability, validation and rollback.

## Inspect and export masked conversation trace evidence

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/masked-conversation-trace-evidence.md)

The Runtime projects masked JSON from retained artifacts on demand. Existing captures need no backfill, and the original consent and storage formats continue to work.

See the source note for applicability, validation and rollback.

## Fix admin self-test reads resolving with a cached or missing answer

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/one-shot-rtk-reads.md)

Frontend-only fix; APIs and data are unchanged, so normal deployment applies it.

See the source note for applicability, validation and rollback.

## Prepare Fred v3.20.0 and cover reverted and dependency changes

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/release-v3.20.0.md)

The shared agent base image change was reverted. The KaTeX and lxml-html-clean dependency updates need no operator configuration or data migration.

See the source note for applicability, validation and rollback.

## Introduce the platform guide and direct conversation renaming

Impact: **none** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/tutorial-menu-guide.md)

The guide uses stored announcement history, and the conversation title uses the existing rename action.

See the source note for applicability, validation and rollback.

## Edit web research settings in Admin > Features and choose a daily or monthly quota

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/web-research-platform-settings.md)

### Applicability

Deployments that enable native web research (`web_research.enabled: true` in
Fred Agents). With web research off, the change only adds an empty table.

### Prerequisites

The Fred Agents migration job (`python -m fred_runtime migrate`, the existing
Helm hook) must run, as for every release. It creates the single-row
`runtime_web_research_settings` table (revision `55f2646c3d14`).

### Configuration

Under `applications.fred-agents.configuration.web_research`:

```yaml
quota_period: day # day (default) or month, UTC calendar
provider_url: null # optional HTTPS endpoint replacing the provider's built-in one
max_searches_per_user: null # renamed from max_searches_per_user_per_day
max_fetches_per_user: null # renamed from max_fetches_per_user_per_day
```

The per-user caps now apply per `quota_period`, so they lose their `_per_day`
suffix. The old names are rejected: a deployment that set them must rename them
before upgrading, or Fred Agents fails at startup.

A monthly quota requires `activity_retention_days` of at least 31: quotas count
the retained activity records. The YAML stays the source of the defaults. Platform
admins and feature managers can override every `web_research` field from
Admin > Features (settings icon on the web research row), except `enabled`,
`provider_url`, `provider_key_env` and the `proxy_*` fields. An override applies to every replica
on its next web research call, without restart. `provider_url` receives the
provider key: allow only endpoints you trust.

### Upgrade

Rename `max_searches_per_user_per_day` and `max_fetches_per_user_per_day` in
your values if you set them, then deploy Fred normally; the migration job
creates the table before the pods roll.

### Validation

In Admin > Features, open the settings of "Search the web": each field shows its
deployment value. Set a quota of 1 search per user and period, run two searches in a
chat: the second is refused and the trace shows the reset date.

### Rollback

The previous release ignores the new table. Remove the new keys from the values
and restore the `_per_day` cap names first (the previous schema rejects the new ones). Settings saved from
Admin > Features stop applying: the YAML values apply again. Downgrading the
table is optional (`fred_runtime` selected-tree downgrade to `d37ac41af81b`).

### Limitations

A new retention value applies to records written afterwards. A stored override that
the deployment no longer supports (for example the brave provider without its key)
is ignored and logged, and the YAML values apply. Changes are audited as
`web_research.settings.updated` with the overridden field names only.

## Surface provider content decisions in managed chat

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/content-policy-notices.md)

### Applicability

Applies to runtime pods that store conversation history and to Control Plane
trace catalogs. Content notices appear as soon as the runtime and frontend
are upgraded.

### Upgrade

Run the ordinary Control Plane and Fred Runtime migration jobs before starting
the upgraded services. Fred Runtime revision `2ca6e751bfd3` adds the policy
marker to `session_trace_incidents`. Control Plane revision `c76e4921bd5a` adds
the marker to its conversation trace turns and incidents. The jobs apply these
revisions during the same upgrade as guided tutorial and web research settings.

The Runtime migration follows web research settings revision `55f2646c3d14`.
The Control Plane migration follows guided tutorial revision `82c4f6b197de`.
If a development database applied either policy migration before reparenting,
use the earlier build to downgrade the affected tree. Downgrade Runtime to
`d37ac41af81b` or Control Plane to `b6e47a91c3d0`, then upgrade with this build
so both migrations for that service run in order.

### Prerequisites

Use the existing service databases and ordinary migration process.

### Configuration

The classifier uses structured responses from the configured provider routes.

### Validation

Replay a structured provider block and an ordinary validation error. Confirm
that the first produces an inline notice on the live turn and after reload.
For a block after document retrieval, verify that readable document titles
appear directly in the alert. The validation error has its own technical alert.
Existing history displays the context available at capture. Confirm the same
exchange can still accept a new user message.

Replay the Thales Azure APIM HTTP 422 verdict (`Dataprotection`, `Stopped`,
`scanDetected`). Confirm the notice appears before any optional guidance
from the platform default chat model. When the blocked model call follows a
successful document read, confirm that the notice lists the authorized titles
under "Documents present in the model context" and leaves the exact origin
unknown. Reload the chat to confirm that the reason, document context and any
completed guidance persist. An ordinary HTTP 422 still appears as a technical
failure.

In Admin conversation traces, confirm that captured blocks show **Content
blocked 400** or **Content blocked 422** when the HTTP evidence supports the
code. The console keeps the generic **Content blocked** label when the precise
status is unavailable.

### Rollback

Restore the previous services and frontend before considering schema downgrade.
To remove only the policy markers, use this build's migration tooling to
downgrade Runtime to `55f2646c3d14` and Control Plane to `82c4f6b197de`.
This preserves web research settings, tutorial progress and terminal history
metadata.

### Limitations

The runtime requires affirmative, structured evidence of a content decision.
A request-wide filter verdict may omit both the category and the origin.
Asynchronous provider filtering may expose provisional tokens until the
terminal signal arrives.

## Cancel and report interrupted managed chat streams

Impact: **minor** - [Source](https://github.com/ThalesGroup/fred/blob/code/v3.20.0/docs/swift/ops/migrations/chat-stream-interruptions.md)

### Applicability

Fred deployments with managed chat.

### Prerequisites

Use the existing Control Plane Alembic migration mechanism.

### Configuration

The existing runtime, model client and frontend configuration apply.

### Upgrade

The standard Control Plane migration job applies revision `a81d6c5072e4` after
`c76e4921bd5a` and before the upgraded Control Plane starts. It adds a nullable
result and indexed references for the current stream and result segments.
Deploy the upgraded runtime and frontend with the usual procedure.

### Validation

In a local test environment, cut a managed chat connection before its terminal
event. Check the localized message in the open chat, `chat_stream_interrupted`
in `fred-agents`, and release of the affected provider HTTP request. Compare the
Stream interrupted catalogue result with Stop requested on a separate captured
turn that you stop using the chat button.

### Rollback

Roll back the applications with the usual procedure. The nullable columns can
remain in place during rollback. Downgrade the schema only after all upgraded
Control Plane replicas have stopped. Downgrading to `c76e4921bd5a` removes the
chat stream result columns and their values.

### Limitations

The runtime releases Fred's HTTP resources for the interrupted model call. The
model platform controls its own generation and billing lifecycle.

The result is recorded for new captured turns. Stop requested requires delivery
of the browser's stop signal.
