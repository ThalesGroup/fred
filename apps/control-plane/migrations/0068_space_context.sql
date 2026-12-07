-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Fresh Weaver initialization only. A space's business context: stakes, goals,
-- constraints, jargon and rules written by its Owner. Every agent turn receives the
-- chain organization -> team -> project (or personal space) fixed at admission.
-- No row means no context; clearing the text deletes the row.
create table space_context (
    space_id uuid primary key references space(id) on delete cascade,
    text text not null check (char_length(text) between 1 and 3000 and text = btrim(text)),
    updated_by text not null,
    updated_at timestamptz not null
);
comment on table space_context is
    'Business context of a space, injected into agent prompts for turns in that space and its descendants';
