---
schema: 1
title: "Weaver SSO membership and personal data retention"
impact: minor
configuration: none
configuration_reason: "Organization policies use PostgreSQL and verified access tokens. No Helm values or environment variables change."
---
## Applicability

Weaver installations using the Control Plane. Personal data retention applies
to new departures, including manual removals in organizations without SSO rules.

## Prerequisites

Check PostgreSQL and storage backups before rollout. For optional automatic
membership, identify trusted, administrator-managed fields in the identity
provider's access token. Avoid fields that users can edit themselves.

## Configuration

Review Data retention with each organization administrator before removing
members. The default is 90 days. Choose 30, 90 or 180 days, a custom period
of 7 to 365 days or no expiry. SSO membership is disabled by default.
Enable it separately per organization and select the fields, values and
matching conditions. Collecting suggested values is a separate opt-in.

## Upgrade

Run the normal Control Plane initialize-schema hook to apply migrations
0028 through 0034 before starting the updated services. Deploy the matching
frontend. Check that the lifecycle worker can reach the configured storage.
Earlier departures without a recorded date do not receive a deadline.

## Validation

Use a test account to check matching and nonmatching values after refreshing
the access token. Verify that manual grants survive a lost match. Remove a
test membership, check the personal space deadline and restore membership
before expiry to confirm cancellation. Verify that team content remains accessible
to other members.

## Rollback

Disable automatic membership to preserve existing grants and disable expiry
separately to cancel pending deadlines. Stop optional value collection and
clear suggestions if needed. Review existing grants manually. For a schema
rollback, restore a consistent database and storage backup with the matching
application version. Do not edit applied migrations.

## Limitations

An upstream account change takes effect when Weaver reconciles a fresh token.
Deleting an identity upstream alone does not start a deadline. Returning after
the lifecycle worker accepts retirement cannot undo deletion. Recovering
purged content requires a backup.
