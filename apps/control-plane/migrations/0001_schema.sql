-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Weaver baseline schema, squashed before production: fresh databases only, while no
-- upgrade was supported. SQLx executes this file atomically and records its
-- fingerprint for startup checks. Once pushed, a migration is immutable: change the
-- schema with a new numbered transactional migration.
-- Bootstrap creates owners, reader groups and schemas before SQLx runs as fred_cp.

create type space_kind as enum ('organization', 'team', 'project', 'personal');

-- Spaces, folders and documents -------------------------------------------------------

-- Operational receipts outlive their target.
-- Session IDs are client-chosen, so a target is identified by its kind and its ID.
-- Folder names already exclude retired rows from uniqueness. Receipts retain
-- the old UUID after purge; recreating a name always creates a different target.
create table deletion (
    id uuid primary key,
    target_id uuid not null,
    target_kind text not null check (target_kind in ('organization', 'team', 'project', 'document', 'session', 'folder')),
    target_parent_id uuid,
    organization_id uuid not null,
    actor_subject text not null,
    requested_at timestamptz not null,
    due_at timestamptz not null,
    rule_id text,
    status text not null default 'queued' check (status in ('queued','running','retrying','blocked','completed')),
    last_visit timestamptz,
    completed_at timestamptz,
    error_code text,
    folders_deleted bigint not null default 0 check (folders_deleted >= 0),
    spaces_deleted bigint not null default 0 check (spaces_deleted >= 0),
    documents_deleted bigint not null default 0 check (documents_deleted >= 0),
    -- A deletion receipt outlives its session and placement. Retain only the two
    -- attribution facts absent from that receipt, so a previously admitted runtime
    -- can report consumption after physical purge without asserting a person's identity.
    -- Cleanup captures both in the same transaction that removes session_metadata.
    session_user_id text,
    session_agent_instance_id uuid,
    -- Keep the privacy boundary after physical document purge: target_parent_id
    -- alone cannot distinguish a drive file from an attachment.
    document_session_id uuid,
    constraint deletion_target_key unique (target_kind, target_id),
    check (due_at >= requested_at),
    check ((status = 'completed') = (completed_at is not null)),
    constraint deletion_target_parent_check check ((target_kind = 'organization') = (target_parent_id is null)),
    constraint deletion_session_usage_pair check (
        (session_user_id is null) = (session_agent_instance_id is null)
        and (session_user_id is null or target_kind = 'session')
    ),
    constraint deletion_document_session_kind
        check (document_session_id is null or target_kind = 'document')
);
comment on table deletion is 'state';
create index deletion_due on deletion (last_visit nulls first, due_at, id) where status <> 'completed';
create index deletion_overlap on deletion (organization_id, target_parent_id) where status <> 'completed';
-- Activity reads include acknowledged and terminal receipts, unlike the worker
-- and personal inbox indexes. No new task or history store is introduced.
create index deletion_team_activity
    on deletion(organization_id, target_parent_id, requested_at desc, id desc)
    where target_kind in ('document','folder') and document_session_id is null;

-- Sibling names and one personal space per organization are enforced under the
-- organization lock. Placement and initial grants commit atomically.
create table space (
    id              uuid primary key,
    kind            space_kind not null,
    name            text not null,
    personal_owner  text,
    created_at      timestamptz not null default now(),
    deletion_id     uuid references deletion (id),
    organization_id uuid not null references space (id),
    parent_id       uuid references space (id),
    -- Absence is the reminder state; no synthetic description or separate flag.
    description     text,
    -- Discovery and self-enrollment are team and project settings, with the space's
    -- lifecycle. Neither setting publishes resources or changes existing direct roles.
    -- A project's visibility and open joining mode address members of its parent team.
    -- A hidden open team retains its preference, but self-enrollment requires visible.
    visibility      text not null default 'hidden',
    joining_mode    text not null default 'invite_only',
    -- NULL inherits the existing lifecycle policy; zero requests immediate
    -- eligibility for the existing durable purge worker.
    conversation_retention_seconds bigint,
    constraint space_personal_identity check (
        (kind = 'personal') = (personal_owner is not null)
        and (kind <> 'personal' or parent_id is null)
    ),
    constraint space_placement_shape check (
        (kind = 'organization' and organization_id = id and parent_id is null)
        or (kind = 'personal' and organization_id <> id and parent_id is null)
        or (kind = 'team' and organization_id <> id and parent_id = organization_id and parent_id is not null)
        or (kind = 'project' and organization_id <> id and parent_id is not null and parent_id <> id)
    ),
    constraint space_id_organization_key unique (id, organization_id),
    constraint space_parent_organization_fkey foreign key (parent_id, organization_id)
        references space (id, organization_id),
    constraint space_team_description check (
        description is null or (
            kind in ('team', 'project') and char_length(description) between 20 and 500
            and description = btrim(description)
        )
    ),
    constraint space_team_discovery check (
        visibility in ('visible', 'hidden') and joining_mode in ('invite_only', 'open')
        and (kind in ('team', 'project') or (visibility = 'hidden' and joining_mode = 'invite_only'))
    ),
    constraint team_conversation_retention check (
        conversation_retention_seconds is null or
        (kind in ('team', 'project') and conversation_retention_seconds >= 0)
    )
);
comment on table space is 'configuration';
comment on column space.personal_owner is 'Owner identity of a personal space; null for other space kinds';
create unique index space_organization_name on space (name) where kind = 'organization';
create index space_deletion_manifest on space (deletion_id, kind, id) where deletion_id is not null;
-- The organization index also bounds team catalogue scans (target: 100 teams/org).
create index space_organization on space (organization_id);
create index space_parent on space (parent_id);
-- Retired siblings keep their names until purge.
create unique index space_sibling_name on space (parent_id, name) where kind in ('team', 'project');
-- One active personal space per owner and organization; retired rows do not count.
create unique index space_personal_owner on space (organization_id, personal_owner)
    where personal_owner is not null and deletion_id is null;

-- Retired folders and documents are absent from reads and name uniqueness.
create table folder (
    id          uuid primary key,
    space_id    uuid not null references space (id),
    parent_id   uuid,
    name        text not null,
    path        text not null,     -- '/<id>/<id>/', ids only, copied into every chunk
    created_at  timestamptz not null default now(),
    deletion_id uuid references deletion (id),
    unique (id, space_id),
    foreign key (parent_id, space_id) references folder (id, space_id)
);
comment on table folder is 'data';
create index folder_deletion_manifest on folder (deletion_id) where deletion_id is not null;
create unique index folder_space_id_parent_id_name_key on folder (space_id, parent_id, name)
    nulls not distinct where deletion_id is null;
-- Purge selects each space's folders in ID order, including retired rows.
create index folder_space on folder (space_id, id);
-- Leaf detection looks up children by parent alone, regardless of deletion state.
create index folder_parent on folder (parent_id) where parent_id is not null;

-- A document is a file identity, independent of its immutable bytes (document_content).
-- A conversation attachment has a session and no folder; only its owner reaches it,
-- through the conversation routes. Drive reads and counters exclude it, quota does not.
-- An output belongs to its conversation. A Wiki or marketplace copy has no destination:
-- its owning revision or proposal holds it, and Drive readers filter purpose = 'source'.
create table document (
    id          uuid primary key,
    space_id    uuid not null references space (id),
    folder_id   uuid,             -- null means the space root, or an attachment
    session_id  uuid,             -- the owning conversation; foreign key below
    name        text not null,
    created_by  text not null,
    created_at  timestamptz not null default now(),
    quota_owner uuid not null references space (id),
    retrievable boolean not null default false,
    -- The last search-inclusion command; KF confirms it after the claim/applied phases.
    retrieval_id        uuid,
    retrieval_actor     text,
    retrieval_target    boolean,
    retrieval_phase     text check (retrieval_phase in ('ready', 'writing', 'applied')),
    retrieval_confirmed boolean,
    retrievable_pending boolean generated always as
        (retrieval_id is not null and not retrieval_confirmed) stored,
    published_generation uuid,    -- the official processing result; foreign key below
    purged_at   timestamptz,      -- retired document whose vectors and outputs are gone
    purge_after timestamptz,      -- purge queue order; each claim pushes it back
    deletion_id uuid references deletion (id),
    -- Network writes outlive leases and process lifetimes. Never expire an uncertain write.
    original_cleaned_at timestamptz,
    purpose     text not null default 'source',
    parent_path text not null default '',
    current_content_id uuid,      -- foreign key below
    updated_at  timestamptz not null default now(),
    foreign key (folder_id, space_id) references folder (id, space_id),
    constraint document_retrieval_command check (
        num_nulls(retrieval_id, retrieval_actor, retrieval_target, retrieval_phase, retrieval_confirmed) in (0, 5)
    ),
    check (purged_at is null or deletion_id is not null),
    check ((purge_after is null) = (deletion_id is null)),
    check (session_id is null or folder_id is null),
    constraint document_purpose check (purpose in ('source','output','wiki','marketplace')),
    constraint document_output_placement check
        (purpose <> 'output' or (session_id is not null and folder_id is null)),
    constraint document_copy_placement
        check (purpose not in ('wiki','marketplace') or (session_id is null and folder_id is null)),
    constraint document_parent_path check
        ((purpose = 'output' or parent_path = '') and octet_length(parent_path) <= 768
         and parent_path !~ '(^/|/$|//|(^|/)\.{1,2}(/|$)|[[:cntrl:]\\])'),
    -- Deliverables never enter KF implicitly, even through another application path.
    constraint output_not_indexed check
        (purpose='source' or (not retrievable and published_generation is null and retrieval_id is null))
);
comment on table document is 'data';
create index document_quota_owner on document(quota_owner);
create index document_deletion_manifest on document (deletion_id) where deletion_id is not null;
create index document_purge on document (purge_after, id) where deletion_id is not null and purged_at is null;
create index document_session on document (session_id) where session_id is not null;
-- Wiki names are unique in the Wiki tree (wiki_sibling_title), not in the catalogue.
create unique index document_active_path on document (space_id, folder_id, session_id, purpose, parent_path, name)
    nulls not distinct where deletion_id is null and purpose in ('source','output')
    and (current_content_id is not null or purpose = 'output');
create index document_outputs on document(session_id, updated_at desc, id desc)
    where purpose='output' and deletion_id is null and current_content_id is not null;
-- Bounded sweep of retired copies once their contents and receipts are gone.
create index document_copy_retired on document (id)
    where purpose in ('wiki','marketplace') and current_content_id is null and deletion_id is null;
-- Placement lookups and foreign-key checks must include retired documents.
create index document_space_folder on document (space_id, folder_id);

create table document_content (
    id uuid primary key,
    document_id uuid not null references document(id) on delete cascade,
    kind text not null check(kind in ('primary','preview')),
    source_content_id uuid,
    object_key text not null unique,
    mime text not null,
    size bigint not null check(size >= 0 and size <= 104857600),
    sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
    published_at timestamptz,
    cleanup_after timestamptz,
    cleaned_at timestamptz,
    unique(id, document_id),
    foreign key(source_content_id, document_id) references document_content(id, document_id)
        deferrable initially deferred,
    check((kind='preview') = (source_content_id is not null)),
    check(source_content_id is distinct from id)
);
comment on table document_content is 'data';
create index document_content_owner on document_content(document_id);
create index document_content_preview on document_content(source_content_id)
    where source_content_id is not null;
create unique index document_content_published_preview on document_content(source_content_id)
    where kind='preview' and published_at is not null and cleaned_at is null;
create index document_content_cleanup on document_content(cleanup_after,id) include(size) where cleaned_at is null and cleanup_after is not null;
create index document_content_retention on document_content(published_at,id) where cleaned_at is not null;
alter table document add constraint document_current_content_fk
    foreign key(current_content_id,id) references document_content(id,document_id)
    deferrable initially deferred;

-- A single projection for readers; no writable compatibility view or mirrored metadata.
create view document_current as
select d.*, c.mime,c.size,c.sha256,c.object_key from document d
join document_content c on c.id=d.current_content_id and c.document_id=d.id
where d.current_content_id is not null;

-- Placement is immutable: chunks and storage keys copy it. Only names change.
-- TG_NAME keeps distinct rule names for functions shared by several triggers.
create function forbid_space_move() returns trigger language plpgsql as $$
begin
    if (new.kind, new.personal_owner, new.organization_id, new.parent_id)
        is distinct from (old.kind, old.personal_owner, old.organization_id, old.parent_id) then
        raise exception 'space placement is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

create function forbid_folder_move() returns trigger language plpgsql as $$
begin
    if (new.space_id, new.parent_id, new.path) is distinct from (old.space_id, old.parent_id, old.path) then
        raise exception 'folder placement is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

create function forbid_document_move() returns trigger language plpgsql as $$
begin
    if (new.space_id, new.folder_id, new.session_id) is distinct from (old.space_id, old.folder_id, old.session_id) then
        raise exception 'document placement is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

create trigger space_immutable before update on space for each row execute function forbid_space_move();
comment on trigger space_immutable on space is
    'assertion: immutability - space identity and hierarchy';
create trigger folder_immutable before update on folder for each row execute function forbid_folder_move();
comment on trigger folder_immutable on folder is
    'assertion: immutability - folder placement';
create trigger document_immutable before update on document for each row execute function forbid_document_move();
comment on trigger document_immutable on document is
    'assertion: immutability - document placement';

create function protect_document_content() returns trigger language plpgsql as $$
begin
    if (new.id,new.document_id,new.kind,new.source_content_id,new.object_key,new.mime,new.size,new.sha256)
        is distinct from (old.id,old.document_id,old.kind,old.source_content_id,old.object_key,old.mime,old.size,old.sha256)
        or (old.published_at is not null and new.published_at is distinct from old.published_at)
        or (old.cleanup_after is not null and new.cleanup_after is null)
        or (old.cleaned_at is not null and new.cleaned_at is distinct from old.cleaned_at) then
        raise exception 'file content is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.cleaned_at is not null and exists(select 1 from document d where d.id=new.document_id
        and d.deletion_id is null and (d.current_content_id=new.id or d.current_content_id=new.source_content_id)) then
        raise exception 'current content cannot be cleaned' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.cleaned_at is not null and exists(select 1 from document_processing p
        where p.status in ('pending','running')
        and (p.content_id=new.id or p.expected_content_id=new.id)) then
        raise exception 'active processing content cannot be cleaned' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger document_content_immutable before update on document_content
    for each row execute function protect_document_content();
comment on trigger document_content_immutable on document_content is
    'assertion: immutability - content bytes and publication; no current-content cleanup';

create function protect_document_current() returns trigger language plpgsql as $$
begin
    if new.current_content_id is not null and new.deletion_id is null and not exists
        (select 1 from document_content c where c.id=new.current_content_id and c.document_id=new.id
         and c.kind='primary' and c.published_at is not null and c.cleaned_at is null
         and c.cleanup_after is null) then
        raise exception 'current file content must be live, published and owned' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if tg_op='UPDATE' then
        if new.purpose is distinct from old.purpose or new.quota_owner is distinct from old.quota_owner then
            raise exception 'file purpose and quota owner are immutable' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
        if new.deletion_id is null and new.purpose='source' and
            (new.published_generation is distinct from old.published_generation or
             (old.current_content_id is not null and new.current_content_id is distinct from old.current_content_id))
            and not exists(select 1 from generation g join document_processing p on p.id=g.processing_id
                where g.id=new.published_generation and g.document_id=new.id
                and g.stage='indexing' and g.committed_at is not null and p.status='succeeded'
                and p.content_id=new.current_content_id and p.expected_content_id=old.current_content_id
                and p.expected_generation_id is not distinct from old.published_generation
                and (new.retrieval_id is null or new.retrieval_confirmed)
                and (p.content_id=p.expected_content_id or exists(select 1 from document_upload u
                    where u.content_id=p.content_id and u.target_document_id=p.document_id
                    and u.expected_content_id=p.expected_content_id and u.purpose='source'
                    and u.status='stored' and not u.put_pending and u.reserved_bytes=0))) then
            raise exception 'source publication requires a successful exact-content compare-and-swap' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
    elsif new.published_generation is not null then
        raise exception 'initial document cannot already have a generation' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger document_current_valid before insert or update on document
    for each row execute function protect_document_current();
comment on trigger document_current_valid on document is
    'assertion: consistency - live owned content and atomic exact-content source publication';

create function protect_document_preview() returns trigger language plpgsql as $$
begin
    if new.kind='preview' and not exists(select 1 from document_content
        where id=new.source_content_id and document_id=new.document_id and kind='primary') then
        raise exception 'preview requires its own primary content' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger document_preview_valid before insert on document_content
    for each row execute function protect_document_preview();
comment on trigger document_preview_valid on document_content is
    'assertion: consistency - preview belongs to its primary content';

-- Queue only obsolete bytes, making reclamation and backlog checks indexable.
create function retire_document_contents() returns trigger language plpgsql as $$
begin
    if new.deletion_id is distinct from old.deletion_id and new.deletion_id is not null then
        update document_content set cleanup_after=(select due_at from deletion where id=new.deletion_id)
            where document_id=new.id and cleaned_at is null;
    elsif new.current_content_id is distinct from old.current_content_id then
        update document_content set cleanup_after=clock_timestamp()
            where document_id=new.id and (id=old.current_content_id or source_content_id=old.current_content_id)
                and cleaned_at is null;
    end if;
    if new.published_generation is distinct from old.published_generation then
        update generation set cleaned_at=null,cleanup_cursor=0,
            cleanup_after=greatest(clock_timestamp(),expires_at+interval '60 seconds')
            where id=old.published_generation;
    end if;
    return null;
end $$;
create trigger document_contents_retirement after update of current_content_id,published_generation,deletion_id on document
    for each row execute function retire_document_contents();
comment on trigger document_contents_retirement on document is
    'effect: schedule retired contents and superseded generation cleanup';

-- A published Wiki or marketplace copy is frozen: it can only be retired.
create function forbid_document_copy_change() returns trigger language plpgsql as $$
begin
    if new.current_content_id is null and (old.purpose='wiki' or not exists(
        select 1 from marketplace_proposal_original o join marketplace_proposal p using(proposal_id)
        where o.document_id=old.id and p.package is not null)) then return new; end if;
    raise exception 'a published copy is frozen' using errcode='23514';
end $$;
create trigger document_copy_frozen before update of current_content_id on document for each row
    when (old.purpose in ('wiki','marketplace') and old.current_content_id is not null
        and new.current_content_id is distinct from old.current_content_id)
    execute function forbid_document_copy_change();
comment on trigger document_copy_frozen on document is
    'assertion: immutability - published Wiki and marketplace copies keep their bytes until retirement';

-- Platform and people -----------------------------------------------------------------

-- Durable root-bootstrap marker, committed atomically with the first administrator.
create table platform_bootstrap (
    singleton    boolean primary key default true check (singleton),
    completed_by text not null,
    completed_at timestamptz not null default now(),
    granted_at   timestamptz not null default now()
);
comment on table platform_bootstrap is 'platform';

-- Platform-wide presentation settings have an independent lifecycle from bootstrap evidence.
create table platform_ui_settings (
    singleton boolean primary key default true check (singleton),
    default_theme text,
    hidden_themes text[] not null default '{}',
    onboarding_tour_enabled boolean not null default false,
    updated_by text,
    updated_at timestamptz not null default now()
);
comment on table platform_ui_settings is 'platform';
insert into platform_ui_settings (singleton) values (true);

-- Consent belongs to an authenticated subject, independently of directory or space membership.
create table terms_acceptance (
    user_id text primary key,
    version text not null check (length(version) between 1 and 128),
    accepted_at timestamptz not null default now()
);
comment on table terms_acceptance is 'personal';

-- Profiles observed after authentication. No grants or membership live here.
-- Usernames are not unique at the provider.
create table user_identity (
    id uuid primary key,
    username text not null,
    email text,
    first_name text,
    last_name text,
    last_seen_at timestamptz not null default now()
);
comment on table user_identity is 'personal';
create index user_identity_username on user_identity (username, id);
-- Candidate search matches a case-insensitive prefix of each profile field.
create index user_identity_username_prefix on user_identity (lower(username) text_pattern_ops);
create index user_identity_email_prefix on user_identity (lower(email) text_pattern_ops);
create index user_identity_first_name_prefix on user_identity (lower(first_name) text_pattern_ops);
create index user_identity_last_name_prefix on user_identity (lower(last_name) text_pattern_ops);

-- Personal display data: the verified subject is text, as in users_preferences.
-- user_identity is a directory cache, not an account authority or a suitable FK.
-- Team and project photos share the lifecycle, namespace and sweeper.
-- Objects use the existing installation-owned S3 namespace and cleanup inventory.
-- Pending writes cannot publish after expiry or retirement. Account erasure must
-- retire the subject's rows alongside users_preferences; no organization owns them.
create table avatar (
    id uuid constraint user_avatar_pkey primary key,
    user_id text constraint user_avatar_user_id_check check (btrim(user_id) <> ''),
    object_key text not null constraint user_avatar_object_key_key unique,
    size bigint not null constraint user_avatar_size_check check (size between 1 and 262144),
    status text not null constraint user_avatar_status_check check (status in ('pending', 'active', 'retired')),
    expires_at timestamptz not null,
    space_id uuid references space(id) on delete set null,
    constraint avatar_owner check (
        (user_id is not null and space_id is null) or
        (user_id is null and space_id is not null) or
        (user_id is null and space_id is null and status = 'retired')
    )
);
comment on table avatar is 'data';
create unique index user_avatar_active on avatar(user_id) where status = 'active';
create unique index user_avatar_pending on avatar(user_id) where status = 'pending';
create index user_avatar_owner on avatar(user_id) where status <> 'retired';
create index user_avatar_cleanup on avatar(expires_at, id) where status <> 'active';
create unique index avatar_space_active on avatar(space_id) where status = 'active';
create unique index avatar_space_pending on avatar(space_id) where status = 'pending';
create index avatar_space on avatar(space_id) where space_id is not null;

-- Keep the cleanup journal after space purge, including uncertain pending PUTs.
create function retire_space_avatar() returns trigger language plpgsql as $$
begin
    update avatar set status = 'retired' where space_id = old.id;
    return old;
end;
$$;
create trigger space_avatar_retirement before delete on space
    for each row execute function retire_space_avatar();
comment on trigger space_avatar_retirement on space is
    'effect: retire team avatars while retaining their durable object cleanup journal';

