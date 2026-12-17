// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A conversation's draft lives in the pod of the capability that wrote it: a written
//! document (Markdown or Word export), the Word document built from a template, or a
//! workspace file. Copying one, into the Wiki or a folder, pulls its current saved state
//! from that pod with the person's own bearer, outside any SQL transaction.
use super::{Spool, Storage, conflict, invalid, names, unavailable};
use crate::{
    agents::PlatformConfig,
    error::{AppError, AppResult},
};
use axum::http::{HeaderValue, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/// A draft of the conversation, named by the capability that holds it.
#[derive(Clone, Debug, Deserialize, Serialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Draft {
    /// A document written in the conversation's editor; exported as Markdown, or as Word
    /// when its name ends with `.docx`.
    WritableDocument {
        document_id: String,
        /// SHA-256 of the saved Markdown the person saw; the export must still match it.
        #[serde(default)]
        sha256: Option<String>,
    },
    /// The conversation's Word document built from a template.
    WordTemplate {},
    /// A file of the conversation's workspace, by its relative path.
    WorkspaceFile {
        path: String,
        /// SHA-256 of the bytes the person saw; the file must still match it.
        #[serde(default)]
        sha256: Option<String>,
    },
}

fn digest_ok(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// A workspace file's type, read from its name as a browser types an upload. The pod
/// serves every workspace file as `text/plain` for download safety, so its reply says
/// nothing of the file.
fn file_type(name: &str) -> &'static str {
    mime_guess::from_path(name)
        .first_raw()
        .unwrap_or("application/octet-stream")
}

/// A written document is exported as Word under a `.docx` name, else as Markdown.
fn is_docx(name: &str) -> bool {
    names::extension(name).as_deref() == Some("docx")
}

impl Draft {
    /// Identities checked by their owner, never URLs.
    pub(crate) fn validate(&self) -> AppResult<()> {
        let valid = match self {
            Self::WritableDocument {
                document_id,
                sha256,
            } => {
                (1..=128).contains(&document_id.len())
                    && document_id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                    && sha256.as_deref().is_none_or(digest_ok)
            }
            Self::WordTemplate {} => true,
            Self::WorkspaceFile { path, sha256 } => {
                path.len() <= 4096
                    && !path.contains('\\')
                    && !path.contains(':')
                    && !path.chars().any(char::is_control)
                    && !path
                        .split('/')
                        .any(|part| part.is_empty() || matches!(part, "." | ".." | ".deep"))
                    && sha256.as_deref().is_none_or(digest_ok)
            }
        };
        if valid {
            Ok(())
        } else {
            Err(invalid("Invalid conversation draft."))
        }
    }

    /// The SHA-256 the person saw, which the export must still match.
    pub(crate) fn digest(&self) -> Option<&str> {
        match self {
            Self::WritableDocument { sha256, .. } | Self::WorkspaceFile { sha256, .. } => {
                sha256.as_deref()
            }
            Self::WordTemplate {} => None,
        }
    }

    /// The exported file's name: `wanted`, else the draft's own. A written document is
    /// exported as Word for a `.docx` name, as Markdown for a `.md` one, and refused
    /// under any other; the others keep their type.
    pub(crate) fn file_name(&self, wanted: Option<&str>, what: &str) -> AppResult<String> {
        let default = match self {
            Self::WritableDocument { .. } => "document.md",
            Self::WordTemplate {} => "document.docx",
            Self::WorkspaceFile { path, .. } => path.rsplit('/').next().unwrap_or(path),
        };
        let name = wanted.unwrap_or(default);
        match self {
            // Its type follows the name: a refusal says which names, not that one is kept.
            Self::WritableDocument { .. } => {
                if matches!(names::extension(name).as_deref(), Some("md" | "docx")) {
                    Ok(name.to_owned())
                } else {
                    Err(AppError::problem(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "extension_changed",
                        "A written document is saved as .md or .docx: name it so, or target a .md or .docx document",
                    ))
                }
            }
            _ if names::same_extension(default, name) => Ok(name.to_owned()),
            _ => Err(names::extension_changed(what)),
        }
    }

