---
schema: 1
title: "Start or clear a conversation with slash commands"
impact: none
configuration: none
configuration_reason: "The commands reuse existing conversation creation, confirmation and deletion APIs."
no_action_reason: "Normal frontend deployment exposes the shortcuts; existing deletion policy and retention remain unchanged."
---
## Applicability

Weaver conversations in the managed chat interface.

## Prerequisites

No additional prerequisites beyond existing conversation permissions.

## Configuration

No configuration changes are required.

## Upgrade

Deploy the frontend normally. No data migration is introduced.

## Validation

Send `/new` alone and verify that a fresh conversation opens with the same agent.
Send `/clear` alone: cancellation preserves the conversation, and confirmation
starts a fresh conversation only after deletion is accepted. A deletion error
must keep the current conversation and display the error.

## Rollback

Restore the previous frontend version. Already accepted deletions follow the
existing lifecycle and are not undone by a frontend rollback.

## Limitations

Deletion uses the existing retention and cleanup lifecycle; acceptance is not
proof of completed physical erasure. `/fork` is outside this increment.