create function require_team_avatar() returns trigger language plpgsql as $$
begin
    if new.space_id is not null and not exists (
        select 1 from space where id = new.space_id and kind in ('team', 'project')
    ) then
        raise exception 'Space avatars belong to teams or projects' using errcode = '23514',
            constraint = 'avatar_space_kind', table = TG_TABLE_NAME;
    end if;
    return new;
end;
$$;
create trigger avatar_space_kind before insert or update of space_id on avatar
    for each row execute function require_team_avatar();
comment on trigger avatar_space_kind on avatar is
    'assertion: consistency - collective avatars belong only to teams and projects; personal avatars belong to subjects';

-- Display choices belong to the verified subject, independently of membership.
-- user_identity is a best-effort UUID directory, not an authoritative account table.
-- Guided-tour progress belongs to the authenticated person's preferences.
create table users_preferences (
    user_id text primary key,
    ui_theme_id text check (ui_theme_id ~ '^[a-z][a-z0-9-]{0,31}$'),
    theme_mode text not null default 'system' check (theme_mode in ('light', 'dark', 'system')),
    language text check (language in ('en', 'fr')),
    sidebar_collapsed boolean not null default false,
    team_sort_mode text not null default 'recent' check (team_sort_mode in ('recent', 'alpha')),
    agent_sort text not null default 'name' check (agent_sort in ('name', 'created_at:desc', 'updated_at:desc')),
    updated_at timestamptz not null default now(),
    completed_tours jsonb not null default '{}' check (jsonb_typeof(completed_tours) = 'object'),
    onboarding_state text check (onboarding_state in ('seen', 'starter', 'done')),
    announced_discover_tours text[] not null default '{}' check (cardinality(announced_discover_tours) <= 51)
);
comment on table users_preferences is 'personal';

-- What a person tells agents about themselves: role, expertise, preferences. Private
-- to that person, global to the account and given to every agent turn the person
-- starts. Like users_preferences, the verified subject is text; account erasure must
-- purge this table alongside it. No row means no context; clearing the text deletes the row.
create table user_context (
    user_id text primary key,
    text text not null check (char_length(text) between 1 and 1500 and text = btrim(text)),
    updated_at timestamptz not null
);
comment on table user_context is
    'personal: Private context a person gives every agent, injected as turn context of their conversations';

-- Uploads, processing and storage quota -----------------------------------------------

-- The installation's storage namespace has a different lifetime from any upload.
create table document_storage (
    singleton boolean primary key default true check(singleton),
    namespace uuid not null,
    endpoint text not null,
    bucket text not null,
    prefix text not null,
    derived_endpoint text,
    derived_bucket text,
    derived_prefix text
);
comment on table document_storage is 'platform';

-- Progress and lease of the sweep over that namespace's originals; Storage::new creates the row at startup.
create table document_storage_inventory (
    singleton boolean primary key default true check(singleton)
        references document_storage(singleton) on delete cascade,
    inventory_cursor text,
    inventory_bytes bigint not null default 0,
    orphan_bytes bigint not null default 0,
    inventory_completed_at timestamptz,
    lease_owner uuid,
    lease_until timestamptz
);
comment on table document_storage_inventory is 'state';

-- Historical target IDs deliberately survive failed uploads and target deletion.
-- A stored upload's id is its document's id. A Drive or attachment source names one
-- destination; an output or its preview names its conversation; a Wiki or marketplace
-- copy or its preview names neither. Request identity belongs to the upload receipt,
-- not the current source bytes or a Wiki revision that may already have been deleted.
create table document_upload (
    id uuid primary key,
    request_key uuid not null,
    actor text not null,
    organization_id uuid not null,
    space_id uuid not null,
    folder_id uuid,
    session_id uuid,
    quota_owner uuid not null,
    name text not null,
    mime text not null,
    size bigint not null check(size >= 0 and size <= 104857600),
    sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
    object_key text not null unique,
    status text not null check(status in ('pending', 'stored', 'failed')),
    error_code text,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    completed_at timestamptz,
    acknowledged_at timestamptz,
    retry_of uuid unique references document_upload(id) on delete set null,
    successor_key uuid,
    processing_profile text check(processing_profile in ('fast','medium','rich')),
    cleanup_due_at timestamptz not null default now(),
    cleanup_attempts integer not null default 0,
    cleaned_at timestamptz,
    -- Network writes outlive leases and process lifetimes. Never expire an uncertain write.
    put_pending boolean not null default false,
    target_document_id uuid references document(id) on delete set null,
    content_id uuid references document_content(id) on delete set null,
    expected_content_id uuid,
    purpose text not null default 'source',
    parent_path text not null default '',
    reserved_bytes bigint not null default 0 check(reserved_bytes>=0),
    kb_run_id uuid,               -- foreign key in the knowledge base section
    source_key text,
    source_version text,
    request_fingerprint text,
    unique(actor, request_key),
    check((status = 'pending') = (completed_at is null)),
    constraint document_upload_purpose check (purpose in ('source','output','preview','wiki','marketplace')),
    constraint document_upload_placement check (
        (purpose = 'source' and (folder_id is null) = (session_id is not null))
        or (purpose in ('output','preview') and folder_id is null and session_id is not null)
        or (purpose in ('wiki','marketplace','preview') and folder_id is null and session_id is null)),
    constraint upload_content_owner
        foreign key(content_id,target_document_id) references document_content(id,document_id)
        deferrable initially deferred,
    constraint output_not_processing check(purpose='source' or processing_profile is null),
    constraint kb_upload_source check (
        (kb_run_id is null and source_key is null and source_version is null) or
        (source_key is not null and length(source_key) between 1 and 2048
            and source_version is not null and length(source_version) between 1 and 512)),
    constraint document_upload_request_fingerprint check (
        (purpose in ('wiki','marketplace')) = (request_fingerprint is not null)
        and (request_fingerprint is null or request_fingerprint ~ '^[0-9a-f]{64}$'))
);
comment on table document_upload is 'state';
create unique index document_upload_active_name on document_upload (space_id, folder_id, session_id, purpose, parent_path, name)
    nulls not distinct where status = 'pending' and (folder_id is not null or session_id is not null);
create index document_upload_active_quota on document_upload(quota_owner) include(size) where status = 'pending';
create index document_upload_receipts on document_upload(actor, space_id, created_at desc, request_key desc) where acknowledged_at is null;
create index document_upload_cleanup on document_upload(cleanup_due_at, id) where status = 'failed' and cleaned_at is null;
create index document_upload_expiration on document_upload(expires_at, id) where status = 'pending';
create index document_upload_session on document_upload(session_id) where session_id is not null;
create unique index document_upload_content on document_upload(content_id);
create unique index document_upload_writer on document_upload(target_document_id) where status='pending';
create index document_upload_target on document_upload(target_document_id);
-- Purge also waits for failed uploads with uncertain writes or uncleaned objects;
-- the live-name index excludes them.
create index document_upload_folder on document_upload (folder_id) where folder_id is not null;
-- Activity reads include acknowledged and terminal receipts, unlike the worker
-- and personal inbox indexes. No new task or history store is introduced.
create index document_upload_team_activity
    on document_upload(space_id, created_at desc, id desc) where session_id is null;

create function require_upload_placement() returns trigger language plpgsql as $$
begin
    if new.target_document_id is not null and not exists(select 1 from document d
        where d.id = new.target_document_id and d.space_id = new.space_id
        and d.folder_id is not distinct from new.folder_id and d.session_id is not distinct from new.session_id
        and d.purpose = case when new.purpose = 'preview'
            then case when new.session_id is null then 'wiki' else 'output' end else new.purpose end) then
        raise exception 'file write must belong to its declared destination' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger upload_placement before insert or update of target_document_id,space_id,folder_id,session_id,purpose on document_upload
    for each row execute function require_upload_placement();
comment on trigger upload_placement on document_upload is
    'assertion: consistency - upload target matches its declared destination';

create function protect_upload_request_fingerprint() returns trigger language plpgsql as $$
begin
    raise exception 'upload request identity is immutable' using errcode = '23514',
        constraint = TG_NAME, table = TG_TABLE_NAME;
end $$;
create trigger document_upload_request_immutable before update on document_upload
    for each row when (old.request_fingerprint is distinct from new.request_fingerprint)
    execute function protect_upload_request_fingerprint();
comment on trigger document_upload_request_immutable on document_upload is
    'assertion: immutability - Wiki and marketplace copy request identity survives proposal deletion';

-- Processing requests and their Temporal outbox. Results live in `generation`; the
-- document's space remains the only authorization object. Replacement admission reuses
-- immutable file contents and the upload journal.
create table document_processing (
    id uuid primary key,
    request_key uuid not null,
    actor text not null,
    document_id uuid not null references document(id),
    profile text not null check(profile in ('fast','medium','rich')),
    status text not null default 'pending' check(status in ('pending','running','succeeded','failed')),
    stage text not null default 'queued' check(stage in ('queued','preparation','extraction','indexing','done')),
    revision bigint not null default 0,
    workflow_id text not null unique,
    submission jsonb not null,
    run_id text,
    first_dispatch_at timestamptz,
    delivered_at timestamptz,
    delivery_due_at timestamptz not null default now(),
    delivery_attempts integer not null default 0,
    dispatch_owner uuid,
    dispatch_until timestamptz,
    created_at timestamptz not null default now(),
    deadline_at timestamptz not null,
    completed_at timestamptz,
    error_code text,
    retry_of uuid unique references document_processing(id),
    profile_settings jsonb not null,
    -- Stage leases, copied from the KF submission policy at admission.
    preparation_seconds integer not null check(preparation_seconds>0),
    extraction_seconds integer not null check(extraction_seconds>0),
    indexing_seconds integer not null check(indexing_seconds>0),
    content_id uuid not null,
    expected_content_id uuid not null,
    -- A compare-and-swap snapshot, not a retention reference to an old generation.
    expected_generation_id uuid,
    kb_run_id uuid,               -- foreign key in the knowledge base section
    unique(actor,request_key),
    check((status in ('succeeded','failed')) = (completed_at is not null)),
    constraint document_processing_id_document_key unique (id, document_id),
    constraint processing_content_owner
        foreign key(content_id,document_id) references document_content(id,document_id),
    constraint processing_expected_content_owner
        foreign key(expected_content_id,document_id) references document_content(id,document_id)
);
comment on table document_processing is 'state';
create unique index document_processing_active on document_processing(document_id) where status in ('pending','running');
create index document_processing_history on document_processing(document_id,created_at desc,id desc);
create index document_processing_delivery on document_processing(delivery_due_at,id) where status in ('pending','running');
create index document_processing_activity on document_processing(created_at desc, id desc);
create index document_processing_content on document_processing(content_id);
create index document_processing_expected_content on document_processing(expected_content_id);

create function protect_processing_identity() returns trigger language plpgsql as $$
begin
    if (new.actor,new.request_key,new.document_id,new.content_id,new.expected_content_id,new.expected_generation_id,
        new.profile,new.workflow_id,new.retry_of,new.submission,new.profile_settings,
        new.preparation_seconds,new.extraction_seconds,new.indexing_seconds)
        is distinct from
        (old.actor,old.request_key,old.document_id,old.content_id,old.expected_content_id,old.expected_generation_id,
        old.profile,old.workflow_id,old.retry_of,old.submission,old.profile_settings,
        old.preparation_seconds,old.extraction_seconds,old.indexing_seconds) then
        raise exception 'processing identity is immutable' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if old.status in ('succeeded','failed') and (new.status,new.stage,new.completed_at,new.error_code)
        is distinct from (old.status,old.stage,old.completed_at,old.error_code) then
        raise exception 'processing outcome is final' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger document_processing_identity before update on document_processing for each row execute function protect_processing_identity();
comment on trigger document_processing_identity on document_processing is
    'assertion: immutability - processing identity and terminal outcome';

create function require_processing_source() returns trigger language plpgsql as $$
begin
    if not exists(select 1 from document d join document_content c
        on c.document_id=d.id and c.id=new.content_id
        where d.id=new.document_id and d.purpose='source' and d.deletion_id is null
        and not d.retrievable_pending
        and d.current_content_id=new.expected_content_id
        and d.published_generation is not distinct from new.expected_generation_id
        and c.kind='primary' and c.published_at is not null
        and c.cleaned_at is null and c.cleanup_after is null
        and (c.id=d.current_content_id or exists(select 1 from document_upload u
            join document_content previous on previous.id=d.current_content_id
            where u.content_id=c.id and u.target_document_id=d.id and u.purpose='source'
            and u.status='stored' and not u.put_pending
            and (u.size,u.sha256,u.object_key)=(c.size,c.sha256,c.object_key)
            and u.expected_content_id=d.current_content_id
            and u.reserved_bytes=greatest(c.size-previous.size,0)))) then
        raise exception 'processing requires live owned content and its current publication snapshot' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger processing_source before insert or update of document_id on document_processing
    for each row execute function require_processing_source();
comment on trigger processing_source on document_processing is
    'assertion: consistency - ingestion only accepts source documents';

-- One row per stage attempt. Its outputs live under `prefix`, computed once at creation;
-- readers never recompute a location. `chunks` fences the vector ordinals it may write.
create table generation (
    id uuid primary key,
    processing_id uuid not null,
    document_id uuid not null,
    stage text not null check(stage in ('preparation','extraction','indexing')),
    execution_id uuid not null,
    activity_id uuid not null,
    attempt integer not null check(attempt>0),
    created_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null,
    prefix text not null,
    committed_at timestamptz,
    chunks integer not null default 0 check(chunks>=0),
    vector_ordinals integer[] check((committed_at is null) = (vector_ordinals is null)),
    rows bigint check(rows>=0),
    cleanup_cursor integer not null default 0 check(cleanup_cursor>=0),
    -- Cleanup queue order: the lease end plus 60 s, pushed back by each claim.
    cleanup_after timestamptz not null,
    cleaned_at timestamptz,
    -- Network writes outlive leases and process lifetimes. Never expire an uncertain write.
    write_ids uuid[] not null default '{}',
    pending_writes uuid[] not null default '{}',
    pending_workspaces uuid[] not null default '{}',
    constraint generation_processing_document_fkey foreign key (processing_id, document_id)
        references document_processing (id, document_id) on delete cascade,
    constraint generation_id_document_key unique (id, document_id),
    constraint generation_pending_writes_known
        check (pending_writes <@ write_ids and pending_workspaces <@ write_ids)
);
comment on table generation is 'data';
create index generation_processing on generation(processing_id,created_at,id);
create index generation_cleanup on generation(cleanup_after,id) where cleaned_at is null;
create unique index generation_committed_stage on generation(processing_id,stage)
    where committed_at is not null;

-- Committed outputs; preview checks the size, KF and publication check the digest.
create table artifact (
    generation_id uuid not null references generation(id) on delete cascade,
    path text not null,
    size bigint not null check(size>=0),
    sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
    primary key (generation_id, path)
);
comment on table artifact is 'data';

-- Deferred: a purge deletes the document together with its processing and generations.
alter table document add constraint document_published_generation_fkey
    foreign key (published_generation, id) references generation(id, document_id)
    deferrable initially deferred;

-- The organization lock orders application mutations; these checks also protect SQL callers.
create function protect_pending_document_uploads() returns trigger language plpgsql as $$
begin
    if TG_TABLE_NAME = 'folder' then
        if exists(select 1 from document_upload where folder_id = OLD.id and status = 'pending') then
            raise exception 'folder has pending document uploads' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    elsif exists(select 1 from document_upload where space_id = OLD.id and status = 'pending') then
        raise exception 'space has pending document uploads' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return OLD;
end $$;
create trigger folder_pending_uploads before delete on folder for each row execute function protect_pending_document_uploads();
comment on trigger folder_pending_uploads on folder is
    'assertion: consistency - no folder removal with pending uploads';
create trigger space_pending_uploads before delete on space for each row execute function protect_pending_document_uploads();
comment on trigger space_pending_uploads on space is
    'assertion: consistency - no space removal with pending uploads';

-- Storage only: the Control Plane still uses configured limits and live sums.
-- Populate these accounts only together with transactional counter maintenance.
create table storage_budget (
    space_id uuid not null references space(id) on delete cascade,
    scope text not null check (scope in ('local', 'organization_total')),
    limit_bytes bigint not null check (limit_bytes > 0),
    used_bytes bigint not null check (used_bytes >= 0),
    reserved_bytes bigint not null check (reserved_bytes >= 0),
    primary key (space_id, scope)
);
-- A limit can fall below existing usage; admission must then refuse new bytes.
-- No zero defaults: initialization must account for existing originals/uploads.
comment on table storage_budget is
    'state: Current primary file bytes and pending positive growth reservations, including PowerPoint configuration files. Previews and superseded contents are cleanup inventory, not user quota. Local and organization_total accounts overlap.';

create function require_storage_budget_scope() returns trigger language plpgsql as $$
declare
    target_kind space_kind;
begin
    if TG_OP = 'UPDATE' then
        if (new.space_id, new.scope) is distinct from (old.space_id, old.scope) then
            raise exception 'storage budget identity is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        return new;
    end if;
    select kind into target_kind from space where id = new.space_id;
    if target_kind = 'project' then
        raise exception 'projects share their team storage budget' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.scope = 'organization_total' and target_kind <> 'organization' then
        raise exception 'total storage budget requires an organization' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger storage_budget_scope before insert or update on storage_budget
    for each row execute function require_storage_budget_scope();
comment on trigger storage_budget_scope on storage_budget is
    'assertion: consistency - immutable budget owner and valid local or organization scope';

-- Local and organization accounts overlap. Writers provision both before their
-- first reservation. Every producer, retirement and failure updates them here.
create function change_storage_budget(owner uuid, used_delta bigint, reserved_delta bigint)
returns void language plpgsql as $$
declare org uuid; account record;
begin
    if used_delta=0 and reserved_delta=0 then return; end if;
    select organization_id into strict org from space where id=owner;
    for account in select * from storage_budget
        where (space_id=org and scope='organization_total') or (space_id=owner and scope='local')
        order by (scope='organization_total') desc,space_id for update loop
        if (used_delta+reserved_delta>0) and
            account.used_bytes+account.reserved_bytes+used_delta+reserved_delta>account.limit_bytes then
            raise exception 'storage quota exceeded' using errcode = 'FR001',
            constraint = 'storage_quota', table = 'storage_budget';
        end if;
        update storage_budget set used_bytes=used_bytes+used_delta,reserved_bytes=reserved_bytes+reserved_delta
            where space_id=account.space_id and scope=account.scope;
    end loop;
    if (select count(*) from storage_budget where
        (space_id=org and scope='organization_total') or (space_id=owner and scope='local')) <> 2 then
        raise exception 'storage budgets must be initialized' using errcode = '23514',
            constraint = 'storage_budgets_initialized', table = 'storage_budget';
    end if;
end $$;

create function account_document() returns trigger language plpgsql as $$
declare before_bytes bigint:=0; after_bytes bigint:=0;
begin
    if tg_op<>'INSERT' and old.deletion_id is null then
        select coalesce((select size from document_content where id=old.current_content_id),0) into before_bytes;
    end if;
    if tg_op<>'DELETE' and new.deletion_id is null then
        select coalesce((select size from document_content where id=new.current_content_id),0) into after_bytes;
    end if;
    perform change_storage_budget(case when tg_op='DELETE' then old.quota_owner else new.quota_owner end,
        after_bytes-before_bytes,0);
    return case when tg_op='DELETE' then old else new end;
end $$;
create trigger document_account before insert or delete on document
    for each row execute function account_document();
comment on trigger document_account on document is
    'effect: adjust local and organization used storage bytes';

-- Retirement can change many files at once. Aggregate by account instead of
-- writing the same hot budget row once per file in a large UPDATE.
create function account_document_updates() returns trigger language plpgsql as $$
declare movement record;
begin
    for movement in
        select changes.owner,sum(changes.bytes)::bigint as bytes from (
            select d.quota_owner as owner,coalesce(c.size,0) as bytes
                from new_documents d left join document_content c on c.id=d.current_content_id where d.deletion_id is null
            union all
            select d.quota_owner as owner,-coalesce(c.size,0) as bytes
                from old_documents d left join document_content c on c.id=d.current_content_id where d.deletion_id is null
        ) changes join space s on s.id=changes.owner
        group by changes.owner,s.organization_id having sum(changes.bytes)<>0
        order by s.organization_id,changes.owner
    loop
        perform change_storage_budget(movement.owner,movement.bytes,0);
    end loop;
    return null;
end $$;
create trigger document_updates_account after update on document
    referencing old table as old_documents new table as new_documents
    for each statement execute function account_document_updates();
comment on trigger document_updates_account on document is
    'effect: aggregate local and organization used storage byte changes';

create function account_document_upload() returns trigger language plpgsql as $$
declare before_bytes bigint:=0; after_bytes bigint:=0;
begin
    if tg_op<>'INSERT' and (old.status='pending' or
        (old.status='stored' and old.purpose='source' and old.expected_content_id is not null)) then
        before_bytes:=old.reserved_bytes;
    end if;
    if tg_op<>'DELETE' and (new.status='pending' or
        (new.status='stored' and new.purpose='source' and new.expected_content_id is not null)) then
        after_bytes:=new.reserved_bytes;
    end if;
    perform change_storage_budget(case when tg_op='DELETE' then old.quota_owner else new.quota_owner end,
        0,after_bytes-before_bytes);
    return null;
end $$;
create trigger document_upload_account after insert or update or delete on document_upload
    for each row execute function account_document_upload();
comment on trigger document_upload_account on document_upload is
    'effect: adjust local and organization reserved storage bytes';

create function require_source_reservation() returns trigger language plpgsql as $$
declare previous_size bigint;
begin
    if new.purpose<>'source' then return new; end if;
    -- Parent purge detaches receipt references after processing released growth.
    if new.status<>'pending' and new.reserved_bytes=0 and not exists
        (select 1 from document where id=new.target_document_id) then return new; end if;
    if new.expected_content_id is null then
        if new.status='pending' and new.reserved_bytes<>new.size then
            raise exception 'new source reservation must cover all bytes' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
    else
        select size into previous_size from document_content
            where id=new.expected_content_id and document_id=new.target_document_id and kind='primary';
        if previous_size is null or (new.status='pending' or (new.status='stored' and new.reserved_bytes>0))
            and new.reserved_bytes<>greatest(new.size-previous_size,0) then
            raise exception 'replacement reservation must cover positive growth' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
        if new.status='stored' and new.reserved_bytes=0 and new.size>previous_size
            and not exists(select 1 from document_processing p
                where p.content_id=new.content_id and p.document_id=new.target_document_id
                and p.expected_content_id=new.expected_content_id and p.status in ('succeeded','failed')) then
            raise exception 'replacement growth remains reserved until processing is terminal' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
