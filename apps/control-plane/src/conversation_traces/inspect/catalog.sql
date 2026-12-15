-- One projection owns visibility and diagnostics for every inspection query.
with owners as (
    select m.*, sp.name as team_name, sp.kind as space_kind, sp.kind = 'personal' as personal_space,
        u.username, nullif(concat_ws(' ', u.first_name, u.last_name), '') as user_display_name,
        u.first_name as user_first_name, u.email as user_email,
        c.cutoff, c.version as consent_version, c.incidents,
        c.title as consent_title, c.updated_at as consent_updated_at, a.description as agent_description
    from session_metadata m
    join space sp on sp.id = m.space_id
    join space org on org.id = sp.organization_id
    left join user_identity u on u.id::text = m.user_id
    left join agent_instance a on a.agent_instance_id = m.agent_instance_id
        and exists(select 1 from space asp where asp.id = a.space_id
            and asp.organization_id = $1 and asp.deletion_id is null)
    left join conversation_trace_consent c on c.session_id = m.session_id
        and c.expires_at > statement_timestamp()
    where sp.organization_id = $1 and ($2::uuid is null or m.session_id = $2)
        and m.deletion_id is null and sp.deletion_id is null and org.deletion_id is null
), captures as (
    select t.* from conversation_trace t join owners o using (session_id)
    where not t.retired and t.expires_at > statement_timestamp()
), segments as (
    select g.* from conversation_trace_segment g join captures t on t.id = g.capture_id
    where not coalesce((g.facts->>'discarded')::boolean, false)
), incidents as (
    select o.session_id, i->'cutoff'->>'exchange_id' as exchange_id,
        (i->'cutoff'->>'started_at')::timestamptz as started_at,
        (i->'cutoff'->>'first_rank')::integer as history_rank,
        (i->'cutoff'->>'turn_number')::bigint as turn_number,
        'failed'::text as outcome, null::text as chat_stream_end,
        case when coalesce((i->>'content_policy_blocked')::boolean, false)
            then 'content_policy_blocked' else i->>'failure_category' end as failure_category,
        i->>'support_error_ref' as support_error_ref,
        case when coalesce((i->>'content_policy_blocked')::boolean, false)
            and i->>'failure_category' = 'http_400' then 400 end as http_status,
        'history_only'::text as availability, false as in_progress
    from owners o cross join lateral jsonb_array_elements(coalesce(o.incidents, '[]')) i
), policy_incidents as (
    select session_id, exchange_id, array_agg(support_error_ref) as refs
    from incidents where failure_category = 'content_policy_blocked'
    group by session_id, exchange_id
), segment_results as (
    select distinct on (capture_id) * from segments
    order by capture_id, case when facts->>'outcome' in ('completed', 'failed') then 0 else 1 end,
        case when facts->>'outcome' in ('completed', 'failed') then started_at end,
        started_at desc, id desc
), evidence as (
    select capture_id,
        bool_or(facts->'storage' is not null and facts->'storage' <> 'null') as present,
        bool_or(coalesce((facts->>'http_incomplete')::boolean, false)
            or (facts->'degradation' is not null and facts->'degradation' <> 'null')) as partial
    from segments group by capture_id
), captured as (
    select t.session_id, t.exchange_id, t.started_at, t.history_rank,
        (g.facts->>'turn_number')::bigint as turn_number,
        coalesce(g.facts->>'outcome', 'unknown') as outcome,
        g.facts->>'chat_stream_end' as chat_stream_end,
        case when (coalesce((g.facts->>'content_policy_blocked')::boolean, false)
            or (p.refs is not null and (g.facts->>'support_error_ref' is null or g.facts->>'support_error_ref' = any(p.refs))))
            then 'content_policy_blocked' else g.facts->>'failure_category' end as failure_category,
        g.facts->>'support_error_ref' as support_error_ref,
        case when (coalesce((g.facts->>'content_policy_blocked')::boolean, false)
            or (p.refs is not null and (g.facts->>'support_error_ref' is null or g.facts->>'support_error_ref' = any(p.refs)))) then
            case when g.facts->>'failure_category' = 'http_400' then 400
                when g.facts->>'failure_category' = 'http_other_4xx'
                    and g.complete and g.facts->'storage' is not null
                    and not coalesce((g.facts->>'http_incomplete')::boolean, false)
                    and not coalesce((g.facts->>'evidence_pending')::boolean, false)
                    then (select case when min((a->>'status')::int) = 422
                        and max((a->>'status')::int) = 422 then 422 end
                        from jsonb_array_elements(coalesce(g.facts->'http_attempts', '[]')) a
                        where a->>'model' is not null and a->>'tool_ref' is null
                            and (a->>'status')::int between 401 and 499 and a->>'status' <> '429')
            end end as http_status,
        case when evidence.present then case when evidence.partial then 'partial' else 'captured' end
            else 'metadata_only' end as availability, coalesce(not g.complete, true) as in_progress
    from captures t
    left join segment_results g on g.capture_id = t.id
    left join evidence on evidence.capture_id = t.id
    left join policy_incidents p on p.session_id = t.session_id and p.exchange_id = t.exchange_id
), events as (
    select * from captured
    union all select * from incidents
), failures as (
    select session_id, exchange_id, turn_number, started_at,
        case when chat_stream_end = 'disconnected' then 'stream_interrupted'
            else coalesce(failure_category, 'failed') end as outcome, http_status
    from events where outcome = 'failed' or chat_stream_end = 'disconnected'
    union
    select t.session_id, t.exchange_id, (g.facts->>'turn_number')::bigint, t.started_at,
        case when (a->>'status')::int >= 500 then 'http_5xx'
            when a->>'status' = '429' then 'http_429'
            when a->>'status' = '400' then 'http_400'
            when (a->>'status')::int between 400 and 499 then 'http_other_4xx'
            when a->>'failure_stage' = 'response_body' then 'stream_interrupted'
            else 'timeout_or_connection' end,
        case when (a->>'status')::int between 400 and 599 then (a->>'status')::int end
    from segments g join captures t on t.id = g.capture_id
    join captured cp on cp.session_id = t.session_id and cp.exchange_id = t.exchange_id
    cross join lateral jsonb_array_elements(coalesce(g.facts->'http_attempts', '[]')) a
    where ((a->>'status')::int between 400 and 599
        and (a->>'status' not in ('400', '422') or a->>'tool_ref' is not null
            or coalesce(cp.failure_category, '') <> 'content_policy_blocked'
            or (cp.http_status is not null and (a->>'status')::int <> cp.http_status)))
        or (not coalesce((a->>'status')::int between 400 and 599, false)
            and a->>'failure_stage' in ('response_headers', 'response_body'))
), latest_events as (
    select distinct on (session_id) * from events
    order by session_id, history_rank desc, started_at desc, support_error_ref desc nulls last
), capture_counts as (
    select session_id, count(*) as recorded_turn_count from captures group by session_id
), failure_summary as (
    select session_id, max(started_at) as last_error_at,
        bool_or(outcome <> 'content_policy_blocked') as has_technical_failure,
        array_agg(distinct outcome) as outcomes,
        array_agg(distinct http_status order by http_status)
            filter(where outcome = 'content_policy_blocked') as content_policy_http_statuses
    from failures group by session_id
), event_summary as (
    select session_id, bool_or(outcome = 'failed' or chat_stream_end = 'disconnected') as has_failed_turn,
        array_agg(distinct support_error_ref) filter(where support_error_ref is not null) as support_error_refs
    from events group by session_id
), catalog as (
    select o.session_id::text, o.agent_display_name, o.agent_instance_id::text,
        case when o.cutoff is not null and o.consent_title is not distinct from o.title then o.title end as title,
        o.user_id, o.username, o.user_display_name, o.user_first_name, o.user_email, o.agent_description,
        o.space_id::text as team_id, o.team_name, o.space_kind, o.personal_space,
        case when o.cutoff is not null then 'shared' else 'masked' end as access,
        o.cutoff is not null as has_active_consent,
        coalesce(e.started_at, (o.cutoff->>'started_at')::timestamptz, o.consent_updated_at) as latest_started_at,
        coalesce(e.outcome, 'unknown') as outcome, e.chat_stream_end, e.failure_category,
        coalesce(e.availability, 'history_only') as availability, e.support_error_ref,
        coalesce(n.recorded_turn_count, 0) as recorded_turn_count,
        f.session_id is not null as has_diagnostics,
        coalesce(es.has_failed_turn, false) as has_failed_turn,
        coalesce(f.has_technical_failure, false) as has_technical_failure, f.last_error_at,
        array(select distinct state from unnest(coalesce(f.outcomes, '{}'::text[])
            || array[coalesce(e.chat_stream_end, case when e.outcome = 'unknown' and e.in_progress then 'in_progress' end,
                e.failure_category, e.outcome, 'unknown')]) state
            order by state) as outcomes,
        coalesce(f.content_policy_http_statuses, '{}'::integer[]) as content_policy_http_statuses,
        o.updated_at as owner_revision, o.consent_version, es.support_error_refs
    from owners o
    left join latest_events e on e.session_id = o.session_id
    left join capture_counts n on n.session_id = o.session_id
    left join failure_summary f on f.session_id = o.session_id
    left join event_summary es on es.session_id = o.session_id
    where e.session_id is not null or o.cutoff is not null
)
