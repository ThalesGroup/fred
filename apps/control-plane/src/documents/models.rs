// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use crate::domain::{Document, Folder};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Verified original metadata, shared by immutable copies and their catalogue descriptors.
#[derive(Clone, Deserialize, Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct FileMetadata {
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub sha256: String,
}

/// `pending` while the file is transferred and verified, then `stored` once published,
/// or `failed` with an `error_code`.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum UploadStatus {
    Pending,
    Stored,
    Failed,
}

/// Durable outcome of one upload request, readable by its request key.
#[derive(Clone, Debug, Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct UploadReceipt {
    /// The `Idempotency-Key` that identifies this receipt.
    pub request_key: Uuid,
    pub space_id: Uuid,
    /// Destination folder; null for a conversation attachment.
    #[schema(required = true)]
    pub folder_id: Option<Uuid>,
    /// Destination conversation; null for a drive upload.
    #[schema(required = true)]
    pub session_id: Option<Uuid>,
    /// NFC-normalized filename.
    pub name: String,
    /// MIME type reported by the client; metadata, not verified.
    pub mime: String,
    /// Bytes received.
    pub size: i64,
    /// Hex SHA-256 of the received bytes.
    pub sha256: String,
    pub status: UploadStatus,
    /// Set once `stored`.
    pub document_id: Option<Uuid>,
    /// Failure code when `failed`.
    pub error_code: Option<String>,
    pub created_at: DateTime<Utc>,
    /// When the upload became `stored` or `failed`.
    pub completed_at: Option<DateTime<Utc>>,
    /// When the receipt was dismissed or superseded.
    pub acknowledged_at: Option<DateTime<Utc>>,
    /// Request key of the retry that replaced this failed upload.
    pub successor_key: Option<Uuid>,
    /// Profile requested with the upload, if any.
    pub processing_profile: Option<crate::processing::models::Profile>,
    /// Latest processing attempt of the stored document.
    #[sqlx(skip)]
    pub processing: Option<crate::processing::models::Summary>,
}

/// Where an upload lands: a drive folder, or a conversation of its owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Destination {
    Folder(Uuid),
    Conversation { space_id: Uuid, session_id: Uuid },
}
impl Destination {
    /// The `(folder_id, session_id)` columns of a document or upload placed here.
    pub(super) fn columns(self) -> (Option<Uuid>, Option<Uuid>) {
        match self {
            Self::Folder(id) => (Some(id), None),
            Self::Conversation { session_id, .. } => (None, Some(session_id)),
        }
    }
}

#[derive(Clone, sqlx::FromRow)]
pub(crate) struct UploadRow {
    pub id: Uuid,
    pub actor: String,
    pub quota_owner: Uuid,
    pub object_key: String,
    pub target_document_id: Option<Uuid>,
    pub expected_content_id: Option<Uuid>,
    pub expires_at: DateTime<Utc>,
    #[sqlx(flatten)]
    pub receipt: UploadReceipt,
}

/// A copy of a document, or of a conversation's draft, into the destination folder.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DocumentCopy {
    /// The document to copy: a drive document the caller can read in the destination's
    /// organization or, with `session_id`, an attachment or produced file of that conversation.
    pub source_document_id: Option<Uuid>,
    /// Or a draft of the conversation `session_id`, exported from the capability that holds it.
    pub draft: Option<super::exports::Draft>,
    /// One of the caller's conversations, holding the attachment, produced file or draft.
    pub session_id: Option<Uuid>,
    /// The copy's name, with the source's extension; defaults to the source's name.
    /// A name taken in the folder gets the first free number: `name (2).ext`.
    pub name: Option<String>,
    /// Omitted means store only; a profile requests processing, like an upload.
    pub profile: Option<crate::processing::models::Profile>,
    /// The agent's tool call the person accepted in `session_id`, from its approval card.
    /// The copy then records the conversation and its agent, stays in that conversation's
    /// space, and its `Idempotency-Key` must be the call's key (UUID v5, URL namespace, of
    /// `fred:agent-action:<session_id>:<tool_call_id>`).
    pub tool_call_id: Option<String>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Preflight {
    /// 1..200 files to check.
    pub files: Vec<Candidate>,
}
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Candidate {
    /// Filename as it will be uploaded.
    pub name: String,
    /// Size in bytes.
    pub size: u64,
}
#[derive(Serialize, utoipa::ToSchema)]
pub struct PreflightResult {
    /// Requested names already stored or being uploaded in the folder.
    pub conflicts: Vec<String>,
    pub storage: StorageSummary,
}
/// Storage usage of a space; a project counts against its team's quota.
#[derive(Serialize, utoipa::ToSchema)]
pub struct StorageSummary {
    /// Quota shared by the space and, for a team, its projects.
    pub quota_bytes: i64,
    /// Published bytes counted against that quota.
    pub used_bytes: i64,
    /// Bytes reserved by uploads in progress, also counted against the quota.
    pub reserved_bytes: i64,
    /// Largest accepted file.
    pub max_file_bytes: u64,
    pub uploads_enabled: bool,
    /// Whether processing can be requested.
    pub processing_enabled: bool,
    /// Documents in this space alone.
    pub documents: i64,
    /// Total size of those documents.
    pub bytes: i64,
    /// Usage by reported MIME type: the 20 largest, then `other`.
    pub types: Vec<TypeUsage>,
}
#[derive(Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct TypeUsage {
    /// Reported MIME type, or `other`.
    pub mime: String,
    pub documents: i64,
    pub bytes: i64,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum Entry {
    Folder(Folder),
    Document(Document),
}
#[derive(Serialize, utoipa::ToSchema)]
pub struct Directory {
    pub items: Vec<Entry>,
    pub ancestors: Vec<Folder>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
    pub can_write: bool,
    pub processing_enabled: bool,
    pub processing: std::collections::HashMap<Uuid, crate::processing::models::Summary>,
    /// Display names of the listed documents' `created_by`; unknown users are absent.
    pub uploaders: std::collections::HashMap<String, String>,
    /// For listed documents added from a conversation: its agent's name at that time.
    pub agents: std::collections::HashMap<Uuid, String>,
}

#[derive(Deserialize, Default, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReceiptQuery {
    pub before: Option<DateTime<Utc>>,
    pub before_key: Option<Uuid>,
    pub limit: Option<i64>,
}

#[derive(Clone, Copy, Deserialize, Default, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UploadQuery {
    pub retry_of: Option<Uuid>,
    /// Omitted means upload only; a profile atomically requests processing after storage.
    pub profile: Option<crate::processing::models::Profile>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum EntryOrder {
    #[default]
    NameAsc,
    NameDesc,
    CreatedAsc,
    CreatedDesc,
    SizeAsc,
    SizeDesc,
}
#[derive(Default, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EntryQuery {
    pub parent_id: Option<Uuid>,
    pub search: Option<String>,
    pub order: Option<EntryOrder>,
    pub offset: Option<i64>,
    pub limit: Option<i64>,
}
