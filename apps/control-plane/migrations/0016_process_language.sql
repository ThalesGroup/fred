-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- The language a project's process writes in: its activity folder names and the
-- follow-up lines of its Wiki pages. Fresh databases only, like the baseline.
set local lock_timeout = '5s';

-- Fixed by the first application, in the language of the person who applied the
-- process (their saved preference, else their browser's), with the values of
-- users_preferences.language. Later applications and decisions by people of another
-- language keep it, so folders are never renamed back and forth and a page never
-- mixes languages. Rows written before this column were written in French. No default
-- afterwards: every new instance states its language.
alter table process_instance
    add column language text not null default 'fr' check (language in ('en', 'fr'));
alter table process_instance alter column language drop default;
