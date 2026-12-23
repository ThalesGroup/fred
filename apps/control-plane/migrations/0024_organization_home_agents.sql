-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Ordinary organization agents share the existing home presentation contract.
create or replace function protect_organization_home_agent() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from agent_instance a join space s on s.id=a.space_id
        where a.agent_instance_id=new.agent_instance_id and s.organization_id=new.organization_id
        and s.kind in ('organization', 'team', 'project') and a.platform_role is null) then
        raise exception 'home agent must be an ordinary agent in a shared space of the organization'
            using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
comment on trigger organization_home_agent_placement on organization_home_agent is
    'assertion: consistency - home agents are ordinary agents in shared spaces of the same organization';
