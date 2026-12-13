// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Moving a drive document to another folder of its space, or a folder under another
//! parent of its space. The document or folder keeps its identity, contents and
//! processing results, so links from processes, conversations and the Wiki stay valid.
//!
//! Search checks every hit against the current catalogue, never against the placement
//! its index copies (`cp_read.document_visibility`): a reader of the old folder or space
//! never gets a moved document through search, even before its index is updated. The
//! index uses its copy only to narrow candidates, so a document in search moves with an
//! inclusion command that rewrites the placement of its chunks (`reproject`): it leaves
//! search for that time, then is found where it now is. Work that copies the placement,
//! processing or an inclusion command, must be done before a move.
//!
//! Moves stay in one space: another space has its own quota, and processes and the
//! Wiki refer to a space's own documents. A document is copied there instead.

use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{conflict, models::Destination, names};
use crate::{
    db,
    domain::{Folder, Permission, Space},
    error::{AppError, AppResult},
    processing::{
        Processing,
        retrievable::{Reprojection, reproject},
    },
    spaces,
};

/// Documents in search re-projected by one folder move, at most: each is one command
/// delivered to the worker before the move answers.
const REPROJECTED: i64 = 200;

/// What a move changed, and the search projection to deliver once it committed.
#[derive(Debug, Default)]
pub struct Moved {
    /// False when it already was there.
    pub changed: bool,
    pub reprojection: Reprojection,
}

/// Moves live drive document `id` into `folder` of its space, for `actor`, who needs Write
/// on the space, in one short transaction under the organization lock, like a rename.
pub async fn move_document(
    pool: &PgPool,
    processing: Option<&Processing>,
    actor: &str,
    id: Uuid,
    folder: Uuid,
) -> AppResult<bool> {
    let space_id = db::document(pool, id).await?.space_id;
    let (mut tx, space) =
        spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
    let moved = move_document_in(&mut tx, &space, actor, id, folder).await?;
    tx.commit().await?;
    if moved.changed {
        tracing::info!(target: "fred.security.audit", audit_event="document.moved", document_id=%id, folder_id=%folder, space_id=%space_id, actor_uid=actor, outcome="succeeded", "Document moved");
    }
    moved.reprojection.deliver(processing).await;
    Ok(moved.changed)
}

/// Moves live folder `id` under `parent` of its space, or to its top level, with its
/// subfolders and documents; like `move_document`.
pub async fn move_folder(
    pool: &PgPool,
    processing: Option<&Processing>,
    actor: &str,
    id: Uuid,
    parent: Option<Uuid>,
) -> AppResult<bool> {
    let space_id = db::folder(pool, id).await?.space_id;
    let (mut tx, space) =
        spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
    let moved = move_folder_in(&mut tx, &space, actor, id, parent).await?;
    tx.commit().await?;
    if moved.changed {
        tracing::info!(target: "fred.security.audit", audit_event="folder.moved", folder_id=%id, parent_id=?parent, space_id=%space_id, actor_uid=actor, outcome="succeeded", "Folder moved");
    }
    moved.reprojection.deliver(processing).await;
    Ok(moved.changed)
}

/// A live folder of `space` that a person may fill: not one a knowledge base manages.
async fn destination(conn: &mut PgConnection, space: Uuid, id: Uuid) -> AppResult<Folder> {
    let folder = db::folder(&mut *conn, id).await?;
    if folder.space_id != space {
        return Err(AppError::problem(
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            "other_space",
            "Documents and folders move only within their space; copy a document to another space instead",
        ));
    }
    crate::knowledge_bases::documents::require_manual_folder(&mut *conn, id).await?;
    Ok(folder)
}

fn busy() -> AppError {
    conflict(
        "processing_active",
        "A document being processed, or entering or leaving search, moves once that is done",
    )
}

/// Moves live drive document `id` of `space` into `folder`, in the caller's authorized
/// transaction under the exclusive organization lock. Refuses a document a knowledge
/// base manages, a folder of another space or of a knowledge base, a document whose
/// processing or inclusion is under way, and a name taken in the folder by a document or
/// a pending upload.
pub(crate) async fn move_document_in(
    tx: &mut PgConnection,
    space: &Space,
    actor: &str,
    id: Uuid,
    folder: Uuid,
) -> AppResult<Moved> {
    let (current, name, busy_now): (Uuid, String, bool) = sqlx::query_as(
        "select folder_id, name, document_placement_busy(id) from document where id=$1
         and space_id=$2 and deletion_id is null and session_id is null and purpose='source'
         and current_content_id is not null for update",
    )
    .bind(id)
    .bind(space.id)
    .fetch_one(&mut *tx)
    .await?;
    crate::knowledge_bases::documents::require_manual_document(&mut *tx, id).await?;
    if current == folder {
        return Ok(Moved::default());
    }
    destination(tx, space.id, folder).await?;
    if busy_now {
        return Err(busy());
    }
    let taken = !names::taken(
        tx,
        space.id,
        Destination::Folder(folder),
        std::slice::from_ref(&name),
        Some(id),
    )
    .await?
    .is_empty();
    if taken {
        return Err(conflict(
            "name_conflict",
            "A document with this name already exists in that folder or is being uploaded there",
        ));
    }
    sqlx::query("update document set folder_id=$2, updated_at=now() where id=$1")
        .bind(id)
        .bind(folder)
        .execute(&mut *tx)
        .await?;
    moved(tx, space, actor, &[id]).await
}

