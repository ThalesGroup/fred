-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- The process assistant: one agent the platform provisions per organization, with no
-- author to create it. Its instructions and model are organization settings, like the
-- agent creation assistant's; its conversations are ordinary sessions, each linked
-- to the process draft it edits.
set local lock_timeout = '5s';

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
create index process_conversation_definition on process_conversation(definition_id, created_at desc)
    where definition_id is not null;
create index process_conversation_project on process_conversation(project_space_id, created_at desc)
    where project_space_id is not null;
