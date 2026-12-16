---
schema: 1
title: "Native organization home, activity and prompt popularity"
impact: minor
configuration: none
configuration_reason: "Existing organization Home settings and native analytics are reused; no environment or deployment option is added."
---
## Applicability
Fresh Weaver installations using the organization Home and marketplace.

## Prerequisites
Apply the normal SQLx initialization chain through `0008_home_prompt_usage.sql`.
No upgrade from Swift or an older Weaver database is supported.

## Configuration
Organization managers can hide Trends and Responsible AI through existing Home
settings. Both default to visible. Omitted settings preserve saved values.

## Upgrade
Deploy matching Control Plane, Agent Pod and frontend contracts. Home activity uses
native analytics; cleanup candidates use the existing conversation deletion lifecycle.

## Validation
Check both layouts, settings omission and organization isolation. Check cleanup
pagination and ownership. Verify prompt trends are ranked before pagination;
submitted insertions count once per occurrence, public clipboard copies count,
and independent installations retain separate totals. Local checks do not replace
functional reception on the integration platform.

## Rollback
Restore mutually compatible application and fresh database versions. No reverse
migration or data-preserving downgrade is supplied; never rewrite SQLx checksums.

## Limitations
Popularity is an analytical count of admitted insertions and declared clipboard
copies, not proof of external execution. Accounting is best-effort and must not block
accepted text sends; a missing source or accounting failure can omit a count.
Counts may change between catalogue pages.
Conversation purge removes insertion receipts while retaining anonymous organization
totals. Deleting a source does not delete its independent publication.
