---
schema: 1
title: "Search private conversation messages in the current space"
impact: none
configuration: none
configuration_reason: "Search uses the existing runtime catalogue, person credentials and history stores."
no_action_reason: "The normal Weaver schema initialization and component deployment provide the search path; no separate indexing service or activation is required."
---
## Applicability

Fresh Weaver installations with Python agent histories or the embedded Rust agent.

## Prerequisites

Deploy the matching Control Plane, agent runtime and frontend versions. Existing
space access and private conversation ownership determine the searchable scope.

## Configuration

No additional configuration is required.

## Upgrade

Use the standard Weaver schema initialization and deployment procedure. This
read-only feature does not rewrite conversation content or create a history copy.
Upgrades from Swift or earlier Weaver installations remain unsupported.

## Validation

Search for text in an older conversation from the current space. Verify the
excerpt, matching-message count after exhaustion, and navigation to the exact
message. Include a displayed prompt command and a free-text clarification reply.
Check Python and embedded Rust conversations, and confirm that another person's
conversations, deleted sessions and internal delegated conversations stay absent.

## Rollback

Restore the previous application versions through the normal procedure. Search
does not modify transcripts; retain the immutable migration history.

## Limitations

Runtime unavailability and request deadlines must remain visible as incomplete
searches with retry, not as empty or exhausted results. Ralph reuses Rig's public
history reader, whose memory cost remains proportional to a conversation's log;
concurrent decoding is limited and isolated from HTTP request handling.
Automated checks do not establish acceptance on a deployed platform.
