-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Fresh Weaver initialization only. What a person tells agents about themselves:
-- role, expertise, preferences. Private to that person, global to the account and
-- given to every agent turn the person starts. Like users_preferences, the
-- verified subject is text; account erasure must purge this table alongside it.
-- No row means no context; clearing the text deletes the row.
create table user_context (
    user_id text primary key,
    text text not null check (char_length(text) between 1 and 1500 and text = btrim(text)),
    updated_at timestamptz not null
);
comment on table user_context is
    'Private context a person gives every agent, injected as turn context of their conversations';
