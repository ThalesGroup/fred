-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A project uses its own agents plus the team agents it has added. A link names
-- an agent of the project's direct parent team: the two composite keys pin both
-- the project's placement and the agent's space to `team_space_id`. Removing the
-- link, the project or the agent never touches the other side.
set local lock_timeout = '5s';

alter table space add constraint space_id_parent_key unique (id, parent_id);

create table project_team_agent (
    project_space_id uuid not null,
    team_space_id uuid not null,
    agent_instance_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (project_space_id, agent_instance_id),
    foreign key (project_space_id, team_space_id)
        references space (id, parent_id) on delete cascade,
    foreign key (agent_instance_id, team_space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade
);
create index project_team_agent_instance on project_team_agent (agent_instance_id);

-- Keep what projects already use: every team agent with a conversation in the
-- project, including delegated ones, and every team agent the project's applied
-- process names (`team/<logical_name>`).
insert into project_team_agent (project_space_id, team_space_id, agent_instance_id)
select distinct p.id, p.parent_id, a.agent_instance_id
from space p
join agent_instance a on a.space_id = p.parent_id and a.platform_role is null
where p.kind = 'project'
    and (
        exists (
            select 1 from session_metadata sm
            where sm.space_id = p.id and sm.agent_instance_id = a.agent_instance_id
                and sm.deletion_id is null
        )
        or exists (
            select 1 from process_instance pi
            where pi.space_id = p.id
                and pi.applied_yaml ~ ('(^|[^a-z0-9_/-])team/' || a.logical_name || '($|[^a-z0-9_-])')
        )
    );
