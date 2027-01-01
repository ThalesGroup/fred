-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- One current decision per verified identity. An obsolete id cannot be acted on.
create table organization_sso_review (
    issuer text not null,
    subject text not null,
    id uuid not null unique default gen_random_uuid(),
    username text not null,
    status text not null check (status in ('pending','deferred','automatic','unmatched','approved','rejected')),
    attributes jsonb not null,
    rule_version bytea not null,
    candidate_ids uuid[] not null,
    assigned_ids uuid[] not null default '{}',
    decided_by text,
    updated_at timestamptz not null default now(),
    primary key(issuer,subject)
);
comment on table organization_sso_review is 'state';
create index organization_sso_review_queue on organization_sso_review(issuer,(status not in ('pending','deferred')),id);
