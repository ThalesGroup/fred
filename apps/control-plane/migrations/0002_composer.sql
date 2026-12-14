-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A cleared row retains the generation fence against late saves and transfers.
create table composer_draft (
    id uuid primary key default gen_random_uuid(),
    user_id text not null,
    agent_instance_id uuid references agent_instance(agent_instance_id) on delete cascade,
    session_id uuid references session_metadata(session_id) on delete cascade,
    generation bigint not null default 0 check (generation >= 0),
    body text not null default '',
    file_ids uuid[] not null default '{}',
    updated_at timestamptz not null default now(),
    check (num_nonnulls(agent_instance_id, session_id) = 1)
);
comment on table composer_draft is 'data';
create unique index composer_agent on composer_draft(agent_instance_id,user_id) where agent_instance_id is not null;
create unique index composer_session on composer_draft(session_id,user_id) where session_id is not null;

-- The submission ID is also the exchange ID. Keep the replay fingerprint after
-- clearing the composer. The runtime consumes the opening row at insert time.
create table composer_submission (
    id uuid primary key,
    session_id uuid not null references session_metadata(session_id) on delete cascade,
    user_id text not null,
    agent_instance_id uuid not null,
    space_id uuid not null,
    body text not null,
    file_ids uuid[] not null,
    generation bigint not null,
    first_message boolean not null,
    accepted_at timestamptz not null default clock_timestamp(),
    turn_token varchar(32),
    runtime_id text not null,
    template_id uuid not null,
    revision bigint not null,
    title varchar(120),
    opening_rank integer,
    embedded_until timestamptz,
    embedded_saved boolean not null default false,
    unique (id, session_id),
    check (turn_token is null or opening_rank is not null)
);
comment on table composer_submission is 'data';
-- Rig saves one opaque log append per successful turn. The ordinal associates
-- those appends with accepted inputs, including repeated identical questions.
alter table embedded_agent_conversation add column turn_count integer not null default 0;
create index composer_history on composer_submission(session_id,accepted_at);
-- Only the runtime migration can install its history / active-turn writer.
grant trigger on composer_submission to fred_runtime;

-- Draft UUIDs on receipts are provenance. They survive parent deletion while
-- physical purge is pending. Live placement is checked at creation/publication.
alter table document add column draft_id uuid, add column exchange_id uuid,
    add foreign key (exchange_id,session_id) references composer_submission(id,session_id),
    add constraint draft_source check (draft_id is null or
        (purpose='source' and session_id is null and folder_id is null)),
    add constraint sent_source check (exchange_id is null or (purpose='source' and session_id is not null));
alter table document_upload add column draft_id uuid, add column draft_generation bigint, add column draft_revision bigint,
    drop constraint document_upload_placement,
    add constraint document_upload_placement check (
        (draft_id is null) = (draft_generation is null) and (draft_id is null) = (draft_revision is null) and (
            (purpose='source' and session_id is null and num_nonnulls(folder_id,draft_id)=1)
            or (purpose in ('output','preview') and draft_id is null and folder_id is null and session_id is not null)
            or (purpose in ('wiki','marketplace','preview') and draft_id is null and folder_id is null and session_id is null)));
alter table deletion add column private_draft boolean not null default false;
create index document_draft on document(draft_id) where draft_id is not null;
create index upload_draft on document_upload(draft_id) where draft_id is not null and status='pending';
drop index document_active_path;
create unique index document_active_path on document(space_id,folder_id,session_id,draft_id,purpose,parent_path,name)
    nulls not distinct where deletion_id is null and purpose in ('source','output')
    and (current_content_id is not null or purpose='output');
create unique index upload_draft_name on document_upload(draft_id,name)
    where status='pending' and draft_id is not null;
create or replace view document_current as
select d.id,d.space_id,d.folder_id,d.session_id,d.name,d.created_by,d.created_at,d.quota_owner,d.retrievable,
       d.retrieval_id,d.retrieval_actor,d.retrieval_target,d.retrieval_phase,d.retrieval_confirmed,
       d.retrievable_pending,d.published_generation,d.purged_at,d.purge_after,d.deletion_id,d.original_cleaned_at,
       d.purpose,d.parent_path,d.current_content_id,d.updated_at,c.mime,c.size,c.sha256,c.object_key,d.draft_id,d.exchange_id
from document d join document_content c on c.id=d.current_content_id and c.document_id=d.id
where d.current_content_id is not null;

create or replace function forbid_document_move() returns trigger language plpgsql as $$
begin
    if (new.space_id,new.folder_id,new.session_id,new.draft_id,new.exchange_id)
       is distinct from (old.space_id,old.folder_id,old.session_id,old.draft_id,old.exchange_id) then
        if old.draft_id is not null and new.draft_id is null and old.deletion_id is null
           and old.quota_owner=new.quota_owner and old.id=new.id and old.created_by=new.created_by
           and new.folder_id is null and exists (
               select 1 from composer_draft c join composer_submission m on m.user_id=c.user_id
               join session_metadata s on s.session_id=m.session_id
               join space src on src.id=old.space_id join space dst on dst.id=s.space_id
               where c.id=old.draft_id and c.user_id=old.created_by and m.id=new.exchange_id
                 and old.id=any(m.file_ids) and m.generation=c.generation
                 and s.session_id=new.session_id and s.space_id=new.space_id and s.user_id=c.user_id
                 and s.deletion_id is null and src.organization_id=dst.organization_id
                 and (src.id=dst.id or (dst.kind='project' and dst.parent_id=src.id and src.id=new.quota_owner))
                 and (c.session_id=s.session_id or c.agent_instance_id=s.agent_instance_id)
           ) then return new; end if;
        raise exception 'document placement is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;

