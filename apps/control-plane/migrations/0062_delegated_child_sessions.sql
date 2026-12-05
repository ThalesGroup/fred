-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0

-- Agent delegation (#3799): a delegated call runs the callee agent in its own
-- conversation, a child of the caller's conversation and exchange. Same table
-- rule as the parent identifiers: provenance only, no cascading foreign key.
-- Fresh Weaver initialization only. Deleting a parent retires its children in
-- the same transaction, each under its own session receipt.
alter table session_metadata
    add column parent_session_id uuid,
    add column parent_exchange_id text,
    add constraint session_parent_exchange check (
        (parent_session_id is null) = (parent_exchange_id is null)
        and (parent_exchange_id is null
            or char_length(parent_exchange_id) between 1 and 256)
        and parent_session_id is distinct from session_id
    );

create index session_metadata_parent on session_metadata (parent_session_id)
    where parent_session_id is not null;

-- The sidebar lists only top-level live conversations.
create index session_metadata_owner_top_level
    on session_metadata (space_id, user_id, updated_at desc, session_id)
    where parent_session_id is null and deletion_id is null;
