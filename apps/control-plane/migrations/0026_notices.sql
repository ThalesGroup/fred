-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

create table notice (
    id uuid primary key,
    organization_id uuid references space(id) on delete cascade,
    severity text not null check (severity in ('info', 'warning', 'error')),
    body text not null check (char_length(body) between 1 and 1000 and body !~ '^[[:space:]]*$'),
    starts_at timestamptz not null check (isfinite(starts_at)),
    ends_at timestamptz not null check (isfinite(ends_at)),
    created_at timestamptz not null default clock_timestamp(),
    check (ends_at > starts_at)
);
comment on table notice is 'state';
create index notice_scope_window on notice(organization_id, ends_at);
create trigger notice_organization before insert or update of organization_id on notice
    for each row when (new.organization_id is not null)
    execute function require_organization_space();
comment on trigger notice_organization on notice is
    'assertion: consistency - a notice belongs to an organization or the platform';

create function protect_notice() returns trigger language plpgsql as $$
begin
    if (new.id, new.organization_id, new.created_at) is distinct from
       (old.id, old.organization_id, old.created_at) then
        raise exception 'notice identity and placement are immutable'
            using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if old.starts_at <= clock_timestamp() and
       (new.body, new.severity, new.starts_at) is distinct from
       (old.body, old.severity, old.starts_at) then
        raise exception 'a started notice only permits an end change'
            using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger notice_immutable before update on notice
    for each row execute function protect_notice();
comment on trigger notice_immutable on notice is
    'assertion: consistency - immutable placement and started publication content';

create table notice_acknowledgement (
    notice_id uuid not null references notice(id) on delete cascade,
    user_id text not null check (btrim(user_id) <> ''),
    acknowledged_at timestamptz not null default clock_timestamp(),
    primary key (notice_id, user_id)
);
comment on table notice_acknowledgement is 'personal';
-- Subjects are authenticated identities, not references to the best-effort directory cache.
-- Notice/organization deletion cascades closures; general account erasure is not implemented.
