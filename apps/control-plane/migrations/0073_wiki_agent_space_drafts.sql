-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Fresh Weaver initialization only. An agent of a parent space runs in its
-- conversation's space (a team agent in a project). Its Wiki drafts may target the
-- conversation's space or the agent's own space; Control Plane checks the same two
-- spaces before writing. A Wiki file still copies an output of that conversation,
-- which lives in the conversation's space. Otherwise unchanged from 0045, and the
-- session association (0065) also bounds the agent to the conversation's ancestors.
set local lock_timeout = '5s';

-- A draft from a project conversation can now sit in its team's Wiki: it keeps its
-- conversation (deleted with it) without sharing its space. The trigger below
-- bounds the space to the conversation's or its agent's.
alter table wiki_revision drop constraint wiki_revision_draft,
    add constraint wiki_revision_draft foreign key (session_id)
        references session_metadata (session_id) on delete cascade;

create or replace function protect_wiki_revision() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        -- Agent provenance and file bytes come only from a conversation: such a proposal,
        -- even a person's own, is born a draft and a person's own is detached at once.
        if new.session_id is null and (new.agent_instance_id is not null or new.document_id is not null) then
            raise exception 'agent provenance and Wiki files come from a conversation' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- A draft carries its live conversation's owner and agent, as the person saw it.
        -- That conversation is this space's, or its agent is: a team agent run in a
        -- project proposes to the project's Wiki and, on request, to its team's.
        if new.session_id is not null and not exists(select 1 from session_metadata m
            where m.session_id = new.session_id and new.space_id in (m.space_id, m.agent_space_id)
            and m.user_id = new.author_user_id and m.deletion_id is null
            and m.agent_instance_id = new.agent_instance_id and m.agent_display_name = new.agent_name) then
            raise exception 'a draft belongs to its author''s live conversation' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- A file revision owns one live Wiki copy of the same space, holding exactly the
        -- current bytes of an output of its conversation, stored in the conversation's space.
        if new.document_id is not null and new.source_writable_document_id is null and new.source_workspace_path is null and not exists(select 1 from document d
            join document_content c on c.id = d.current_content_id
            join session_metadata m on m.session_id = new.session_id
            join document o on o.session_id = new.session_id and o.space_id = m.space_id
                and o.purpose in ('output','source') and o.deletion_id is null
            join document_content oc on oc.id = o.current_content_id
            where d.id = new.document_id and d.space_id = new.space_id and d.purpose = 'wiki'
            and d.deletion_id is null and (oc.size, oc.sha256, oc.mime) = (c.size, c.sha256, c.mime)) then
            raise exception 'a file revision owns a live Wiki copy of its conversation''s output' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- The capability's storage is private. Control Plane verifies the person's
        -- authenticated export before reservation; SQL retains its opaque identity
        -- and requires the same verified Markdown bytes in the completed receipt.
        if (new.source_writable_document_id is not null or new.source_workspace_path is not null) and (
            new.proposed_parent_page_id is null or new.page_id is not null
            or not exists(select 1 from document d
                join document_content c on c.id = d.current_content_id
                join document_upload u on u.id = d.id
                where d.id = new.document_id and d.space_id = new.space_id
                and d.purpose = 'wiki' and d.deletion_id is null
                and (new.source_writable_document_id is null or c.mime in ('text/markdown','application/vnd.openxmlformats-officedocument.wordprocessingml.document')) and u.purpose = 'wiki'
                and u.status = 'stored' and not u.put_pending
                and u.actor = new.author_user_id and u.space_id = new.space_id
                and u.target_document_id = d.id and u.content_id = c.id
                and u.request_fingerprint is not null
                and (u.size,u.sha256,u.mime,u.object_key) = (c.size,c.sha256,c.mime,c.object_key))) then
            raise exception 'an exported document proposal owns a verified copy under a page' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        return new;
    end if;
    if (new.revision_id, new.space_id, new.entry_kind, new.content_md, new.document_id,
        new.author_user_id, new.agent_instance_id, new.agent_name, new.created_at,
        new.base_revision_id, new.proposed_title, new.source_writable_document_id, new.source_workspace_path)
       is distinct from
       (old.revision_id, old.space_id, old.entry_kind, old.content_md, old.document_id,
        old.author_user_id, old.agent_instance_id, old.agent_name, old.created_at,
        old.base_revision_id, old.proposed_title, old.source_writable_document_id, old.source_workspace_path)
       -- Only acceptance releases the proposed destination; content and provenance stay immutable.
       or (new.proposed_parent_page_id is distinct from old.proposed_parent_page_id
           and not (old.status = 'proposed' and new.status = 'published'
               and new.proposed_parent_page_id is null))
       or (old.page_id is not null and new.page_id is distinct from old.page_id)
       -- Confirmation only detaches a draft from its conversation.
       or (new.session_id is distinct from old.session_id and new.session_id is not null)
       or ((new.reviewed_at, new.reviewed_by) is distinct from (old.reviewed_at, old.reviewed_by)
           and old.status <> 'proposed')
       or (new.status <> old.status and not
           ((old.status = 'proposed' and new.status = 'published')
             or (old.status = 'published' and new.status = 'superseded'))) then
        raise exception 'wiki revision content and provenance are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

-- A conversation runs its agent in the agent's own space or in a space below it:
-- the agent belongs to the conversation space, its parent or its organization.
-- Wiki drafts above trust agent_space_id, so a sibling space must not reach it.
create or replace function protect_session_association() returns trigger language plpgsql as $$
declare
    deployment uuid;
    agent_organization uuid;
    chat_organization uuid;
    agent_template uuid;
    agent_runtime text;
    chat_parent uuid;
begin
    if tg_op = 'INSERT' then
        -- Hold the association's sources through commit, including against concurrent purge.
        select a.space_id, sa.organization_id, sc.organization_id, a.template_id, a.source_runtime_id,
            sc.parent_id
            into deployment, agent_organization, chat_organization, agent_template, agent_runtime,
                chat_parent
            from agent_instance a
            join space sa on sa.id = a.space_id
            join space sc on sc.id = new.space_id
            where a.agent_instance_id = new.agent_instance_id
            for key share of a, sa, sc;
        if not found then
            raise exception 'conversation requires an existing agent and conversation space' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.agent_space_id is not null and new.agent_space_id <> deployment)
            or agent_organization <> chat_organization
            or (deployment not in (new.space_id, chat_organization)
                and deployment is distinct from chat_parent)
            or new.template_id <> agent_template or new.runtime_id <> agent_runtime then
            raise exception 'conversation agent association is inconsistent' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        new.agent_space_id := deployment;
    elsif (new.session_id, new.space_id, new.user_id, new.agent_instance_id,
            new.agent_space_id, new.template_id, new.runtime_id,
            new.parent_session_id, new.parent_exchange_id)
        is distinct from
          (old.session_id, old.space_id, old.user_id, old.agent_instance_id,
            old.agent_space_id, old.template_id, old.runtime_id,
            old.parent_session_id, old.parent_exchange_id) then
        raise exception 'conversation ownership and agent association are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