    /// The export route of the pod that runs the conversation.
    pub(crate) fn endpoint(
        &self,
        platform: &PlatformConfig,
        runtime: &str,
        session: Uuid,
        name: &str,
    ) -> AppResult<reqwest::Url> {
        let pod = platform
            .runtime_catalog_sources
            .iter()
            .find(|pod| pod.enabled && pod.runtime_id == runtime)
            .ok_or_else(unavailable)?;
        let mut url = reqwest::Url::parse(&pod.base_url).map_err(|_| unavailable())?;
        let session = session.to_string();
        let mut segments = url.path_segments_mut().map_err(|_| unavailable())?;
        segments.pop_if_empty();
        match self {
            Self::WritableDocument { document_id, .. } => {
                segments.extend([
                    "capabilities",
                    "writable_document",
                    "sessions",
                    &session,
                    "documents",
                    document_id,
                    "export",
                ]);
            }
            Self::WordTemplate {} => {
                segments.extend([
                    "capabilities",
                    "word_template",
                    "sessions",
                    &session,
                    "document.docx",
                ]);
            }
            Self::WorkspaceFile { .. } => {
                segments.extend(["agents", "sessions", &session, "workspace", "content"]);
            }
        }
        drop(segments);
        match self {
            Self::WritableDocument { sha256, .. } => {
                let mut query = url.query_pairs_mut();
                query.append_pair("format", if is_docx(name) { "docx" } else { "md" });
                if let Some(sha256) = sha256 {
                    query.append_pair("expected_sha256", sha256);
                }
            }
            Self::WorkspaceFile { path, .. } => {
                url.query_pairs_mut().append_pair("path", path);
            }
            Self::WordTemplate {} => {}
        }
        Ok(url)
    }

