-- Required activation belongs to the existing organization authorization lifecycle.
-- Deleting an authorization also forgets auto-add; a new grant starts opt-in.
alter table organization_capability add column auto_add boolean not null default false;

-- Selection is supplied by Control Plane's single offer policy. SQL only aggregates
-- preparations; publication retains the manual-only two-argument entry point.
create function agent_readiness(agent uuid, revision bigint, selected jsonb)
returns table (preparation_state text, preparation_error text) language sql stable as $$
    with active as (
        select state, error, created_at from capability_preparation
        where agent_instance_id=agent and configuration_revision=revision
            and selected ? capability_id
    )
    select case
        when exists(select 1 from active where state='failed') then 'failed'
        when exists(select 1 from active where state='pending') then 'pending'
        else 'ready' end,
        (select error from active where state='failed' order by created_at limit 1)
$$;
create or replace function agent_readiness(agent uuid, revision bigint)
returns table (preparation_state text, preparation_error text) language sql stable as $$
    select * from agent_readiness(agent, revision,
        (select tuning->'selected_capability_ids' from agent_instance where agent_instance_id=agent))
$$;
