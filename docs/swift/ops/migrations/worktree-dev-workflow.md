---
schema: 1
title: "Prepare and run Fred development worktrees from Codex"
impact: none
configuration: none
configuration_reason: "The change adds local desktop setup and developer CLI commands."
no_action_reason: "Deployed services, databases, secrets and chart values keep their existing contracts."
---
## Applicability

Developer checkouts of the Fred repository.

## Prerequisites

Install uv and configure the normal Fred local development environment.

## Configuration

Select the Fred local environment in Codex desktop for automatic worktree setup.

## Upgrade

Deploy Fred normally. In existing developer scripts, replace `wtf patch-wt` with
`wtf setup --vscode` when refreshing previously configured VS Code files.

## Validation

Create a linked worktree, run `wtf setup`, and check that `wtf run` follows
the default VS Code task. Interrupt it and check that its child services exit.

## Rollback

Return to the previous development tools. Existing worktree port allocations
can remain in `PORTS.md`.

## Limitations

This workflow configures local listeners. External infrastructure is provided
by each developer's environment files.
