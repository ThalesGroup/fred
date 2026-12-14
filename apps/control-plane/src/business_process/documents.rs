// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{access::Access, *};
use crate::error::AppResult;
use std::collections::HashSet;

pub(super) async fn documents(
    a: &mut Access,
    evidence: &[EvidenceRef],
) -> AppResult<Vec<EvidenceDocument>> {
    let ids: Vec<Uuid> = evidence
        .iter()
        .filter_map(|e| Uuid::parse_str(&e.id).ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut docs = Vec::new();
    for batch in ids.chunks(100) {
        docs.extend(source_documents(a, batch).await?);
    }
    Ok(docs
        .into_iter()
        .filter(|d| {
            evidence
                .iter()
                .any(|e| e.id == d.id && e.version == d.version)
        })
        .collect())
}

/// Resolve actual catalogue hashes through the authorized shared-document scope.
pub(super) async fn source_documents(
    a: &mut Access,
    ids: &[Uuid],
) -> AppResult<Vec<EvidenceDocument>> {
    if ids.len() > 100 {
        return Err(invalid("Resolve at most 100 shared documents per request."));
    }
    let sources = a.source_spaces().await?;
    // Catalogue-backed shared source documents only. No private attachment or
    // copied Wiki/marketplace file becomes shared merely by naming its UUID.
    let docs: Vec<EvidenceDocument> = sqlx::query_as("select c.id::text as id,c.space_id,c.name,c.sha256 as version
        from document_current c join document d on d.id=c.id join space s on s.id=c.space_id
        where c.id=any($1) and c.space_id=any($2) and c.deletion_id is null and s.deletion_id is null
          and c.session_id is null and c.draft_id is null and c.purpose='source' for share of d,s")
        .bind(ids).bind(&sources).fetch_all(&mut *a.tx).await?;
    Ok(docs)
}
