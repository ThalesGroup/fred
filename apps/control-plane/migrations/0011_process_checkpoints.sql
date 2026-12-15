-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Checkpoints (arc42 06 § Business processes): a phase's `gate` becomes the decision
-- point at its exit, named, decided by a committee of roles (`by`, one role or a list)
-- and recorded by one person as Go, Go with conditions or No-Go. The decision's record
-- (day, conditions, participants, comment, minutes) is a fact of `process_instance.state`,
-- like the other decisions, and the journal keeps each one. Fresh databases only, like the
-- baseline: the rewrite below converts development data written in the unreleased `gate`
-- shape and changes nothing in an empty database.
set local lock_timeout = '5s';

alter table process_event
    drop constraint process_event_kind_check,
    add constraint process_event_kind_check check (kind in ('associated', 'applied',
        'roles_assigned', 'activity_started', 'activity_cancelled', 'activity_finished',
        'activity_validated', 'activity_reopened', 'activity_skipped', 'phase_validated',
        'phase_go', 'phase_go_with_conditions', 'phase_no_go', 'phase_skipped',
        'phase_reopened', 'process_completed', 'deliverable_linked', 'deliverable_unlinked'));

-- `gate: {type, by, criteria, requires}` becomes `checkpoint: {name, by, criteria,
-- requires}`. Every gate turns into a checkpoint, approval gates included: a phase that
-- a role validated is now decided by that role. The unreleased formalism was only
-- written in French, so the names are French: "Go / No-Go" for a go_no_go gate,
-- "Validation de la phase" otherwise. `type` was a gate's key only.
create function migrate_checkpoint_yaml(yaml text) returns text language sql immutable as $$
    select regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
        regexp_replace(yaml,
        -- Block gates, their type first; a line may end the text or carry a comment.
        '\n([ \t]*)gate:([ \t]*(#[^\n]*)?)\n([ \t]+)type:[ \t]*go_no_go[ \t]*(#[^\n]*)?(\n|$)',
            E'\n\\1checkpoint:\\2\n\\4name: Go / No-Go\\6', 'g'),
        '\n([ \t]*)gate:([ \t]*(#[^\n]*)?)\n([ \t]+)type:[ \t]*approval[ \t]*(#[^\n]*)?(\n|$)',
            E'\n\\1checkpoint:\\2\n\\4name: Validation de la phase\\6', 'g'),
        -- Other block gates.
        '\n([ \t]*)gate:([ \t]*(#[^\n]*)?)\n([ \t]+)',
            E'\n\\1checkpoint:\\2\n\\4name: Validation de la phase\n\\4', 'g'),
        -- Flow gates, their type first, then the others.
        '\n([ \t]*)gate:[ \t]*\{[ \t]*type:[ \t]*go_no_go[ \t]*',
            E'\n\\1checkpoint: {name: Go / No-Go', 'g'),
        '\n([ \t]*)gate:[ \t]*\{[ \t]*(type:[ \t]*approval[ \t]*,?[ \t]*)?',
            E'\n\\1checkpoint: {name: Validation de la phase, ', 'g'),
        -- What remains of a type: a line, or a flow entry; then a flow left without entry.
        '(\n[ \t]+type:[ \t]*(go_no_go|approval)[ \t]*(#[^\n]*)?(?=\n|$))|([ \t]*,[ \t]*type:[ \t]*(go_no_go|approval)[ \t]*)',
            '', 'g'),
        '(checkpoint: \{name: [^,}\n]+), *(,|\})', '\1\2', 'g')
$$;

-- A phase that ends on a checkpoint in a project's applied process: its item, between
-- `- ` at the phase list's indentation and the next one, holds one. The phase's `key`
-- is its first field or a field at the item's own indentation.
create function migrate_has_checkpoint(yaml text, phase text) returns boolean language sql
    immutable as $$
    with list as (select substring(yaml from '(?:^|\n)phases:(.*)$') as body),
        indent as (select body,
            substring(body from '^[^\n]*\n(?:[ \t]*(?:#[^\n]*)?\n)*([ \t]*)- ') as spaces from list)
    select exists(
        select 1 from indent, regexp_split_to_table(indent.body, E'\n' || indent.spaces || '- ') chunk
        where (chunk ~ ('^\{?[ \t]*key:[ \t]*' || phase || '[ \t]*[,}]?[ \t]*(#[^\n]*)?(\n|$)')
                or chunk ~ (E'\n' || indent.spaces || '  key:[ \t]*' || phase || '[ \t]*(#[^\n]*)?(\n|$)'))
            and chunk ~ '(\n[ \t]+|\{[^\n]*)checkpoint:')
$$;

update process_definition set draft_yaml = migrate_checkpoint_yaml(draft_yaml)
    where draft_yaml ~ '\n[ \t]*gate:';

-- Published versions keep their meaning; only their shape changes, once, here.
alter table process_version disable trigger process_version_immutable;
update process_version set yaml = migrate_checkpoint_yaml(yaml) where yaml ~ '\n[ \t]*gate:';
alter table process_version enable trigger process_version_immutable;

update process_instance
    set applied_yaml = migrate_checkpoint_yaml(applied_yaml),
        draft_yaml = migrate_checkpoint_yaml(draft_yaml)
    where applied_yaml ~ '\n[ \t]*gate:' or draft_yaml ~ '\n[ \t]*gate:';

-- A phase validated before ends on a checkpoint now: its validation was a Go.
update process_instance i set state = jsonb_set(i.state, '{phases}', (
        select jsonb_object_agg(phase.key, case
            when phase.value->>'decision' = 'validated'
                and migrate_has_checkpoint(i.applied_yaml, phase.key)
            then jsonb_set(phase.value, '{decision}', '"go"')
            else phase.value end)
        from jsonb_each(i.state->'phases') phase))
    where exists(select 1 from jsonb_each(i.state->'phases') phase
        where phase.value->>'decision' = 'validated'
            and migrate_has_checkpoint(i.applied_yaml, phase.key));

drop function migrate_checkpoint_yaml(text);
drop function migrate_has_checkpoint(text, text);