create trigger document_upload_source_reservation before insert or update on document_upload
    for each row execute function require_source_reservation();
comment on trigger document_upload_source_reservation on document_upload is
    'assertion: consistency - source uploads reserve initial bytes or replacement growth';

-- Terminal processing and publication belong to one application transaction.
-- A failed candidate is never readmitted: its immutable bytes enter cleanup.
create function finish_processing_content() returns trigger language plpgsql as $$
begin
    if old.status in ('pending','running') and new.status in ('succeeded','failed')
        and new.content_id<>new.expected_content_id then
        update document_upload set reserved_bytes=0
            where content_id=new.content_id and target_document_id=new.document_id
            and expected_content_id=new.expected_content_id and purpose='source' and status='stored';
        if new.status='failed' then
            update document_content set cleanup_after=greatest(clock_timestamp(),
                (select max(expires_at)+interval '60 seconds' from generation where processing_id=new.id))
                where id=new.content_id and not exists(select 1 from document
                    where current_content_id=new.content_id and deletion_id is null);
        end if;
    end if;
    return null;
end $$;
create trigger document_processing_content_finished after update of status on document_processing
    for each row execute function finish_processing_content();
comment on trigger document_processing_content_finished on document_processing is
    'effect: release replacement growth reservation and schedule failed candidate cleanup';

-- Preparation only: document_immutable still forbids changing document placement.
-- These receipts neither move data nor schedule work; activation needs the SQL/index writer.
create table document_move (
    id uuid primary key,
    document_id uuid not null references document(id) on delete cascade,
    actor text not null check (btrim(actor) <> ''),
    source_space_id uuid not null,
    source_folder_id uuid,
    destination_space_id uuid not null,
    destination_folder_id uuid,
    generation_id uuid,
    phase text not null default 'requested'
        check (phase in ('requested', 'projecting', 'completed', 'cancelled')),
    created_at timestamptz not null default now() check (isfinite(created_at)),
    finished_at timestamptz check (isfinite(finished_at)),
    check ((phase in ('completed', 'cancelled')) = (finished_at is not null)),
    check (finished_at >= created_at),
    check ((source_space_id, source_folder_id)
        is distinct from (destination_space_id, destination_folder_id))
);
comment on table document_move is 'state';
create unique index document_move_active on document_move(document_id)
    where phase in ('requested', 'projecting');
create index document_move_history on document_move(document_id, created_at desc, id);

-- Placement/generation are historical facts, not permanent FKs that block purge.
-- Only the document owns the receipt; its definitive purge removes the receipts.
create function protect_document_move() returns trigger language plpgsql as $$
declare
    source document%rowtype;
    source_organization uuid;
    destination_organization uuid;
begin
    if tg_op = 'INSERT' then
        if new.phase <> 'requested' or new.finished_at is not null then
            raise exception 'a document move starts as requested' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        select * into source from document where id = new.document_id for update;
        if not found then
            raise exception 'document move requires an existing document' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if source.session_id is not null or source.deletion_id is not null then
            raise exception 'only live drive documents can be moved' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if source.retrievable_pending or exists (
            select 1 from document_processing where document_id = source.id
                and status in ('pending', 'running')
        ) then
            raise exception 'document has unfinished processing or inclusion work' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        select organization_id into source_organization
            from space where id = source.space_id and deletion_id is null for share;
        if not found then
            raise exception 'source space must be live' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        select organization_id into destination_organization
            from space where id = new.destination_space_id and deletion_id is null for share;
        if not found then
            raise exception 'destination space must exist and be live' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if source_organization <> destination_organization then
            raise exception 'document move must stay within one organization' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if new.destination_folder_id is not null then
            perform 1 from folder where id = new.destination_folder_id
                and space_id = new.destination_space_id and deletion_id is null for share;
            if not found then
                raise exception 'destination folder must be live in destination space' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
        end if;
        -- Always capture database facts, never source placement asserted by the caller.
        new.source_space_id := source.space_id;
        new.source_folder_id := source.folder_id;
        new.generation_id := source.published_generation;
    else
        if (new.id, new.document_id, new.actor, new.source_space_id, new.source_folder_id,
                new.destination_space_id, new.destination_folder_id, new.generation_id, new.created_at)
            is distinct from
            (old.id, old.document_id, old.actor, old.source_space_id, old.source_folder_id,
                old.destination_space_id, old.destination_folder_id, old.generation_id, old.created_at) then
            raise exception 'document move request is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if new.phase = old.phase then
            if new.finished_at is distinct from old.finished_at then
                raise exception 'document move outcome is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
            return new;
        end if;
        if not ((old.phase = 'requested' and new.phase in ('projecting', 'cancelled'))
            or (old.phase = 'projecting' and new.phase = 'completed')) then
            raise exception 'invalid document move transition' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if new.phase in ('projecting', 'completed') then
            select * into source from document where id = new.document_id for update;
            if not found then
                raise exception 'document move requires an existing document' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
            if (source.space_id, source.folder_id, source.published_generation)
                is distinct from
                (new.destination_space_id, new.destination_folder_id, new.generation_id)
                or source.session_id is not null or source.deletion_id is not null then
                raise exception 'document move placement or generation does not match' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
        end if;
        if new.phase in ('completed', 'cancelled') then
            new.finished_at := clock_timestamp();
        end if;
    end if;
    return new;
end $$;
create trigger document_move_identity before insert or update on document_move
    for each row execute function protect_document_move();
comment on trigger document_move_identity on document_move is
    'assertion: consistency - live same-organization move endpoints, frozen request and valid transitions';

-- Organization-owned rows -------------------------------------------------------------

-- Space kind is immutable, so checking the referenced space on write is sufficient.
create function require_organization_space() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id = new.organization_id and kind = 'organization') then
        raise exception '% requires an organization', TG_TABLE_NAME using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

create function require_model_policy_organization() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id = new.organization_id and kind = 'organization') then
        raise exception 'model policy requires an organization' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;

-- Agents and capability offers --------------------------------------------------------

-- Configured instances are space-owned data; executable templates stay in the runtime.
-- No cascade: space purge must explicitly resolve instance retention/removal first.
create table agent_instance (
    agent_instance_id uuid primary key,
    space_id uuid not null references space (id),
    template_id uuid not null,
    source_runtime_id text not null,
    source_agent_id text not null,
    display_name varchar(255) not null,
    description varchar(500),
    enabled boolean not null default true,
    created_by text not null,
    updated_by text not null,
    tuning jsonb not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    configuration_revision bigint not null default 1 check (configuration_revision > 0),
    logical_name text collate "C" not null check (logical_name ~ '^[a-z0-9_-]{1,64}$'),
    discoverable boolean not null default false,
    constraint agent_instance_space_logical_name_key unique (space_id, logical_name),
    constraint agent_instance_id_space_unique unique (agent_instance_id, space_id)
);
comment on table agent_instance is 'configuration';
comment on column agent_instance.tuning is 'anchor: capability configuration in tuning references folder rows through library_tag_ids or chat_options.bound_library_ids, and document rows through document_uids, without foreign keys';
-- Names are trimmed on write; the index arbitrates concurrent creates.
create unique index uq_agent_instance_space_name on agent_instance (space_id, lower(display_name));
-- Organization discovery first selects spaces, then their opted-in definitions.
create index agent_discoverable_space on agent_instance(space_id, agent_instance_id) where discoverable;

-- Authenticated writers supply author identities. Logical identity is immutable.
-- Disclosure edits are ordinary authored edits, without changing instruction or
-- agent-configuration revisions. Existing no-op attribution remains intact.
create function protect_agent_definition() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if new.created_by is null or btrim(new.created_by) = '' then
            raise exception 'agent creation requires an author' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        new.updated_at := new.created_at;
        new.updated_by := new.created_by;
    else
        if new.logical_name is distinct from old.logical_name then
            raise exception 'agent logical name is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.agent_instance_id, new.space_id, new.template_id, new.source_runtime_id,
                new.source_agent_id, new.created_at, new.created_by)
            is distinct from
            (old.agent_instance_id, old.space_id, old.template_id, old.source_runtime_id,
                old.source_agent_id, old.created_at, old.created_by) then
            raise exception 'agent identity, placement and creation metadata are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.display_name, new.description, new.enabled, new.tuning, new.discoverable)
            is distinct from (old.display_name, old.description, old.enabled, old.tuning, old.discoverable) then
            if new.updated_by is null or btrim(new.updated_by) = '' then
                raise exception 'agent edit requires an author' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
            new.updated_at := clock_timestamp();
        else
            new.updated_at := old.updated_at;
            new.updated_by := old.updated_by;
        end if;
    end if;
    return new;
end $$;
create trigger agent_definition before insert or update on agent_instance
    for each row execute function protect_agent_definition();
comment on trigger agent_definition on agent_instance is
    'assertion: immutability - agent identity, placement and creation provenance; edit attribution';

-- Observations of logical pods, not deployment replicas or execution readiness.
create table runtime_catalog (
    runtime_id text primary key check (runtime_id <> '' and runtime_id = btrim(runtime_id)),
    reachable boolean not null,
    checked_at timestamptz not null default clock_timestamp(),
    observed_at timestamptz,
    check (runtime_id <> '$mcp'),
    check (runtime_id <> '$applications')
);
comment on table runtime_catalog is 'platform';

