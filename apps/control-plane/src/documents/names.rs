// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A document's name: its one canonical form, its extension, and whether it is taken
//! where the document is placed. Uploads, copies, renames, exports and the Wiki all
//! apply these rules, so a name accepted by one is accepted by the others.

use axum::http::StatusCode;
use sqlx::PgConnection;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use super::{conflict, invalid, models::Destination};
use crate::error::{AppError, AppResult};

/// Characters in a name, as in the catalogue and the object key.
pub(crate) const MAX_CHARS: usize = 255;
/// Numbered names tried before a folder counts as full of one name.
const NUMBERED: u32 = 100;

/// The stored form of a requested name: NFC, 1..255 characters, no path separator or
/// control character, and neither `.` nor `..`. Case and surrounding spaces are kept.
pub(crate) fn canonical(value: &str) -> AppResult<String> {
    let name: String = value.nfc().collect();
    if name.trim().is_empty()
        || name.chars().count() > MAX_CHARS
        || name == "."
        || name == ".."
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err(invalid(
            "A filename must contain 1..255 characters without paths or control characters",
        ));
    }
    Ok(name)
}

/// The name split before its extension's dot: `("report", ".pdf")`. A leading dot
/// starts a name, not an extension (`.env`), and a trailing dot ends no extension.
fn split(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 && dot + 1 < name.len() => name.split_at(dot),
        _ => (name, ""),
    }
}

/// The lowercase extension without its dot, which selects the processing: `pdf` for
/// `Rapport.PDF`, none for `README`, `.env` or `notes.`.
pub(crate) fn extension(name: &str) -> Option<String> {
    let (_, extension) = split(name);
    extension.strip_prefix('.').map(str::to_lowercase)
}

/// Whether `wanted` keeps the extension of `current`, case aside.
pub(crate) fn same_extension(current: &str, wanted: &str) -> bool {
    extension(current) == extension(wanted)
}

/// The refusal of a name that changes the extension; `what` says which operation.
pub(crate) fn extension_changed(what: &str) -> AppError {
    AppError::problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "extension_changed",
        format!("{what} keeps the file extension"),
    )
}

/// `report.pdf` numbered `report (2).pdf`; the stem shortens to stay within 255 characters.
pub(crate) fn numbered(name: &str, number: u32) -> String {
    let (stem, extension) = split(name);
    let suffix = format!(" ({number}){extension}");
    let room = MAX_CHARS.saturating_sub(suffix.chars().count());
    let stem: String = stem.chars().take(room).collect();
    format!("{}{suffix}", stem.trim_end())
}

/// The names among `names` held at `destination` by a live document other than
/// `except`, or by a pending upload other than `except`. Each predicate matches the unique indexes that
/// arbitrate concurrent writers.
pub(crate) async fn taken(
    db: &mut PgConnection,
    space: Uuid,
    destination: Destination,
    names: &[String],
    except: Option<Uuid>,
) -> AppResult<Vec<String>> {
    let sql = match destination {
        Destination::Folder(_) => {
            "select name from document where purpose='source' and deletion_id is null
                and space_id=$1 and folder_id=$2 and session_id is null and name=any($3)
                and id is distinct from $4
             union select name from document_upload where purpose='source' and status='pending'
                and space_id=$1 and folder_id=$2 and session_id is null and name=any($3)
                and id is distinct from $4"
        }
        Destination::Conversation { .. } => {
            "select name from document where purpose='source' and deletion_id is null
                and space_id=$1 and folder_id is null and session_id=$2 and name=any($3)
                and id is distinct from $4
             union select name from document_upload where purpose='source' and status='pending'
                and space_id=$1 and folder_id is null and session_id=$2 and name=any($3)
                and id is distinct from $4"
        }
    };
    let (folder, session) = destination.columns();
    Ok(sqlx::query_scalar(sql)
        .bind(space)
        .bind(folder.or(session))
        .bind(names)
        .bind(except)
        .fetch_all(db)
        .await?)
}

