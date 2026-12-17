-- Copyright Thales 2026
-- SPDX-License-Identifier: Apache-2.0
-- Moving a drive document to another folder of its space, and a folder under another
-- parent of its space (arc42 A9 § Moving documents and folders).
-- Fresh databases only, like the baseline.
set local lock_timeout = '5s';

-- Search never trusts the placement its index copies: every hit is checked against the
-- current catalogue (cp_read.document_visibility), so a moved document is never shown
-- to a reader of its old place. The index uses its copy only to narrow its candidates.
-- So a document in search moves with a new inclusion command, in the move's transaction:
-- it leaves search until the worker rewrote the placement of its chunks. A placement
-- never changes under work that copies it: processing or an unconfirmed inclusion.
-- Spaces stay fixed: quota and process or Wiki references belong to one space.

-- One transaction replaces the prepared receipt: the inclusion command is the projection.
drop table document_move;
drop function protect_document_move();

create or replace function protect_kb_source_placement() returns trigger language plpgsql as $$
begin
    if (new.space_id,new.folder_id,new.name) is distinct from (old.space_id,old.folder_id,old.name)
        and exists(select 1 from kb_source_document where document_id=old.id) then
        raise exception 'managed source placement is immutable' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    if new.folder_id is distinct from old.folder_id
        and exists(select 1 from kb_instance where folder_id=new.folder_id) then
        raise exception 'a managed folder receives no moved document' using errcode='23514',constraint=TG_NAME,table=TG_TABLE_NAME;
    end if;
    return new;
end $$;
comment on trigger kb_source_placement on document is
    'assertion: consistency - managed source placement and name are immutable; no document moves into a managed folder';

-- An inclusion command ends confirmed, or `failed` when the worker cannot apply it: the
-- document is then out of search until someone includes it again. A move's re-projection
-- is nobody's request (no actor): the move that caused it was already authorized. A
-- deleted document holds no command: deletion ends one no writer claimed, and is refused
-- while a writer holds one.
alter table document
    drop constraint document_retrieval_phase_check,
    add constraint document_retrieval_phase_check
        check (retrieval_phase in ('ready', 'writing', 'applied', 'failed')),
    drop constraint document_retrieval_command,
    add constraint document_retrieval_command check (
        num_nulls(retrieval_id, retrieval_target, retrieval_phase, retrieval_confirmed) in (0, 4)
        and (retrieval_id is not null or retrieval_actor is null)
        and (retrieval_phase is distinct from 'failed' or retrieval_confirmed)),
    add constraint document_retrieval_settled
        check (deletion_id is null or retrieval_id is null);

-- Unconfirmed inclusion commands, which the processing dispatcher delivers again until
-- they end: a move starts up to 200 at once.
create index document_retrieval_pending on document (id) where retrievable_pending;

-- Whether a document's work in flight copies its placement: the busy rule, or an
-- inclusion command not yet confirmed. A new version waits for that command too, its
-- publication requiring none (documents::versions::replaceable).
create function document_placement_busy(uuid) returns boolean language sql stable as $$
    select document_busy($1) or exists(select 1 from document where id=$1 and retrievable_pending)
$$;

create or replace function forbid_document_move() returns trigger language plpgsql as $$
begin
    if (new.space_id, new.session_id) is distinct from (old.space_id, old.session_id) then
        raise exception 'document space is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.folder_id is distinct from old.folder_id then
        if old.folder_id is null or new.folder_id is null or old.deletion_id is not null
            or old.purpose <> 'source' or document_placement_busy(old.id) then
            raise exception 'only an idle live drive document moves, between folders' using errcode = '23514',
                constraint = TG_NAME, table = TG_TABLE_NAME;
        end if;
    end if;
    return new;
end $$;
comment on trigger document_immutable on document is
    'assertion: consistency - a document stays in its space; an idle live drive document moves between its folders';

create or replace function forbid_folder_move() returns trigger language plpgsql as $$
begin
    if new.space_id <> old.space_id then
        raise exception 'folder space is immutable' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.parent_id is distinct from old.parent_id
        and exists(select 1 from kb_instance where folder_id in (new.id, new.parent_id)) then
        raise exception 'a managed folder neither moves nor receives a folder' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    if new.path <> old.path and exists(select 1 from document where space_id=old.space_id
        and folder_id=old.id and deletion_id is null and document_placement_busy(id)) then
        raise exception 'folder holds a document with work in flight' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return new;
end $$;
-- A managed folder is a flat top-level folder (kb_instance_folder): none is created
-- under it either, so whatever it holds is directly in it.
drop trigger folder_immutable on folder;
create trigger folder_immutable before insert or update on folder
    for each row execute function forbid_folder_move();
comment on trigger folder_immutable on folder is
    'assertion: consistency - a folder stays in its space; it moves with no work in flight on its documents; a managed folder neither moves nor holds a folder';

-- Checked at commit, once a moved subtree has all its new paths and its documents in
-- search their inclusion commands.
create function check_moved_placement() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'folder' and not exists(select 1 from folder f
        left join folder p on p.id = f.parent_id
        where f.id = new.id and f.path = coalesce(p.path, '/') || f.id || '/') then
        raise exception 'a folder path follows its parent' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    -- The moved document, or the documents directly in the moved folder.
    if exists(select 1 from document d join generation g on g.id = d.published_generation
        where ((tg_table_name = 'document' and d.id = new.id)
            or (tg_table_name = 'folder' and d.space_id = new.space_id and d.folder_id = new.id))
        and d.deletion_id is null and d.retrievable and not d.retrievable_pending
        and cardinality(g.vector_ordinals) > 0) then
        raise exception 'a document in search moves with its index projection' using errcode = '23514',
            constraint = TG_NAME, table = TG_TABLE_NAME;
    end if;
    return null;
end $$;
create constraint trigger folder_moved after update of parent_id, path on folder
    deferrable initially deferred for each row when (old.path is distinct from new.path)
    execute function check_moved_placement();
comment on trigger folder_moved on folder is
    'assertion: consistency - a moved folder path follows its parent; its documents in search re-project';
create constraint trigger document_moved after update of folder_id on document
    deferrable initially deferred for each row when (old.folder_id is distinct from new.folder_id)
    execute function check_moved_placement();
comment on trigger document_moved on document is
    'assertion: consistency - a moved document in search re-projects';
