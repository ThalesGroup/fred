-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Business processes (schema 2 YAML formalism). The YAML text is the single source:
-- stored verbatim, comments included, and validated by Control Plane on every save.
-- A team owns definitions and their immutable published versions; a project owns at
-- most one instance, a copy it adjusts. Roles of a process grant no space right.
-- The Beta tables (0070-0072) are unrelated and unchanged.
set local lock_timeout = '5s';

create table process_definition (
    id uuid primary key,
    space_id uuid not null references space(id) on delete cascade,
    draft_yaml text not null check (char_length(draft_yaml) <= 100000),
    draft_revision integer not null default 1 check (draft_revision > 0),
    draft_valid boolean not null default false,
    -- From the last valid draft, for listing only.
    key text check (key ~ '^[a-z0-9_-]{1,64}$'),
    name text not null default '' check (char_length(name) <= 1000),
    description text check (char_length(description) <= 1000),
    -- Fixed by the first publication; an archived definition keeps it reserved.
    published_key text check (published_key ~ '^[a-z0-9_-]{1,64}$'),
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_by text not null,
    updated_at timestamptz not null default clock_timestamp(),
    archived_at timestamptz,
    unique (space_id, published_key)
);
create index process_definition_space on process_definition(space_id, updated_at desc, id);

create table process_version (
    definition_id uuid not null references process_definition(id) on delete cascade,
    version integer not null check (version > 0),
    yaml text not null check (char_length(yaml) <= 100000),
    key text not null check (key ~ '^[a-z0-9_-]{1,64}$'),
    name text not null,
    published_by text not null,
    published_at timestamptz not null default clock_timestamp(),
    primary key (definition_id, version)
);

create table process_instance (
    space_id uuid primary key references space(id) on delete cascade,
    -- Provenance only: a project's own process has none.
    source_definition_id uuid,
    source_version integer,
    applied_yaml text not null check (char_length(applied_yaml) <= 100000),
    applied_revision integer not null default 1 check (applied_revision > 0),
    draft_yaml text not null check (char_length(draft_yaml) <= 100000),
    draft_revision integer not null default 1 check (draft_revision > 0),
    role_assignments jsonb not null default '{}' check (jsonb_typeof(role_assignments) = 'object'),
    state jsonb not null default '{}' check (jsonb_typeof(state) = 'object'),
    state_revision integer not null default 1 check (state_revision > 0),
    status text not null check (status in ('running', 'to_validate', 'done', 'no_go')),
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    foreign key (source_definition_id, source_version)
        references process_version(definition_id, version) on delete set null,
    check ((source_definition_id is null) = (source_version is null))
);
create index process_instance_source on process_instance(source_definition_id)
    where source_definition_id is not null;

create table process_event (
    id uuid primary key,
    space_id uuid not null references process_instance(space_id) on delete cascade,
    -- One decision per request: a retried request finds its first answer.
    request_id uuid not null,
    kind text not null check (kind in ('associated', 'applied', 'roles_assigned',
        'activity_started', 'activity_finished', 'activity_validated', 'activity_reopened',
        'activity_skipped', 'task_checked', 'task_unchecked', 'phase_validated', 'phase_go',
        'phase_no_go', 'phase_skipped', 'phase_reopened', 'process_completed',
        'deliverable_linked')),
    target text check (char_length(target) <= 64),
    comment text check (char_length(comment) <= 4000),
    actor text not null,
    at timestamptz not null default clock_timestamp(),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    unique (space_id, request_id)
);
create index process_event_journal on process_event(space_id, at desc, id);

create function protect_process() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'process_definition' then
        if old.published_key is not null and new.published_key is distinct from old.published_key then
            raise exception 'published process key is immutable' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    elsif tg_table_name = 'process_version' then
        raise exception 'published process version is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    else
        raise exception 'process journal event is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger process_definition_key_immutable before update on process_definition
    for each row execute function protect_process();
create trigger process_version_immutable before update on process_version
    for each row execute function protect_process();
create trigger process_event_immutable before update on process_event
    for each row execute function protect_process();
comment on trigger process_definition_key_immutable on process_definition is
    'assertion: immutability - a published process key never changes';
comment on trigger process_version_immutable on process_version is
    'assertion: immutability - a published process version never changes';
comment on trigger process_event_immutable on process_event is
    'assertion: immutability - a process decision or journal event never changes';