/// Refuses `name` when a live document or pending upload other than `except` has it
/// at `destination`.
pub(crate) async fn require_free(
    db: &mut PgConnection,
    space: Uuid,
    destination: Destination,
    name: &str,
    except: Option<Uuid>,
) -> AppResult<()> {
    if taken(db, space, destination, &[name.to_owned()], except)
        .await?
        .is_empty()
    {
        return Ok(());
    }
    Err(conflict(
        "name_conflict",
        "A document with this name is already there, or is being uploaded there",
    ))
}

/// `wanted`, or its first numbered form free at `destination`.
pub(crate) async fn free(
    db: &mut PgConnection,
    space: Uuid,
    destination: Destination,
    wanted: &str,
) -> AppResult<String> {
    let candidates: Vec<String> = std::iter::once(wanted.to_owned())
        .chain((2..=NUMBERED).map(|number| numbered(wanted, number)))
        .collect();
    let taken = taken(db, space, destination, &candidates, None).await?;
    candidates
        .into_iter()
        .find(|candidate| !taken.contains(candidate))
        .ok_or_else(|| {
            conflict(
                "name_conflict",
                "This folder already holds too many documents with this name",
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_have_one_safe_canonical_form() {
        assert_eq!(canonical("re\u{301}sume\u{301}.txt").unwrap(), "résumé.txt");
        assert_eq!(canonical(" notes.md ").unwrap(), " notes.md ");
        assert_eq!(canonical(&"a".repeat(255)).unwrap().chars().count(), 255);
        assert_eq!(canonical(&"é".repeat(255)).unwrap().chars().count(), 255);
        for value in [
            "",
            " ",
            ".",
            "..",
            "../secret",
            "a/b",
            "C:\\file",
            "x\r\nheader",
            "x\0",
            "tab\there",
            &"a".repeat(256),
        ] {
            assert!(canonical(value).is_err(), "{value:?}");
        }
        assert_ne!(canonical("A.txt").unwrap(), canonical("a.txt").unwrap());
    }

    #[test]
    fn extensions_ignore_case_and_dotfiles() {
        assert_eq!(extension("Rapport.PDF").as_deref(), Some("pdf"));
        assert_eq!(extension("archive.tar.gz").as_deref(), Some("gz"));
        assert_eq!(extension(".env.local").as_deref(), Some("local"));
        for name in ["README", ".env", "notes.", "."] {
            assert_eq!(extension(name), None, "{name}");
        }
        assert!(same_extension("Notes.MD", "notes.md"));
        assert!(same_extension("Rapport.DOCX", "Rapport v2.docx"));
        assert!(same_extension("README", ".env"));
        assert!(!same_extension("notes.txt", "notes.md"));
        assert!(!same_extension("README", "README.md"));
    }

    #[test]
    fn numbers_go_before_the_extension() {
        assert_eq!(numbered("report.pdf", 2), "report (2).pdf");
        assert_eq!(numbered("Rapport.PDF", 3), "Rapport (3).PDF");
        assert_eq!(numbered("archive.tar.gz", 3), "archive.tar (3).gz");
        assert_eq!(numbered("README", 2), "README (2)");
        assert_eq!(numbered(".env", 2), ".env (2)");
        assert_eq!(numbered("notes.", 2), "notes. (2)");
        assert_eq!(numbered("notes .md", 2), "notes (2).md");
        let long = format!("{}.pdf", "a".repeat(251));
        let copy = numbered(&long, 12);
        assert_eq!(copy.chars().count(), 255);
        assert!(copy.ends_with("a (12).pdf"));
        let wide = format!("{}.pdf", "é".repeat(251));
        assert_eq!(numbered(&wide, 100).chars().count(), 255);
        for number in [2, 100] {
            let name = numbered(&long, number);
            assert_eq!(canonical(&name).unwrap(), name);
            assert!(same_extension(&long, &name));
        }
    }
}
