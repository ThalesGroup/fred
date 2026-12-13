---
schema: 1
title: "Use managed chat commands from the composer"
impact: none
configuration: none
configuration_reason: "These shortcuts call the existing managed chat actions with their current authorization and retention rules."
no_action_reason: "The frontend uses the existing conversation API and requires no service or data migration."
---
## Applicability

Managed conversations with an agent selected.

## Prerequisites

Branching requires the same eligible reply and backend support as the Branch button.

## Configuration

Existing conversation, retention and sharing settings apply.

## Upgrade

Deploy the frontend through the normal release process.

## Validation

Select `/new` and check that a fresh conversation opens immediately with the
same agent. Type `/new` in full and verify that it waits for Enter. Queue a
message during a reply, then submit `/fork`. Check that the branch includes
the reply to that queued message. Confirm `/clear` on a disposable session
and check that the same agent opens in a new conversation. The dollar menu
must offer only prompts and skills.

## Rollback

Restore the previous frontend. This cannot recover conversations already erased.

## Limitations

The shortcuts use the existing deletion and branching services. They do not
enable a local fork worker or extend deletion to additional storage locations.
