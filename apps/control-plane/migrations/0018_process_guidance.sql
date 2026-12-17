-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A process guides its project and shares its progress; it no longer constrains the
-- work (arc42 06 § Business processes). Checkpoints are the only decisions it records:
-- activities are finished, skipped or reopened by any member who can write, phases
-- read their status from their activities, and the process no longer waits for a
-- final validation. Nothing locks, so a project's process can no longer refuse a link
-- an agent proposed: the link's denial reason goes.
--
-- Stored YAML and states are upgraded by schema initialization right after the
-- migrations (control-plane `process::upgrade`): `review_by` and `completion.by` leave
-- the texts with their comments kept, validations leave the states, and each status is
-- derived again. The journal keeps every event as written: its earlier kinds
-- (`activity_validated`, `phase_validated`, `process_completed`...) stay allowed and
-- readable, and nothing writes them anymore.
set local lock_timeout = '5s';

-- A process waiting for its final validation was done with its work.
update process_instance set status = 'done' where status = 'to_validate';
alter table process_instance
    drop constraint process_instance_status_check,
    add constraint process_instance_status_check check (status in ('running', 'done', 'no_go'));

alter table agent_action drop column denial;
