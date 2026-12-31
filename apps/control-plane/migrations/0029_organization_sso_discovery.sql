-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- One explicitly selected attribute per organization. No per-person history.
create table organization_sso_discovery (
    organization_id uuid primary key references space(id) on delete cascade,
    issuer text not null,
    claim text not null check (claim <> 'sub'),
    known_values text[] not null default '{}' check (cardinality(known_values) <= 200)
);
comment on table organization_sso_discovery is 'state';
create trigger organization_sso_discovery_target before insert or update of organization_id on organization_sso_discovery
    for each row execute function require_organization_space();
comment on trigger organization_sso_discovery_target on organization_sso_discovery is
    'assertion: consistency - only organizations can collect SSO suggestions';
