-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Activities nest (two levels below a phase) and a phase without activities is worked
-- on itself (arc42 06 § Business processes). Phase, checkpoint and activity keys are
-- unique across a process, so an instance maps each phase or activity to its folders
-- and Wiki page in one `work` map: a phase's folder gains the inputs and deliverables
-- folders of a leaf when it has no activities, a parent activity keeps its folder only.
-- The `phases` and `activities` maps merge into it unchanged; their keys never
-- collide, since a process holding both a phase and an activity of one key no longer
-- reads. A row already merged is left as it is. The `context` of stored texts becomes
-- `guidance` at schema initialization (control-plane `process::upgrade`), which keeps
-- their comments.
set local lock_timeout = '5s';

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
