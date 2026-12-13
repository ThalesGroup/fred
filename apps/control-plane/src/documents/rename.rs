// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Renaming a drive document: one label change that keeps the document's identity.
//!
//! The document ID, placement, contents and processing results stay; links from
//! processes, conversations and the Wiki name the ID, so they stay valid. Search
//! results read the current name from Control Plane facts, never from the index.

use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{conflict, models::Destination, names};
use crate::{db, domain::Permission, error::AppResult, spaces};

/// The stored name after a rename; `changed` is false when it already had that name.
#[derive(Debug, PartialEq, Eq)]
pub struct Renamed {
    pub name: String,
    pub changed: bool,
}

/// Renames a live drive document for `actor`, who needs Write on its space, in one short
/// transaction under the organization lock, like a folder rename.
pub async fn rename(pool: &PgPool, actor: &str, id: Uuid, raw: &str) -> AppResult<Renamed> {
    let wanted = names::canonical(raw)?;
    let space_id = db::document(pool, id).await?.space_id;
    let (mut tx, _) = spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
    let renamed = rename_in(&mut tx, space_id, id, wanted).await?;
    tx.commit().await?;
    if renamed.changed {
        tracing::info!(target: "fred.security.audit", audit_event="document.renamed", document_id=%id, space_id=%space_id, actor_uid=actor, outcome="succeeded", "Document renamed");
    }
    Ok(renamed)
}

/// Renames live drive document `id` of `space_id` to the canonical name `wanted`, in the
/// caller's authorized transaction under the exclusive organization lock.
///
/// Refuses a different extension (it selects the processing), a document being processed
/// or replaced (the work in flight carries the old name), and a name taken in the same
/// folder by a document or a pending upload.
pub(crate) async fn rename_in(
    tx: &mut PgConnection,
    space_id: Uuid,
    id: Uuid,
    wanted: String,
) -> AppResult<Renamed> {
    let (folder, current): (Uuid, String) = sqlx::query_as(
        "select folder_id, name from document where id=$1 and space_id=$2 and deletion_id is null
         and session_id is null and purpose='source' and current_content_id is not null for update",
    )
    .bind(id)
    .bind(space_id)
    .fetch_one(&mut *tx)
    .await?;
    crate::knowledge_bases::documents::require_manual_document(&mut *tx, id).await?;
    if current == wanted {
        return Ok(Renamed {
            name: wanted,
            changed: false,
        });
    }
    if !names::same_extension(&current, &wanted) {
        return Err(names::extension_changed("A rename"));
    }
    let active: bool = sqlx::query_scalar(
        "select exists(select 1 from document_processing where document_id=$1 and status in ('pending','running'))
         or exists(select 1 from document_upload where target_document_id=$1 and status='pending')",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if active {
        return Err(crate::processing::conflict("processing_active"));
    }
    let taken = !names::taken(
        tx,
        space_id,
        Destination::Folder(folder),
        std::slice::from_ref(&wanted),
        Some(id),
    )
    .await?
    .is_empty();
    if taken {
        return Err(conflict(
            "name_conflict",
            "A document with this name already exists in this folder or is being uploaded",
        ));
    }
    sqlx::query("update document set name=$2, updated_at=now() where id=$1")
        .bind(id)
        .bind(&wanted)
        .execute(&mut *tx)
        .await?;
    Ok(Renamed {
        name: wanted,
        changed: true,
    })
}
