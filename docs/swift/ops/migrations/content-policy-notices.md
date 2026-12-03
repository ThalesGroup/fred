---
schema: 1
title: "Surface provider content decisions in managed chat"
impact: minor
configuration: none
configuration_reason: "Structured provider decisions use the existing runtime and provider configuration."
after: [guided-tutorial, web-research-platform-settings]
---

## Applicability

Applies to runtime pods that store conversation history and to Control Plane
trace catalogs. Content notices appear as soon as the runtime and frontend
are upgraded.

## Upgrade

Run the ordinary Control Plane and Fred Runtime migration jobs before starting
the upgraded services. Fred Runtime revision `2ca6e751bfd3` adds the policy
marker to `session_trace_incidents`. Control Plane revision `c76e4921bd5a` adds
the marker to its conversation trace turns and incidents. The jobs apply these
revisions during the same upgrade as guided tutorial and web research settings.

The Runtime migration follows web research settings revision `55f2646c3d14`.
The Control Plane migration follows guided tutorial revision `82c4f6b197de`.
If a development database applied either policy migration before reparenting,
use the earlier build to downgrade the affected tree. Downgrade Runtime to
`d37ac41af81b` or Control Plane to `b6e47a91c3d0`, then upgrade with this build
so both migrations for that service run in order.

## Prerequisites

Use the existing service databases and ordinary migration process.

## Configuration

The classifier uses structured responses from the configured provider routes.

## Validation

Replay a structured provider block and an ordinary validation error. Confirm
that the first produces an inline notice on the live turn and after reload.
For a block after document retrieval, verify that readable document titles
appear directly in the alert. The validation error has its own technical alert.
Existing history displays the context available at capture. Confirm the same
exchange can still accept a new user message.

Replay the Thales Azure APIM HTTP 422 verdict (`Dataprotection`, `Stopped`,
`scanDetected`). Confirm the notice appears before any optional guidance
from the platform default chat model. When the blocked model call follows a
successful document read, confirm that the notice lists the authorized titles
under "Documents present in the model context" and leaves the exact origin
unknown. Reload the chat to confirm that the reason, document context and any
completed guidance persist. An ordinary HTTP 422 still appears as a technical
failure.

In Admin conversation traces, confirm that captured blocks show **Content
blocked 400** or **Content blocked 422** when the HTTP evidence supports the
code. The console keeps the generic **Content blocked** label when the precise
status is unavailable.

## Rollback

Restore the previous services and frontend before considering schema downgrade.
To remove only the policy markers, use this build's migration tooling to
downgrade Runtime to `55f2646c3d14` and Control Plane to `82c4f6b197de`.
This preserves web research settings, tutorial progress and terminal history
metadata.

## Limitations

The runtime requires affirmative, structured evidence of a content decision.
A request-wide filter verdict may omit both the category and the origin.
Asynchronous provider filtering may expose provisional tokens until the
terminal signal arrives.
