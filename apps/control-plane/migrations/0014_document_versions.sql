-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- A person's new version of a drive document: the document keeps its identity, and the
-- version it replaces stays retrievable for the space's deletion retention period.
-- Fresh databases only, like the baseline.
set local lock_timeout = '5s';

-- When a content stopped being its document's current version.
alter table document_content add column replaced_at timestamptz;

-- How long the version an upload replaces stays retrievable. A person's version of a
-- drive document keeps it for the space's retention, decided when the version is
-- admitted; a knowledge base's new source version and a conversation output replace
-- at once (null).
alter table document_upload
    add column keep_replaced interval,
    add constraint upload_keep_replaced check (
        keep_replaced is null or (keep_replaced >= interval '0' and expected_content_id is not null
            and purpose = 'source' and kb_run_id is null));

-- Whether a new version of a document is on its way: reserved, its bytes not yet
-- stored. One at a time (document_upload_writer): another version waits for it.
create function document_version_pending(uuid) returns boolean language sql stable as $$
    select exists(select 1 from document_upload where target_document_id=$1
        and status='pending')
$$;

-- Whether work in flight carries a document's current content: its processing, or a
-- new version on its way. Renames, moves, deletions and processing starts wait for it:
-- the one busy rule. A new version does not wait for processing: it supersedes it, and
-- the run it ends can never publish (its outcome is final, and publication requires a
-- succeeded run).
create function document_busy(uuid) returns boolean language sql stable as $$
    select exists(select 1 from document_processing where document_id=$1
            and status in ('pending','running'))
        or document_version_pending($1)
$$;

-- A run a new version superseded ends `failed` with `superseded`. When it was ever
-- dispatched, the dispatcher asks Temporal to cancel its workflow at `cancel_due_at`,
-- so it stops consuming the worker; meanwhile its next write or claim is refused. The
-- column is cleared once Temporal answered.
alter table document_processing
    add column cancel_due_at timestamptz,
    add constraint processing_cancel_superseded
        check (cancel_due_at is null or (status = 'failed' and error_code = 'superseded'));
create index document_processing_cancellation on document_processing (cancel_due_at, id)
    where cancel_due_at is not null;

-- A document's versions: its current content, and the previous ones still kept. Old
-- versions count in no quota: like deleted documents, they are bytes awaiting purge.
create view document_version as
select c.*, c.id = d.current_content_id as current from document d
join document_content c on c.document_id = d.id
where d.deletion_id is null and c.kind = 'primary' and c.published_at is not null
    and c.cleaned_at is null
    and (c.id = d.current_content_id or (c.replaced_at is not null and c.cleanup_after > clock_timestamp()));

create or replace function protect_document_content() returns trigger language plpgsql as $$
begin
    if (new.id,new.document_id,new.kind,new.source_content_id,new.object_key,new.mime,new.size,new.sha256)
        is distinct from (old.id,old.document_id,old.kind,old.source_content_id,old.object_key,old.mime,old.size,old.sha256)
        or (old.published_at is not null and new.published_at is distinct from old.published_at)
        or (old.cleanup_after is not null and new.cleanup_after is null)
        or (old.cleaned_at is not null and new.cleaned_at is distinct from old.cleaned_at)
        or (old.replaced_at is not null and new.replaced_at is distinct from old.replaced_at) then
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
comment on trigger document_content_immutable on document_content is
    'assertion: immutability - content bytes, publication and replacement; no current-content cleanup';

-- A processed source document changes its content only with the publication of its
-- index. One never processed takes a person's stored-only version at once: it has no
-- index to keep consistent.
create or replace function protect_document_current() returns trigger language plpgsql as $$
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
                    and u.status='stored' and not u.put_pending and u.reserved_bytes=0)))
            and not (old.published_generation is null and new.published_generation is null
                and exists(select 1 from document_upload u where u.content_id=new.current_content_id
                    and u.target_document_id=new.id and u.expected_content_id=old.current_content_id
                    and u.purpose='source' and u.status='stored' and not u.put_pending
                    and u.processing_profile is null and u.reserved_bytes=0)) then
            raise exception 'source publication requires a successful exact-content compare-and-swap' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
    elsif new.published_generation is not null then
        raise exception 'initial document cannot already have a generation' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
comment on trigger document_current_valid on document is
    'assertion: consistency - live owned content, atomic exact-content source publication or an unprocessed document''s stored version';

-- A replaced version is kept as long as the upload that replaced it asks; its previews
-- are not.
create or replace function retire_document_contents() returns trigger language plpgsql as $$
begin
    if new.deletion_id is distinct from old.deletion_id and new.deletion_id is not null then
        update document_content set cleanup_after=(select due_at from deletion where id=new.deletion_id)
            where document_id=new.id and cleaned_at is null;
    elsif new.current_content_id is distinct from old.current_content_id then
        update document_content set replaced_at=clock_timestamp(),
            cleanup_after=clock_timestamp()+coalesce((select u.keep_replaced from document_upload u
                where u.content_id=new.current_content_id and u.target_document_id=new.id), interval '0')
            where document_id=new.id and id=old.current_content_id and cleaned_at is null;
        update document_content set cleanup_after=clock_timestamp()
            where document_id=new.id and source_content_id=old.current_content_id and cleaned_at is null;
    end if;
    if new.published_generation is distinct from old.published_generation then
        update generation set cleaned_at=null,cleanup_cursor=0,
            cleanup_after=greatest(clock_timestamp(),expires_at+interval '60 seconds')
            where id=old.published_generation;
    end if;
    return null;
end $$;
comment on trigger document_contents_retirement on document is
    'effect: keep replaced versions for their retention, schedule retired contents and superseded generation cleanup';

-- A stored-only version releases its growth reservation when it becomes current, in
-- the same transaction; a processed one keeps it until its processing ends.
create or replace function require_source_reservation() returns trigger language plpgsql as $$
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
            and new.processing_profile is not null
            and not exists(select 1 from document_processing p
                where p.content_id=new.content_id and p.document_id=new.target_document_id
                and p.expected_content_id=new.expected_content_id and p.status in ('succeeded','failed')) then
            raise exception 'replacement growth remains reserved until processing is terminal' using errcode='23514',
                constraint=TG_NAME, table=TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
comment on trigger document_upload_source_reservation on document_upload is
    'assertion: consistency - source uploads reserve initial bytes or replacement growth until it is published';
