---
schema: 1
title: "Remove the Conversation traces and Technical diagrams tutorials from Discover"
impact: none
configuration: none
configuration_reason: "The frontend tutorial catalogue changes without altering diagram capabilities, trace permissions or onboarding settings."
no_action_reason: "The guide lists and announces only registered tours. No operator action is needed."
---
## Applicability

Fresh Weaver installations with the web frontend.

## Prerequisites

No additional prerequisites beyond the normal deployment procedure.

## Configuration

No configuration changes are required.

## Upgrade

Use the normal fresh installation procedure for Weaver.

## Validation

Open Discover with technical diagrams enabled. Check that Conversation traces
and Technical diagrams are absent and that Advanced chat is still listed.

## Rollback

Reverting the frontend change restores the two tutorials.

## Limitations

Weaver supports fresh installations only.
