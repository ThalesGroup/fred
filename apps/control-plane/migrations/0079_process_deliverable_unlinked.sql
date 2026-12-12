-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Removing a deliverable's link is journaled as its own event, no longer as a link.
set local lock_timeout = '5s';

alter table process_event drop constraint process_event_kind_check;
alter table process_event add constraint process_event_kind_check check (kind in ('associated',
    'applied', 'roles_assigned', 'activity_started', 'activity_cancelled', 'activity_finished',
    'activity_validated', 'activity_reopened', 'activity_skipped', 'phase_validated', 'phase_go',
    'phase_no_go', 'phase_skipped', 'phase_reopened', 'process_completed', 'deliverable_linked',
    'deliverable_unlinked'));
