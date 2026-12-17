-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- An agent's write proposed in a conversation (arc42 §3.7). Proposing writes no space
-- content; only the conversation's owner decides, with their own token, and Control
-- Plane then executes the stored request with that person's rights.
-- Fresh databases only, like the baseline.
set local lock_timeout = '5s';

-- One row per proposed write, kept for the conversation's lifetime: its purge removes
-- the rows. The agent is a snapshot named as it was then, like document provenance.
-- `invocation` is the runtime's graph task and tool call id, and `input_digest` the
-- SHA-256 of the tool name and its raw arguments: a call replayed after a pause finds
-- its proposal again, even when what it names changed meanwhile. Expiry is computed
-- on read, never stored.
create table agent_action (
    id uuid primary key,
    session_id uuid not null,
    space_id uuid not null,
    actor text not null check (btrim(actor) <> ''),
    agent_instance_id uuid not null,
    agent_name varchar(255) not null,
    invocation text not null check (char_length(invocation) between 3 and 600),
    input_digest text not null check (input_digest ~ '^[0-9a-f]{64}$'),
    kind text not null check (kind in ('folder.create', 'folder.rename', 'folder.delete',
        'folder.move', 'document.copy', 'document.version', 'document.rename',
        'document.move', 'document.delete', 'process.link_deliverable')),
    request jsonb not null check (request->>'kind' = kind),
    preview jsonb not null check (jsonb_typeof(preview) = 'object'),
    status text not null default 'proposed'
        check (status in ('proposed', 'executing', 'done', 'failed', 'refused', 'abandoned')),
    attempt smallint not null default 0 check (attempt between 0 and 20),
    created_at timestamptz not null default clock_timestamp() check (isfinite(created_at)),
    expires_at timestamptz not null check (expires_at > created_at),
    -- The last decision: the refusal, the abandonment, or the start of the last execution.
    decided_at timestamptz check (decided_at >= created_at),
    result jsonb check (jsonb_typeof(result) = 'object'),
    error_code text check (error_code ~ '^[a-z_]{1,64}$'),
    error_message text check (char_length(error_message) <= 500),
    -- Why the project's process refused a link, as the person is shown it.
    denial jsonb check (denial is null or (jsonb_typeof(denial) = 'object' and error_code = 'process_refused')),
    unique (session_id, invocation, input_digest),
    foreign key (session_id, space_id) references session_metadata (session_id, space_id)
        on delete cascade,
    check ((status = 'proposed') = (decided_at is null)),
    check ((status = 'done') = (result is not null)),
    check ((status = 'failed') = (error_code is not null)),
    check (error_message is null or error_code is not null)
);
comment on table agent_action is 'state';

-- A proposal starts undecided and never changes what it asks. Each execution is one
-- attempt: it starts `executing` and ends `done` or `failed`; a failed one can be
-- retried or refused.
create function protect_agent_action() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if new.status <> 'proposed' or new.attempt <> 0 then
            raise exception 'an agent action starts as proposed' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        return new;
    end if;
    if (new.id, new.session_id, new.space_id, new.actor, new.agent_instance_id, new.agent_name,
            new.invocation, new.input_digest, new.kind, new.request, new.preview,
            new.created_at, new.expires_at)
        is distinct from
        (old.id, old.session_id, old.space_id, old.actor, old.agent_instance_id, old.agent_name,
            old.invocation, old.input_digest, old.kind, old.request, old.preview,
            old.created_at, old.expires_at) then
        raise exception 'an agent action proposal is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if not ((old.status = 'proposed' and new.status in ('executing', 'refused', 'abandoned'))
        or (old.status = 'executing' and new.status in ('done', 'failed'))
        or (old.status = 'failed' and new.status in ('executing', 'refused'))) then
        raise exception 'invalid agent action transition' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.attempt <> old.attempt + (new.status = 'executing')::int then
        raise exception 'each agent action execution is one new attempt' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger agent_action_lifecycle before insert or update on agent_action
    for each row execute function protect_agent_action();
comment on trigger agent_action_lifecycle on agent_action is
    'assertion: immutability - a proposal starts undecided, never changes, and each execution is one new attempt';
