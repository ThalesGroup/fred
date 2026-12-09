---
schema: 1
title: "Add the Handoff platform skill"
impact: none
configuration: none
configuration_reason: "The packaged runtime catalog and chat translations gain one skill."
no_action_reason: "Updated pods discover the skill through the existing packaged catalog during normal deployment."
---
## Applicability

Managed ReAct and Deep agents that use the packaged platform skills.

## Prerequisites

Deploy the updated runtime and frontend through the normal release procedure.

## Configuration

Existing catalog settings and platform skill policy apply. Deployments that
supply their own catalog choose which packages to include.

## Upgrade

Deploy normally. The packaged catalog offers `/handoff` as a user-invoked skill.

## Validation

In a chat that uses the packaged catalog, select `/handoff`. Send it with an
optional focus and check that the reply is a concise Markdown note with the
current state, open work, and a next step.

## Rollback

Return to the previous runtime and frontend through the normal rollback
procedure. The previous packaged catalog omits the command.

## Limitations

The note reflects the context available to the current session.
