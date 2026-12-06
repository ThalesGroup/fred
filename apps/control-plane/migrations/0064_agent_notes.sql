-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Fresh installations only. Agent notes reuse Wiki revisions and arbitration,
-- but are not part of its tree or search. Deleting the instance deletes its notes.
set local lock_timeout = '5s';

alter table wiki_page drop constraint wiki_page_kind;
alter table wiki_page add constraint wiki_page_kind check (kind in ('page','rules','file','agent_notes'));
alter table wiki_page add column owner_agent_instance_id uuid unique;
alter table wiki_page add constraint wiki_notes_owner foreign key (owner_agent_instance_id,space_id)
    references agent_instance(agent_instance_id,space_id) on delete cascade;
alter table wiki_page add constraint wiki_notes_shape check (
    (kind='agent_notes') = (owner_agent_instance_id is not null)
    and (kind<>'agent_notes' or (parent_page_id is null and title='Notes')));
drop index wiki_sibling_title;
create unique index wiki_sibling_title on wiki_page(space_id,parent_page_id,wiki_title_key(title))
    nulls not distinct where kind<>'agent_notes';

alter table wiki_revision drop constraint wiki_revision_entry;
alter table wiki_revision add constraint wiki_revision_entry check (
    entry_kind in ('page','rules','file','agent_notes')
    and (entry_kind='file') = (document_id is not null)
    and (document_id is null or (document_id=revision_id and content_md='')));
alter table wiki_revision drop constraint wiki_revision_shape;
alter table wiki_revision add constraint wiki_revision_shape check (
    (status='proposed' or page_id is not null)
    and (status='proposed' or session_id is null)
    and (status<>'proposed' or reviewed_at is null)
    and (status<>'proposed' or page_id is not null or proposed_title is not null)
    -- An empty notes document has no artificial initial revision.
    and (status<>'proposed' or page_id is null or base_revision_id is not null or entry_kind='agent_notes')
    and (proposed_parent_page_id is null or proposed_title is not null)
    and (entry_kind<>'rules' or status<>'proposed')
    and (entry_kind<>'file' or status<>'superseded')
    and (session_id is null or agent_instance_id is not null)
    and ((agent_instance_id is null) = (agent_name is null)));
alter table wiki_revision add constraint wiki_notes_revision check (entry_kind<>'agent_notes' or
    (page_id is not null and proposed_title is null and proposed_parent_page_id is null
     and char_length(content_md)<=4000));

-- Ownership is immutable even before the first publication. A draft's agent may
-- only propose to its own notes; ordinary Wiki provenance remains unrestricted.
create function protect_wiki_notes() returns trigger language plpgsql as $$
begin
    if tg_table_name='wiki_page' then
        if (new.owner_agent_instance_id,new.kind,new.space_id) is distinct from
           (old.owner_agent_instance_id,old.kind,old.space_id)
           and (old.kind='agent_notes' or new.kind='agent_notes') then
            raise exception 'agent notes ownership is immutable' using errcode='23514',
                constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif new.entry_kind='agent_notes' and new.agent_instance_id is not null and not exists (
        select 1 from wiki_page p where p.page_id=new.page_id
        and p.owner_agent_instance_id=new.agent_instance_id and p.space_id=new.space_id) then
        raise exception 'an agent proposes only to its own notes' using errcode='23514',
            constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger wiki_notes_owner_immutable before update on wiki_page
    for each row execute function protect_wiki_notes();
create trigger wiki_notes_agent before insert on wiki_revision
    for each row execute function protect_wiki_notes();
comment on trigger wiki_notes_owner_immutable on wiki_page is
    'assertion: immutability - an agent notes document keeps its instance and space';
comment on trigger wiki_notes_agent on wiki_revision is
    'assertion: consistency - an agent proposes only to its own notes';
