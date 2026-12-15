-- Exact copied identities are conversation DATA, independent of delivery/source retention.
create table session_fork_file (
    target_session_id uuid not null references session_metadata(session_id) on delete cascade,
    source_document_id uuid not null,
    source_content_id uuid not null,
    upload_id uuid,
    target_document_id uuid,
    target_content_id uuid,
    target_path text check (char_length(target_path) between 1 and 1024),
    source_primary_content_id uuid,
    target_primary_content_id uuid,
    check ((source_primary_content_id is null) = (target_primary_content_id is null)),
    unavailable_code text check (unavailable_code = 'source_unavailable'),
    primary key(target_session_id, source_document_id, source_content_id),
    check (num_nulls(target_document_id,target_content_id,target_path) in (0,3)),
    check (unavailable_code is null or target_document_id is null)
);
comment on table session_fork_file is 'data';
-- Upload/target IDs retain the receipt after journal expiry or individual file removal.
-- Source UUIDs are provenance, deliberately without source foreign keys.
create function protect_session_fork_file() returns trigger language plpgsql as $$
begin
    if TG_OP = 'UPDATE' and (
        (new.target_session_id,new.source_document_id,new.source_content_id)
        is distinct from (old.target_session_id,old.source_document_id,old.source_content_id)
        or old.target_document_id is not null or old.unavailable_code is not null) then
        raise exception 'immutable fork file receipt' using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if not exists(select 1 from session_metadata where session_id=new.target_session_id
        and fork_state='pending' and deletion_id is null) then
        raise exception 'fork file requires pending target' using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if new.source_primary_content_id is not null and not exists(
        select 1 from session_fork_file p where p.target_session_id=new.target_session_id
        and p.source_document_id=new.source_document_id
        and p.source_content_id=new.source_primary_content_id
        and p.target_content_id=new.target_primary_content_id
        and p.target_document_id is not null) then
        raise exception 'fork preview primary receipt mismatch' using errcode='23514',
            constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if new.target_document_id is not null and not exists(
        select 1 from document d join document_content c on c.document_id=d.id
        join session_metadata s on s.session_id=new.target_session_id
        where d.id=new.target_document_id and c.id=new.target_content_id
        and d.session_id=s.session_id and d.space_id=s.space_id and d.created_by=s.user_id
        and c.source_content_id is not distinct from new.target_primary_content_id
        and d.deletion_id is null and c.published_at is not null and c.cleaned_at is null) then
        raise exception 'fork file target ownership mismatch' using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    if new.upload_id is not null and not exists(
        select 1 from document_upload u join session_metadata s on s.session_id=new.target_session_id
        where u.id=new.upload_id and u.session_id=s.session_id and u.space_id=s.space_id and u.actor=s.user_id
        and (new.target_document_id is null or (u.status='stored'
            and u.target_document_id=new.target_document_id and u.content_id=new.target_content_id))) then
        raise exception 'fork file upload ownership mismatch' using errcode='23514', constraint=TG_NAME, table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
create trigger session_fork_file_coherence before insert or update on session_fork_file
    for each row execute function protect_session_fork_file();
comment on trigger session_fork_file_coherence on session_fork_file is
    'assertion: immutability - exact copy receipts belong only to their pending target conversation';