/// Moves live folder `id` of `space` under `parent`, or to its top level, with its
/// subtree; like `move_document_in`. Also refuses a folder a knowledge base manages, a
/// move into the folder itself or below it, more than 15 levels, a name another folder
/// has there, and more documents in search than one move re-projects.
pub(crate) async fn move_folder_in(
    tx: &mut PgConnection,
    space: &Space,
    actor: &str,
    id: Uuid,
    parent: Option<Uuid>,
) -> AppResult<Moved> {
    let folder = db::folder(&mut *tx, id).await?;
    if folder.space_id != space.id {
        return Err(AppError::NotFound);
    }
    crate::knowledge_bases::documents::require_manual_folder(&mut *tx, id).await?;
    if folder.parent_id == parent {
        return Ok(Moved::default());
    }
    let base = match parent {
        Some(parent) => {
            let parent = destination(tx, space.id, parent).await?;
            if parent.path.starts_with(&folder.path) {
                return Err(AppError::problem(
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    "folder_cycle",
                    "A folder cannot move into itself or one of its subfolders",
                ));
            }
            parent.path
        }
        None => "/".to_owned(),
    };
    // Levels of the subtree's deepest folder below the moved one's parent, then above.
    let (height, busy_now, indexed): (i32, bool, i64) = sqlx::query_as(
        "with subtree as (select id, path from folder where space_id=$1 and starts_with(path, $2)
            and deletion_id is null)
         select (select max(cardinality(string_to_array(trim(both '/' from path), '/'))) from subtree)
                - cardinality(string_to_array(trim(both '/' from $2), '/')) + 1,
            coalesce(bool_or(document_placement_busy(d.id)), false),
            count(*) filter (where d.retrievable and exists(select 1 from generation g
                where g.id=d.published_generation and cardinality(g.vector_ordinals)>0))
         from subtree s left join document d on d.space_id=$1 and d.folder_id=s.id
            and d.deletion_id is null",
    )
    .bind(space.id)
    .bind(&folder.path)
    .fetch_one(&mut *tx)
    .await?;
    let above = base.split('/').filter(|level| !level.is_empty()).count();
    // The deepest folder's parent must still hold a subfolder.
    spaces::require_subfolder_room(above + height as usize - 1)?;
    if db::folder_named(&mut *tx, space.id, parent, &folder.name)
        .await?
        .is_some()
    {
        return Err(conflict(
            "name_conflict",
            "A folder with this name already exists there",
        ));
    }
    if busy_now {
        return Err(busy());
    }
    if indexed > REPROJECTED {
        return Err(conflict(
            "move_too_large",
            "This folder holds more than 200 documents in search: move its subfolders or documents in smaller groups",
        ));
    }
    let path = format!("{base}{id}/");
    // Retired subfolders awaiting purge keep a path that follows their parent too.
    sqlx::query(
        "update folder set parent_id = case when id=$4 then $5 else parent_id end,
            path = $3 || substr(path, length($2) + 1)
         where space_id=$1 and starts_with(path, $2)",
    )
    .bind(space.id)
    .bind(&folder.path)
    .bind(&path)
    .bind(id)
    .bind(parent)
    .execute(&mut *tx)
    .await?;
    let documents: Vec<Uuid> = sqlx::query_scalar(
        "select d.id from document d join folder f on f.id=d.folder_id
         where f.space_id=$1 and starts_with(f.path, $2) and d.deletion_id is null",
    )
    .bind(space.id)
    .bind(&path)
    .fetch_all(&mut *tx)
    .await?;
    moved(tx, space, actor, &documents).await
}

/// The moved `documents` that are in search leave it until re-projected; none can be
/// while the organization's corpus is rebuilt.
async fn moved(
    tx: &mut PgConnection,
    space: &Space,
    actor: &str,
    documents: &[Uuid],
) -> AppResult<Moved> {
    let reprojection = reproject(tx, documents, actor).await?;
    if !reprojection.is_empty() {
        crate::processing::reindex::require_writable(tx, space.organization).await?;
    }
    Ok(Moved {
        changed: true,
        reprojection,
    })
}
