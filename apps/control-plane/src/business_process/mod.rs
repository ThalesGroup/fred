// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Saved project organization, evidence and authenticated human decisions.
mod access;
mod documents;
pub mod http;
pub mod mcp;
mod workspace;
mod workspace_http;
mod workspace_store;
pub use workspace::*;

use chrono::{DateTime, Utc};
use fred_business_process::*;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceSourceReference {
    pub space_id: Uuid,
    pub page_id: Uuid,
    pub revision_id: Uuid,
}

struct EvidenceRef {
    id: String,
    version: String,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct EvidenceDocument {
    pub id: String,
    pub space_id: Uuid,
    pub name: String,
    pub version: String,
}

fn invalid(message: impl Into<String>) -> crate::error::AppError {
    crate::error::AppError::Unprocessable(message.into())
}

/// Continue the authenticated Wiki confirmation in its existing transaction.
/// Publication and project adoption either both commit or both roll back.
pub(crate) async fn adopt_confirmed_proposal(
    tx: sqlx::Transaction<'static, sqlx::Postgres>,
    space: crate::domain::Space,
    person: String,
    revision_id: Uuid,
) -> crate::error::AppResult<sqlx::Transaction<'static, sqlx::Postgres>> {
    let mut access = access::Access {
        tx,
        space,
        person,
        delegated: false,
    };
    // Wiki read permission suffices to submit a proposal, not to organize a project.
    crate::authorization::authorize(
        &mut *access.tx,
        &access.person,
        access.space.id,
        crate::domain::Permission::Write,
    )
    .await?;
    let (page_id, base_revision_id): (Uuid, Option<Uuid>) = sqlx::query_as(
        "select page_id,base_revision_id from wiki_revision where revision_id=$1 and space_id=$2 and status='published'",
    ).bind(revision_id).bind(access.space.id).fetch_one(&mut *access.tx).await?;
    let request = ApplyWorkspace {
        request_id: revision_id,
        framework_source: WorkspaceSourceReference {
            space_id: access.space.id,
            page_id,
            revision_id,
        },
    };
    workspace_store::apply_confirmed(&mut access, request, base_revision_id).await?;
    Ok(access.tx)
}
