-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Agent delegation (#3799): a delegated call runs the callee agent in its own
-- conversation, a child of the caller's conversation and exchange. Same table
-- rule as the parent identifiers: provenance only, no cascading foreign key.
-- Fresh Weaver initialization only. Deleting a parent retires its children in
-- the same transaction, each under its own session receipt.
alter table session_metadata
    add column parent_session_id uuid,
    add column parent_exchange_id text,
    add constraint session_parent_exchange check (
        (parent_session_id is null) = (parent_exchange_id is null)
        and (parent_exchange_id is null
            or char_length(parent_exchange_id) between 1 and 256)
        and parent_session_id is distinct from session_id
    );

create index session_metadata_parent on session_metadata (parent_session_id)
    where parent_session_id is not null;

-- The sidebar listing uses session_metadata_owner_activity (0001): it reads all of
-- the person's conversations in the space, so a partial copy without children would
-- only double the index writes of each turn's updated_at.

-- A child stays attached to the call that opened it: the parent link is as
-- immutable as the rest of the association (0019 otherwise unchanged).
create or replace function protect_session_association() returns trigger language plpgsql as $$
declare
    deployment uuid;
    agent_organization uuid;
    chat_organization uuid;
    agent_template uuid;
    agent_runtime text;
begin
    if tg_op = 'INSERT' then
        -- Hold the association's sources through commit, including against concurrent purge.
        select a.space_id, sa.organization_id, sc.organization_id, a.template_id, a.source_runtime_id
            into deployment, agent_organization, chat_organization, agent_template, agent_runtime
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