    /// Pulls the draft with the person's bearer, bounded by the upload limit, into a spool
    /// named `name`. A changed draft answers `content_changed`.
    pub(crate) async fn export(
        &self,
        storage: &Storage,
        endpoint: &reqwest::Url,
        name: &str,
        bearer: Option<&HeaderValue>,
    ) -> AppResult<Spool> {
        let client = crate::agents::catalog_client().map_err(|_| unavailable())?;
        let mut request = client.get(endpoint.clone()).timeout(storage.deadline());
        // Forward only the authenticated person's bearer to the platform-approved pod.
        if let Some(token) = bearer {
            request = request.header(axum::http::header::AUTHORIZATION, token);
        }
        let mut response = request.send().await.map_err(|_| unavailable())?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::FORBIDDEN => return Err(AppError::Forbidden),
            StatusCode::NOT_FOUND => return Err(self.not_found()),
            StatusCode::CONFLICT => return Err(content_changed()),
            _ => return Err(unavailable()),
        }
        let source_digest = response
            .headers()
            .get("x-source-sha256")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let limit = storage.config.limits.file_bytes.min(32 * 1024 * 1024) as usize;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if chunk.len() > limit.saturating_sub(bytes.len()) {
                return Err(AppError::problem(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "file_too_large",
                    "The document exceeds the upload limit",
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        let docx = is_docx(name);
        let mime = match self {
            Self::WritableDocument { .. } if docx => DOCX,
            Self::WritableDocument { .. } => "text/markdown",
            Self::WordTemplate {} => DOCX,
            Self::WorkspaceFile { .. } => file_type(name),
        };
        if let Some(expected) = self.digest() {
            // A Word export is checked by the digest of the Markdown it was made from.
            let actual = if docx && matches!(self, Self::WritableDocument { .. }) {
                source_digest.ok_or_else(unavailable)?
            } else {
                format!("{:x}", Sha256::digest(&bytes))
            };
            if actual != expected {
                return Err(content_changed());
            }
        }
        storage.spool_bytes(name, mime, &bytes).await
    }
}

impl Draft {
    /// The draft is not in its pod: never written in this conversation, or removed since.
    fn not_found(&self) -> AppError {
        AppError::problem(StatusCode::NOT_FOUND, "draft_not_found", self.missing())
    }

    /// What the agent reads when its draft is not in the pod. Tools of one model step run
    /// together, so a draft written in the same step as this call may not be there yet:
    /// calling again finds it.
    pub(crate) fn missing(&self) -> &'static str {
        match self {
            Self::WritableDocument { .. } => {
                "This conversation had no written document with this id when this call ran: \
                 write it first, then call this again. If you wrote it in the same step as \
                 this call, just call this again."
            }
            Self::WordTemplate {} => {
                "This conversation had no Word document made from a template when this call \
                 ran: draft it first, then call this again. If you drafted it in the same \
                 step as this call, just call this again."
            }
            Self::WorkspaceFile { .. } => {
                "This conversation's workspace had no file at this path when this call ran: \
                 write it first or give the path of an existing file, then call this again. \
                 If you wrote it in the same step as this call, just call this again."
            }
        }
    }

    /// Whether the runtime's `fred/drafts` manifest lists this draft; none for a kind it
    /// does not report. Its refs are a written document's id, a workspace file's path,
    /// and for the one Word document from a template, any.
    pub(crate) fn listed(&self, manifest: Option<&Value>) -> Option<bool> {
        let (kind, wanted) = match self {
            Self::WritableDocument { document_id, .. } => {
                ("writable_document", Some(document_id.as_str()))
            }
            Self::WordTemplate {} => ("word_template", None),
            Self::WorkspaceFile { path, .. } => ("workspace_file", Some(path.as_str())),
        };
        let refs = manifest
            .and_then(|m| m.get(kind))
            .and_then(Value::as_array)?;
        Some(match wanted {
            Some(wanted) => refs.iter().any(|r| r.as_str() == Some(wanted)),
            None => !refs.is_empty(),
        })
    }

    /// Whether the manifest says the conversation lacks this draft. A kind it does not
    /// report says nothing.
    pub(crate) fn reported_missing(&self, manifest: Option<&Value>) -> bool {
        self.listed(manifest) == Some(false)
    }

    /// A document written in this conversation that the manifest lists under `id`, an id
    /// the agent gave as a document of the space's.
    pub(crate) fn written_as(id: Uuid, manifest: Option<&Value>) -> bool {
        let written = Self::WritableDocument {
            document_id: id.to_string(),
            sha256: None,
        };
        written.listed(manifest) == Some(true)
    }
}

pub(crate) fn content_changed() -> AppError {
    conflict(
        "content_changed",
        "The conversation file changed; read it again before copying it",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drafts_keep_their_extension_case_aside() {
        let written = Draft::WritableDocument {
            document_id: "d1".into(),
            sha256: None,
        };
        assert_eq!(written.file_name(None, "A copy").unwrap(), "document.md");
        for name in ["Notes.MD", "Rapport.DOCX", "notes.md"] {
            assert_eq!(written.file_name(Some(name), "A copy").unwrap(), name);
        }
        let refused = written
            .file_name(Some("notes.txt"), "A version")
            .unwrap_err()
            .to_string();
        assert!(refused.contains(".md or .docx"), "{refused}");
        assert!(is_docx("Rapport.DOCX") && !is_docx("notes.md"));
        let file = Draft::WorkspaceFile {
            path: "out/Report.PDF".into(),
            sha256: None,
        };
        assert_eq!(file.file_name(None, "A copy").unwrap(), "Report.PDF");
        assert_eq!(
            file.file_name(Some("final.pdf"), "A copy").unwrap(),
            "final.pdf"
        );
        assert!(file.file_name(Some("final.docx"), "A copy").is_err());
        assert!(
            Draft::WordTemplate {}
                .file_name(Some("Offre.Docx"), "A copy")
                .is_ok()
        );
    }

    #[test]
    fn a_written_document_is_known_by_its_listed_id() {
        let id = Uuid::new_v4();
        let listed = serde_json::json!({"writable_document": [id.to_string()]});
        assert!(Draft::written_as(id, Some(&listed)));
        assert!(!Draft::written_as(Uuid::new_v4(), Some(&listed)));
        assert!(!Draft::written_as(id, Some(&serde_json::json!({}))));
        assert!(!Draft::written_as(id, None));
    }

    #[test]
    fn only_a_reported_kind_can_miss_a_draft() {
        let written = Draft::WritableDocument {
            document_id: "d1".into(),
            sha256: None,
        };
        let template = Draft::WordTemplate {};
        let file = Draft::WorkspaceFile {
            path: "out/a.md".into(),
            sha256: None,
        };
        let none = serde_json::json!({"writable_document": [], "word_template": []});
        let some = serde_json::json!({
            "writable_document": ["d1"],
            "word_template": ["s"],
            "workspace_file": ["out/a.md"],
        });
        assert!(written.reported_missing(Some(&none)) && template.reported_missing(Some(&none)));
        // An unreported kind, an unknown shape or no manifest says nothing.
        assert!(!file.reported_missing(Some(&none)));
        let odd = serde_json::json!({"writable_document": "d2"});
        assert!(!written.reported_missing(Some(&odd)) && !written.reported_missing(None));
        for draft in [&written, &template, &file] {
            assert!(!draft.reported_missing(Some(&some)));
        }
        let other = Draft::WritableDocument {
            document_id: "d2".into(),
            sha256: None,
        };
        assert!(other.reported_missing(Some(&some)));
    }

    #[test]
    fn workspace_files_keep_their_type() {
        let mime = file_type;
        assert_eq!(mime("out/Report.PDF"), "application/pdf");
        assert_eq!(
            mime("tables/data.xlsx"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        assert_eq!(mime("notes.md"), "text/markdown");
        assert_eq!(mime("README"), "application/octet-stream");
    }
}
