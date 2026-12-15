-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Activities nest (two levels below a phase) and a phase without activities is worked
-- on itself (arc42 06 § Business processes). Phase, checkpoint and activity keys are
-- unique across a process, so an instance maps each phase or activity to its folders
-- and Wiki page in one `work` map: a phase's folder gains the inputs and deliverables
-- folders of a leaf when it has no activities, a parent activity keeps its folder only.
-- The `phases` and `activities` maps merge into it unchanged. The earlier format let
-- an activity share a phase's key; the parser now refuses such a text. No stored
-- process holds one: business processes were not released before this format, and the
-- development databases were checked (definitions with every version, instances'
-- applied and draft texts), so no key is renamed here. Should a map pair still share a
-- key, the merge stops with an error instead of keeping one entry over the other. A
-- row already merged is left as it is. The `context` of stored texts becomes
-- `guidance` at schema initialization (control-plane `process::upgrade`), which keeps
-- their comments.
set local lock_timeout = '5s';

do $$
begin
    if exists (
        select 1
        from process_instance i
        cross join lateral (values (i.folders), (i.wiki_pages)) as m(map)
        cross join lateral (
            select key from jsonb_object_keys(coalesce(m.map -> 'phases', '{}'::jsonb)) key
            union all
            select key from jsonb_object_keys(coalesce(m.map -> 'activities', '{}'::jsonb)) key
            union all
            select key from jsonb_object_keys(coalesce(m.map -> 'work', '{}'::jsonb)) key
        ) k
        where m.map ?| array['phases', 'activities']
        group by i.space_id, m.map, k.key
        having count(*) > 1
    ) then
        raise exception 'a process instance maps two of its phases and activities under one key: rename one in its process, then migrate';
    end if;
end $$;

update process_instance set folders = (folders - 'phases' - 'activities')
    || jsonb_build_object('work',
        coalesce(folders -> 'work', '{}'::jsonb)
        || coalesce((select jsonb_object_agg(key, jsonb_build_object('folder_id', value))
                     from jsonb_each(folders -> 'phases')), '{}'::jsonb)
        || coalesce(folders -> 'activities', '{}'::jsonb))
where folders ?| array['phases', 'activities'];

update process_instance set wiki_pages = (wiki_pages - 'phases' - 'activities')
    || jsonb_build_object('work',
        coalesce(wiki_pages -> 'work', '{}'::jsonb)
        || coalesce(wiki_pages -> 'phases', '{}'::jsonb)
        || coalesce(wiki_pages -> 'activities', '{}'::jsonb))
where wiki_pages ?| array['phases', 'activities'];