create function check_draft_upload() returns trigger language plpgsql as $$
begin
    if tg_op='UPDATE' and (old.draft_id,old.draft_generation,old.draft_revision) is distinct from (new.draft_id,new.draft_generation,new.draft_revision) then
        raise exception 'immutable draft destination' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    -- ON DELETE SET NULL detaches a terminal receipt after its parent or
    -- generation has gone away. No destination is being claimed in this case.
    if tg_op='UPDATE' and old.target_document_id is not null
       and new.target_document_id is null and new.status<>'pending' then return new; end if;
    if new.draft_id is not null and not exists (
        select 1 from composer_draft c left join agent_instance a using(agent_instance_id)
        left join session_metadata s on s.session_id=c.session_id
        where c.id=new.draft_id and c.user_id=new.actor and c.generation=new.draft_generation
          and coalesce(a.space_id,s.space_id)=new.space_id
          and (new.target_document_id is null or exists(select from document d
              where d.id=new.target_document_id and d.draft_id=c.id and d.created_by=c.user_id))
    ) then raise exception 'invalid draft destination' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME; end if;
    return new;
end $$;
create trigger draft_upload_valid before insert or update of draft_id,draft_generation,draft_revision,target_document_id on document_upload
    for each row execute function check_draft_upload();
comment on trigger draft_upload_valid on document_upload is 'assertion: consistency - private upload destination';

-- Retire omitted files immediately. Existing workers wait for uncertain object
-- writes and active processing before physically purging the bytes.
create function discard_draft_files() returns trigger language plpgsql as $$
declare kept uuid[] := case when tg_op='DELETE' then '{}'::uuid[] else new.file_ids end;
begin
    update document_upload set status='failed',error_code='draft_discarded',completed_at=clock_timestamp()
      where draft_id=old.id and status='pending' and not (id=any(kept));
    with retired as (
        insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,private_draft)
        select gen_random_uuid(),d.id,'document',d.space_id,s.organization_id,old.user_id,now(),now(),true
        from document d join space s on s.id=d.space_id
        where d.draft_id=old.id and d.deletion_id is null and not (d.id=any(kept))
        returning id,target_id
    )
    update document d set deletion_id=r.id,purge_after=clock_timestamp() from retired r where d.id=r.target_id;
    return null;
end $$;
create trigger draft_cleanup after delete or update of file_ids on composer_draft
    for each row execute function discard_draft_files();
comment on trigger draft_cleanup on composer_draft is 'effect: retire private files removed from the composer';
create function retire_session_drafts() returns trigger language plpgsql as $$
begin
    if tg_table_name='session_metadata' then
        delete from composer_draft where session_id=new.session_id;
    else
        delete from composer_draft c using session_metadata s
        where c.session_id=s.session_id and s.agent_instance_id=old.agent_instance_id
          and (tg_op='DELETE' or s.agent_configuration_revision<>new.configuration_revision);
    end if;
    return null;
end $$;
create trigger session_draft_cleanup after update of deletion_id on session_metadata
    for each row when (new.deletion_id is not null) execute function retire_session_drafts();
comment on trigger session_draft_cleanup on session_metadata is 'effect: retire drafts of deleted conversations';
create trigger agent_draft_cleanup after delete or update of configuration_revision on agent_instance
    for each row execute function retire_session_drafts();
comment on trigger agent_draft_cleanup on agent_instance is 'effect: retire drafts of permanently incompatible conversations';
create or replace view cp_read.document_visibility as
select d.id as document_id,d.space_id,d.folder_id,d.session_id as conversation_id,sm.user_id as conversation_owner,
       g.id as generation_id,g.vector_ordinals,d.name,d.sha256 as source_revision,
       cardinality(f.rejection_reasons)=0 as visible,f.rejection_reasons,d.mime,d.created_at
from document_current d join space s on s.id=d.space_id
left join session_metadata sm on sm.session_id=d.session_id and sm.space_id=d.space_id
left join generation g on g.id=d.published_generation
cross join lateral (select array_remove(array[
    case when d.deletion_id is not null then 'document_deleted' end,
    case when s.deletion_id is not null then 'space_deleted' end,
    case when not d.retrievable or d.purpose<>'source' then 'not_retrievable' end,
    case when d.retrievable_pending is distinct from false then 'retrievable_pending' end,
    case when g.id is null then 'not_published' end,
    case when d.session_id is not null and (sm.session_id is null or sm.deletion_id is not null)
        then 'conversation_unavailable' end]::text[],null) as rejection_reasons) f where d.draft_id is null;
-- document_id identifies candidates; space/folder/conversation facts constrain the request.
-- conversation_owner binds attachments to the person; generation_id/vector_ordinals fence chunks.
-- name/source_revision are the existing tabular result fields. visible is the sole lifecycle
-- and publication predicate. rejection_reasons preserves aggregate diagnostics without Python policy.
-- mime/created_at are document-tree display columns.

create or replace view cp_read.published_artifact as
select d.id as document_id,a.path,a.size,a.sha256,g.prefix from document d
join generation g on g.id=d.published_generation join artifact a on a.generation_id=g.id
where d.purpose='source' and d.draft_id is null;
-- document_id/path select the requested published artifact; prefix locates it, size/sha256 verify it.
