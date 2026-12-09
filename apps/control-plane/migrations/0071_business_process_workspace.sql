-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- One adopted framework per project. References preserve provenance, not access.
set local lock_timeout = '5s';
create table business_process_workspace (
    space_id uuid primary key references space(id) on delete cascade,
    request_id uuid not null,
    request jsonb not null,
    definition jsonb not null check(jsonb_typeof(definition)='object'),
    framework_source jsonb not null check(jsonb_typeof(framework_source)='object'),
    source_content_md text not null,
    revision integer not null default 1 check(revision>0),
    state jsonb not null check(jsonb_typeof(state)='object'),
    folders jsonb not null check(jsonb_typeof(folders)='array'),
    pages jsonb not null check(jsonb_typeof(pages)='array'),
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp()
);
create table business_process_workspace_decision (
    id uuid primary key,
    space_id uuid not null references business_process_workspace(space_id) on delete cascade,
    request_id uuid not null,
    request jsonb not null,
    title text not null check(char_length(title) between 1 and 200 and btrim(title)<>''),
    outcome text not null check(char_length(outcome) between 1 and 200 and btrim(outcome)<>''),
    comment text not null check(char_length(comment)<=10000),
    contexts text[] not null,
    evidence jsonb not null check(jsonb_typeof(evidence)='array'),
    actor_user_id text not null,
    decided_at timestamptz not null default clock_timestamp(),
    workspace_revision integer not null check(workspace_revision>0),
    snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
    unique(space_id,request_id)
);
create index business_process_workspace_decisions on business_process_workspace_decision(space_id,decided_at,id);
create function protect_business_process_workspace() returns trigger language plpgsql as $$
begin
    if tg_table_name='business_process_workspace_decision' then
        raise exception 'workspace decision is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    if (new.space_id,new.request_id,new.request,new.definition,new.framework_source,new.source_content_md,new.folders,new.pages,new.created_by,new.created_at)
       is distinct from (old.space_id,old.request_id,old.request,old.definition,old.framework_source,old.source_content_md,old.folders,old.pages,old.created_by,old.created_at)
       or new.revision<>old.revision+1 then
        raise exception 'workspace provenance is immutable; updates increment revision' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger business_process_workspace_immutable before update on business_process_workspace
    for each row execute function protect_business_process_workspace();
create trigger business_process_workspace_decision_immutable before update on business_process_workspace_decision
    for each row execute function protect_business_process_workspace();
comment on trigger business_process_workspace_immutable on business_process_workspace is
    'assertion: immutability - adopted framework and mappings remain unchanged; revision advances';
comment on trigger business_process_workspace_decision_immutable on business_process_workspace_decision is
    'assertion: immutability - authenticated workspace decisions cannot be rewritten';
