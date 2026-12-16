-- Retained preparation is not an execution requirement while its capability is inactive.
-- Keep the common projection used by admission, listing, home and publication.
create or replace function agent_readiness(agent uuid, revision bigint)
returns table (preparation_state text, preparation_error text) language sql stable as $$
    with active as (
        select p.state, p.error, p.created_at
        from capability_preparation p
        join agent_instance a on a.agent_instance_id = p.agent_instance_id
        where p.agent_instance_id = agent and p.configuration_revision = revision
            and a.tuning -> 'selected_capability_ids' ? p.capability_id
    )
    select case
            when exists(select 1 from active where state = 'failed') then 'failed'
            when exists(select 1 from active where state = 'pending') then 'pending'
            else 'ready' end,
        (select error from active where state = 'failed' order by created_at limit 1)
$$;