-- Dedicated knowledge-base collectors are organization-owned services, not Agent Pods.
create table kb_service (
    runtime_id text primary key check(runtime_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
    organization_id uuid not null references space(id) on delete cascade,
    issuer text not null,
    client_id text not null,
    audience text not null,
    credential_bindings text[] not null default '{}',
    revision bigint not null default 1 check(revision>0),
    unique(issuer,client_id)
);
comment on table kb_service is 'configuration';
create index kb_service_organization on kb_service(organization_id);
create trigger kb_service_organization before insert or update of organization_id on kb_service
    for each row execute function require_model_policy_organization();
comment on trigger kb_service_organization on kb_service is
    'assertion: consistency - collector owner is an organization';

create function protect_kb_service() returns trigger language plpgsql as $$
begin
    if (new.runtime_id,new.organization_id,new.issuer,new.client_id,new.audience) is distinct from
       (old.runtime_id,old.organization_id,old.issuer,old.client_id,old.audience) then
        raise exception 'collector identity and organization are immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger kb_service_identity before update on kb_service for each row execute function protect_kb_service();
comment on trigger kb_service_identity on kb_service is
    'assertion: immutability - dedicated collector identity and organization';

-- Offer origins share one governance: pods, the central managed MCP source, hosted
-- applications and dedicated collectors. A central source is not a pod: it has no
-- runtime_catalog row, ingress, templates or execution identity.
create table capability_source (
    source_id text primary key,
    origin text not null,
    runtime_id text unique references runtime_catalog(runtime_id),
    kb_service_id text unique references kb_service(runtime_id) on delete cascade,
    check (origin in ('pod','managed_mcp','application','knowledge_base')),
    check (
        (origin='pod' and runtime_id is not null and source_id=runtime_id and kb_service_id is null)
        or (origin='managed_mcp' and runtime_id is null and source_id='$mcp' and kb_service_id is null)
        or (origin='application' and runtime_id is null and source_id='$applications' and kb_service_id is null)
        or (origin='knowledge_base' and runtime_id is null and source_id=kb_service_id)
    )
);
comment on table capability_source is 'platform';
insert into capability_source values ('$mcp', 'managed_mcp', null);
insert into capability_source values ('$applications', 'application', null);

create function register_pod_capability_source() returns trigger language plpgsql as $$
begin
    insert into capability_source(source_id,origin,runtime_id) values(new.runtime_id,'pod',new.runtime_id);
    return new;
end $$;
create trigger runtime_catalog_source after insert on runtime_catalog
    for each row execute function register_pod_capability_source();
comment on trigger runtime_catalog_source on runtime_catalog is
    'effect: register the pod capability source';

-- Organization-owned MCP connections. No delete endpoint: disable instead. Offers and
-- selections survive withdrawal. A published tool inventory changes only through
-- explicit platform publication. Internal Knowledge Flow is admitted directly, never
-- as an organization connection.
create table mcp_connection (
    id uuid primary key,
    logical_name text not null check (logical_name ~ '^[a-z0-9_-]{1,64}$'),
    display_name text not null check (length(btrim(display_name)) between 1 and 255),
    description text not null check (length(description) <= 2000),
    revision bigint not null default 1 check (revision > 0),
    configuration jsonb not null check (jsonb_typeof(configuration) = 'object'),
    enabled boolean not null default false,
    published_tools jsonb not null default '[]' check (jsonb_typeof(published_tools) = 'array'),
    published_revision bigint,
    updated_by text not null,
    updated_at timestamptz not null default clock_timestamp(),
    -- Purging the owner also removes its projection and all offer permissions.
    space_id uuid not null references space(id) on delete cascade,
    check (published_revision is null or published_revision <= revision),
    unique (space_id, logical_name),
    constraint mcp_external_authentication check (
        coalesce(configuration #>> '{authentication,kind}', '') in ('none', 'bearer', 'api_key')
    )
);
comment on table mcp_connection is 'configuration';

create function protect_mcp_owner() returns trigger language plpgsql as $$
begin
    if new.space_id is distinct from old.space_id then
        raise exception 'MCP owner is immutable' using errcode = '23514', constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger mcp_owner before update of space_id on mcp_connection
    for each row execute function protect_mcp_owner();
comment on trigger mcp_owner on mcp_connection is
    'assertion: immutability - MCP connection owner';

-- The remote server's answer to the last test of the connection's configuration. The
-- update handler deletes it when the configuration changes; metadata, activation and
-- publication keep it. A row created by a test claim is `not_observed` until that test
-- completes; `refresh_token` fences the latest claim.
create table mcp_connection_observation (
    connection_id uuid primary key references mcp_connection(id) on delete cascade,
    refresh_token uuid,
    state text not null default 'not_observed'
        check (state in ('not_observed', 'available', 'unavailable')),
    error_code text,
    checked_at timestamptz,
    last_success_at timestamptz,
    observed_tools jsonb not null default '[]' check (jsonb_typeof(observed_tools) = 'array'),
    check ((state = 'not_observed') = (checked_at is null))
);
comment on table mcp_connection_observation is 'state';

-- Presentation/version and availability are owned only by the offer.
create table capability_offer (
    source_id text not null references capability_source(source_id) on delete cascade,
    capability_id text not null
        constraint runtime_capability_capability_id_check check (capability_id <> '' and capability_id = btrim(capability_id)),
    version text not null
        constraint runtime_capability_version_check check (version <> '' and version = btrim(version)),
    descriptor jsonb not null
        constraint runtime_capability_descriptor_check check (jsonb_typeof(descriptor) = 'object'),
    advertised boolean not null,
    connection_id uuid unique references mcp_connection(id) on delete cascade,
    application_id uuid unique,   -- foreign key after application
    constraint runtime_capability_pkey primary key (source_id, capability_id),
    check (
        (source_id = '$mcp' and connection_id is not null and capability_id = 'managed-mcp:' || connection_id::text)
        or (source_id <> '$mcp' and connection_id is null and capability_id not like 'managed-mcp:%')
    ),
    check (
        (source_id = '$applications' and application_id is not null and capability_id = 'application:' || application_id::text
            and descriptor->>'kind' is not distinct from 'application' and connection_id is null)
        or (source_id <> '$applications' and application_id is null and capability_id not like 'application:%')
    )
);
comment on table capability_offer is 'platform';

-- A single runtime key binds both the template and its capability offering.
-- Templates remain pod-owned even though their offers have a common owner table.
create table runtime_template_capability (
    runtime_id text not null references runtime_catalog(runtime_id),
    source_agent_id text not null check (source_agent_id <> '' and source_agent_id = btrim(source_agent_id)),
    capability_id text not null,
    default_selected boolean not null,
    primary key (runtime_id, source_agent_id, capability_id),
    foreign key (runtime_id, capability_id)
        references capability_offer (source_id, capability_id)
);
comment on table runtime_template_capability is 'platform';

-- An HTTP service origin is owned by one organization, including across UI/API roles.
create table application_service (
    origin text primary key,
    organization_id uuid not null references space(id) on delete cascade,
    unique(origin, organization_id)
);
create index application_service_organization on application_service(organization_id);
comment on table application_service is
    'configuration: Exclusive organization ownership of canonical HTTP origins; deployment isolation and DNS aliases remain operator responsibilities.';

-- Hosted applications share offer governance, never pod/template execution.
create table application (
    id uuid primary key,
    logical_name text not null check (logical_name ~ '^[a-z0-9_-]{1,64}$'),
    ui_base_url text not null check (length(ui_base_url) between 1 and 2048 and ui_base_url ~ '^https?://[^/?#@]+/[^?#]*$'),
    api_base_url text check (length(api_base_url) between 1 and 2048 and api_base_url ~ '^https?://[^/?#@]+/[^?#]*$'),
    entry_permission text not null default 'read' check (entry_permission in
        ('read','write','manage','run_evaluations','manage_evaluation_corpus','read_conversations_for_evaluation','read_usage')),
    revision bigint not null default 1 check (revision > 0),
    -- Authored presentation; Control Plane rewrites the offer projection in the same transaction.
    metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
    updated_by text not null,
    updated_at timestamptz not null default clock_timestamp(),
    source_id text not null default '$applications' check (source_id = '$applications'),
    capability_id text generated always as ('application:' || id::text) stored,
    organization_id uuid not null references space(id) on delete cascade,
    ui_origin text generated always as (substring(ui_base_url from '^https?://[^/]+')) stored,
    api_origin text generated always as (substring(api_base_url from '^https?://[^/]+')) stored,
    foreign key(source_id, capability_id) references capability_offer(source_id, capability_id) deferrable initially deferred,
    unique (organization_id, logical_name),
    foreign key(ui_origin, organization_id) references application_service(origin, organization_id) deferrable initially deferred,
    foreign key(api_origin, organization_id) references application_service(origin, organization_id) deferrable initially deferred
);
comment on table application is 'configuration';
alter table capability_offer add foreign key (application_id) references application(id)
    on delete cascade deferrable initially deferred;

create function preserve_application_identity() returns trigger language plpgsql as $$
begin
    if (new.id,new.logical_name,new.organization_id) is distinct from (old.id,old.logical_name,old.organization_id) then
        raise exception 'application identity and owner are immutable' using errcode = '23514', constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger application_identity before update on application
    for each row execute function preserve_application_identity();
comment on trigger application_identity on application is
    'assertion: immutability - application UUID, logical name and owning organization';
create trigger application_organization before insert or update of organization_id on application
    for each row execute function require_model_policy_organization();
comment on trigger application_organization on application is
    'assertion: consistency - application owner is an organization';

-- A row enables one offer for every space of the organization; no row denies it.
create table organization_capability (
    organization_id uuid not null references space (id) on delete cascade,
    source_id text not null,
    capability_id text not null,
    enabled_by text not null,
    enabled_at timestamptz not null default now(),
    primary key (organization_id, source_id, capability_id),
    foreign key (source_id, capability_id)
        references capability_offer(source_id, capability_id) on delete cascade
);
comment on table organization_capability is 'configuration';
create trigger organization_capability_organization before insert or update of organization_id
    on organization_capability for each row execute function require_organization_space();
comment on trigger organization_capability_organization on organization_capability is
    'assertion: consistency - capability policy belongs to an organization';

-- A missing policy inherits the parent's ceiling. A present empty allow-list
-- denies every offer. Retain an inherit row after reset so stale editors cannot
-- recreate an old revision (ABA). The organization remains the root authority.
create table space_capability_policy (
    space_id uuid not null references space(id) on delete cascade,
    source_id text not null references capability_source(source_id) on delete cascade,
    revision bigint not null check (revision > 0),
    restricted boolean not null,
    updated_by text not null check (btrim(updated_by) <> ''),
    updated_at timestamptz not null default clock_timestamp(),
    primary key (space_id, source_id)
);
comment on table space_capability_policy is 'configuration';
create table space_capability_permission (
    space_id uuid not null,
    source_id text not null,
    capability_id text not null,
    primary key (space_id, source_id, capability_id),
    constraint space_capability_permission_space_id_runtime_id_fkey
        foreign key (space_id, source_id) references space_capability_policy(space_id, source_id) on delete cascade,
    foreign key (source_id, capability_id)
        references capability_offer(source_id, capability_id) on delete cascade
);
comment on table space_capability_permission is 'configuration';
create function require_local_capability_space() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id = new.space_id and kind in ('team', 'project')) then
        raise exception 'local offer policy requires a team or project' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger space_capability_policy_kind before insert or update of space_id
    on space_capability_policy for each row execute function require_local_capability_space();
comment on trigger space_capability_policy_kind on space_capability_policy is
    'assertion: consistency - local capability policy belongs to a team or project';

-- The owning connection, application or collector is the only ownership fact. Grants
-- cannot cross organizations, including direct SQL writes; no scope is copied onto
-- the offer projection.
create function require_owned_offer_permission_scope() returns trigger language plpgsql as $$
declare target uuid; owner uuid;
begin
    if tg_table_name='organization_capability' then target:=new.organization_id;
    else select organization_id into target from space where id=new.space_id; end if;
    select coalesce(a.organization_id,s.organization_id,k.organization_id) into owner
    from capability_offer o
    left join application a on a.id=o.application_id
    left join mcp_connection c on c.id=o.connection_id
    left join space s on s.id=c.space_id
    left join kb_service k on k.runtime_id=o.source_id
    where o.source_id=new.source_id and o.capability_id=new.capability_id;
    if owner is not null and owner<>target then
        raise exception 'offer permission outside owning organization' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger organization_owned_offer_scope before insert or update on organization_capability
    for each row execute function require_owned_offer_permission_scope();
comment on trigger organization_owned_offer_scope on organization_capability is
    'assertion: consistency - owned offer authorization stays in its organization';
create trigger local_owned_offer_scope before insert or update on space_capability_permission
    for each row execute function require_owned_offer_permission_scope();
comment on trigger local_owned_offer_scope on space_capability_permission is
    'assertion: consistency - local owned offer permission stays in its organization';

-- Roles and space settings ------------------------------------------------------------

-- Direct business roles. All mutations share the platform/organization advisory locks.
create table platform_role_grant (
 subject text not null,
 role text not null check (role in ('platform_admin','platform_observer','feature_manager','prompt_editor')),
 primary key(subject, role)
);
comment on table platform_role_grant is 'platform';
-- Organization diagnostics are delegated by the organization admin: the observer role
-- grants neither business content access nor technical settings writes.
create table space_role_grant (
 space_id uuid not null references space(id) on delete cascade,
 subject text not null,
 role text not null check (role in ('member', 'editor', 'owner', 'analyst', 'organization_admin', 'organization_observer')),
 primary key(space_id, subject, role)
);
comment on table space_role_grant is 'configuration';
create index space_role_subject on space_role_grant(subject, space_id);
create table agent_template_policy (
 organization_id uuid not null references space(id) on delete cascade,
 template_id uuid not null,
 primary key(organization_id, template_id)
);
comment on table agent_template_policy is 'configuration';

-- Referenced kinds and placement are immutable; only creation needs this check.
create function require_space_hierarchy() returns trigger language plpgsql as $$
begin
    if new.kind <> 'organization' and not exists (
        select 1 from space where id = new.organization_id and kind = 'organization'
    ) then
        raise exception 'space requires an organization root' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.kind = 'project' and not exists (
        select 1 from space where id = new.parent_id and kind = 'team'
    ) then
        raise exception 'project requires a team parent' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger space_hierarchy after insert on space
    for each row execute function require_space_hierarchy();
comment on trigger space_hierarchy on space is
    'assertion: consistency - organization root and project team parent';

create function require_space_role_scope() returns trigger language plpgsql as $$
declare
    target_kind space_kind;
    target_owner text;
begin
    select kind, personal_owner into target_kind, target_owner from space where id = new.space_id;
    if target_kind = 'personal' and target_owner <> new.subject then
        raise exception 'personal space roles require its owner' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.role in ('organization_admin', 'organization_observer') and target_kind <> 'organization' then
        raise exception 'organization governance role requires an organization' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger space_role_scope before insert or update of space_id, subject, role
    on space_role_grant for each row execute function require_space_role_scope();
comment on trigger space_role_scope on space_role_grant is
    'assertion: consistency - personal owner and organization admin scope';

-- Every space role is an addition to membership (#3661): owner, editor, analyst,
-- organization admin and organization observer all imply `member` of that space.
-- Control Plane writes and audits the implied grant; this trigger only refuses, at
-- commit, a (space, subject) holding another role without `member`. Platform roles
-- live in platform_role_grant and never imply membership.
create function require_space_membership() returns trigger language plpgsql as $$
begin
    -- An update is checked on both its old and its new holder.
    if exists (
        select 1 from (
            select old.space_id, old.subject where TG_OP <> 'INSERT'
            union select new.space_id, new.subject where TG_OP <> 'DELETE'
        ) as holder(space_id, subject)
        where exists (select 1 from space_role_grant r where r.space_id = holder.space_id
                and r.subject = holder.subject and r.role <> 'member')
            and not exists (select 1 from space_role_grant r where r.space_id = holder.space_id
                and r.subject = holder.subject and r.role = 'member')
    ) then
        raise exception 'every space role requires membership' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return null;
end $$;
-- Deferred, so a transaction may write the role before its membership or remove
-- every role of a person in any order.
create constraint trigger space_role_membership after insert or update or delete on space_role_grant
    deferrable initially deferred
    for each row execute function require_space_membership();
comment on trigger space_role_membership on space_role_grant is
    'assertion: consistency - every space role holder is a member of that space';

create trigger agent_template_policy_organization before insert or update of organization_id
    on agent_template_policy for each row execute function require_organization_space();
comment on trigger agent_template_policy_organization on agent_template_policy is
    'assertion: consistency - template policy belongs to an organization';

-- A shareable link admits organization members as permanent team members.
-- Its expiration limits redemption, never the lifetime of an existing role.
create table team_join_link (
    space_id uuid primary key references space(id) on delete cascade,
    token uuid not null unique,
    created_by text not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    check (expires_at > created_at)
);
comment on table team_join_link is 'secret';
create function require_team_join_link() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id = new.space_id and kind = 'team') then
        raise exception 'Join links belong to teams' using errcode = '23514',
            constraint = 'team_join_link_space_kind', table = TG_TABLE_NAME;
    end if;
    return new;
end;
$$;
create trigger team_join_link_space before insert or update of space_id on team_join_link
    for each row execute function require_team_join_link();
comment on trigger team_join_link_space on team_join_link is
    'assertion: consistency - shareable membership links belong only to teams';

-- A space's business context: stakes, goals, constraints, jargon and rules written by
-- its Owner. Every agent turn receives the chain organization -> team -> project (or
-- personal space) fixed at admission. No row means no context; clearing the text
-- deletes the row.
create table space_context (
    space_id uuid primary key references space(id) on delete cascade,
    text text not null check (char_length(text) between 1 and 3000 and text = btrim(text)),
    updated_by text not null,
    updated_at timestamptz not null
);
comment on table space_context is
    'configuration: Business context of a space, injected into agent prompts for turns in that space and its descendants';

-- Models ------------------------------------------------------------------------------

-- Platform sources are independent of pods. Configuration contains secret references only.
-- Deployment sources and organization-owned connections publish through the same
-- inventory. Their encrypted credential lives in organization_model_credential, never
-- configuration JSON or a public projection.
create table model_source (
    source_id text collate "C" primary key check (source_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
    configuration jsonb not null check (
        jsonb_typeof(configuration) = 'object'
        and configuration->>'source_id' = source_id
        and (configuration->>'revision')::bigint > 0
    ),
    managed boolean not null default false,
    constraint model_source_required_configuration_fields check (
        configuration->>'source_id' is not null and configuration->>'revision' is not null
    )
);
comment on table model_source is 'platform';

-- Discovery's observation of a source, created with it and never deleted before it:
-- snapshot_revision only grows, so offers and admissions compare it without ABA. A
-- configuration change resets the attempt, not the snapshot. Writers lock the source
-- row first; `refresh_token` fences the latest discovery claim.
create table model_source_observation (
    source_id text collate "C" primary key references model_source (source_id) on delete cascade,
    refresh_token uuid,
    state text not null default 'not_observed'
        check (state in ('not_observed', 'ok', 'unavailable', 'invalid', 'incomplete')),
    error_code text,
    checked_at timestamptz,
    last_success_at timestamptz,
    snapshot_revision bigint not null default 0 check (snapshot_revision >= 0),
    snapshot_source_revision bigint
);
comment on table model_source_observation is 'state';

create table model_offer (
    source_id text collate "C" not null references model_source (source_id),
    upstream_model_id text collate "C" not null
        check (octet_length(upstream_model_id) between 1 and 256
               and upstream_model_id = btrim(upstream_model_id)),
    metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
    first_seen_at timestamptz not null,
    last_seen_at timestamptz not null,
    advertised boolean not null,
    withdrawn_at timestamptz,
    primary key (source_id, upstream_model_id),
    check (advertised = (withdrawn_at is null))
);
comment on table model_offer is 'platform';

-- Organization decisions are separate from platform observations and platform authority.
-- The organization's document models are decided with its chat models. Knowledge Flow
-- embeds the organization's corpus with one model: the first indexing claim locks it,
-- since a vector index cannot mix embedding spaces. Vision describes document images.
-- The active corpus and the dedicated model choices belong to this atomic policy.
create table organization_model_policy (
    organization_id uuid primary key references space (id) on delete cascade,
    revision bigint not null check (revision > 0),
    default_source_id text collate "C",
    default_upstream_model_id text collate "C",
    fallback_source_id text collate "C",
    fallback_upstream_model_id text collate "C",
    created_by text not null,
    created_at timestamptz not null default now(),
    updated_by text not null,
    updated_at timestamptz not null default now(),
    title_source_id text collate "C",
    title_upstream_model_id text collate "C",
    embedding_source_id text collate "C",
    embedding_upstream_model_id text collate "C",
    embedding_locked_at timestamptz,
    vision_source_id text collate "C",
    vision_upstream_model_id text collate "C",
    corpus_generation uuid,
    creation_assistant_source_id text collate "C",
    creation_assistant_upstream_model_id text collate "C",
    transcription_source_id text collate "C",
    transcription_upstream_model_id text collate "C",
    reranker_source_id text collate "C",
    reranker_upstream_model_id text collate "C",
    check ((default_source_id is null) = (default_upstream_model_id is null)),
    check ((fallback_source_id is null) = (fallback_upstream_model_id is null)),
    check ((title_source_id is null) = (title_upstream_model_id is null)),
    check ((embedding_source_id is null) = (embedding_upstream_model_id is null)),
    check (embedding_locked_at is null or embedding_source_id is not null),
    check ((vision_source_id is null) = (vision_upstream_model_id is null)),
    check ((creation_assistant_source_id is null) = (creation_assistant_upstream_model_id is null)),
    check ((transcription_source_id is null) = (transcription_upstream_model_id is null)),
    check ((reranker_source_id is null) = (reranker_upstream_model_id is null))
);
comment on table organization_model_policy is 'configuration';

create table organization_model_permission (
    organization_id uuid not null references organization_model_policy (organization_id) on delete cascade,
    source_id text collate "C" not null,
    upstream_model_id text collate "C" not null,
    reasoning_enabled boolean not null default false,
    primary key (organization_id, source_id, upstream_model_id),
    foreign key (source_id, upstream_model_id) references model_offer (source_id, upstream_model_id)
);
comment on table organization_model_permission is 'configuration';

-- Defer membership checks until the atomic replacement is complete. A revocation must
-- explicitly clear or replace its selected models in that same transaction.
alter table organization_model_policy
    add foreign key (organization_id, default_source_id, default_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, fallback_source_id, fallback_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, title_source_id, title_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, embedding_source_id, embedding_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, vision_source_id, vision_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, creation_assistant_source_id, creation_assistant_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, transcription_source_id, transcription_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred,
    add foreign key (organization_id, reranker_source_id, reranker_upstream_model_id)
        references organization_model_permission (organization_id, source_id, upstream_model_id)
        deferrable initially deferred;

create trigger model_policy_organization before insert or update of organization_id
    on organization_model_policy for each row execute function require_model_policy_organization();
comment on trigger model_policy_organization on organization_model_policy is
    'assertion: consistency - model policy belongs to an organization';

-- Explicit platform assignments; discovery never grants organization access.
create table organization_model_source (
    organization_id uuid not null references space (id) on delete cascade,
    source_id text collate "C" not null references model_source (source_id),
    primary key (organization_id, source_id)
);
comment on table organization_model_source is 'configuration';
create trigger model_source_organization before insert or update of organization_id
    on organization_model_source for each row execute function require_model_policy_organization();
comment on trigger model_source_organization on organization_model_source is
    'assertion: consistency - model source belongs to an organization';

-- A row also remembers an administered policy, even after that policy is deleted.
-- completed_at additionally records completion of the one-time source assignment.
-- Neither deleting permissions/policy nor removing YAML resets this receipt.
create table organization_model_initialization (
    organization_id uuid primary key references space (id) on delete cascade,
    completed_at timestamptz
);
comment on table organization_model_initialization is 'state';
create trigger model_initialization_organization before insert or update of organization_id
    on organization_model_initialization for each row execute function require_model_policy_organization();
comment on trigger model_initialization_organization on organization_model_initialization is
    'assertion: consistency - model initialization belongs to an organization';

create function remember_model_policy_initialization() returns trigger language plpgsql as $$
begin
    insert into organization_model_initialization (organization_id) values (new.organization_id)
        on conflict (organization_id) do nothing;
    return new;
end $$;
create trigger remember_model_policy after insert on organization_model_policy
    for each row execute function remember_model_policy_initialization();
comment on trigger remember_model_policy on organization_model_policy is
    'effect: record organization model-policy initialization';

-- Local restrictions and preferences, never model grants.
create table space_model_policy (
    space_id uuid primary key references space(id) on delete cascade,
    revision bigint not null check (revision > 0),
    default_source_id text collate "C",
    default_upstream_model_id text collate "C",
    updated_by text not null,
    updated_at timestamptz not null default clock_timestamp(),
    check ((default_source_id is null) = (default_upstream_model_id is null)),
    foreign key (default_source_id, default_upstream_model_id)
        references model_offer(source_id, upstream_model_id)
);
comment on table space_model_policy is 'configuration';
create table space_model_setting (
    space_id uuid not null references space_model_policy(space_id) on delete cascade,
    source_id text collate "C" not null,
    upstream_model_id text collate "C" not null,
    disabled boolean not null,
    reasoning_default_on boolean not null,
    primary key (space_id, source_id, upstream_model_id),
    foreign key (source_id, upstream_model_id) references model_offer(source_id, upstream_model_id),
    check (disabled or reasoning_default_on),
    check (not (disabled and reasoning_default_on))
);
comment on table space_model_setting is 'configuration';
create function require_local_model_policy() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from space where id=new.space_id and kind in ('team','project')) then
        raise exception 'local model policy requires a team or project' using errcode = '23514',
            constraint = 'space_model_policy_kind', table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger space_model_policy_kind before insert or update on space_model_policy
    for each row execute function require_local_model_policy();
comment on trigger space_model_policy_kind on space_model_policy is
    'assertion: consistency - local model policy belongs to a team or project';

-- Every permission requires an explicit platform source assignment from creation.
alter table organization_model_permission
    add constraint organization_model_permission_source_assignment
    foreign key (organization_id, source_id)
    references organization_model_source (organization_id, source_id);

-- An organization-owned connection. Retained source/offer keys preserve corpus
-- provenance after deletion; deleting an organization also removes its credential.
create table organization_model_catalog (
    source_id text collate "C" primary key references model_source(source_id),
    organization_id uuid not null references space(id) on delete cascade,
    name text not null check (length(btrim(name)) between 1 and 128),
    deleted_at timestamptz
);
comment on table organization_model_catalog is 'configuration';
create index organization_model_catalog_owner on organization_model_catalog(organization_id);
create trigger model_catalog_organization before insert or update of organization_id
    on organization_model_catalog for each row execute function require_model_policy_organization();
comment on trigger model_catalog_organization on organization_model_catalog is
    'assertion: consistency - a catalogue belongs to an organization';

-- The provider token of an organization-owned connection, sealed by Control Plane.
-- Kept apart from configuration; the soft delete removes it; the catalogue row stays.
create table organization_model_credential (
    source_id text collate "C" primary key
        references organization_model_catalog(source_id) on delete cascade,
    encrypted_token bytea not null
);
comment on table organization_model_credential is 'secret';

-- An active connection holds its credential and a deleted one none, checked at commit
-- on the old and new keys of a changed row.
create function require_model_credential() returns trigger language plpgsql as $$
begin
    if exists (
        select 1 from organization_model_catalog c
        where c.source_id in (old.source_id, new.source_id)
            and (c.deleted_at is null) <> exists (
                select 1 from organization_model_credential k where k.source_id = c.source_id)
    ) then
        raise exception 'a model catalogue holds its credential exactly while active' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return null;
end $$;
-- Deferred, so a transaction may write the connection before its credential.
create constraint trigger model_catalog_credential after insert or update of source_id, deleted_at
    on organization_model_catalog deferrable initially deferred
    for each row execute function require_model_credential();
comment on trigger model_catalog_credential on organization_model_catalog is
    'assertion: consistency - an active catalogue has its credential, a deleted one none';
create constraint trigger model_credential_catalog after insert or update of source_id or delete
    on organization_model_credential deferrable initially deferred
    for each row execute function require_model_credential();
comment on trigger model_credential_catalog on organization_model_credential is
    'assertion: consistency - a credential belongs to an active catalogue, which keeps it';

create function require_owned_model_source() returns trigger language plpgsql as $$
begin
    if exists(select 1 from model_source where source_id=new.source_id and managed)
       and not exists(select 1 from organization_model_catalog where source_id=new.source_id
           and organization_id=new.organization_id and deleted_at is null) then
        raise exception 'model catalogue belongs to another organization' using errcode='23514';
    end if;
    return new;
end $$;
create trigger model_source_owner before insert or update on organization_model_source
    for each row execute function require_owned_model_source();
comment on trigger model_source_owner on organization_model_source is
    'assertion: consistency - only the owning organization can assign its managed catalogue';

-- Complements belong to an organization, including for a shared deployment source.
-- One owner's corrections must never change another organization's model facts.
create table organization_model_metadata (
    organization_id uuid not null references space(id) on delete cascade,
    source_id text collate "C" not null,
    upstream_model_id text collate "C" not null,
    complements jsonb not null default '{}'::jsonb check(jsonb_typeof(complements)='object'),
    revision bigint not null default 0 check(revision>=0),
    primary key(organization_id,source_id,upstream_model_id),
    foreign key(source_id,upstream_model_id) references model_offer(source_id,upstream_model_id),
    foreign key(organization_id,source_id) references organization_model_source(organization_id,source_id) on delete cascade
);
comment on table organization_model_metadata is 'configuration';

create function effective_model_metadata(org uuid,source text,model text) returns jsonb
    language sql stable security definer set search_path=control_plane,pg_temp as $$
    select o.metadata || coalesce(c.complements,'{}'::jsonb)
        || jsonb_build_object('provenance',coalesce(o.metadata->'provenance','{}'::jsonb)||coalesce(c.provenance,'{}'::jsonb))
    from model_offer o left join lateral (
        select jsonb_object_agg(x.key,x.value) as complements,
            jsonb_object_agg(x.key,'manual'::text) as provenance
        from organization_model_metadata m cross join lateral jsonb_each(m.complements) x
        where m.organization_id=org and m.source_id=source and m.upstream_model_id=model
            and (x.key='display_name' or o.metadata->'provenance'->>x.key is distinct from 'provider')
            and not coalesce((x.key='embedding' and o.metadata->'chat'='true'::jsonb and o.metadata->'provenance'->>'chat'='provider'),false)
            and not coalesce((x.key='chat' and o.metadata->'embedding'='true'::jsonb and o.metadata->'provenance'->>'embedding'='provider'),false)
            and not coalesce((x.key like 'reasoning\_%' escape '\' and o.metadata->'reasoning'='false'::jsonb and o.metadata->'provenance'->>'reasoning'='provider'),false)
    ) c on true where o.source_id=source and o.upstream_model_id=model
$$;
revoke execute on function effective_model_metadata(uuid,text,text) from public;
grant execute on function effective_model_metadata(uuid,text,text) to fred_kf_reader;

-- A selection can try an unclassified offer. Known uses and explicit refusals
-- still govern eligibility. Keep policy, admission and document readers aligned.
create function model_use_options(metadata jsonb) returns jsonb
    language sql immutable strict as $$
    with reported as (
        select metadata->'chat' as chat,
               metadata->'embedding' as embedding,
               metadata->'vision' as vision,
               metadata->'rerank' as rerank,
               coalesce(nullif(metadata->'audio_transcription', 'null'::jsonb),
                        metadata->'provider_capabilities'->'audio_transcription') as transcription
    ), classified as (
        select *, not coalesce('true'::jsonb in (chat, embedding, vision, transcription, rerank), false)
            and not exists (
                select 1 from unnest(array['completion_fim', 'classification', 'ocr',
                    'audio_transcription_realtime', 'audio_generation', 'speech_generation']) as capability(name)
                where metadata->'provider_capabilities'->capability.name = 'true'::jsonb
            ) as unverified
        from reported
    ), options as (
        select unverified, vision, rerank,
               coalesce(chat='true'::jsonb, false) or
                   (unverified and chat is distinct from 'false'::jsonb) as can_chat,
               coalesce(embedding='true'::jsonb, false) or
                   (unverified and embedding is distinct from 'false'::jsonb) as can_embed,
               coalesce(transcription='true'::jsonb, false) or
                   (unverified and transcription is distinct from 'false'::jsonb) as can_transcribe
        from classified
    )
    select jsonb_build_object('unverified', unverified, 'chat', can_chat, 'embedding', can_embed,
        'vision', can_chat and vision is distinct from 'false'::jsonb, 'transcription', can_transcribe,
        'rerank', coalesce(rerank='true'::jsonb, false))
    from options
$$;
revoke execute on function model_use_options(jsonb) from public;
grant execute on function model_use_options(jsonb) to fred_kf_reader;

-- Organization-owned access positions, separate from a team's own restrictions.
-- No row means inheritance. A null team_id addresses all personal spaces, never
-- an individual user. Enabled never grants a model outside organization permission.
create table organization_model_scope (
    organization_id uuid not null,
    source_id text collate "C" not null,
    upstream_model_id text collate "C" not null,
    team_id uuid,
    enabled boolean not null,
    updated_by text not null,
    updated_at timestamptz not null default clock_timestamp(),
    unique nulls not distinct (organization_id, source_id, upstream_model_id, team_id),
    foreign key (organization_id, source_id)
        references organization_model_source (organization_id, source_id) on delete cascade,
    foreign key (source_id, upstream_model_id)
        references model_offer (source_id, upstream_model_id),
    foreign key (team_id, organization_id)
        references space (id, organization_id) on delete cascade
);
comment on table organization_model_scope is 'configuration';
create index organization_model_scope_restrictions
    on organization_model_scope (organization_id, team_id, source_id, upstream_model_id)
    where not enabled;
create function require_model_scope_team() returns trigger language plpgsql as $$
begin
    if new.team_id is not null and not exists (
        select 1 from space where id = new.team_id and organization_id = new.organization_id
            and kind = 'team' and deletion_id is null
    ) then
        raise exception 'model scope requires an active team in its organization' using errcode = '23514';
    end if;
    return new;
end $$;
create trigger organization_model_scope_team before insert or update on organization_model_scope
    for each row execute function require_model_scope_team();
comment on trigger organization_model_scope_team on organization_model_scope is
    'assertion: consistency - organization model access targets an active local team or the personal class';

-- Temporal delivers each reconstruction into a separate physical namespace.
-- A manual resume gets a new execution identity and keeps its corpus and cursor.
create table organization_vector_reindex (
    id uuid primary key,
    organization_id uuid not null references space(id) on delete cascade,
    requested_by text not null,
    status text not null check(status in ('pending','running','failed','succeeded')),
    -- The model credential stays in organization_model_credential; claims re-read it.
    admission jsonb not null check(not admission ? 'encrypted_credential'),
    cursor uuid,
    completed bigint not null default 0 check(completed>=0),
    total bigint not null check(total>=0),
    lease uuid,
    lease_until timestamptz,
    document_id uuid,
    chunk_cursor bigint not null default 0 check(chunk_cursor>=0),
    deadline_at timestamptz not null default clock_timestamp()+interval '1 day',
    error_code text,
    created_at timestamptz not null default clock_timestamp(),
    completed_at timestamptz,
    execution_id uuid not null default gen_random_uuid(),
    dispatch_after timestamptz not null default clock_timestamp(),
    unique(organization_id,id)
);
comment on table organization_vector_reindex is 'state';
create index vector_reindex_due on organization_vector_reindex(dispatch_after,id)
    where status in ('pending','running');
create unique index vector_reindex_active on organization_vector_reindex(organization_id)
    where status in ('pending','running');
create index vector_reindex_latest on organization_vector_reindex(organization_id,created_at desc,id desc);

-- Storage retirement outlives an organization; no FK may discard this intent
-- before a remote store has actually been removed.
create table vector_corpus_retirement (
    organization_id uuid not null,
    corpus_generation uuid,
    due_at timestamptz not null default clock_timestamp(),
    replaced_by uuid,
    cleaned_at timestamptz,
    unique nulls not distinct(organization_id,corpus_generation)
);
comment on table vector_corpus_retirement is 'state';
create index vector_corpus_retirement_due on vector_corpus_retirement(due_at);
create unique index vector_corpus_replacement on vector_corpus_retirement(replaced_by)
    where replaced_by is not null;

-- Policy always points at the active generation, including during reconstruction.
-- The worker's final receipt and the policy swap are committed together.
alter table organization_model_policy
    add foreign key(organization_id,corpus_generation) references organization_vector_reindex(organization_id,id) deferrable initially deferred;

-- The lock is a corpus fact: no policy write changes or releases it, and the policy
-- cannot disappear while its organization exists (organization deletion cascades).
create function keep_locked_embedding() returns trigger language plpgsql as $$
begin
    if tg_op='DELETE' then
        if old.embedding_locked_at is not null and exists(select 1 from space where id=old.organization_id) then
            raise exception 'the indexed corpus keeps its embedding model' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        return old;
    end if;
    if new.corpus_generation is distinct from old.corpus_generation then
        if new.embedding_locked_at is distinct from old.embedding_locked_at or not exists(
            select 1 from organization_vector_reindex r
            where r.organization_id=new.organization_id and r.id=new.corpus_generation and r.status='succeeded'
              and r.admission->'selection'->'key'->>'source_id'=new.embedding_source_id
              and r.admission->'selection'->'key'->>'upstream_model_id'=new.embedding_upstream_model_id
        ) then
            raise exception 'activating a corpus requires a successful reconstruction' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif old.embedding_locked_at is not null
        and (new.embedding_source_id,new.embedding_upstream_model_id,new.embedding_locked_at)
            is distinct from (old.embedding_source_id,old.embedding_upstream_model_id,old.embedding_locked_at) then
        raise exception 'the indexed corpus keeps its embedding model; changing it requires reindexing' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger organization_embedding_locked before update or delete on organization_model_policy
    for each row execute function keep_locked_embedding();
comment on trigger organization_embedding_locked on organization_model_policy is
    'assertion: consistency - an indexed corpus changes models only after successful reconstruction';

-- The unpublished target also needs physical cleanup if the organization is purged.
create function retire_organization_corpus() returns trigger language plpgsql as $$
begin
    insert into vector_corpus_retirement(organization_id,corpus_generation)
        values(old.organization_id,old.corpus_generation) on conflict do nothing;
    insert into vector_corpus_retirement(organization_id,corpus_generation)
        select organization_id,id from organization_vector_reindex
        where organization_id=old.organization_id and status<>'succeeded' on conflict do nothing;
    return old;
end $$;
create trigger retire_organization_corpus before delete on organization_model_policy
    for each row execute function retire_organization_corpus();
comment on trigger retire_organization_corpus on organization_model_policy is
    'effect: retain physical corpus retirement after organization deletion';

-- Conversations -----------------------------------------------------------------------

-- Product index only. Runtime owns messages/checkpoints. Immutable identifiers
-- deliberately have no cascading FK: retirement/purge must not erase provenance.
create table session_metadata (
    session_id uuid primary key,
    user_id text not null,
    space_id uuid not null,
    agent_instance_id uuid not null,
    template_id uuid not null,
    runtime_id text not null,
    agent_display_name varchar(255) not null,
    title varchar(500),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    deletion_id uuid references deletion (id),
    agent_configuration_revision bigint not null check (agent_configuration_revision > 0),
    -- Provenance survives independent agent/space purge; no foreign key.
    agent_space_id uuid,
    -- New sessions explicitly opt in to an automatic title; the first admitted
    -- execution consumes eligibility once.
    title_pending boolean not null default false,
    title_attempt uuid,
    -- Agent delegation (#3799): a delegated call runs the callee agent in its own
    -- conversation, a child of the caller's conversation and exchange. Same rule as
    -- the parent identifiers: provenance only, no cascading foreign key. Deleting a
    -- parent retires its children in the same transaction, each under its own receipt.
    parent_session_id uuid,
    parent_exchange_id text,
    check (not title_pending or title_attempt is null),
    constraint session_parent_exchange check (
        (parent_session_id is null) = (parent_exchange_id is null)
        and (parent_exchange_id is null
            or char_length(parent_exchange_id) between 1 and 256)
        and parent_session_id is distinct from session_id
    )
);
comment on table session_metadata is 'data';
-- The sidebar listing uses this index: it reads all of the
-- person's conversations in the space, so a partial copy without children would
-- only double the index writes of each turn's updated_at.
create index session_metadata_owner_activity
    on session_metadata (space_id, user_id, updated_at desc, session_id);
-- Space cleanup takes the next live conversations in placement/identity order.
-- Assigning a child receipt removes its entry, including blocked Python sessions,
-- so subsequent bounded visits do not scan the already-materialized manifest.
create index session_metadata_retirement_queue
    on session_metadata (space_id, session_id) where deletion_id is null;
create index session_metadata_parent on session_metadata (parent_session_id)
    where parent_session_id is not null;

-- An attachment lives in its conversation's space.
alter table session_metadata add unique (session_id, space_id);
alter table document add foreign key (session_id, space_id)
    references session_metadata (session_id, space_id);
-- Keep failed-upload manifests attached to the root until object cleanup is confirmed.
alter table document_upload add constraint document_upload_session_fkey
    foreign key (session_id, space_id) references session_metadata(session_id, space_id) on delete restrict;

-- Runtime owns its payload tables. The shared PostgreSQL root owns their lifetime.
-- REFERENCES permits runtime migrations to bind them without reading or mutating
-- Control Plane data. Bootstrap also preserves this narrow schema access on replay.
grant usage on schema control_plane to fred_runtime;
grant references (session_id) on session_metadata to fred_runtime;

-- A conversation runs its agent in the agent's own space or in a space below it.
create function protect_session_association() returns trigger language plpgsql as $$
declare
    deployment uuid;
    agent_organization uuid;
    chat_organization uuid;
    agent_template uuid;
    agent_runtime text;
    chat_parent uuid;
begin
    if tg_op = 'INSERT' then
        -- Hold the association's sources through commit, including against concurrent purge.
        select a.space_id, sa.organization_id, sc.organization_id, a.template_id, a.source_runtime_id,
            sc.parent_id
            into deployment, agent_organization, chat_organization, agent_template, agent_runtime,
                chat_parent
            from agent_instance a
            join space sa on sa.id = a.space_id
            join space sc on sc.id = new.space_id
            where a.agent_instance_id = new.agent_instance_id
            for key share of a, sa, sc;
        if not found then
            raise exception 'conversation requires an existing agent and conversation space' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.agent_space_id is not null and new.agent_space_id <> deployment)
            or agent_organization <> chat_organization
            or (deployment not in (new.space_id, chat_organization)
                and deployment is distinct from chat_parent)
            or new.template_id <> agent_template or new.runtime_id <> agent_runtime then
            raise exception 'conversation agent association is inconsistent' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        new.agent_space_id := deployment;
    elsif (new.session_id, new.space_id, new.user_id, new.agent_instance_id,
            new.agent_space_id, new.template_id, new.runtime_id,
            new.parent_session_id, new.parent_exchange_id)
        is distinct from
          (old.session_id, old.space_id, old.user_id, old.agent_instance_id,
            old.agent_space_id, old.template_id, old.runtime_id,
            old.parent_session_id, old.parent_exchange_id) then
        raise exception 'conversation ownership and agent association are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger session_association before insert or update on session_metadata
    for each row execute function protect_session_association();
comment on trigger session_association on session_metadata is
    'assertion: consistency - same-organization conversation association and immutable ownership';

-- A purged UUID must never become a new parent for an old admitted writer.
-- Deletion receipts intentionally survive their target and are never recycled.
create function forbid_session_recreation() returns trigger language plpgsql as $$
begin
    if exists (select 1 from deletion where target_kind = 'session' and target_id = new.session_id) then
        raise exception 'retired conversation identifier cannot be reused' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger session_identity_not_reused before insert on session_metadata
    for each row execute function forbid_session_recreation();
comment on trigger session_identity_not_reused on session_metadata is
    'assertion: immutability - retired conversation identifiers cannot be reused';

-- Rig owns the log format. The Control Plane owns its lifetime; retirement retains
-- it, and effective session purge removes it atomically with the product metadata.
create table embedded_agent_conversation (
    session_id uuid primary key references session_metadata (session_id) on delete cascade,
    log bytea not null
);
comment on table embedded_agent_conversation is 'data';

-- No foreign keys: consumption provenance survives session, agent and space purge.
create table model_usage (
    report_id uuid not null,
    session_id uuid not null,
    exchange_id text not null check (char_length(exchange_id) between 1 and 256
        and exchange_id = btrim(exchange_id) and exchange_id !~ '[[:cntrl:]]'),
    occurred_at timestamptz not null,
    space_id uuid not null,
    user_id text not null,
    agent_instance_id uuid not null,
    model_source_id text collate "C" not null
        check (model_source_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
    upstream_model_id text collate "C" not null
        check (octet_length(upstream_model_id) between 1 and 256
               and upstream_model_id = btrim(upstream_model_id)),
    input_tokens bigint not null check (input_tokens >= 0),
    output_tokens bigint not null check (output_tokens >= 0),
    cache_read_tokens bigint not null check (cache_read_tokens >= 0),
    cache_creation_tokens bigint not null check (cache_creation_tokens >= 0),
    primary key (report_id, model_source_id, upstream_model_id)
);
create index model_usage_space_occurred_at on model_usage (space_id, occurred_at);
create index model_usage_user_occurred_at on model_usage (user_id, occurred_at);
comment on table model_usage is
    'data: Consumption fact per offer in a report (one run); reports are atomic and idempotent by report_id (Idempotency-Key). A turn consumes the sum of its reports. Future aggregates derive from this table.';

-- CP owns diagnostic policy, capture inventory and revocable owner consent.
-- Runtime owns the opaque evidence objects and erases them via leased inventory work.
create table conversation_trace_settings (
    organization_id uuid primary key references space(id) on delete cascade,
    enabled boolean not null default false,
    sampling_percent integer not null default 100 check (sampling_percent between 0 and 100),
    retention_days integer not null default 30 check (retention_days between 1 and 3650),
    storage_cap_bytes bigint not null default 20000000000 check (storage_cap_bytes between 1 and 10000000000000)
);
comment on table conversation_trace_settings is 'configuration';
create table conversation_trace (
    id uuid primary key,
    session_id uuid not null references session_metadata(session_id) on delete cascade,
    organization_id uuid not null references space(id) on delete cascade,
    runtime_id text not null,
    exchange_id varchar(255) not null,
    history_rank integer not null check (history_rank >= 0),
    started_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null,
    retired boolean not null default false,
    unique(session_id,exchange_id)
);
comment on table conversation_trace is 'data';
create index conversation_trace_catalog on conversation_trace(organization_id,started_at desc,id) where not retired;
create index conversation_trace_expiry on conversation_trace(runtime_id,expires_at);
create table conversation_trace_segment (
    id uuid primary key,
    capture_id uuid not null references conversation_trace(id) on delete cascade,
    started_at timestamptz not null default clock_timestamp(),
    facts jsonb not null default '{}',
    complete boolean not null default false
);
comment on table conversation_trace_segment is 'data';
create index conversation_trace_segment_capture on conversation_trace_segment(capture_id,started_at,id);
-- A small indexed projection links malformed tool fragments back to their first
-- observed model call without expanding every saved JSON call on each read.
create table conversation_trace_model_origin (
    segment_id uuid not null references conversation_trace_segment(id) on delete cascade,
    call_order integer not null check(call_order>=0),
    fingerprint varchar(64) not null check(fingerprint ~ '^[0-9a-f]{64}$'),
    call_id varchar(255) not null,
    observed_through_rank integer not null check(observed_through_rank>=0),
    primary key(segment_id,call_order,fingerprint)
);
comment on table conversation_trace_model_origin is 'data';
create index conversation_trace_model_origin_fingerprint on conversation_trace_model_origin(fingerprint,segment_id,call_order);
create table conversation_trace_consent (
    session_id uuid primary key references session_metadata(session_id) on delete cascade,
    version uuid not null,
    cutoff jsonb,
    title text,
    incidents jsonb not null default '[]',
    updated_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null default clock_timestamp()+interval '30 days'
);
comment on table conversation_trace_consent is 'personal';
create index conversation_trace_consent_expiry on conversation_trace_consent(expires_at) where cutoff is not null;
-- Kept after catalogue deletion until the owning runtime confirms physical erasure.
-- Quota includes uncertain and pending PUTs until that confirmation.
create table conversation_trace_object (
    ref varchar(32) primary key check (ref ~ '^[0-9a-f]{32}$'),
    capture_id uuid not null,
    segment_id uuid not null,
    publication_id uuid not null,
    organization_id uuid not null,
    runtime_id text not null,
    session_id uuid not null,
    reserved_bytes bigint not null check (reserved_bytes between 0 and 16777216),
    stored_bytes bigint check (stored_bytes between 0 and reserved_bytes),
    reserved_at timestamptz not null default clock_timestamp(),
    cleanup_after timestamptz,
    lease uuid,
    leased_until timestamptz
);
comment on table conversation_trace_object is 'state';
create index conversation_trace_object_session on conversation_trace_object(session_id);
create index conversation_trace_object_capture on conversation_trace_object(capture_id);
create index conversation_trace_object_quota on conversation_trace_object(organization_id);
create index conversation_trace_object_cleanup on conversation_trace_object(runtime_id,cleanup_after,leased_until);
create function retire_trace_objects() returns trigger language plpgsql as $$
begin
    update conversation_trace_object set cleanup_after = coalesce(cleanup_after,clock_timestamp()+interval '1 minute')
      where capture_id=old.id;
    return old;
end $$;
create trigger conversation_trace_erasure before delete on conversation_trace
    for each row execute function retire_trace_objects();
comment on trigger conversation_trace_erasure on conversation_trace is
    'effect: deleting capture metadata preserves durable evidence cleanup inventory';
create function retire_session_traces() returns trigger language plpgsql as $$
begin
    update conversation_trace set retired=true where session_id=new.session_id;
    update conversation_trace_object set cleanup_after=coalesce(cleanup_after,clock_timestamp()+interval '1 minute')
      where session_id=new.session_id;
    delete from conversation_trace_consent where session_id=new.session_id;
    return new;
end $$;
create trigger session_trace_retirement after update of deletion_id on session_metadata
    for each row when (new.deletion_id is not null and old.deletion_id is null)
    execute function retire_session_traces();
comment on trigger session_trace_retirement on session_metadata is
    'effect: session retirement immediately revokes diagnostics and schedules physical evidence erasure';

-- Prompts and skills ------------------------------------------------------------------

-- Categories belong to the prompt's space, never to a global taxonomy.
create table prompt_category (
    id uuid primary key,
    space_id uuid not null references space (id) on delete cascade,
    name varchar(120) not null check (btrim(name) <> ''),
    constraint prompt_category_space_name_key unique (space_id, name),
    constraint prompt_category_space_id_key unique (space_id, id)
);
comment on table prompt_category is 'configuration';

-- One canonical ASCII name per type and space. The prompt command is '/' || logical_name.
-- Reject noncanonical input instead of silently renaming resources or promotions.
create table prompt (
    prompt_id uuid primary key,
    space_id uuid not null references space (id) on delete cascade,
    logical_name text collate "C" not null
        check (logical_name ~ '^[a-z0-9_-]{1,64}$')
        check (logical_name <> 'skill'), -- Existing reserved slash command, not a skill schema.
    display_name varchar(255) not null check (btrim(display_name) <> ''),
    description text,
    text text not null,
    created_at timestamptz not null default now(),
    created_by text not null check (btrim(created_by) <> ''),
    updated_at timestamptz not null default now(),
    updated_by text not null check (btrim(updated_by) <> ''),
    constraint prompt_space_logical_name_key unique (space_id, logical_name),
    category_id uuid,
    tags text[] not null default '{}' check (cardinality(tags) <= 20 and array_position(tags, null) is null),
    -- Opt-in metadata disclosure belongs to each source definition. New definitions,
    -- copies and marketplace installations retain the private default.
    discoverable boolean not null default false,
    constraint prompt_nonblank_text check (text ~ '[^[:space:]]'),
    constraint prompt_category_same_space_fkey foreign key (space_id, category_id)
        references prompt_category (space_id, id),
    unique (prompt_id, space_id)
);
comment on table prompt is 'configuration';

-- NO ACTION protects used categories while allowing the owning space's atomic purge.
create index prompt_space_category_idx on prompt (space_id, category_id);
create index prompt_discoverable_space on prompt(space_id, prompt_id) where discoverable;

create function protect_prompt_definition() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        new.updated_at := new.created_at;
        new.updated_by := new.created_by;
    else
        if (new.prompt_id, new.space_id, new.logical_name, new.created_at, new.created_by)
            is distinct from
            (old.prompt_id, old.space_id, old.logical_name, old.created_at, old.created_by) then
            raise exception 'prompt identity and creation metadata are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.display_name, new.description, new.text, new.category_id, new.tags, new.discoverable)
            is distinct from (old.display_name, old.description, old.text, old.category_id, old.tags, old.discoverable) then
            new.updated_at := clock_timestamp();
        else
            new.updated_at := old.updated_at;
            new.updated_by := old.updated_by;
        end if;
    end if;
    return new;
end $$;
create trigger prompt_definition before insert or update on prompt
    for each row execute function protect_prompt_definition();
comment on trigger prompt_definition on prompt is
    'assertion: immutability - prompt identity and creation provenance';

-- Like users_preferences, the verified subject is text. user_identity is a
-- best-effort directory cache, not the account authority and cannot own this FK.
-- Account erasure must purge this table alongside users_preferences. Access
-- revocation retains the preference; authorized reads never expose it without access.
create table prompt_favorite (
    user_id text not null check (btrim(user_id) <> ''),
    prompt_id uuid not null references prompt(prompt_id) on delete cascade,
    primary key (user_id, prompt_id)
);
comment on table prompt_favorite is 'personal';
create index prompt_favorite_prompt_idx on prompt_favorite(prompt_id);

-- Space-owned instruction packages. A replacement commits all files together;
-- admission copies the package, so a running turn never mixes two revisions.
create table skill (
    skill_id uuid primary key,
    space_id uuid not null references space(id) on delete cascade,
    name text not null check (length(name) between 1 and 64 and name ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    summary jsonb not null check (jsonb_typeof(summary) = 'object'),
    files jsonb not null check (jsonb_typeof(files) = 'object' and files ? 'SKILL.md'),
    revision text not null check (revision ~ '^[a-f0-9]{64}$'),
    created_by text not null,
    updated_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    discoverable boolean not null default false,
    unique (space_id, name),
    check (summary->>'name' = name),
    unique (skill_id, space_id)
);
comment on table skill is 'configuration';
create index skill_discoverable_space on skill(space_id, skill_id) where discoverable;

-- Placement is already immutable. This structural rule keeps every writer,
-- including provisioning, from accidentally exposing personal source metadata.
create function protect_resource_discovery() returns trigger language plpgsql as $$
begin
    if new.discoverable and exists(select 1 from space where id=new.space_id and kind='personal') then
        raise exception 'personal resources cannot be discoverable' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger prompt_discovery before insert or update of discoverable, space_id on prompt
    for each row execute function protect_resource_discovery();
comment on trigger prompt_discovery on prompt is
    'assertion: consistency - personal resource metadata stays private';
create trigger skill_discovery before insert or update of discoverable, space_id on skill
    for each row execute function protect_resource_discovery();
comment on trigger skill_discovery on skill is
    'assertion: consistency - personal resource metadata stays private';
create trigger agent_discovery before insert or update of discoverable, space_id on agent_instance
    for each row execute function protect_resource_discovery();
comment on trigger agent_discovery on agent_instance is
    'assertion: consistency - personal resource metadata stays private';

-- Execution instructions are organization settings, never prompt-library resources.
create table organization_prompt_settings (
    organization_id uuid primary key references space(id) on delete cascade,
    common_text text check (char_length(common_text) <= 20000),
    common_updated_by text,
    common_updated_at timestamptz,
    creation_text text check (char_length(creation_text) between 1 and 20000 and creation_text ~ '[^[:space:]]'),
    creation_model_source_id text collate "C",
    creation_model_upstream_id text collate "C",
    check ((creation_model_source_id is null) = (creation_model_upstream_id is null)),
    foreign key (creation_model_source_id,creation_model_upstream_id)
        references model_offer(source_id,upstream_model_id),
    creation_reasoning boolean not null default false,
    creation_text_updated_by text,
    creation_text_updated_at timestamptz,
    creation_updated_by text,
    creation_updated_at timestamptz,
    check ((common_text is null) = (common_updated_at is null)),
    check ((common_updated_by is null) = (common_updated_at is null)),
    check ((creation_text_updated_by is null) = (creation_text_updated_at is null)),
    check ((creation_updated_by is null) = (creation_updated_at is null))
);
comment on table organization_prompt_settings is 'configuration';
create trigger organization_prompt_settings_organization before insert or update of organization_id
    on organization_prompt_settings for each row execute function require_organization_space();
comment on trigger organization_prompt_settings_organization on organization_prompt_settings is
    'assertion: consistency - execution prompt settings belong to an organization';

-- Organization presentation settings confer no rights over the selected agents.
create table organization_home_settings (
    organization_id uuid primary key references space(id) on delete cascade,
    layout text not null check (layout in ('classic', 'advanced')),
    updated_by text not null,
    updated_at timestamptz not null default now()
);
comment on table organization_home_settings is 'configuration';
create trigger home_settings_organization before insert or update of organization_id
    on organization_home_settings for each row execute function require_organization_space();
comment on trigger home_settings_organization on organization_home_settings is
    'assertion: consistency - home settings belong to an organization';

create table organization_home_agent (
    organization_id uuid not null references organization_home_settings(organization_id) on delete cascade,
    -- -1 is the question launcher; 0..9 are the ordered featured agents.
    position smallint not null check (position between -1 and 9),
    agent_instance_id uuid not null references agent_instance(agent_instance_id) on delete cascade,
    badge text check (char_length(badge) between 1 and 20 and badge = btrim(badge)),
    highlights text[] not null default '{}' check (cardinality(highlights) <= 4
        and char_length(array_to_string(highlights, '')) <= 320),
    primary key (organization_id, position),
    check (position >= 0 or (badge is null and cardinality(highlights) = 0))
);
comment on table organization_home_agent is 'configuration';
create unique index organization_home_featured_once
    on organization_home_agent(organization_id, agent_instance_id) where position >= 0;
create index organization_home_agent_instance on organization_home_agent(agent_instance_id);
create function protect_organization_home_agent() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from agent_instance a join space s on s.id=a.space_id
        where a.agent_instance_id=new.agent_instance_id and s.organization_id=new.organization_id
        and s.kind in ('team', 'project')) then
        raise exception 'home agent must belong to a team or project in the organization' using errcode='23514';
    end if;
    return new;
end $$;
create trigger organization_home_agent_placement before insert or update
    on organization_home_agent for each row execute function protect_organization_home_agent();
comment on trigger organization_home_agent_placement on organization_home_agent is
    'assertion: consistency - home agents belong to teams or projects of the same organization';

-- PowerPoint and Word templates -------------------------------------------------------

-- Template originals belong to an organization or one space's agent instance. Word
-- originals use the same quota, staged receipt and retirement lifecycle as PowerPoint;
-- slots bound a library to eight files and preparations remain per file. A draft's
-- immutable UUID is reserved before agent creation. Acceptance attaches the live FK in
-- the same transaction that creates the instance and its intention. No pod-derived
-- data is claimed to be purged by this registry.
create table powerpoint_file (
    id uuid primary key,
    request_key uuid not null,
    actor text not null,
    organization_id uuid not null,
    space_id uuid not null,
    agent_instance_id uuid,
    -- Live FKs protect placement; immutable provenance survives owner deletion.
    live_space_id uuid references space(id) on delete set null,
    live_agent_id uuid,
    foreign key (live_agent_id, live_space_id)
        references agent_instance(agent_instance_id, space_id) on delete set null (live_agent_id),
    quota_owner uuid not null,
    expected_file_id uuid,
    name text not null,
    mime text not null,
    size bigint not null check (size >= 0),
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    object_key text not null unique,
    status text not null check (status in ('pending', 'stored', 'retired')),
    created_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null,
    published_at timestamptz,
    cleanup_due_at timestamptz not null,
    cleanup_attempts integer not null default 0 check (cleanup_attempts >= 0),
    cleaned_at timestamptz,
    error_code text,
    runtime_id text,
    upload_ready boolean not null default false,
    effective boolean not null default false,
    capability_id text not null default 'ppt_builder'
        check (capability_id in ('ppt_builder','word_template')),
    slot smallint not null default 0,
    label text not null default '' check (length(label) <= 255),
    unique (actor, request_key),
    check (live_space_id is null or live_space_id = space_id),
    check (live_agent_id is null or live_agent_id = agent_instance_id),
    constraint powerpoint_file_check3 check (status <> 'stored' or published_at is not null),
    constraint powerpoint_file_check4 check (cleaned_at is null or status = 'retired'),
    -- Drafts are pending, never stored or usable.
    constraint powerpoint_file_live_owner check (
        status = 'retired' or (live_space_id is not null and
            (status = 'pending' or agent_instance_id is null or live_agent_id is not null))),
    constraint template_slot check
        ((capability_id='ppt_builder' and slot=0) or (capability_id='word_template' and slot between 0 and 7))
);
comment on table powerpoint_file is 'data';
create unique index powerpoint_agent_current on powerpoint_file(agent_instance_id,capability_id,slot)
    where status='stored' and agent_instance_id is not null;
create unique index powerpoint_organization_effective on powerpoint_file(space_id,runtime_id,capability_id,slot)
    where status='stored' and agent_instance_id is null and effective;
create unique index powerpoint_organization_candidate on powerpoint_file(space_id,runtime_id,capability_id,slot)
    where status='stored' and agent_instance_id is null and not effective;
create index powerpoint_file_space on powerpoint_file(space_id);
create index powerpoint_file_agent on powerpoint_file(agent_instance_id) where agent_instance_id is not null;
create index powerpoint_file_live_agent on powerpoint_file(live_agent_id, live_space_id);
create index powerpoint_file_live_space on powerpoint_file(live_space_id);
create index powerpoint_file_quota on powerpoint_file(quota_owner) where status in ('pending', 'stored');
create index powerpoint_file_cleanup on powerpoint_file(cleanup_due_at, id) where status <> 'stored' and cleaned_at is null;

create function protect_powerpoint_file() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if not exists (select 1 from space s where s.id = new.space_id
            and s.organization_id = new.organization_id and s.deletion_id is null
            and (new.agent_instance_id is not null or s.kind = 'organization')) then
            raise exception 'invalid PowerPoint owner' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if new.live_space_id is distinct from new.space_id
            or (new.live_agent_id is not null and new.live_agent_id is distinct from new.agent_instance_id)
            or new.status <> 'pending' then
            raise exception 'PowerPoint upload requires a live space' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    else
        if (new.id, new.request_key, new.actor, new.organization_id, new.space_id,
            new.agent_instance_id, new.quota_owner, new.expected_file_id, new.name,
            new.mime, new.size, new.sha256, new.object_key, new.created_at, new.expires_at, new.runtime_id)
            is distinct from
           (old.id, old.request_key, old.actor, old.organization_id, old.space_id,
            old.agent_instance_id, old.quota_owner, old.expected_file_id, old.name,
            old.mime, old.size, old.sha256, old.object_key, old.created_at, old.expires_at, old.runtime_id)
            or (old.status = 'retired' and new.status <> 'retired')
            or (old.status = 'stored' and new.status = 'pending') then
            raise exception 'PowerPoint identity and terminal retirement are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
create trigger powerpoint_file_identity before insert or update on powerpoint_file
    for each row execute function protect_powerpoint_file();
comment on trigger powerpoint_file_identity on powerpoint_file is
    'assertion: immutability - PowerPoint identity and terminal retirement; live upload owner';

create function retire_powerpoint_owner() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'agent_instance' then
        update powerpoint_file set status = 'retired', cleanup_due_at = greatest(expires_at, clock_timestamp())
            where agent_instance_id = old.agent_instance_id and status <> 'retired';
    else
        update powerpoint_file set status = 'retired', cleanup_due_at = greatest(expires_at, clock_timestamp())
            where space_id = old.id and status <> 'retired';
    end if;
    return old;
end $$;
create trigger powerpoint_agent_retirement before delete on agent_instance
    for each row execute function retire_powerpoint_owner();
comment on trigger powerpoint_agent_retirement on agent_instance is
    'effect: retire the agent PowerPoint files and schedule cleanup';
create trigger powerpoint_space_retirement before delete on space
    for each row execute function retire_powerpoint_owner();
comment on trigger powerpoint_space_retirement on space is
    'effect: retire the space PowerPoint files and schedule cleanup';

create function account_powerpoint_file() returns trigger language plpgsql as $$
declare bu bigint:=0; br bigint:=0; au bigint:=0; ar bigint:=0;
begin
    if tg_op<>'INSERT' then
        if old.status='pending' then br:=old.size; elsif old.status='stored' then bu:=old.size; end if;
    end if;
    if tg_op<>'DELETE' then
        if new.status='pending' then ar:=new.size; elsif new.status='stored' then au:=new.size; end if;
    end if;
    perform change_storage_budget(case when tg_op='DELETE' then old.quota_owner else new.quota_owner end,au-bu,ar-br);
    return null;
end $$;
create trigger powerpoint_file_account after insert or update or delete on powerpoint_file
    for each row execute function account_powerpoint_file();
comment on trigger powerpoint_file_account on powerpoint_file is
    'effect: adjust local and organization used and reserved storage bytes';

create function protect_template_scope() returns trigger language plpgsql as $$
begin
    if (new.capability_id,new.slot) is distinct from (old.capability_id,old.slot) then
        raise exception 'template scope is immutable' using errcode='23514';
    end if;
    return new;
end $$;
create trigger template_scope before update on powerpoint_file
    for each row execute function protect_template_scope();
comment on trigger template_scope on powerpoint_file is
    'assertion: immutability - a template receipt keeps its capability and bounded library slot';

-- Capability preparation is scoped to an installed library on one logical pod.
-- No document_processing rows/contracts are reused and no conversation runs here.
create table capability_preparation (
    id uuid primary key,
    file_id uuid not null references powerpoint_file(id),
    runtime_id text not null,
    capability_id text not null check (capability_id in ('ppt_builder','word_template')),
    space_id uuid not null,
    agent_instance_id uuid,
    configuration_revision bigint,
    config jsonb not null check (jsonb_typeof(config) = 'object'),
    state text not null default 'pending' check (state in ('pending','ready','failed','obsolete')),
    reference text,
    error text,
    created_at timestamptz not null default clock_timestamp(),
    deadline_at timestamptz not null default clock_timestamp() + interval '2 hours',
    workflow_id text not null unique,
    task_queue text not null,
    run_id text,
    delivered_at timestamptz,
    dispatch_owner uuid,
    dispatch_until timestamptz,
    delivery_due_at timestamptz not null default clock_timestamp(),
    cleaned_at timestamptz,
    check ((agent_instance_id is null) = (configuration_revision is null)),
    check (state <> 'ready' or reference is not null),
    check (length(reference) <= 256 and length(error) <= 2000)
);
comment on table capability_preparation is 'state';
create index capability_preparation_due on capability_preparation(delivery_due_at, id) where state = 'pending';
create index capability_preparation_cleanup on capability_preparation(runtime_id, id) where state = 'obsolete' and cleaned_at is null;
create index capability_preparation_file on capability_preparation(file_id);
create index capability_preparation_agent on capability_preparation(agent_instance_id);
-- An agent's current PowerPoint preparation: saves obsolete the previous one first.
create unique index capability_preparation_agent_ppt on capability_preparation(agent_instance_id)
    where capability_id = 'ppt_builder' and state <> 'obsolete';

create function invalidate_capability_preparation() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'powerpoint_file' then
        if new.status = 'retired' then
            update capability_preparation set state = 'obsolete' where file_id = new.id and state <> 'obsolete';
        end if;
        return new;
    end if;
    update capability_preparation set state = 'obsolete'
        where agent_instance_id = old.agent_instance_id and state <> 'obsolete';
    return old;
end $$;
create trigger capability_file_retirement after update of status on powerpoint_file
    for each row execute function invalidate_capability_preparation();
comment on trigger capability_file_retirement on powerpoint_file is
    'effect: mark file capability preparations obsolete';
create trigger capability_agent_retirement before delete on agent_instance
    for each row execute function invalidate_capability_preparation();
comment on trigger capability_agent_retirement on agent_instance is
    'effect: mark agent capability preparations obsolete';

-- One visible readiness state covers every preparation of the agent's current revision,
-- derived when read. Per-file results remain independent, and retries/cleanup never
-- replace the admitted revision.
create function agent_readiness(agent uuid, revision bigint)
returns table (preparation_state text, preparation_error text) language sql stable as $$
    select case
            when exists(select 1 from capability_preparation p where p.agent_instance_id=agent and p.configuration_revision=revision and p.state='failed') then 'failed'
            when exists(select 1 from capability_preparation p where p.agent_instance_id=agent and p.configuration_revision=revision and p.state='pending') then 'pending'
            else 'ready' end,
        (select error from capability_preparation p where p.agent_instance_id=agent and p.configuration_revision=revision and p.state='failed' order by created_at limit 1)
$$;

-- Corrections belong to the organization's ppt_builder offer, including when
-- it uses the built-in deck (no uploaded file). File/preparation ownership is unchanged.
create table organization_powerpoint_settings (
    organization_id uuid not null references space(id) on delete cascade,
    runtime_id text not null,
    capability_id text not null default 'ppt_builder' check (capability_id = 'ppt_builder'),
    file_id uuid references powerpoint_file(id),
    config jsonb not null check (jsonb_typeof(config) = 'object'),
    primary key (organization_id, runtime_id),
    foreign key (runtime_id, capability_id) references capability_offer(source_id, capability_id)
);
comment on table organization_powerpoint_settings is 'configuration';
comment on column organization_powerpoint_settings.file_id is 'anchor: the organization''s PowerPoint template original (data)';
create trigger powerpoint_settings_organization before insert or update on organization_powerpoint_settings
    for each row execute function require_organization_space();
comment on trigger powerpoint_settings_organization on organization_powerpoint_settings is
    'assertion: consistency - PowerPoint settings belong to an organization';

create function protect_powerpoint_settings() returns trigger language plpgsql as $$
begin
    if new.file_id is not null and not exists (
        select 1 from powerpoint_file where id = new.file_id
        and space_id = new.organization_id and runtime_id = new.runtime_id
        and agent_instance_id is null and status = 'stored' and effective
    ) then
        raise exception 'PowerPoint settings require the effective organization file' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger powerpoint_settings_file before insert or update on organization_powerpoint_settings
    for each row execute function protect_powerpoint_settings();
comment on trigger powerpoint_settings_file on organization_powerpoint_settings is
    'assertion: consistency - settings reference the effective organization file';

-- Corrections never silently move to a replacement deck. Retirement and promotion
-- run under the existing organization transaction lock.
create function retire_powerpoint_settings() returns trigger language plpgsql as $$
begin
    if new.capability_id <> 'ppt_builder' then return new; end if;
    if new.status='retired' then
        delete from organization_powerpoint_settings where file_id=new.id;
    elsif new.effective and not old.effective and new.agent_instance_id is null then
        delete from organization_powerpoint_settings where organization_id=new.space_id
            and runtime_id=new.runtime_id and file_id is null;
    end if;
    return new;
end $$;
create trigger powerpoint_settings_retirement after update of status, effective on powerpoint_file
    for each row execute function retire_powerpoint_settings();
comment on trigger powerpoint_settings_retirement on powerpoint_file is
    'effect: clear organization settings referencing a retired or ineffective file';

-- Marketplace -------------------------------------------------------------------------

-- A catalogue owns independent snapshots. No FK, identity or access decision
-- depends on the original prompt, skill or agent instance.
create table marketplace_entry (
    entry_id uuid primary key,
    marketplace_space_id uuid not null references space(id) on delete cascade,
    kind text not null check (kind in ('prompt', 'skill', 'agent')),
    published_proposal_id uuid,
    published_state text not null default 'approved' check (published_state = 'approved'),
    publication_version bigint not null default 0 check (publication_version >= 0),
    published_at timestamptz,
    withdrawn_at timestamptz,
    created_at timestamptz not null default clock_timestamp(),
    unique (entry_id, marketplace_space_id, kind),
    check ((published_proposal_id is null) = (published_at is null)),
    check (published_proposal_id is null or withdrawn_at is null)
);
comment on table marketplace_entry is 'state';
create index marketplace_catalogue on marketplace_entry(marketplace_space_id, entry_id)
    where published_proposal_id is not null;

-- Retain only pending proposals and the current publication. Terminal receipts
-- keep request identity and the decision for retries, never an old definition.
-- Configuration originals use the existing document catalogue and upload journal.
create table marketplace_proposal (
    proposal_id uuid primary key,
    entry_id uuid not null,
    marketplace_space_id uuid not null,
    kind text not null,
    -- This relation grants ordinary space editors access to the proposal only.
    -- Removing the space detaches this access path, not the catalogue snapshot.
    proposing_space_id uuid references space(id) on delete set null,
    origin_name text not null,
    submitted_by text not null check (btrim(submitted_by) <> ''),
    request_key uuid not null,
    request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
    package jsonb check (jsonb_typeof(package) = 'object'),
    package_hash text not null check (package_hash ~ '^[a-f0-9]{64}$'),
    display_name text not null,
    description text not null,
    submitted_at timestamptz not null default clock_timestamp(),
    state text not null default 'pending' check (state in ('pending', 'approved', 'rejected', 'cancelled')),
    decided_by text,
    decided_at timestamptz,
    decision_reason text check (length(decision_reason) <= 2000),
    document_id uuid references document(id) on delete set null,
    foreign key (entry_id, marketplace_space_id, kind)
        references marketplace_entry(entry_id, marketplace_space_id, kind) on delete cascade,
    unique (entry_id, proposal_id, state),
    unique (submitted_by, request_key),
    check (octet_length(package::text) <= 50331648),
    constraint marketplace_proposal_check1 check (
        (state = 'pending' and decided_by is null and decided_at is null and decision_reason is null)
        or (state <> 'pending' and decided_by is not null and btrim(decided_by) <> ''
            and decided_at is not null and decided_at >= submitted_at)),
    constraint marketplace_proposal_package_kind
        check (package is null or (package->>'kind' is not null and package->>'kind' = kind)),
    constraint marketplace_proposal_retained_content check (
        (package is not null and length(display_name) between 1 and 255 and state in ('pending','approved'))
        or (package is null and state <> 'pending' and display_name = '' and description = '' and origin_name = ''))
);
comment on table marketplace_proposal is 'state';
alter table marketplace_entry add foreign key (entry_id, published_proposal_id, published_state)
    references marketplace_proposal(entry_id, proposal_id, state) deferrable initially deferred;
create index marketplace_proposal_queue on marketplace_proposal(marketplace_space_id, state, proposal_id);
create index marketplace_proposal_source on marketplace_proposal(proposing_space_id, proposal_id);
create unique index marketplace_proposal_document on marketplace_proposal(document_id) where document_id is not null;

create function protect_marketplace_entry() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if not exists (select 1 from space where id = new.marketplace_space_id and kind = 'organization')
            or new.published_proposal_id is not null or new.publication_version <> 0 then
            raise exception 'invalid initial marketplace entry' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    else
        if (new.entry_id, new.marketplace_space_id, new.kind, new.created_at)
            is distinct from (old.entry_id, old.marketplace_space_id, old.kind, old.created_at) then
            raise exception 'marketplace identity is immutable' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.published_proposal_id, new.published_at, new.withdrawn_at)
            is distinct from (old.published_proposal_id, old.published_at, old.withdrawn_at) then
            if new.publication_version <> old.publication_version + 1 then
                raise exception 'publication changes require the next version' using errcode = '23514',
                    constraint = TG_NAME, table = TG_TABLE_NAME;
            end if;
        elsif new.publication_version <> old.publication_version then
            raise exception 'publication version requires a change' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    end if;
    if exists (select 1 from marketplace_proposal
        where proposal_id = new.published_proposal_id and package is null) then
        raise exception 'a retired proposal cannot be published again' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger marketplace_entry_identity before insert or update on marketplace_entry
    for each row execute function protect_marketplace_entry();
comment on trigger marketplace_entry_identity on marketplace_entry is
    'assertion: immutability - marketplace identity and successive publication versions';

create function protect_marketplace_proposal() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if new.state <> 'pending' or not exists (
            select 1 from space where id = new.proposing_space_id and organization_id = new.marketplace_space_id
        ) then
            raise exception 'proposal requires a proposing space in its catalogue organization' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    else
        if (new.proposal_id, new.entry_id, new.marketplace_space_id, new.kind,
            new.submitted_by, new.request_key, new.request_hash, new.package_hash, new.submitted_at)
            is distinct from (old.proposal_id, old.entry_id, old.marketplace_space_id, old.kind,
            old.submitted_by, old.request_key, old.request_hash, old.package_hash, old.submitted_at) then
            raise exception 'submitted identity and attribution are immutable' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.package, new.display_name, new.description, new.origin_name)
            is distinct from (old.package, old.display_name, old.description, old.origin_name)
            and not (old.package is not null and new.package is null and old.state = 'approved'
                and not exists (select 1 from marketplace_entry
                    where entry_id = old.entry_id and published_proposal_id = old.proposal_id)) then
            raise exception 'submitted content can only be retired after publication ends' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if new.proposing_space_id is distinct from old.proposing_space_id and
            (new.proposing_space_id is not null or exists(select 1 from space where id=old.proposing_space_id)) then
            raise exception 'only deletion detaches the proposing space' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if old.state <> 'pending' and (new.state, new.decided_by, new.decided_at, new.decision_reason)
            is distinct from (old.state, old.decided_by, old.decided_at, old.decision_reason) then
            raise exception 'proposal decision is immutable' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    end if;
    if new.state in ('rejected','cancelled') or new.package is null then
        new.package := null;
        new.display_name := '';
        new.description := '';
        new.origin_name := '';
    end if;
    return new;
end $$;
create trigger marketplace_proposal_immutable before insert or update on marketplace_proposal
    for each row execute function protect_marketplace_proposal();
comment on trigger marketplace_proposal_immutable on marketplace_proposal is
    'assertion: immutability - submitted package, attribution and final decision';

-- Replacing or withdrawing the catalogue pointer also retires its former content.
-- Installations have independent resources and receipts; neither is touched here.
create function retire_marketplace_publication() returns trigger language plpgsql as $$
begin
    update marketplace_proposal set package = null, display_name = '', description = '', origin_name = ''
        where proposal_id = old.published_proposal_id;
    return null;
end $$;
create trigger marketplace_publication_retirement after update of published_proposal_id on marketplace_entry
    for each row when (old.published_proposal_id is not null
        and new.published_proposal_id is distinct from old.published_proposal_id)
    execute function retire_marketplace_publication();
comment on trigger marketplace_publication_retirement on marketplace_entry is
    'effect: erase the former publication payload on replacement or withdrawal, preserving installation receipts';

-- A Word library contributes several originals to the immutable proposal.
-- Typed relations retain document authority; package JSON is verified against them.
create table marketplace_proposal_original (
    proposal_id uuid not null references marketplace_proposal(proposal_id) on delete cascade,
    document_id uuid not null unique references document(id) on delete cascade,
    primary key(proposal_id,document_id)
);
comment on table marketplace_proposal_original is 'state';

-- No document authority is hidden in JSON. The FK remains until physical cleanup,
-- which detaches its terminal receipt; a live package can never lose its original.
create function protect_marketplace_document() returns trigger language plpgsql as $$
declare descriptor jsonb; count_files integer;
begin
    if tg_op='UPDATE' and new.document_id is distinct from old.document_id and
        (new.document_id is not null or exists(select 1 from document where id=old.document_id)) then
        raise exception 'only cleanup detaches a marketplace original' using errcode='23514';
    end if;
    if new.package is not null then
        select count(*) into count_files from jsonb_path_query(new.package,'$.content.capabilities.*.files.*');
        if count_files>9 or (count_files>0)<>(new.document_id is not null) or
            (select count(distinct f.value->>'document_id') from jsonb_path_query(new.package,'$.content.capabilities.*.files.*') f(value))<>count_files then
            raise exception 'invalid marketplace original set' using errcode='23514';
        end if;
        if new.document_id is not null and not exists(select 1 from jsonb_path_query(new.package,'$.content.capabilities.*.files.*') f(value) where f.value->>'document_id'=new.document_id::text) then
            raise exception 'missing marketplace primary original' using errcode='23514';
        end if;
        for descriptor in select value from jsonb_path_query(new.package,'$.content.capabilities.*.files.*') f(value) loop
            if not exists(select 1 from document d join document_content c on c.id=d.current_content_id
                join document_upload u on u.id=d.id where d.id::text=descriptor->>'document_id'
                and d.space_id=new.marketplace_space_id and d.purpose='marketplace' and d.deletion_id is null
                and c.cleaned_at is null and c.published_at is not null and u.purpose='marketplace'
                and u.status='stored' and not u.put_pending and u.target_document_id=d.id and u.content_id=c.id
                and (u.size,u.sha256,u.mime,u.object_key)=(c.size,c.sha256,c.mime,c.object_key)
                and descriptor->>'name'=d.name and descriptor->>'mime'=c.mime
                and descriptor->>'size'=c.size::text and descriptor->>'sha256'=c.sha256) then
                raise exception 'a marketplace package owns its verified organization originals' using errcode='23514';
            end if;
        end loop;
    end if;
    return new;
end $$;
create trigger marketplace_proposal_document before insert or update on marketplace_proposal
    for each row execute function protect_marketplace_document();
comment on trigger marketplace_proposal_document on marketplace_proposal is
    'assertion: consistency - marketplace file descriptors refer to a verified immutable copy in the catalogue organization';

create function bind_marketplace_originals() returns trigger language plpgsql as $$
begin
    insert into marketplace_proposal_original(proposal_id,document_id)
        select new.proposal_id,(f.value->>'document_id')::uuid
        from jsonb_path_query(new.package,'$.content.capabilities.*.files.*') f(value);
    return new;
end $$;
create trigger marketplace_originals after insert on marketplace_proposal for each row execute function bind_marketplace_originals();
comment on trigger marketplace_originals on marketplace_proposal is
    'effect: bind every verified configuration original to its immutable proposal';

-- Proposal retirement and deletion retire every library original.
create function retire_marketplace_document() returns trigger language plpgsql as $$
begin
    update document set current_content_id=null,updated_at=clock_timestamp()
        where id in (select (f.value->>'document_id')::uuid
            from jsonb_path_query(old.package,'$.content.capabilities.*.files.*') f(value))
        and deletion_id is null;
    return null;
end $$;
create trigger marketplace_document_retirement after update on marketplace_proposal
    for each row when (old.document_id is not null and old.package is not null and new.package is null)
    execute function retire_marketplace_document();
comment on trigger marketplace_document_retirement on marketplace_proposal is
    'effect: retire the original and release quota when its proposal payload is erased';
create trigger marketplace_document_deletion after delete on marketplace_proposal
    for each row when (old.document_id is not null) execute function retire_marketplace_document();
comment on trigger marketplace_document_deletion on marketplace_proposal is
    'effect: retire the original when its owning proposal is deleted';

-- Receipts keep historical identifiers and never recreate a deleted installation.
-- Live references protect current placement but cannot cascade to the resource.
create table marketplace_installation (
    installation_id uuid primary key,
    actor text not null,
    request_key uuid not null,
    request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
    entry_id uuid not null,
    proposal_id uuid not null,
    package_hash text not null,
    kind text not null check (kind in ('prompt', 'skill', 'agent')),
    space_id uuid not null,
    resource_id uuid not null,
    installed_at timestamptz not null default clock_timestamp(),
    live_space_id uuid references space(id) on delete set null,
    prompt_id uuid,
    skill_id uuid,
    agent_instance_id uuid,
    foreign key (prompt_id, live_space_id) references prompt(prompt_id, space_id) on delete set null (prompt_id),
    foreign key (skill_id, live_space_id) references skill(skill_id, space_id) on delete set null (skill_id),
    foreign key (agent_instance_id, live_space_id) references agent_instance(agent_instance_id, space_id) on delete set null (agent_instance_id),
    unique (actor, request_key),
    check (live_space_id is null or live_space_id = space_id),
    check (prompt_id is null or (kind = 'prompt' and prompt_id = resource_id)),
    check (skill_id is null or (kind = 'skill' and skill_id = resource_id)),
    check (agent_instance_id is null or (kind = 'agent' and agent_instance_id = resource_id))
);
comment on table marketplace_installation is 'state';
create index marketplace_installation_space on marketplace_installation(live_space_id);
create index marketplace_installation_prompt on marketplace_installation(prompt_id, live_space_id) where prompt_id is not null;
create index marketplace_installation_skill on marketplace_installation(skill_id, live_space_id) where skill_id is not null;
create index marketplace_installation_agent on marketplace_installation(agent_instance_id, live_space_id) where agent_instance_id is not null;

create function protect_marketplace_installation() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        if new.live_space_id is distinct from new.space_id
            or num_nonnulls(new.prompt_id, new.skill_id, new.agent_instance_id) <> 1
            or not exists (select 1 from marketplace_entry e join marketplace_proposal p
                on p.proposal_id=e.published_proposal_id join space s on s.id=new.space_id
                where e.entry_id=new.entry_id and p.proposal_id=new.proposal_id
                and p.package_hash=new.package_hash and e.kind=new.kind
                and s.organization_id=e.marketplace_space_id) then
            raise exception 'installation requires a published snapshot and a local destination' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    else
        if (new.installation_id,new.actor,new.request_key,new.request_hash,new.entry_id,new.proposal_id,
            new.package_hash,new.kind,new.space_id,new.resource_id,new.installed_at)
            is distinct from (old.installation_id,old.actor,old.request_key,old.request_hash,old.entry_id,old.proposal_id,
            old.package_hash,old.kind,old.space_id,old.resource_id,old.installed_at) then
            raise exception 'installation receipt is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        if (new.live_space_id is distinct from old.live_space_id and
                (new.live_space_id is not null or exists(select 1 from space where id=old.live_space_id)))
            or (new.prompt_id is distinct from old.prompt_id and
                (new.prompt_id is not null or exists(select 1 from prompt where prompt_id=old.prompt_id)))
            or (new.skill_id is distinct from old.skill_id and
                (new.skill_id is not null or exists(select 1 from skill where skill_id=old.skill_id)))
            or (new.agent_instance_id is distinct from old.agent_instance_id and
                (new.agent_instance_id is not null or exists(select 1 from agent_instance where agent_instance_id=old.agent_instance_id))) then
            raise exception 'only resource deletion detaches installation references' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
create trigger marketplace_installation_immutable before insert or update on marketplace_installation
    for each row execute function protect_marketplace_installation();
comment on trigger marketplace_installation_immutable on marketplace_installation is
    'assertion: immutability - installation receipt and snapshot provenance';

-- Knowledge bases ---------------------------------------------------------------------

-- A definition belongs to one authenticated collector; offers own its presentation.
create table kb_definition (
    id text primary key check (id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
    runtime_id text not null references kb_service(runtime_id) on delete cascade,
    capability_id text generated always as ('knowledge-base:' || id) stored,
    unique(id,runtime_id),
    config_schema jsonb not null check (jsonb_typeof(config_schema)='object'),
    logical_name text not null,
    foreign key(runtime_id,capability_id) references capability_offer(source_id,capability_id)
        on delete cascade deferrable initially deferred,
    unique(runtime_id,logical_name)
);
comment on table kb_definition is 'platform';
create index kb_definition_runtime on kb_definition(runtime_id);
create table kb_instance (
    id uuid primary key,
    definition_id text not null references kb_definition(id),
    space_id uuid not null references space(id) on delete cascade,
    folder_id uuid not null unique,
    config jsonb not null check (jsonb_typeof(config)='object'),
    credential_refs jsonb not null check (jsonb_typeof(credential_refs)='object'),
    profile text not null,
    paused boolean not null default false,
    interval_seconds integer check (interval_seconds between 60 and 31536000),
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    foreign key(folder_id,space_id) references folder(id,space_id) on delete cascade,
    unique(id,space_id,folder_id,definition_id)
);
comment on table kb_instance is 'configuration';
comment on column kb_instance.folder_id is 'anchor: the managed mirror''s dedicated root folder (data)';
create index kb_instance_space on kb_instance(space_id);
-- The scheduler's cursor: a row exists while the instance is unpaused with an interval.
-- Its writers hold the organization lock and the instance row lock; the dispatcher still checks the instance.
create table kb_schedule (
    instance_id uuid primary key references kb_instance(id) on delete cascade,
    next_run_at timestamptz not null
);
comment on table kb_schedule is 'state';
create index kb_schedule_due on kb_schedule(next_run_at,instance_id);
create table kb_run (
    id uuid primary key,
    instance_id uuid not null,
    runtime_id text not null references kb_service(runtime_id) on delete cascade,
    definition_id text not null references kb_definition(id),
    space_id uuid not null,
    folder_id uuid not null,
    config jsonb not null,
    credential_refs jsonb not null,
    profile text not null,
    state text not null default 'pending' check (state in ('pending','running','succeeded','failed')),
    request_key text not null check(length(request_key) between 1 and 128),
    requested_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    deadline_at timestamptz not null default clock_timestamp()+interval '24 hours',
    completed_at timestamptz,
    error_code text,
    result jsonb,
    workflow_id text not null unique,
    task_queue text not null,
    temporal_run_id text,
    delivered_at timestamptz,
    delivery_due_at timestamptz not null default clock_timestamp(),
    dispatch_owner uuid,
    dispatch_until timestamptz,
    foreign key(definition_id,runtime_id) references kb_definition(id,runtime_id),
    foreign key(instance_id,space_id,folder_id,definition_id) references kb_instance(id,space_id,folder_id,definition_id) on delete cascade,
    unique(instance_id,request_key),
    check ((state in ('succeeded','failed'))=(completed_at is not null))
);
comment on table kb_run is 'state';
create unique index kb_run_active on kb_run(instance_id) where state in ('pending','running');
create index kb_run_dispatch on kb_run(delivery_due_at,id) where state in ('pending','running');
create index kb_run_definition on kb_run(definition_id);
create index kb_run_runtime on kb_run(runtime_id);
create function protect_kb_identity() returns trigger language plpgsql as $$
begin
    if tg_table_name='kb_definition' then
        if (new.id,new.runtime_id,new.logical_name) is distinct from (old.id,old.runtime_id,old.logical_name) then
            raise exception 'knowledge base definition ownership is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif tg_table_name='kb_instance' then
        if (new.id,new.definition_id,new.space_id,new.folder_id,new.config,new.credential_refs,new.profile,new.created_at,new.created_by)
            is distinct from (old.id,old.definition_id,old.space_id,old.folder_id,old.config,old.credential_refs,old.profile,old.created_at,old.created_by) then
            raise exception 'knowledge base source and placement are immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    else
        if (new.id,new.instance_id,new.runtime_id,new.definition_id,new.space_id,new.folder_id,new.config,new.credential_refs,new.profile,new.request_key,new.requested_by,new.deadline_at,new.workflow_id,new.task_queue,new.created_at)
            is distinct from (old.id,old.instance_id,old.runtime_id,old.definition_id,old.space_id,old.folder_id,old.config,old.credential_refs,old.profile,old.request_key,old.requested_by,old.deadline_at,old.workflow_id,old.task_queue,old.created_at)
            or (old.state='running' and new.state='pending')
            or (old.state in ('succeeded','failed') and (new.state,new.completed_at,new.error_code,new.result) is distinct from (old.state,old.completed_at,old.error_code,old.result)) then
            raise exception 'knowledge base run identity and outcome are immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
create trigger kb_definition_identity before update on kb_definition for each row execute function protect_kb_identity();
comment on trigger kb_definition_identity on kb_definition is
    'assertion: immutability - authenticated definition owner';
create trigger kb_instance_identity before update on kb_instance for each row execute function protect_kb_identity();
comment on trigger kb_instance_identity on kb_instance is
    'assertion: immutability - managed mirror source and placement';
create trigger kb_run_identity before update on kb_run for each row execute function protect_kb_identity();
comment on trigger kb_run_identity on kb_run is
    'assertion: immutability - admitted run scope and terminal outcome';
create function require_kb_folder() returns trigger language plpgsql as $$
begin
    if not exists(select 1 from folder where id=new.folder_id and space_id=new.space_id and parent_id is null and deletion_id is null)
       or exists(select 1 from document where folder_id=new.folder_id)
       or exists(select 1 from folder where parent_id=new.folder_id) then
        raise exception 'knowledge base requires a dedicated empty root folder' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger kb_instance_folder before insert on kb_instance for each row execute function require_kb_folder();
comment on trigger kb_instance_folder on kb_instance is
    'assertion: consistency - managed mirror owns an empty dedicated root folder';
create function require_kb_instance_organization() returns trigger language plpgsql as $$
begin
    if not exists(select 1 from kb_definition d join kb_service k on k.runtime_id=d.runtime_id
        join space s on s.organization_id=k.organization_id where d.id=new.definition_id and s.id=new.space_id) then
        raise exception 'collector outside destination organization' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger kb_instance_organization before insert on kb_instance for each row execute function require_kb_instance_organization();
comment on trigger kb_instance_organization on kb_instance is
    'assertion: consistency - collection stays in its collector organization';

-- Collected files reuse the upload journal and document processing.
alter table document_upload add foreign key (kb_run_id) references kb_run(id) on delete set null;
alter table document_processing add foreign key (kb_run_id) references kb_run(id);
create index document_upload_kb_run on document_upload(kb_run_id) where kb_run_id is not null;
create index document_processing_kb_run on document_processing(kb_run_id) where kb_run_id is not null;

-- One stable source identity; transfer history remains in the existing upload journal.
create table kb_source_document (
    instance_id uuid not null references kb_instance(id) on delete cascade,
    source_key text collate "C" not null check(length(source_key) between 1 and 2048),
    document_id uuid unique references document(id) on delete set null,
    current_version text,
    pending_version text,
    pending_upload_id uuid references document_upload(id) on delete set null,
    pending_processing_id uuid references document_processing(id) on delete set null,
    last_seen_run_id uuid references kb_run(id),
    primary key(instance_id,source_key)
);
comment on table kb_source_document is 'state';
create index kb_source_upload on kb_source_document(pending_upload_id);
create index kb_source_processing on kb_source_document(pending_processing_id);
create function protect_kb_document_scope() returns trigger language plpgsql as $$
begin
    if tg_table_name='document_upload' then
        if tg_op='UPDATE' and (new.kb_run_id,new.source_key,new.source_version)
            is distinct from (old.kb_run_id,old.source_key,old.source_version)
            and not (new.kb_run_id is null and old.kb_run_id is not null
                and (new.source_key,new.source_version)=(old.source_key,old.source_version)
                and not exists(select 1 from kb_run where id=old.kb_run_id)) then
            raise exception 'source transfer identity is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.kb_run_id is not null and not exists(select 1 from kb_run r
            where r.id=new.kb_run_id and r.space_id=new.space_id and r.folder_id=new.folder_id
                and new.session_id is null and new.purpose='source') then
            raise exception 'source transfer must match its run' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif tg_table_name='document_processing' then
        if tg_op='UPDATE' and new.kb_run_id is distinct from old.kb_run_id then
            raise exception 'processing run is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if tg_op='INSERT' and new.kb_run_id is not null and not exists(select 1 from document_upload u
            where u.kb_run_id=new.kb_run_id and u.target_document_id=new.document_id
                and u.content_id=new.content_id and u.status='stored') then
            raise exception 'processing must use its admitted source upload' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    else
        if tg_op='UPDATE' and (new.instance_id,new.source_key) is distinct from (old.instance_id,old.source_key) then
            raise exception 'source identity is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.document_id is not null and not exists(select 1 from document d join kb_instance i
            on i.id=new.instance_id where d.id=new.document_id and d.folder_id=i.folder_id
                and d.space_id=i.space_id and d.purpose='source' and d.session_id is null) then
            raise exception 'source document must match its instance' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.pending_upload_id is not null and not exists(select 1 from document_upload u join kb_run r on r.id=u.kb_run_id
            where u.id=new.pending_upload_id and r.instance_id=new.instance_id and u.source_key=new.source_key
                and u.source_version=new.pending_version) then
            raise exception 'source candidate must match its transfer' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.last_seen_run_id is not null and not exists(select 1 from kb_run where id=new.last_seen_run_id and instance_id=new.instance_id) then
            raise exception 'source observation must match its instance' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.pending_processing_id is not null and not exists(select 1 from document_processing p join kb_run r on r.id=p.kb_run_id
            join document_upload u on u.id=new.pending_upload_id where p.id=new.pending_processing_id
                and r.instance_id=new.instance_id and p.document_id=new.document_id
                and u.content_id=p.content_id and u.kb_run_id=p.kb_run_id and u.source_key=new.source_key) then
            raise exception 'source processing must match its transfer' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
        if new.document_id is null then new.current_version:=null; end if;
        if new.current_version is not null and (tg_op='INSERT' or new.current_version is distinct from old.current_version)
            and not exists(select 1 from document_processing p join document d on d.id=p.document_id
                where p.id=new.pending_processing_id and p.document_id=new.document_id
                    and p.status='succeeded' and p.content_id=d.current_content_id and new.current_version=new.pending_version) then
            raise exception 'source version requires successful publication' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
