-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Zero keeps data indefinitely. Do not invent dates for past departures.
alter table space
    add column personal_retention_days integer not null default 90
        check (personal_retention_days = 90 or (kind = 'organization' and
            (personal_retention_days = 0 or personal_retention_days between 7 and 3650))),
    add column access_lost_at timestamptz check (access_lost_at is null or kind = 'personal'),
    add column personal_expires_at timestamptz check (personal_expires_at is null or
        (access_lost_at is not null and personal_expires_at >= access_lost_at + interval '168 hours'));
create index personal_expiry_due on space(personal_expires_at,id)
    where personal_expires_at is not null;

-- The lifecycle worker can retire a personal space. No new public delete route.
alter table deletion drop constraint deletion_target_kind_check,
    add constraint deletion_target_kind_check check (
        target_kind in ('organization', 'team', 'project', 'document', 'session', 'folder', 'personal')
    );
