---
schema: 1
title: "Private user context given to every agent"
impact: minor
configuration: none
configuration_reason: "The user context is personal data edited in the application; no environment variable, secret or chart value is added or changed."
---
## Applicability

Fresh Weaver installations with matching Control Plane, Python agent runtimes
and frontend. Existing Weaver or Swift databases are not upgrade targets.

## Prerequisites

Initialize an empty database using the normal schema-owner identity.

## Configuration

No configuration changes are required.

## Upgrade

Run `control-plane initialize-schema` to apply the SQLx migration chain,
including `0069_user_context.sql`. Deploy matching components. Profiles start
empty; prompts change only when a person saves **My context** in their profile.

The account-wide text is limited to 1,500 Unicode code points. Only the person
can manage it through `GET`/`PUT /control-plane/v1/users/me/context`. Python
agents receive it after the five instruction blocks, including delegated calls
for that person. The admitted text is preserved through checkpoint resume.

## Validation

In your profile, write "I am a buyer and I prefer answers as tables." in **My
context** and save. In any conversation, ask a short comparison question: the
agent answers with a table.

## Rollback

For a disposable fresh installation, recreate an empty database and deploy a
matching prior component set. Do not remove migration receipts manually.

## Limitations

The embedded Rust agent does not consume profile context. Clearing a profile
affects future admissions, not previous messages or checkpoints. Account
erasure, when implemented, must purge `user_context` with `users_preferences`.