create trigger kb_upload_scope before insert or update on document_upload for each row execute function protect_kb_document_scope();
comment on trigger kb_upload_scope on document_upload is
    'assertion: consistency - immutable source transfer bound to its run';
create trigger kb_processing_scope before insert or update on document_processing for each row execute function protect_kb_document_scope();
comment on trigger kb_processing_scope on document_processing is
    'assertion: consistency - immutable processing run and source content';
create trigger kb_source_scope before insert or update on kb_source_document for each row execute function protect_kb_document_scope();
comment on trigger kb_source_scope on kb_source_document is
    'assertion: consistency - source identity, placement and published version';
create function protect_kb_source_placement() returns trigger language plpgsql as $$
begin
    if tg_table_name='document' then
        if (new.space_id,new.folder_id,new.name) is distinct from (old.space_id,old.folder_id,old.name)
            and exists(select 1 from kb_source_document where document_id=old.id) then
            raise exception 'managed source placement is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
        end if;
    elsif exists(select 1 from kb_source_document where document_id=new.document_id)
        or exists(select 1 from kb_instance where folder_id=new.destination_folder_id) then
        raise exception 'managed source cannot move' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger kb_source_placement before update on document for each row execute function protect_kb_source_placement();
comment on trigger kb_source_placement on document is
    'assertion: consistency - managed source placement and name are immutable';
