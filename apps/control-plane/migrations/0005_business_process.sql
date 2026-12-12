-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Business processes (schema 2 YAML formalism), the process assistant, the agent
-- Engagement review, the team agents a project uses and role grant times. Fresh
-- databases only, like the baseline. The Beta business_process_workspace tables are
-- unrelated and unchanged.
set local lock_timeout = '5s';

-- Processes ----------------------------------------------------------------------------

-- The YAML text is the single source: stored verbatim, comments included, and
-- validated by Control Plane on every save. A team owns definitions and their
-- immutable published versions; a project owns at most one instance, a copy it
-- adjusts. Roles of a process grant no space right.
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
comment on table process_definition is 'configuration';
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
comment on table process_version is 'configuration';

-- A project's process lays out Resources folders and Wiki pages. Phase and activity
-- keys stay stable across renames: `folders` and `wiki_pages` find them again. Folders
-- and pages are ordinary space content; the maps only point to them.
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
    folders jsonb not null default '{}' check (jsonb_typeof(folders) = 'object'),
    wiki_pages jsonb not null default '{}' check (jsonb_typeof(wiki_pages) = 'object'),
    foreign key (source_definition_id, source_version)
        references process_version(definition_id, version) on delete set null,
    check ((source_definition_id is null) = (source_version is null))
);
comment on table process_instance is 'data';
create index process_instance_source on process_instance(source_definition_id)
    where source_definition_id is not null;

create table process_event (
    id uuid primary key,
    space_id uuid not null references process_instance(space_id) on delete cascade,
    -- One decision per request: a retried request finds its first answer.
    request_id uuid not null,
    kind text not null check (kind in ('associated', 'applied', 'roles_assigned',
        'activity_started', 'activity_cancelled', 'activity_finished', 'activity_validated',
        'activity_reopened', 'activity_skipped', 'phase_validated', 'phase_go',
        'phase_no_go', 'phase_skipped', 'phase_reopened', 'process_completed',
        'deliverable_linked', 'deliverable_unlinked')),
    target text check (char_length(target) <= 64),
    comment text check (char_length(comment) <= 4000),
    actor text not null,
    at timestamptz not null default clock_timestamp(),
    snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
    unique (space_id, request_id)
);
comment on table process_event is 'data';
-- The journal reads a project's latest events first.
create index process_event_journal on process_event(space_id, at desc, id desc);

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

-- Process assistant ----------------------------------------------------------------------

-- One agent the platform provisions per organization, with no author to create it. Its
-- instructions and model are organization settings, like the agent creation
-- assistant's; its conversations are ordinary sessions, each linked to the process
-- draft it edits.
alter table organization_prompt_settings
    add column process_text text check (char_length(process_text) between 1 and 20000 and process_text ~ '[^[:space:]]'),
    add column process_model_source_id text collate "C",
    add column process_model_upstream_id text collate "C",
    add check ((process_model_source_id is null) = (process_model_upstream_id is null)),
    add foreign key (process_model_source_id, process_model_upstream_id)
        references model_offer(source_id, upstream_model_id),
    add column process_reasoning boolean not null default false,
    add column process_text_updated_by text,
    add column process_text_updated_at timestamptz,
    add column process_updated_by text,
    add column process_updated_at timestamptz,
    add check ((process_text_updated_by is null) = (process_text_updated_at is null)),
    add check ((process_updated_by is null) = (process_updated_at is null));

-- A platform agent is never listed, edited or chosen: its organization owns it.
alter table agent_instance
    add column platform_role text check (platform_role in ('process_assistant'));
create unique index agent_instance_platform_role on agent_instance(space_id, platform_role)
    where platform_role is not null;

-- The draft a process assistant conversation edits: a team process or a project's.
create table process_conversation (
    session_id uuid primary key references session_metadata(session_id) on delete cascade,
    definition_id uuid references process_definition(id) on delete cascade,
    project_space_id uuid references process_instance(space_id) on delete cascade,
    created_at timestamptz not null default clock_timestamp(),
    check ((definition_id is null) <> (project_space_id is null))
);
comment on table process_conversation is 'data';
create index process_conversation_definition on process_conversation(definition_id, created_at desc)
    where definition_id is not null;
create index process_conversation_project on process_conversation(project_space_id, created_at desc)
    where project_space_id is not null;

-- Agent Engagement review ------------------------------------------------------------------

-- A person reviews an agent's Engagement (`tuning.usage_statement`, which the
-- organization's security team reads) before the agent can be enabled. Control Plane
-- stamps the reviewer and the server time on an edit of the agent; changing the text
-- clears the stamp and disables the agent.
alter table agent_instance
    add column usage_validated_by text check (btrim(usage_validated_by) <> ''),
    add column usage_validated_at timestamptz,
    add check (usage_validated_by is null or usage_validated_at is not null);

-- Team agents of a project -------------------------------------------------------------------

-- A project uses its own agents plus the team agents it has added. A link names an
-- agent of the project's direct parent team: the two composite keys pin both the
-- project's placement and the agent's space to `team_space_id`. Removing the link, the
-- project or the agent never touches the other side.
alter table space add constraint space_id_parent_key unique (id, parent_id);

create table project_team_agent (
    project_space_id uuid not null,
    team_space_id uuid not null,
    agent_instance_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (project_space_id, agent_instance_id),
    foreign key (project_space_id, team_space_id)
        references space (id, parent_id) on delete cascade,
    foreign key (agent_instance_id, team_space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade
);
comment on table project_team_agent is 'configuration';
create index project_team_agent_instance on project_team_agent (agent_instance_id);

-- Role grant times ----------------------------------------------------------------------------

-- When each role was granted. The `member` row's time is when the person joined the
-- space: a project lists its most recent members first. A grant is never rewritten
-- (`on conflict do nothing`), so the time survives later role changes.
alter table space_role_grant add column granted_at timestamptz not null default now();
create index space_role_joined on space_role_grant(space_id, role, granted_at desc);
