// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Renaming a drive document: one label change that keeps the document's identity.
//!
//! The document ID, placement, contents and processing results stay; links from
//! processes, conversations and the Wiki name the ID, so they stay valid. Search
//! results read the current name from Control Plane facts, never from the index.

use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{drive_document, models::Destination, names};
use crate::{
    db,
    domain::Permission,
    error::AppResult,
    spaces::{self, Join},
};

/// The stored name after a rename; `changed` is false when it already had that name.
#[derive(Debug, PartialEq, Eq)]
pub struct Renamed {
    pub name: String,
    pub changed: bool,
}

/// Renames a live drive document for `actor`, who needs Write on its space, in one short
/// transaction under the organization lock, like a folder rename.
pub async fn rename(pool: &PgPool, actor: &str, id: Uuid, raw: &str) -> AppResult<Renamed> {
    rename_with(pool, actor, id, raw, ()).await
}

pub(crate) async fn rename_with(
    pool: &PgPool,
    actor: &str,
    id: Uuid,
    raw: &str,
    mut join: impl Join<Renamed>,
) -> AppResult<Renamed> {
    let wanted = names::canonical(raw)?;
    let space_id = db::document(pool, id).await?.space_id;
    let (mut tx, _) = spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
    join.begin(&mut tx).await?;
    let renamed = rename_in(&mut tx, space_id, id, wanted).await?;
    let agent = join.agent();
    join.written(&mut tx, &renamed).await?;
    tx.commit().await?;
    if renamed.changed {
        super::Change::DocumentRenamed { document: id }.audit(space_id, actor, agent);
    }
    Ok(renamed)
}

/// Renames live drive document `id` of `space_id` to the canonical name `wanted`, in the
/// caller's authorized transaction.
///
/// Refuses a different extension (it selects the processing), a document with work in
/// flight (it carries the old name), and a name taken in the same folder by a document or
/// a pending upload.
pub(crate) async fn rename_in(
    tx: &mut PgConnection,
    space_id: Uuid,
    id: Uuid,
    wanted: String,
) -> AppResult<Renamed> {
    let (folder, current, busy) = drive_document(tx, space_id, id).await?;
    if current == wanted {
        return Ok(Renamed {
            name: wanted,
            changed: false,
        });
    }
    if !names::same_extension(&current, &wanted) {
        return Err(names::extension_changed("A rename"));
    }
    if busy {
        return Err(crate::processing::conflict("processing_active"));
    }
    names::require_free(tx, space_id, Destination::Folder(folder), &wanted, Some(id)).await?;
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