create trigger kb_source_move before insert on document_move for each row execute function protect_kb_source_placement();
comment on trigger kb_source_move on document_move is
    'assertion: consistency - managed source cannot move or receive manual moves';

-- Wiki --------------------------------------------------------------------------------

-- Editorial state belongs to its space, not to the file catalogue. One arbitration for
-- Wiki pages and files: a proposal is a draft while bound to its conversation, then
-- pending; acceptance publishes it, refusal deletes it. A file revision owns one
-- purpose='wiki' document (id = revision_id). Obligations of Control Plane: Drive
-- readers filter purpose='source'; space retirement marks Wiki copies; the content
-- sweep cleans a document whose current content is null.

-- One owner of sibling-name normalization: this index and Control Plane queries.
create function wiki_title_key(title text) returns text language sql immutable strict parallel safe
    return lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g')));

create table wiki_page (
    page_id uuid primary key,
    space_id uuid not null references space(id),
    slug text not null,
    title text not null check(char_length(title) between 1 and 300 and btrim(title) <> ''),
    kind text not null default 'page',
    parent_page_id uuid,
    position integer not null default 0,
    current_revision_id uuid,
    updated_at timestamptz not null default now(),
    updated_by text not null,
    -- Only a page has children: never the rules page, never a file.
    parent_kind text generated always as ('page') stored,
    unique(space_id,slug),
    check(parent_page_id is distinct from page_id),
    check((kind='rules') = (slug='__rules__')),
    check(kind<>'rules' or parent_page_id is null),
    constraint wiki_page_kind check (kind in ('page','rules','file')),
    -- A file entry exists only through an accepted revision.
    constraint wiki_file_current check (kind <> 'file' or current_revision_id is not null),
    constraint wiki_page_typed unique (page_id, space_id, kind),
    constraint wiki_page_parent foreign key (parent_page_id, space_id, parent_kind)
        references wiki_page (page_id, space_id, kind)
);
comment on table wiki_page is 'data';
create unique index wiki_sibling_title on wiki_page (space_id, parent_page_id, wiki_title_key(title)) nulls not distinct;
create index wiki_parent on wiki_page(parent_page_id);

