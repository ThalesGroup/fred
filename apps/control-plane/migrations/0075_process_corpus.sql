-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A project's process lays out Resources folders and Wiki pages. Phase and activity
-- keys stay stable across renames: these maps find their folders and pages again.
-- Folders and pages are ordinary space content; the maps only point to them.
set local lock_timeout = '5s';

alter table process_instance
    add column folders jsonb not null default '{}' check (jsonb_typeof(folders) = 'object'),
    add column wiki_pages jsonb not null default '{}' check (jsonb_typeof(wiki_pages) = 'object');
