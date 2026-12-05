---
schema: 1
title: "Swift integration: guided tours, web research settings and conversation improvements"
impact: minor
configuration: production
configuration_reason: "Web research quota periods and overrides use the existing capability configuration; generated Fred and agent-pod chart schemas expose the updated fields. Automatic guided tours are optional platform data, disabled by default."
---
## Applicability

Fresh Weaver 5.x installations. Integrates Swift through
`953f9baf30005a50ac975c3ed12de00454cc7362`, following the previously integrated
`58c9bf7912427c5c4b25dd91a365c2099a7071cc`. Weaver's Control Plane, runtime admission
and package/chart release line remain authoritative.

## Prerequisites

Deploy matching Control Plane, frontend, agents and Knowledge Flow worker images.
Apply the normal initialization chain, including Control Plane migration 0061
and runtime revision g3c4d5e6f7a8. Third-party Python lock updates include DNS,
ASN.1, HTML-cleaning and OpenTelemetry dependencies in their current consumers.
CI worker images use the same Ubuntu HTTPS mirror and runner CA secret as agents.

## Configuration

A platform administrator may enable automatic guided tours in the interface
settings; manual tutorials remain available in the profile. Progress belongs to
the authenticated person's preferences. Default and hidden themes use the same
platform settings. Neither setting grants access to spaces or capabilities.

Web research defaults remain deployment configuration. Admin > Features edits
SQL-backed overrides on the selected pod, including daily or monthly quotas.
An empty override inherits the deployment default. Credentials and proxy settings
remain outside this UI. Conversation capture and inspection remain disabled.

## Upgrade

Use the normal fresh-install procedure. Upgrades from Swift or an older Weaver
installation are unsupported; do not rewrite existing migration checksums.
No retired Python Control Plane or OpenFGA service is restored.

## Validation

After deployment, replay a tutorial from the profile, finish it, reload and verify
its progress. Enable automatic onboarding and check first-time terms acceptance.
Check the personal-space agent, prompt and document guide paths in the working
organization. Confirm the settings remain restricted to platform administrators.

Check web research overrides, reset-to-default and the quota reset display.
In conversations, check provider content-policy notices, interrupted streams,
inline title editing, canonical tool names and Mistral reasoning. Read an ingested
image description and generate Word/Excel files with verified author metadata.
These are operator reception scenarios, not a claim of executed browser tests.

## Rollback

Return to matching previous components using the normal fresh-install procedure.
Keep stored conversation files subject to their existing retention and deletion
rules. No in-place downgrade or repair of an existing database is supported.

## Limitations

Conversation trace capture, inspection and export remain unavailable by choice.
Provider data-protection guidance is derived from the confirmed structured verdict;
it does not infer a document or rule and makes no additional model call.
Image descriptions are bounded, non-exhaustive evidence read through authorized
document tools. Existing extraction-process limits bound SVG work.
Functional and deployed acceptance remain the developer's responsibility.