create table wiki_revision (
    revision_id uuid primary key,
    space_id uuid not null references space(id),
    page_id uuid,
    content_md text not null check(char_length(content_md)<=100000),
    status text not null,
    base_revision_id uuid,
    author_user_id text not null,
    agent_instance_id uuid,
    -- No cascading session FK: published revisions survive their conversation.
    session_id uuid,
    proposed_title text check(char_length(proposed_title) between 1 and 300),
    proposed_parent_page_id uuid,
    created_at timestamptz not null default clock_timestamp(),
    reviewed_at timestamptz,
    reviewed_by text,
    -- The entry kind a revision belongs to, or would create; files carry no text.
    entry_kind text not null,
    document_id uuid,
    -- Snapshot of the agent's name in its conversation; no foreign key: it outlives both.
    agent_name varchar(255),
    proposed_parent_kind text generated always as ('page') stored,
    -- No FK to capability storage: source identity is provenance, not a retention link.
    source_writable_document_id text,
    source_workspace_path text,
    unique(revision_id,page_id,space_id),
    constraint wiki_revision_check3 check((reviewed_at is null) = (reviewed_by is null)),
    constraint wiki_revision_status check (status in ('proposed','published','superseded')),
    constraint wiki_revision_entry check (
        entry_kind in ('page','rules','file')
        and (entry_kind = 'file') = (document_id is not null)
        and (document_id is null or (document_id = revision_id and content_md = ''))),
    constraint wiki_revision_shape check (
        -- A decided revision belongs to an entry and to no conversation.
        (status = 'proposed' or page_id is not null)
        and (status = 'proposed' or session_id is null)
        and (status <> 'proposed' or reviewed_at is null)
        -- A new entry is named; an edit names the revision it was made on.
        and (status <> 'proposed' or page_id is not null or proposed_title is not null)
        and (status <> 'proposed' or page_id is null or base_revision_id is not null)
        and (proposed_parent_page_id is null or proposed_title is not null)
        -- Nobody proposes rules; files keep only their current version.
        and (entry_kind <> 'rules' or status <> 'proposed')
        and (entry_kind <> 'file' or status <> 'superseded')
        -- Drafts are agents'; agent provenance is a pair.
        and (session_id is null or agent_instance_id is not null)
        and ((agent_instance_id is null) = (agent_name is null))),
    -- Deleting an entry deletes its revisions and its pending proposals.
    constraint wiki_revision_page foreign key (page_id, space_id, entry_kind)
        references wiki_page (page_id, space_id, kind) on delete cascade,
    -- Deleting a page deletes the proposals that would create an entry under it.
    constraint wiki_revision_proposed_parent
        foreign key (proposed_parent_page_id, space_id, proposed_parent_kind)
        references wiki_page (page_id, space_id, kind) on delete cascade,
    -- A file revision keeps its bytes; the document is retired after the revision goes.
    constraint wiki_revision_document foreign key (document_id) references document (id),
    -- A draft belongs to its owner's conversation and is purged with it. An agent of a
    -- parent space runs in its conversation's space (a team agent in a project): a draft
    -- from a project conversation can sit in its team's Wiki without sharing its space.
    -- The revision trigger bounds the space to the conversation's or its agent's.
    constraint wiki_revision_draft foreign key (session_id)
        references session_metadata (session_id) on delete cascade,
    -- Pending creations depend on their proposed destination; accepted content belongs
    -- to its entry and follows only its current placement.
    constraint wiki_revision_accepted_parent check (
        status = 'proposed' or proposed_parent_page_id is null),
    constraint wiki_writable_source check (
        source_writable_document_id is null or
        (entry_kind = 'file' and source_writable_document_id ~ '^[A-Za-z0-9_-]{1,128}$')),
    constraint wiki_workspace_source check (
        source_workspace_path is null or (entry_kind = 'file' and source_writable_document_id is null
        and length(source_workspace_path) between 1 and 4096))
);
comment on table wiki_revision is 'data';
alter table wiki_page add constraint wiki_current_revision
    foreign key(current_revision_id,page_id,space_id)
    references wiki_revision(revision_id,page_id,space_id) deferrable initially deferred;
