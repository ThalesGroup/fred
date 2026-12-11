-- Fork provenance and readiness belong to the conversation's data lifecycle (A15 R1).
-- Source identifiers are provenance, never ownership or cascading deletion links.
alter table session_metadata
    add column fork_source_session_id uuid,
    add column fork_source_exchange_id text,
    add column fork_state text,
    add column fork_attempt_id uuid,
    add column fork_error text,
    add column fork_warnings text[] not null default '{}',
    add constraint session_fork_shape check (
        (fork_source_session_id is null and fork_source_exchange_id is null
            and fork_state is null and fork_attempt_id is null and fork_error is null
            and cardinality(fork_warnings) = 0)
        or (fork_source_session_id is not null and fork_source_session_id <> session_id
            and fork_source_exchange_id is not null
            and char_length(fork_source_exchange_id) between 1 and 256
            and fork_state is not null and fork_state in ('pending','ready','failed')
            and fork_attempt_id is not null and parent_session_id is null
            and not title_pending and title_attempt is null
            and (fork_state = 'failed') = (fork_error is not null))
    ),
    add constraint session_fork_result_bounds check (
        (fork_error is null or char_length(fork_error) between 1 and 256)
        and cardinality(fork_warnings) <= 20
        and octet_length(fork_warnings::text) <= 8192
    );

create function protect_session_fork() returns trigger language plpgsql as $$
begin
    if (new.fork_source_session_id, new.fork_source_exchange_id)
        is distinct from (old.fork_source_session_id, old.fork_source_exchange_id)
        or (old.fork_state = 'ready' and
            (new.fork_state, new.fork_attempt_id, new.fork_error, new.fork_warnings)
            is distinct from
            (old.fork_state, old.fork_attempt_id, old.fork_error, old.fork_warnings))
        or (old.fork_state = 'pending' and new.fork_attempt_id <> old.fork_attempt_id)
        or (old.fork_state = 'failed' and new.fork_state not in ('failed','pending'))
        or (old.fork_state = 'failed' and new.fork_state = 'pending'
            and new.fork_attempt_id = old.fork_attempt_id) then
        raise exception 'invalid conversation fork transition' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger session_fork_lifecycle before update on session_metadata
    for each row execute function protect_session_fork();
comment on trigger session_fork_lifecycle on session_metadata is
    'assertion: immutability - fork provenance and completed preparation survive independently of delivery';

-- Temporal observations/outbox only (A15 R2). Losing/rebuilding this row cannot
-- turn a materialized fork into an incomplete one. No second preparation state.
create table session_fork_delivery (
    session_id uuid primary key references session_metadata(session_id) on delete cascade,
    deadline_at timestamptz not null default clock_timestamp() + interval '2 hours',
    due_at timestamptz not null default clock_timestamp(),
    dispatch_owner uuid,
    dispatch_until timestamptz,
    delivered_at timestamptz,
    run_id text,
    check ((dispatch_owner is null) = (dispatch_until is null))
);
comment on table session_fork_delivery is 'state';
create index session_fork_delivery_due on session_fork_delivery(due_at, session_id);
