-- Common organization activation replaces the former permission stores.
-- Fresh installation only; no backfill or compatibility authority.

-- An identity projection only; executable definitions remain owned by their pods.
-- Discovery must include templates without capabilities and retain withdrawn identities.
create table agent_template_offer (
    supports_capabilities boolean not null default false,
    default_capability_ids text[] not null default '{}' check(cardinality(default_capability_ids)<=4096),
    runtime_id text not null references runtime_catalog(runtime_id),
    source_agent_id text not null check (source_agent_id <> '' and source_agent_id = btrim(source_agent_id)),
    advertised boolean not null default false,
    primary key (runtime_id, source_agent_id)
);
comment on table agent_template_offer is 'platform';

create table organization_resource_activation (
    id uuid primary key,
    organization_id uuid not null references space(id) on delete cascade,
    enabled boolean not null default false,
    team_scope text not null default 'selected' check (team_scope in ('all', 'selected')),
    personal_enabled boolean not null default false,
    revision bigint not null default 1 check (revision > 0),
    updated_by text not null check (updated_by <> '' and updated_by = btrim(updated_by)),
    updated_at timestamptz not null default clock_timestamp(),
    capability_source_id text,
    capability_id text,
    model_source_id text collate "C",
    upstream_model_id text collate "C",
    template_runtime_id text,
    template_source_agent_id text,
    constraint resource_activation_one_target check (
        num_nonnulls(capability_id, upstream_model_id, template_source_agent_id) = 1
    ),
    foreign key (capability_source_id, capability_id)
        references capability_offer(source_id, capability_id) match full on delete cascade,
    foreign key (model_source_id, upstream_model_id)
        references model_offer(source_id, upstream_model_id) match full on delete cascade,
    foreign key (organization_id, model_source_id)
        references organization_model_source(organization_id, source_id) on delete cascade,
    foreign key (template_runtime_id, template_source_agent_id)
        references agent_template_offer(runtime_id, source_agent_id) match full on delete cascade,
    unique (id, organization_id),
    unique (organization_id, capability_source_id, capability_id),
    unique (organization_id, model_source_id, upstream_model_id),
    unique (organization_id, template_runtime_id, template_source_agent_id)
);
comment on table organization_resource_activation is 'configuration';
comment on column organization_resource_activation.personal_enabled is
    'Explicit permission for the personal-space class; never inherited from team membership. Disabled activation overrides this setting.';
comment on column organization_resource_activation.team_scope is
    'All includes future teams; selected uses the explicit team set. Projects follow their parent team. Local restrictions can only narrow.';

create trigger resource_activation_organization before insert or update of organization_id
    on organization_resource_activation for each row execute function require_organization_space();
comment on trigger resource_activation_organization on organization_resource_activation is
    'assertion: consistency - resource activation belongs to an organization';

-- Reuse the existing ownership check for applications, MCP connections and KB types.
-- Their owning rows remain the only ownership facts; do not copy them onto offers.
create or replace function require_owned_offer_permission_scope() returns trigger language plpgsql as $$
declare target uuid; owner uuid; source text;
begin
    if tg_table_name='organization_resource_activation' then
        target:=new.organization_id; source:=new.capability_source_id;
    else
        select organization_id into target from space where id=new.space_id;
        source:=new.source_id;
    end if;
    select coalesce(a.organization_id,s.organization_id,k.organization_id) into owner
    from capability_offer o
    left join application a on a.id=o.application_id
    left join mcp_connection c on c.id=o.connection_id
    left join space s on s.id=c.space_id
    left join kb_service k on k.runtime_id=o.source_id
    where o.source_id=source and o.capability_id=new.capability_id;
    if owner is not null and owner<>target then
        raise exception 'offer permission outside owning organization' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger resource_activation_owned_offer_scope before insert or update
    on organization_resource_activation for each row execute function require_owned_offer_permission_scope();
comment on trigger resource_activation_owned_offer_scope on organization_resource_activation is
    'assertion: consistency - owned offer activation stays in its organization';

create function preserve_resource_activation_identity() returns trigger language plpgsql as $$
begin
    if (new.id,new.organization_id,new.capability_source_id,new.capability_id,
        new.model_source_id,new.upstream_model_id,new.template_runtime_id,new.template_source_agent_id)
        is distinct from
       (old.id,old.organization_id,old.capability_source_id,old.capability_id,
        old.model_source_id,old.upstream_model_id,old.template_runtime_id,old.template_source_agent_id) then
        raise exception 'resource activation identity and target are immutable'
            using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger resource_activation_identity before update on organization_resource_activation
    for each row execute function preserve_resource_activation_identity();
comment on trigger resource_activation_identity on organization_resource_activation is
    'assertion: immutability - activation identity, organization and typed target';

create table organization_resource_activation_team (
    activation_id uuid not null,
    organization_id uuid not null,
    team_id uuid not null,
    primary key (activation_id, team_id),
    foreign key (activation_id, organization_id)
        references organization_resource_activation(id, organization_id) on delete cascade,
    foreign key (team_id, organization_id)
        references space(id, organization_id) on delete cascade
);
comment on table organization_resource_activation_team is 'configuration';
-- Reverse lookup for team deletion; activation reads use the primary key.
create index resource_activation_team_space on organization_resource_activation_team(team_id, organization_id);

create function require_resource_activation_team() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id=new.team_id and kind='team' and deletion_id is null) then
        raise exception 'resource activation requires an active team'
            using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger resource_activation_team_kind before insert or update on organization_resource_activation_team
    for each row execute function require_resource_activation_team();
comment on trigger resource_activation_team_kind on organization_resource_activation_team is
    'assertion: consistency - activation selection names an active team, never a project or personal space';

-- Capability settings do not grant access. Revocation clears automatic selection.
create table organization_capability_setting (
    organization_id uuid not null references space(id) on delete cascade,
    source_id text not null,
    capability_id text not null,
    auto_add boolean not null default false,
    primary key(organization_id,source_id,capability_id),
    foreign key(organization_id,source_id,capability_id)
        references organization_resource_activation(organization_id,capability_source_id,capability_id) on delete cascade
);
comment on table organization_capability_setting is 'configuration';

-- Keep slot references typed, deferred and restricted to enabled model decisions.
-- The constant generated column makes the enabled invariant a foreign-key fact.
alter table organization_resource_activation add unique(organization_id,model_source_id,upstream_model_id,enabled);
alter table organization_model_policy add column activation_enabled boolean generated always as (true) stored;
do $$
declare item record; slot text;
begin
    for item in select conname from pg_constraint where conrelid='organization_model_policy'::regclass
        and confrelid='organization_model_permission'::regclass loop
        execute format('alter table organization_model_policy drop constraint %I',item.conname);
    end loop;
    foreach slot in array array['default','fallback','title','embedding','vision','creation_assistant','transcription','reranker'] loop
        execute format('alter table organization_model_policy add constraint %I foreign key(organization_id,%I,%I,activation_enabled) references organization_resource_activation(organization_id,model_source_id,upstream_model_id,enabled) deferrable initially deferred',
            'model_policy_'||slot||'_activation',slot||'_source_id',slot||'_upstream_model_id');
    end loop;
end $$;
drop table organization_model_scope;
drop function require_model_scope_team();
drop table organization_model_permission;
drop table organization_capability;
drop table agent_template_policy;

-- Template discovery owns default dependencies; capability inventory owns compatibility only.
alter table runtime_template_capability drop column default_selected;
