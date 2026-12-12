// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Renaming a drive document: one label change that keeps the document's identity.
//!
//! The document ID, placement, contents and processing results stay; links from
//! processes, conversations and the Wiki name the ID, so they stay valid. Search
//! results read the current name from Control Plane facts, never from the index.

use axum::http::StatusCode;
use sqlx::PgPool;
use uuid::Uuid;

use super::{conflict, upload::name};
use crate::{
    db,
    domain::Permission,
    error::{AppError, AppResult},
    spaces,
};

/// The stored name after a rename; `changed` is false when it already had that name.
#[derive(Debug, PartialEq, Eq)]
pub struct Renamed {
    pub name: String,
    pub changed: bool,
}

/// The lowercase extension, as processing chooses its extractor from it.
pub(super) fn extension(name: &str) -> Option<String> {
    std::path::Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
}

/// Renames a live drive document for `actor`, who needs Write on its space.
///
/// Refuses a different extension (it selects the processing), a document being processed
/// or replaced (the work in flight carries the old name), and a name taken in the same
/// folder by a document or a pending upload. One short transaction under the organization
/// lock, like a folder rename.
pub async fn rename(pool: &PgPool, actor: &str, id: Uuid, raw: &str) -> AppResult<Renamed> {
    let wanted = name(raw)?;
    let space_id = db::document(pool, id).await?.space_id;
    let (mut tx, _) = spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
    let (folder_id, current): (Option<Uuid>, String) = sqlx::query_as(
        "select folder_id, name from document where id=$1 and space_id=$2 and deletion_id is null
         and session_id is null and purpose='source' and current_content_id is not null for update",
    )
    .bind(id)
    .bind(space_id)
    .fetch_one(&mut *tx)
    .await?;
    crate::knowledge_bases::documents::require_manual_document(&mut *tx, id).await?;
    if current == wanted {
        tx.commit().await?;
        return Ok(Renamed {
            name: wanted,
            changed: false,
        });
    }
    if extension(&current) != extension(&wanted) {
        return Err(AppError::problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "extension_changed",
            "A rename keeps the file extension",
        ));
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
    let taken: bool = sqlx::query_scalar(
        "select exists(select 1 from document where purpose='source' and deletion_id is null and space_id=$1
            and folder_id is not distinct from $2 and session_id is null and name=$3 and id<>$4)
         or exists(select 1 from document_upload where purpose='source' and status='pending' and space_id=$1
            and folder_id is not distinct from $2 and session_id is null and name=$3)",
    )
    .bind(space_id)
    .bind(folder_id)
    .bind(&wanted)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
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
    tx.commit().await?;
    tracing::info!(target: "fred.security.audit", audit_event="document.renamed", document_id=%id, space_id=%space_id, actor_uid=actor, outcome="succeeded", "Document renamed");
    Ok(Renamed {
        name: wanted,
        changed: true,
    })
}

#[cfg(test)]
mod tests {
    use super::extension;

    #[test]
    fn extensions_compare_like_processing_selects_them() {
        assert_eq!(extension("Rapport.PDF"), extension("rapport.pdf"));
        assert_ne!(extension("notes.txt"), extension("notes.md"));
        assert_ne!(extension("README"), extension("README.md"));
        assert_eq!(extension(".env"), None);
        assert_eq!(extension("archive.tar.gz").as_deref(), Some("gz"));
    }
}
