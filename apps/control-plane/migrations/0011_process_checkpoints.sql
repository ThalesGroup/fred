-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Checkpoints (arc42 06 § Business processes): decision points of their own between
-- phases. A committee decides Go, Go with conditions or No-Go, one person records the
-- decision, and its record (day, conditions, participants, comment, minutes) is a fact
-- of `process_instance.state`, like the other decisions. The journal gets one event
-- kind per decision and per cancellation; `phase_go` and `phase_no_go` stay for the
-- events written when a phase carried its own gate.
--
-- Stored YAML written with phase gates is upgraded by schema initialization right after
-- the migrations (control-plane `process::upgrade`): moving a nested block to a list of
-- its own and re-pointing `needs` while keeping comments is done by the domain
-- library's YAML editor, not by SQL.
set local lock_timeout = '5s';

alter table process_event
    drop constraint process_event_kind_check,
    add constraint process_event_kind_check check (kind in ('associated', 'applied',
        'roles_assigned', 'activity_started', 'activity_cancelled', 'activity_finished',
        'activity_validated', 'activity_reopened', 'activity_skipped', 'phase_validated',
        'phase_go', 'phase_no_go', 'phase_skipped', 'phase_reopened', 'checkpoint_go',
        'checkpoint_go_with_conditions', 'checkpoint_no_go', 'checkpoint_reopened',
        'process_completed', 'deliverable_linked', 'deliverable_unlinked'));
