---
schema: 1
title: "Show an unavailable notice for broken or inaccessible conversation links"
impact: none
configuration: none
configuration_reason: "The frontend uses the existing session lookup response to select the notice and retry behavior."
no_action_reason: "The existing session API and stored conversations work with the updated frontend."
---

## Applicability

Deployments that provide the chat frontend.

## Prerequisites

Use the standard deployment prerequisites.

## Configuration

Existing chat settings apply.

## Upgrade

Deploy the updated frontend through the normal release process.

## Validation

Open another team member's conversation link with an account that can use the same agent. Check that the page shows "This conversation isn't available." and that **Start a new conversation** opens a fresh chat with that agent.

## Rollback

Redeploy the previous frontend version through the normal rollback process.

## Limitations

The notice covers both unknown conversations and conversations the member cannot access.
