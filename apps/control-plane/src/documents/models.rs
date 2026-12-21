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

/// Where an upload receipt's bytes come from.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum UploadKind {
    /// A file the person sent, as a new document or a new version: only they can send
    /// it again.
    Upload,
    /// A copy of a document, a kept version or a conversation's draft, made again from
    /// its source.
    Copy,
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
    pub kind: UploadKind,
    /// The new document once `stored`; for a version, the document it targets, whatever
    /// its status.
    pub document_id: Option<Uuid>,
    /// Set once `stored`: the stored bytes, the document's first version or a new one.
    pub content_id: Option<Uuid>,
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
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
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
}

/// A new version of a drive document, from a document, one of its kept versions, or a
/// conversation's draft. The document keeps its name, and the version needs its extension.
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewVersion {
    /// A drive document the caller can read in the document's organization or, with
    /// `session_id`, an attachment or produced file of that conversation. The document
    /// itself, and only it, with `version_id`, restores one of its previous versions.
    pub source_document_id: Option<Uuid>,
    /// One of the source document's kept versions; defaults to its current one.
    pub version_id: Option<Uuid>,
    /// Or a draft of the conversation `session_id`, exported from the capability that holds it.
    pub draft: Option<super::exports::Draft>,
    /// One of the caller's conversations, holding the attachment, produced file or draft.
    pub session_id: Option<Uuid>,
    /// The version this one replaces, as the caller saw it current: the request is
    /// refused with `content_changed` when the document has another current version.
    #[serde(default)]
    pub replaces: Option<Uuid>,
}

impl NewVersion {
    /// The copy of the source the version is made of.
    pub(crate) fn copy(&self) -> DocumentCopy {
        DocumentCopy {
            source_document_id: self.source_document_id,
            draft: self.draft.clone(),
            session_id: self.session_id,
            name: None,
            profile: None,
        }
    }
}

/// One version of a drive document: its current one, or a previous one still kept.
#[derive(Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct DocumentVersion {
    /// Names the version to download or restore.
    pub id: Uuid,
    pub size: i64,
    pub mime: String,
    pub sha256: String,
    /// When it was stored.
    pub added_at: DateTime<Utc>,
    /// The person who added it.
    pub added_by: String,
    /// Their display name, when the directory knows them.
    #[sqlx(skip)]
    pub added_by_name: Option<String>,
    /// The agent whose action the person accepted to add it, named as it was then.
    pub agent_name: Option<String>,
    pub current: bool,
    /// Until when a previous version stays retrievable; none for the current one.
    pub kept_until: Option<DateTime<Utc>>,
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
    /// Paths of the returned documents' folders, only for a search across the space.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_paths: Option<std::collections::BTreeMap<Uuid, String>>,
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
    /// For listed documents linked to the project's process: the deliverables they fill,
    /// which deleting them leaves not linked.
    pub deliverables: std::collections::HashMap<Uuid, Vec<crate::process::FilledDeliverable>>,
    /// The listed folders that hold at least one folder, so a tree opens only those.
    pub with_subfolders: Vec<Uuid>,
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
    /// Search source documents across the space; requires search and no parent_id.
    #[serde(default)]
    pub search_all_documents: bool,
    pub parent_id: Option<Uuid>,
    pub search: Option<String>,
    pub order: Option<EntryOrder>,
    pub offset: Option<i64>,
    pub limit: Option<i64>,
}
