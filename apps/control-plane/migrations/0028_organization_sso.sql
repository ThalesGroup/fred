-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

create table organization_sso_rule (
    organization_id uuid primary key references space(id) on delete cascade,
    issuer text not null,
    claim text not null,
    expected_value text not null,
    unique (issuer, claim, expected_value),
    updated_by text not null,
    updated_at timestamptz not null default now()
);
comment on table organization_sso_rule is 'configuration';
create trigger organization_sso_target before insert or update of organization_id on organization_sso_rule
    for each row execute function require_organization_space();
comment on trigger organization_sso_target on organization_sso_rule is
    'assertion: consistency - only organizations can accept SSO membership';

-- Remember the first match independently of grants so a manual revocation sticks.
create table organization_sso_match (
    organization_id uuid references space(id) on delete cascade,
    subject text not null,
    primary key (organization_id, subject)
);
comment on table organization_sso_match is 'state';
