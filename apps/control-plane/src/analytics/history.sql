-- Parameters are bound by history.rs. All dates and buckets are explicitly UTC.
, parameters as (
    select coalesce((select organization_id from space where id=$1),$1) as organization_id, $2::text as subject, $3::boolean as team, $4::timestamptz as since,
        $5::timestamptz as until, $6::date[] as excluded, $7::text as kind,
        $8::text as grouping, $9::text as bucket, $10::bigint as row_limit,
        $11::uuid[] as members, $12::bigint as days, $13::bigint as week
), facts as materialized (
    select a.* from runtime.analytics_activity a, parameters p
    where a.organization_id=p.organization_id and a.space_id in (select * from scoped) and a.kind=p.kind
        and (p.subject is null or a.user_id=p.subject)
        and a.occurred_at >= date_trunc('day',p.since,'UTC')
        and a.occurred_at < date_trunc('day',p.until,'UTC') + interval '1 day'
        and (a.occurred_at at time zone 'UTC')::date <> all(p.excluded)
), retained as materialized (
    select a.* from facts a join session_metadata s on s.session_id=a.conversation_id
    join space sp on sp.id=s.space_id, parameters p
    where s.deletion_id is null and sp.deletion_id is null
        and a.occurred_at >= p.since and a.occurred_at < p.until
), daily as materialized (
    select d.* from runtime.analytics_activity_daily d, parameters p
    where p.subject is null and d.organization_id=p.organization_id and d.space_id in (select * from scoped) and d.kind=p.kind
        and d.day >= (p.since at time zone 'UTC')::date
        and d.day <= (p.until at time zone 'UTC')::date and d.day <> all(p.excluded)
), missing_days as (
    select d.day from (select day, sum(successes::numeric+failures+cancelled+awaiting_human) as n
        from daily group by day) d
    left join (select (occurred_at at time zone 'UTC')::date as day, count(*) as n
        from facts group by 1) f using(day)
    where d.n > coalesce(f.n,0)
), availability as (
    select exists(select 1 from missing_days m, parameters p
        where m.day::timestamp at time zone 'UTC' < p.until
        and (p.grouping='time' and p.bucket='hour'
            or m.day::timestamp at time zone 'UTC' < p.since
            or (m.day+1)::timestamp at time zone 'UTC' > p.until)) as lost
), completeness as (
    -- Failure can precede terminal commit across midnight. Intersect the interval,
    -- not only the closing timestamp. Purged intervals conservatively end at UTC day end.
    select exists(
        select 1 from runtime.analytics_activity a, parameters p,
            lateral (select case when p.kind='tool' then a.earliest_failed_tool_at
                else a.earliest_failed_skill_at end as failed_at) failure
        where p.kind in ('tool','skill') and a.kind='turn'
            and a.organization_id=p.organization_id and a.space_id in (select * from scoped)
            and (p.subject is null or a.user_id=p.subject)
            and failure.failed_at<p.until and a.occurred_at>=p.since
            and exists(select 1 from generate_series(
                date_trunc('day',greatest(failure.failed_at,p.since),'UTC'),
                date_trunc('day',least(a.occurred_at,p.until-interval '1 microsecond'),'UTC'),interval '1 day') day
                where (day at time zone 'UTC')::date<>all(p.excluded))
            and (p.subject is null or exists(select 1 from session_metadata s join space sp on sp.id=s.space_id
                where s.session_id=a.conversation_id and s.deletion_id is null and sp.deletion_id is null))
        union all
        select 1 from runtime.analytics_activity_daily d, parameters p,
            lateral (select case when p.kind='tool' then d.earliest_failed_tool_at
                else d.earliest_failed_skill_at end as failed_at) failure
        where p.subject is null and p.kind in ('tool','skill') and d.kind='turn'
            and d.organization_id=p.organization_id and d.space_id in (select * from scoped)
            and failure.failed_at<p.until and (d.day+1)::timestamp at time zone 'UTC'>p.since
            and exists(select 1 from generate_series(
                date_trunc('day',greatest(failure.failed_at,p.since),'UTC'),
                date_trunc('day',least((d.day+1)::timestamp at time zone 'UTC',p.until)-interval '1 microsecond','UTC'),interval '1 day') day
                where (day at time zone 'UTC')::date<>all(p.excluded))
            and d.successes::numeric+d.failures+d.cancelled+d.awaiting_human >
                (select count(*) from runtime.analytics_activity a where a.kind='turn'
                    and a.organization_id=d.organization_id and a.space_id=d.space_id
                    and ((d.agent_instance_id is null and not a.collective_agent) or a.agent_instance_id=d.agent_instance_id)
                    and a.delegated=d.delegated
                    and a.occurred_at>=d.day::timestamp at time zone 'UTC'
                    and a.occurred_at<(d.day+1)::timestamp at time zone 'UTC')
    ) as incomplete
), observations as (
    -- Whole days use durable anonymous counts; boundary fractions use retained facts.
    select day::timestamp at time zone 'UTC' as occurred_at, space_id,
        agent_instance_id, agent_space_id, agent_name, true as collective_agent,
        tool_name, capability_id, skill_id, skill_space_id, skill_name, skill_builtin,
        true as collective_skill, skill_origin,
        successes::numeric, failures::numeric, cancelled::numeric, awaiting_human::numeric
    from daily d, parameters p
    where d.day::timestamp at time zone 'UTC' >= p.since
        and (d.day+1)::timestamp at time zone 'UTC' <= p.until
        and not (p.grouping='time' and p.bucket='hour')
    union all
    select occurred_at, space_id, agent_instance_id, agent_space_id, agent_name, collective_agent,
        tool_name, capability_id, skill_id, skill_space_id, skill_name, skill_builtin,
        collective_skill, skill_origin,
        (outcome='succeeded')::int::numeric, (outcome='failed')::int::numeric,
        (outcome='cancelled')::int::numeric, (outcome='awaiting_human')::int::numeric
    from facts a, parameters p
    where p.subject is null and a.occurred_at >= p.since and a.occurred_at < p.until
        and (p.grouping='time' and p.bucket='hour'
            or date_trunc('day',a.occurred_at,'UTC') < p.since
            or date_trunc('day',a.occurred_at,'UTC') + interval '1 day' > p.until)
    union all
    select occurred_at, space_id, agent_instance_id, agent_space_id, agent_name, collective_agent,
        tool_name, capability_id, skill_id, skill_space_id, skill_name, skill_builtin,
        collective_skill, skill_origin,
        (outcome='succeeded')::int::numeric, (outcome='failed')::int::numeric,
        (outcome='cancelled')::int::numeric, (outcome='awaiting_human')::int::numeric
    from retained, parameters p where p.subject is not null
), visible as (
    select o.*,
        p.subject is not null or (collective_agent and agent_space_id in (select * from scoped)) as show_agent,
        p.subject is not null or (collective_skill and (skill_builtin or skill_space_id in (select * from scoped))) as show_skill
    from observations o, parameters p
), agent_names as (
    select distinct on (agent_instance_id,agent_space_id) agent_instance_id,agent_space_id,agent_name
    from visible where show_agent and $8='agent'
    order by agent_instance_id,agent_space_id,occurred_at desc,agent_name
), grouped as (
    select case p.grouping
        when 'total' then jsonb_build_object('kind','total')
        when 'time' then jsonb_build_object('kind','time','start',date_trunc(p.bucket,occurred_at,'UTC'))
        when 'agent' then jsonb_build_object('kind','agent','agent_instance_id',agent_instance_id,'space_id',agent_space_id)
        when 'skill' then jsonb_build_object('kind','skill','name',skill_name)
        when 'tool' then jsonb_build_object('kind','tool','name',tool_name)
        when 'capability' then jsonb_build_object('kind','capability','name',capability_id)
        when 'space' then jsonb_build_object('kind','space','space_id',space_id)
    end as dimensions,
    sum(successes) as successes, sum(failures) as failures, sum(cancelled) as cancelled,
    sum(case when p.grouping='capability' then 0 else awaiting_human end) as awaiting_human,
    sum(case when skill_origin='user' then successes else 0 end) as user_loads,
    sum(case when skill_origin='agent' then successes else 0 end) as agent_loads
    from visible, parameters p
    where (p.grouping<>'agent' or show_agent and agent_instance_id is not null)
        and (p.grouping<>'skill' or show_skill and skill_name is not null)
        and (p.grouping<>'tool' or tool_name is not null)
        and (p.grouping<>'capability' or capability_id is not null and successes+failures+cancelled>0)
        and (p.grouping<>'space' or space_id=any(p.members))
    group by 1
), dimensions as (
    select dimensions from grouped
    union select jsonb_build_object('kind','total') from parameters where grouping='total'
    union select jsonb_build_object('kind','time','start',start)
        from parameters p, lateral generate_series(date_trunc(p.bucket,p.since,'UTC'),
            p.until - interval '1 microsecond', ('1 ' || p.bucket)::interval) start
        where p.grouping='time'
    union select jsonb_build_object('kind','space','space_id',id)
        from parameters p, lateral unnest(p.members) id where p.grouping='space'
), conversations as (
    select conversation_id, count(*)::numeric as n from retained
    where kind='turn' and not delegated and $8='total' group by conversation_id
), conversation_order as (
    select n, row_number() over(order by n) as rn, count(*) over() as population from conversations
), user_days as (
    select user_id, count(distinct (occurred_at at time zone 'UTC')::date)::numeric as n
    from retained where kind='turn' and $8='total' group by user_id
), user_order as (
    select n, row_number() over(order by n) as rn, count(*) over() as population from user_days
), capability_people as (
    select capability_id, grouping(capability_id)=1 as total,
        count(distinct agent_instance_id)::text as agents,
        count(distinct user_id)::text as users
    from retained where kind='tool' and outcome<>'awaiting_human'
    group by grouping sets ((capability_id),())
), statistics as (
    select jsonb_strip_nulls(jsonb_build_object(
        'activity.agents_used',(select count(distinct agent_instance_id)::text from retained where kind='turn'),
        'activity.active_users',(select count(*)::text from user_days),
        'activity.observed_conversations',(select count(*)::text from conversations),
        'activity.single_turn_conversations',(select count(*)::text from conversations where n=1),
        'activity.median_turns_per_conversation',(select trim_scale(avg(n))::text from conversation_order where rn in ((population+1)/2,(population+2)/2)),
        'activity.single_turn_rate',(select trim_scale(trunc(count(*) filter(where n=1)::numeric/nullif(count(*),0),6))::text from conversations),
        'activity.median_usage_days',(select trim_scale(avg(n))::text from user_order where rn in ((population+1)/2,(population+2)/2)),
        'activity.median_days_per_week',(select trim_scale(trunc(avg(n)*p.week/greatest(p.days,p.week),6))::text from user_order where rn in ((population+1)/2,(population+2)/2)),
        'activity.mean_daily_active',(select trim_scale(trunc(coalesce(sum(n),0)/nullif(p.days,0),6))::text from user_days),
        'activity.daily_usage_share',(select trim_scale(trunc(sum(n)/nullif(p.days*count(*),0),6))::text from user_days)
    )) as values from parameters p
), result as (
    select case when p.grouping='agent' then d.dimensions || jsonb_build_object('display_name',(select n.agent_name from agent_names n where n.agent_instance_id::text=d.dimensions->>'agent_instance_id' and n.agent_space_id::text=d.dimensions->>'space_id')) else d.dimensions end as dimensions,
        coalesce(g.successes,0)+coalesce(g.failures,0)+coalesce(g.cancelled,0)+coalesce(g.awaiting_human,0) as attempts,
        coalesce(g.successes,0) as successes, coalesce(g.failures,0) as failures,
        coalesce(g.cancelled,0) as cancelled, coalesce(g.awaiting_human,0) as awaiting_human,
        coalesce(g.user_loads,0) as user_loads, coalesce(g.agent_loads,0) as agent_loads
    from dimensions d left join grouped g using(dimensions), parameters p
) , selected as (
select dimensions,
    jsonb_strip_nulls(jsonb_build_object(
        'activity.completed_turns',attempts::text,
        'activity.failed_turns',failures::text,
        'activity.failure_rate',trim_scale(trunc(failures/nullif(attempts,0),6))::text,
        'tools.agents_used',coalesce((select agents from capability_people c where (p.grouping='total' and c.total) or (p.grouping='capability' and not c.total and c.capability_id=dimensions->>'name')),'0'),
        'tools.active_users',coalesce((select users from capability_people c where (p.grouping='total' and c.total) or (p.grouping='capability' and not c.total and c.capability_id=dimensions->>'name')),'0'),
        'tools.attempts',attempts::text, 'tools.successes',successes::text,
        'tools.failures',failures::text, 'tools.cancelled',cancelled::text,
        'tools.awaiting_human',awaiting_human::text,
        'tools.failure_rate',trim_scale(trunc(failures/nullif(successes+failures,0),6))::text,
        'skills.user_loads',user_loads::text,'skills.agent_loads',agent_loads::text,
        'skills.total_loads',(user_loads+agent_loads)::text
    )) || case when p.grouping='total' and p.kind='turn' then s.values else '{}'::jsonb end as values,
    a.lost
from result, parameters p, availability a, statistics s
order by case when p.grouping='time' then dimensions->>'start' end,
    case when p.kind='skill' then user_loads+agent_loads else attempts end desc,
    dimensions->>'agent_instance_id', dimensions->>'space_id', dimensions->>'name', dimensions::text
limit $10
)
-- Keep availability even when all ranked dimensions were erased or hidden.
select s.dimensions, coalesce(s.values,'{}'::jsonb) as values, a.lost, c.incomplete
from completeness c cross join availability a left join selected s on true
order by case when $8='time' then s.dimensions->>'start' end,
    case when $7='skill' then (s.values->>'skills.total_loads')::numeric
        else (s.values->>'tools.attempts')::numeric end desc,
    s.dimensions->>'agent_instance_id',s.dimensions->>'space_id',s.dimensions->>'name',s.dimensions::text
