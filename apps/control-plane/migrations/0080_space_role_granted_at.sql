-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- When each role was granted. The `member` row's time is when the person joined
-- the space: a project lists its most recent members first. A grant is never
-- rewritten (`on conflict do nothing`), so the time survives later role changes.
-- Existing rows take their space's creation time, the earliest they could have.
set local lock_timeout = '5s';

alter table space_role_grant add column granted_at timestamptz not null default now();

update space_role_grant g set granted_at = s.created_at from space s where s.id = g.space_id;
