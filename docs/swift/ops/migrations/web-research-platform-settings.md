---
schema: 1
title: "Edit web research settings in Admin > Features and choose a daily or monthly quota"
impact: minor
configuration: production
configuration_reason: "Adds the optional web_research.quota_period (default day) and web_research.provider_url (default null) chart values; omitted, behaviour is unchanged."
---
## Applicability

Deployments that enable native web research (`web_research.enabled: true` in
Fred Agents). With web research off, the change only adds an empty table.

## Prerequisites

The Fred Agents migration job (`python -m fred_runtime migrate`, the existing
Helm hook) must run, as for every release. It creates the single-row
`runtime_web_research_settings` table (revision `55f2646c3d14`).

## Configuration

Under `applications.fred-agents.configuration.web_research`:

```yaml
quota_period: day # day (default) or month, UTC calendar
provider_url: null # optional HTTPS endpoint replacing the provider's built-in one
```

A monthly quota requires `activity_retention_days` of at least 31: quotas count
the retained activity records. The YAML stays the source of the defaults. Platform
admins and feature managers can override every `web_research` field from
Admin > Features (settings icon on the web research row), except `enabled`,
`provider_key_env` and the `proxy_*` fields. An override applies to every replica
on its next web research call, without restart. `provider_url` receives the
provider key: allow only endpoints you trust.

## Upgrade

Deploy Fred normally; the migration job creates the table before the pods roll.
No setting has to change.

## Validation

In Admin > Features, open the settings of "Search the web": each field shows its
deployment value. Set a quota of 1 search per user and period, run two searches in a
chat: the second is refused and the trace shows the reset date.

## Rollback

The previous release ignores the new table and the new keys must be removed from
the values first (the previous schema rejects them). Settings saved from
Admin > Features stop applying: the YAML values apply again. Downgrading the
table is optional (`fred_runtime` selected-tree downgrade to `d37ac41af81b`).

## Limitations

A new retention value applies to records written afterwards. A stored override that
the deployment no longer supports (for example the brave provider without its key)
is ignored and logged, and the YAML values apply. Changes are audited as
`web_research.settings.updated` with the overridden field names only.
