---
schema: 1
title: "Prepare and run Fred development worktrees from Codex"
impact: none
configuration: local
configuration_reason: "The three developer configuration_prod.yaml files select JSON logs. Deployed workers use their existing log_format value."
no_action_reason: "The worker now honors its configured log format through the existing console collection. Normal deployment needs no extra steps."
---
## Applicability

Developer checkouts of the Fred repository and agent pod capability preparation workers.

## Prerequisites

Install uv and configure the normal Fred local development environment.

## Configuration

Select the Fred local environment in Codex desktop for automatic worktree setup.
The capability preparation worker follows `app.log_format` like the agent pod API.

## Upgrade

Deploy Fred normally. In existing developer scripts, replace `wtf patch-wt` with
`wtf setup --vscode` when refreshing previously configured VS Code files.
Update explicit task references from `All Services [env server]` to
`All Services [env prod]`. Both all-services tasks now apply database
migrations before startup. The prod task selects `configuration_prod.yaml`
for both migrations and backend processes. Backend application logs use JSON in
this profile.

## Validation

Create a linked worktree, run `wtf setup`, and check that `wtf run` follows
the default VS Code task. Interrupt it and check that its child services exit.
With the deployment factory's updated local logging stack running, use
`wtf run --grafana` in two worktrees and verify their log and status filters.
Stop one run and check that the other keeps reporting its own status. For a
worker configured for JSON, check that its console logs carry the runtime
service name and worker role.

## Rollback

Return to the previous development tools. Existing worktree port allocations
can remain in `PORTS.md`.

## Limitations

This workflow configures local listeners. External infrastructure is provided
by each developer's environment files.
