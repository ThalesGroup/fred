-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Legacy receipts also exist for people who were already members. Never
-- infer permission to revoke a grant from a match alone.
alter table organization_sso_match
    add column state text not null default 'manual'
        check (state in ('manual', 'active', 'suspended')),
    add column last_iat bigint not null default 0;
create index organization_sso_subject on organization_sso_match(subject, last_iat);

-- Suspended roles confer no permissions. A deleted space cannot be restored.
create table organization_sso_suspended_role (
    organization_id uuid not null,
    subject text not null,
    space_id uuid not null references space(id) on delete cascade,
    role text not null check (role in ('member','editor','analyst','organization_observer')),
    primary key(organization_id, subject, space_id, role),
    foreign key(organization_id,subject) references organization_sso_match on delete cascade
);
comment on table organization_sso_suspended_role is 'state';
