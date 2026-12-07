-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A new identity on each adoption prevents stale clients from writing after reset.
set local lock_timeout = '5s';
alter table business_process_workspace add column instance_id uuid not null default gen_random_uuid();
create or replace function protect_business_process_workspace() returns trigger language plpgsql as $$
begin
    if tg_table_name='business_process_workspace_decision' then
        raise exception 'workspace decision is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    if (new.space_id,new.instance_id,new.request_id,new.request,new.created_by,new.created_at)
       is distinct from (old.space_id,old.instance_id,old.request_id,old.request,old.created_by,old.created_at)
       or new.revision<>old.revision+1 then
        raise exception 'workspace identity is immutable; updates increment revision' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
comment on trigger business_process_workspace_immutable on business_process_workspace is
    'assertion: immutability - workspace identity remains unchanged; every update advances revision';