create index wiki_history on wiki_revision(space_id,page_id,created_at desc,revision_id desc)
    where status in ('published','superseded');
create index wiki_revision_page on wiki_revision(page_id);
create index wiki_revision_space on wiki_revision(space_id,revision_id);
create index wiki_pending on wiki_revision (space_id, created_at desc, revision_id desc)
    where status = 'proposed' and session_id is null;
create index wiki_draft_session on wiki_revision (session_id, space_id) where session_id is not null;
create index wiki_proposed_parent on wiki_revision (proposed_parent_page_id) where proposed_parent_page_id is not null;
create index wiki_revision_document on wiki_revision (document_id) where document_id is not null;

create function protect_wiki_revision() returns trigger language plpgsql as $$
begin
    if tg_op = 'INSERT' then
        -- Agent provenance and file bytes come only from a conversation: such a proposal,
        -- even a person's own, is born a draft and a person's own is detached at once.
        if new.session_id is null and (new.agent_instance_id is not null or new.document_id is not null) then
            raise exception 'agent provenance and Wiki files come from a conversation' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- A draft carries its live conversation's owner and agent, as the person saw it.
        -- That conversation is this space's, or its agent is: a team agent run in a
        -- project proposes to the project's Wiki and, on request, to its team's.
        if new.session_id is not null and not exists(select 1 from session_metadata m
            where m.session_id = new.session_id and new.space_id in (m.space_id, m.agent_space_id)
            and m.user_id = new.author_user_id and m.deletion_id is null
            and m.agent_instance_id = new.agent_instance_id and m.agent_display_name = new.agent_name) then
            raise exception 'a draft belongs to its author''s live conversation' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- A file revision owns one live Wiki copy of the same space, holding exactly the
        -- current bytes of an output of its conversation, stored in the conversation's space.
        if new.document_id is not null and new.source_writable_document_id is null and new.source_workspace_path is null and not exists(select 1 from document d
            join document_content c on c.id = d.current_content_id
            join session_metadata m on m.session_id = new.session_id
            join document o on o.session_id = new.session_id and o.space_id = m.space_id
                and o.purpose in ('output','source') and o.deletion_id is null
            join document_content oc on oc.id = o.current_content_id
            where d.id = new.document_id and d.space_id = new.space_id and d.purpose = 'wiki'
            and d.deletion_id is null and (oc.size, oc.sha256, oc.mime) = (c.size, c.sha256, c.mime)) then
            raise exception 'a file revision owns a live Wiki copy of its conversation''s output' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        -- The capability's storage is private. Control Plane verifies the person's
        -- authenticated export before reservation; SQL retains its opaque identity
        -- and requires the same verified Markdown bytes in the completed receipt.
        if (new.source_writable_document_id is not null or new.source_workspace_path is not null) and (
            new.proposed_parent_page_id is null or new.page_id is not null
            or not exists(select 1 from document d
                join document_content c on c.id = d.current_content_id
                join document_upload u on u.id = d.id
                where d.id = new.document_id and d.space_id = new.space_id
                and d.purpose = 'wiki' and d.deletion_id is null
                and (new.source_writable_document_id is null or c.mime in ('text/markdown','application/vnd.openxmlformats-officedocument.wordprocessingml.document')) and u.purpose = 'wiki'
                and u.status = 'stored' and not u.put_pending
                and u.actor = new.author_user_id and u.space_id = new.space_id
                and u.target_document_id = d.id and u.content_id = c.id
                and u.request_fingerprint is not null
                and (u.size,u.sha256,u.mime,u.object_key) = (c.size,c.sha256,c.mime,c.object_key))) then
            raise exception 'an exported document proposal owns a verified copy under a page' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
        return new;
    end if;
    if (new.revision_id, new.space_id, new.entry_kind, new.content_md, new.document_id,
        new.author_user_id, new.agent_instance_id, new.agent_name, new.created_at,
        new.base_revision_id, new.proposed_title, new.source_writable_document_id, new.source_workspace_path)
       is distinct from
       (old.revision_id, old.space_id, old.entry_kind, old.content_md, old.document_id,
        old.author_user_id, old.agent_instance_id, old.agent_name, old.created_at,
        old.base_revision_id, old.proposed_title, old.source_writable_document_id, old.source_workspace_path)
       -- Only acceptance releases the proposed destination; content and provenance stay immutable.
       or (new.proposed_parent_page_id is distinct from old.proposed_parent_page_id
           and not (old.status = 'proposed' and new.status = 'published'
               and new.proposed_parent_page_id is null))
       or (old.page_id is not null and new.page_id is distinct from old.page_id)
       -- Confirmation only detaches a draft from its conversation.
       or (new.session_id is distinct from old.session_id and new.session_id is not null)
       or ((new.reviewed_at, new.reviewed_by) is distinct from (old.reviewed_at, old.reviewed_by)
           and old.status <> 'proposed')
       or (new.status <> old.status and not
           ((old.status = 'proposed' and new.status = 'published')
             or (old.status = 'published' and new.status = 'superseded'))) then
        raise exception 'wiki revision content and provenance are immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger wiki_revision_immutable before insert or update on wiki_revision
    for each row execute function protect_wiki_revision();
comment on trigger wiki_revision_immutable on wiki_revision is
    'assertion: immutability - wiki revision content and provenance; conversation provenance only through a draft of its owner''s live conversation; file revisions copy a catalogue output or an authenticated editable-document or workspace export; only acceptance clears the proposed parent';

-- Whatever removes a file revision (refusal, withdrawal, replacement, entry or page
-- deletion, conversation purge of a draft) releases its quota and schedules its bytes.
-- A retired space's documents are already marked and keep their own purge.
create function retire_wiki_copy() returns trigger language plpgsql as $$
begin
    update document set current_content_id = null, updated_at = clock_timestamp()
        where id = old.document_id and deletion_id is null;
    return null;
end $$;
create trigger wiki_copy_retirement after delete on wiki_revision
    for each row when (old.document_id is not null) execute function retire_wiki_copy();
comment on trigger wiki_copy_retirement on wiki_revision is
    'effect: retire the Wiki copy of a removed file revision';

-- Its owner can no longer reach a deleted conversation's drafts: they go at once and
-- release their copies' quota, before the conversation's purge.
create function retire_conversation_drafts() returns trigger language plpgsql as $$
begin
    delete from wiki_revision where session_id = new.session_id;
    return null;
end $$;
create trigger session_drafts_retirement after update of deletion_id on session_metadata
    for each row when (old.deletion_id is null and new.deletion_id is not null)
    execute function retire_conversation_drafts();
comment on trigger session_drafts_retirement on session_metadata is
    'effect: delete the Wiki drafts of a conversation marked for deletion';

-- Rebuildable search projection, never publication or authorization authority.
create table wiki_page_index (
    page_id uuid primary key,
    space_id uuid not null,
    kind text generated always as ('page'::text) stored,
    revision_id uuid not null,
    title text not null,
    index_version integer not null check(index_version > 0),
    page_type text not null,
    description text,
    read_when text,
    aliases text[] not null,
    tags text[] not null,
    body text not null,
    search_vector tsvector not null,
    foreign key(page_id,space_id,kind) references wiki_page(page_id,space_id,kind) on delete cascade
);
comment on table wiki_page_index is 'data';
create index wiki_search_vector on wiki_page_index using gin(search_vector);
create index wiki_search_tags on wiki_page_index using gin(tags);
create index wiki_search_space_type on wiki_page_index(space_id,page_type);

-- Agent memory ------------------------------------------------------------------------

-- Agent memory is its own store, unrelated to the Wiki: one shared memory per agent
-- instance, short notes visible to every space member using that instance.
-- Notes are never edited in place: forgetting keeps the row as history, and an
-- edit forgets the note and remembers its new text in one transaction. The new
-- note names the note it revises and inherits the creation date of the first
-- version, so an edited note keeps its place in the active list. A note is
-- revised at most once, by a note of the same instance. Sessions are provenance
-- only: notes outlive the conversation that wrote them. The Control Plane caps
-- active notes per instance while holding the instance row.
create table agent_memory_note (
    note_id uuid primary key,
    space_id uuid not null,
    agent_instance_id uuid not null,
    content text not null check (char_length(btrim(content)) between 1 and 500),
    created_by text not null,
    -- Null when an editor added the note from the agent settings.
    created_session_id uuid,
    created_at timestamptz not null default clock_timestamp(),
    -- Transaction time, not clock_timestamp(): a row relying on both defaults would
    -- otherwise get an origin later than its created_at. The API sets both itself.
    origin_created_at timestamptz not null default now(),
    revises_note_id uuid,
    forgotten_by text,
    forgotten_session_id uuid,
    forgotten_at timestamptz,
    foreign key (agent_instance_id, space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade,
    constraint agent_memory_note_instance_note unique (note_id, agent_instance_id),
    constraint agent_memory_note_revises_once unique (revises_note_id),
    constraint agent_memory_note_revises_same_instance
        foreign key (revises_note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_note_origin_before_created
        check (origin_created_at <= created_at),
    check ((forgotten_by is null) = (forgotten_at is null)),
    check (forgotten_session_id is null or forgotten_at is not null)
);
comment on table agent_memory_note is 'data';
-- Serves the active list in its displayed order, recent history and the cascade.
create index agent_memory_note_instance
    on agent_memory_note (agent_instance_id, forgotten_at, origin_created_at, created_at);

-- A member's change to the memory waits for an editor of the agent: the agent only
-- sees notes, never pending proposals. An approved proposal applies its change with
-- the proposer as author; the decision and its author stay on the proposal.
create table agent_memory_proposal (
    proposal_id uuid primary key,
    space_id uuid not null,
    agent_instance_id uuid not null,
    kind text not null check (kind in ('remember', 'edit', 'forget')),
    -- The note an edit or a forget targets.
    note_id uuid,
    content text check (char_length(btrim(content)) between 1 and 500),
    proposed_by text not null,
    proposed_session_id uuid,
    proposed_at timestamptz not null default clock_timestamp(),
    decision text check (decision in ('approved', 'rejected', 'withdrawn')),
    decided_by text,
    decided_at timestamptz,
    -- The note an approved remember or edit resulted in.
    result_note_id uuid,
    foreign key (agent_instance_id, space_id)
        references agent_instance (agent_instance_id, space_id) on delete cascade,
    constraint agent_memory_proposal_target foreign key (note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_proposal_result foreign key (result_note_id, agent_instance_id)
        references agent_memory_note (note_id, agent_instance_id) on delete cascade,
    constraint agent_memory_proposal_shape check (
        (kind = 'remember' and note_id is null and content is not null)
        or (kind = 'edit' and note_id is not null and content is not null)
        or (kind = 'forget' and note_id is not null and content is null)),
    check ((decision is null) = (decided_by is null)
        and (decision is null) = (decided_at is null)),
    check (result_note_id is null or decision = 'approved')
);
comment on table agent_memory_proposal is 'data';
-- Serves the pending list, recent decisions and the cascade.
create index agent_memory_proposal_instance
    on agent_memory_proposal (agent_instance_id, decided_at, proposed_at);

-- Business processes ------------------------------------------------------------------

-- One adopted framework per project. References preserve provenance, not access.
-- A new identity on each adoption prevents stale clients from writing after reset.
create table business_process_workspace (
    space_id uuid primary key references space(id) on delete cascade,
    request_id uuid not null,
    request jsonb not null,
    definition jsonb not null check(jsonb_typeof(definition)='object'),
    framework_source jsonb not null check(jsonb_typeof(framework_source)='object'),
    source_content_md text not null,
    revision integer not null default 1 check(revision>0),
    state jsonb not null check(jsonb_typeof(state)='object'),
    folders jsonb not null check(jsonb_typeof(folders)='array'),
    pages jsonb not null check(jsonb_typeof(pages)='array'),
    created_by text not null,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    instance_id uuid not null default gen_random_uuid()
);
comment on table business_process_workspace is 'data';
create table business_process_workspace_decision (
    id uuid primary key,
    space_id uuid not null references business_process_workspace(space_id) on delete cascade,
    request_id uuid not null,
    request jsonb not null,
    title text not null check(char_length(title) between 1 and 200 and btrim(title)<>''),
    outcome text not null check(char_length(outcome) between 1 and 200 and btrim(outcome)<>''),
    comment text not null check(char_length(comment)<=10000),
    contexts text[] not null,
    evidence jsonb not null check(jsonb_typeof(evidence)='array'),
    actor_user_id text not null,
    decided_at timestamptz not null default clock_timestamp(),
    workspace_revision integer not null check(workspace_revision>0),
    snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
    unique(space_id,request_id)
);
comment on table business_process_workspace_decision is 'data';
create index business_process_workspace_decisions on business_process_workspace_decision(space_id,decided_at,id);
create function protect_business_process_workspace() returns trigger language plpgsql as $$
begin
    if tg_table_name='business_process_workspace_decision' then
        raise exception 'workspace decision is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    if (new.space_id,new.instance_id,new.request_id,new.request,new.created_by,new.created_at)
       is distinct from (old.space_id,old.instance_id,old.request_id,old.request,old.created_by,old.created_at)
       or new.revision<>old.revision+1 then
        raise exception 'workspace identity is immutable; updates increment revision' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger business_process_workspace_immutable before update on business_process_workspace
    for each row execute function protect_business_process_workspace();
comment on trigger business_process_workspace_immutable on business_process_workspace is
    'assertion: immutability - workspace identity remains unchanged; every update advances revision';
create trigger business_process_workspace_decision_immutable before update on business_process_workspace_decision
    for each row execute function protect_business_process_workspace();
comment on trigger business_process_workspace_decision_immutable on business_process_workspace_decision is
    'assertion: immutability - authenticated workspace decisions cannot be rewritten';

-- Reader projections ------------------------------------------------------------------

-- Views use the owner's privileges; consumers receive SELECT only, never base-table access.
create view cp_read.document_visibility as
select d.id as document_id,d.space_id,d.folder_id,d.session_id as conversation_id,sm.user_id as conversation_owner,
       g.id as generation_id,g.vector_ordinals,d.name,d.sha256 as source_revision,
       cardinality(f.rejection_reasons)=0 as visible,f.rejection_reasons,d.mime,d.created_at
from document_current d join space s on s.id=d.space_id
left join session_metadata sm on sm.session_id=d.session_id and sm.space_id=d.space_id
left join generation g on g.id=d.published_generation
cross join lateral (select array_remove(array[
    case when d.deletion_id is not null then 'document_deleted' end,
    case when s.deletion_id is not null then 'space_deleted' end,
    case when not d.retrievable or d.purpose<>'source' then 'not_retrievable' end,
    case when d.retrievable_pending is distinct from false then 'retrievable_pending' end,
    case when g.id is null then 'not_published' end,
    case when d.session_id is not null and (sm.session_id is null or sm.deletion_id is not null)
        then 'conversation_unavailable' end]::text[],null) as rejection_reasons) f;
-- document_id identifies candidates; space/folder/conversation facts constrain the request.
-- conversation_owner binds attachments to the person; generation_id/vector_ordinals fence chunks.
-- name/source_revision are the existing tabular result fields. visible is the sole lifecycle
-- and publication predicate. rejection_reasons preserves aggregate diagnostics without Python policy.
-- mime/created_at are document-tree display columns.

create view cp_read.published_artifact as
select d.id as document_id,a.path,a.size,a.sha256,g.prefix from document d
join generation g on g.id=d.published_generation join artifact a on a.generation_id=g.id
where d.purpose='source';
-- document_id/path select the requested published artifact; prefix locates it, size/sha256 verify it.

create view cp_read.space_state as
select id, deletion_id is not null as retired, name from space;
-- id resolves the anchor; retired preserves the distinct missing/pending-deletion API errors.
create view cp_read.folder_path as
select id, space_id, path, name from folder where deletion_id is null;
-- id/space_id enforce folder selection within the authorized corpus; path prefilters vector hits.
create view cp_read.conversation as
select session_id as conversation_id, space_id, user_id as owner
from session_metadata where deletion_id is null;
-- All three facts are needed to bind an explicit attachment list to its live conversation/person.

create view cp_read.terms_acceptance as select user_id, version from terms_acceptance;
-- Runtime checks the effective person's acceptance of the configured terms version.
create view cp_read.platform_role_grant as select subject, role from platform_role_grant;
-- Monitor's existing SDK resolves platform roles for the authenticated subject.

-- Knowledge Flow's per-request models, by working space: the locked corpus embedding
-- (query embedding), the organization's default chat model (document tools) and its
-- reranker. The connection is the approved reference; only encrypted credentials cross
-- the private reader boundary. Revisions identify the facts. `available` is the
-- worker's stage admission (model_catalog::instance::admit_document): an enabled source
-- observed at its current revision, a present offer with the aptitude of its use, and
-- for embedding a corpus whose reconstruction succeeded; the policy's foreign keys
-- already require the permission and its source assignment. A failed discovery keeps
-- the last observed offers, as for every admission; a withdrawal removes them.
create view cp_read.organization_model as
select s.id as space_id, p.organization_id, u.use, u.source_id, u.upstream_model_id,
       m.configuration->'inference' as connection,
       (m.configuration->>'revision')::bigint as source_revision,
       b.snapshot_revision, p.revision as policy_revision,
       coalesce((m.configuration->>'enabled')::boolean, false)
           and b.snapshot_source_revision is not distinct from (m.configuration->>'revision')::bigint
           and coalesce(o.advertised, false)
           and coalesce(model_use_options(effective_model_metadata(p.organization_id,o.source_id,o.upstream_model_id)) -> u.use = 'true'::jsonb, false)
           and (u.use<>'embedding' or not exists(select 1 from organization_vector_reindex r where r.id=p.corpus_generation and r.status<>'succeeded')) as available,
       encode(k.encrypted_token,'base64') as encrypted_credential, p.corpus_generation
from space s
join organization_model_policy p on p.organization_id = s.organization_id
cross join lateral (values
    ('embedding', p.embedding_source_id, p.embedding_upstream_model_id, p.embedding_locked_at is not null),
    ('chat', p.default_source_id, p.default_upstream_model_id, true),
    ('rerank', p.reranker_source_id, p.reranker_upstream_model_id, true)
) as u(use, source_id, upstream_model_id, applies)
join model_source m on m.source_id = u.source_id
join model_source_observation b on b.source_id = m.source_id
left join organization_model_catalog c on c.source_id=m.source_id and c.organization_id=p.organization_id and c.deleted_at is null
left join organization_model_credential k on k.source_id=c.source_id
left join model_offer o on o.source_id = u.source_id and o.upstream_model_id = u.upstream_model_id
where u.applies;
-- space_id/use select the row; use also names the aptitude in the offer metadata.

revoke all on all tables in schema cp_read from public, fred_kf, fred_runtime, fred_monitor,
    fred_kf_reader, fred_runtime_reader, fred_monitor_reader;
grant select on cp_read.document_visibility, cp_read.published_artifact,
    cp_read.space_state, cp_read.folder_path, cp_read.conversation, cp_read.organization_model
    to fred_kf_reader;
grant select on cp_read.terms_acceptance to fred_runtime_reader;
grant select on cp_read.platform_role_grant to fred_monitor_reader;
