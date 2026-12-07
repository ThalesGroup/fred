-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Agent memory is its own store, unrelated to the Wiki. Retires the Wiki-backed
-- agent notes of 0064 (their pages and revisions are deleted, not imported) and
-- restores the Wiki constraints of 0041. Then: one shared memory per agent
-- instance, short notes visible to every space member using that instance.
-- Notes are never edited in place: forgetting keeps the row as history, and an
-- edit forgets the note and remembers its new text in one transaction. The new
-- note names the note it revises and inherits the creation date of the first
-- version, so an edited note keeps its place in the active list. A note is
-- revised at most once, by a note of the same instance. Sessions are provenance
-- only: notes outlive the conversation that wrote them. The Control Plane caps
-- active notes per instance while holding the instance row.
set local lock_timeout = '5s';

drop trigger wiki_notes_owner_immutable on wiki_page;
drop trigger wiki_notes_agent on wiki_revision;
drop function protect_wiki_notes();
-- Revisions follow their page (on delete cascade).
delete from wiki_revision where entry_kind='agent_notes' and page_id is null;
delete from wiki_page where kind='agent_notes';
-- The deletes queue the deferred wiki_current_revision check; run it now, or
-- PostgreSQL refuses to alter wiki_revision in this transaction.
set constraints wiki_current_revision immediate;

alter table wiki_revision drop constraint wiki_notes_revision;
alter table wiki_revision drop constraint wiki_revision_shape;
alter table wiki_revision add constraint wiki_revision_shape check (
    (status = 'proposed' or page_id is not null)
    and (status = 'proposed' or session_id is null)
    and (status <> 'proposed' or reviewed_at is null)
    and (status <> 'proposed' or page_id is not null or proposed_title is not null)
    and (status <> 'proposed' or page_id is null or base_revision_id is not null)
    and (proposed_parent_page_id is null or proposed_title is not null)
    and (entry_kind <> 'rules' or status <> 'proposed')
    and (entry_kind <> 'file' or status <> 'superseded')
    and (session_id is null or agent_instance_id is not null)
    and ((agent_instance_id is null) = (agent_name is null)));
alter table wiki_revision drop constraint wiki_revision_entry;
alter table wiki_revision add constraint wiki_revision_entry check (
    entry_kind in ('page','rules','file')
    and (entry_kind = 'file') = (document_id is not null)
    and (document_id is null or (document_id = revision_id and content_md = '')));

drop index wiki_sibling_title;
create unique index wiki_sibling_title on wiki_page (space_id, parent_page_id, wiki_title_key(title)) nulls not distinct;
alter table wiki_page drop constraint wiki_notes_shape;
alter table wiki_page drop constraint wiki_notes_owner;
alter table wiki_page drop column owner_agent_instance_id;
alter table wiki_page drop constraint wiki_page_kind;
alter table wiki_page add constraint wiki_page_kind check (kind in ('page','rules','file'));

create table agent_memory_note (
    note_id uuid primary key,
    space_id uuid not null,
    agent_instance_id uuid not null,
    content text not null check (char_length(btrim(content)) between 1 and 500),
    created_by text not null,
    -- Null when an editor added the note from the agent settings.
    created_session_id uuid,
    created_at timestamptz not null default clock_timestamp(),
    -- Transaction time, not clock_timestamp(): a row relying on both defaults would
    -- otherwise get an origin later than its created_at. The API sets both itself.
    origin_created_at timestamptz not null default now(),
    revises_note_id uuid,
    forgotten_by text,
    forgotten_session_id uuid,
    forgotten_at timestamptz,
    foreign key (agent_instance_id, space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade,
    constraint agent_memory_note_instance_note unique (note_id, agent_instance_id),
    constraint agent_memory_note_revises_once unique (revises_note_id),
    constraint agent_memory_note_revises_same_instance
        foreign key (revises_note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_note_origin_before_created
        check (origin_created_at <= created_at),
    check ((forgotten_by is null) = (forgotten_at is null)),
    check (forgotten_session_id is null or forgotten_at is not null)
);
-- Serves the active list in its displayed order, recent history and the cascade.
create index agent_memory_note_instance
    on agent_memory_note (agent_instance_id, forgotten_at, origin_created_at, created_at);

-- A member's change to the memory waits for an editor of the agent: the agent only
-- sees notes, never pending proposals. An approved proposal applies its change with
-- the proposer as author; the decision and its author stay on the proposal.
create table agent_memory_proposal (
    proposal_id uuid primary key,
    space_id uuid not null,
    agent_instance_id uuid not null,
    kind text not null check (kind in ('remember', 'edit', 'forget')),
    -- The note an edit or a forget targets.
    note_id uuid,
    content text check (char_length(btrim(content)) between 1 and 500),
    proposed_by text not null,
    proposed_session_id uuid,
    proposed_at timestamptz not null default clock_timestamp(),
    decision text check (decision in ('approved', 'rejected', 'withdrawn')),
    decided_by text,
    decided_at timestamptz,
    -- The note an approved remember or edit resulted in.
    result_note_id uuid,
    foreign key (agent_instance_id, space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade,
    constraint agent_memory_proposal_target foreign key (note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_proposal_result foreign key (result_note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_proposal_shape check (
        (kind = 'remember' and note_id is null and content is not null)
        or (kind = 'edit' and note_id is not null and content is not null)
        or (kind = 'forget' and note_id is not null and content is null)),
    check ((decision is null) = (decided_by is null)
        and (decision is null) = (decided_at is null)),
    check (result_note_id is null or decision = 'approved')
);
-- Serves the pending list, recent decisions and the cascade.
create index agent_memory_proposal_instance
    on agent_memory_proposal (agent_instance_id, decided_at, proposed_at);
