-- Immutable creation order keeps search continuation stable while turns update
-- activity. The activity index cannot serve this bounded keyset traversal.
create index session_metadata_owner_created
    on session_metadata (space_id, user_id, created_at desc, session_id desc)
    where deletion_id is null and parent_session_id is null
      and (fork_state is null or fork_state = 'ready');
