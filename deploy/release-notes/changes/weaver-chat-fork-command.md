---
schema: 1
title: "Fork the latest conversation reply with a slash command"
impact: none
configuration: none
configuration_reason: "The command reuses Weaver's existing conversation fork and message processing."
no_action_reason: "Normal frontend deployment adds the shortcut; fork storage, permissions and lifecycle are unchanged."
---
## Applicability

Weaver conversations supporting the existing fork action.

## Prerequisites

The existing native fork capability must be available.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally. No data migration is introduced.

## Validation

Send `/fork` alone after an assistant reply and verify that the branch starts
from that reply. During an active turn, verify that it waits for earlier pending
messages and can be cancelled by Stop or navigation. A missing latest snapshot
must be reported rather than silently branching from an older reply.

## Rollback

Restore the previous frontend version. Existing forks remain ordinary Weaver
conversations, accessible through the existing interface.

## Limitations

This adds a local shortcut to the existing fork lifecycle. Local automated
checks do not establish acceptance on a deployed platform.
