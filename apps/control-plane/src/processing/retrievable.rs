// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! SQL owns inclusion; the existing KF worker confirms the published vector projection.
//!
//! An inclusion command projects a document's current search facts onto its chunks: its
//! inclusion and the placement search narrows candidates with. A person's toggle starts
//! one in their name; a move starts one in nobody's that keeps the inclusion, so the
//! worker rewrites the placement (`reproject`). Every command ends: confirmed, failed
//! when the worker abandons it (the document then stays out of search until included
//! again), or superseded by the document's deletion before a writer claims it.
use super::{Processing, conflict, models::*, store};
use crate::{
    db,
    domain::Document,
    domain::Permission,
    error::{AppError, AppResult},
    onboarding, spaces,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetRetrievable {
    pub retrievable: bool,
}
/// The document's last inclusion command, stored in its `retrieval_*` columns.
struct Command {
    id: Uuid,
    revision: i64,
    /// The person whose request it is, authorized until a writer applies it; none for a
    /// move's re-projection, which carries out a move already authorized.
    actor: Option<String>,
    target: bool,
    phase: ProjectionPhase,
    confirmed: bool,
}
type Columns = (
    Option<Uuid>,
    i64,
    Option<String>,
    Option<bool>,
    Option<ProjectionPhase>,
    Option<bool>,
);
const COMMAND: &str = "select retrieval_id, retrieval_revision, retrieval_actor, retrieval_target, retrieval_phase, retrieval_confirmed from document where id=$1";
fn command(columns: Columns) -> Option<Command> {
    let (Some(id), revision, actor, Some(target), Some(phase), Some(confirmed)) = columns else {
        return None;
    };
    Some(Command {
        id,
        revision,
        actor,
        target,
        phase,
        confirmed,
    })
}
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, sqlx::Type, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum ProjectionPhase {
    Ready,
    Writing,
    Applied,
    /// Ended without being applied: the document is out of search.
    Failed,
}
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RetrievalStep {
    Claim,
    Applied,
    Confirm,
}
#[derive(Serialize, utoipa::ToSchema)]
pub struct RetrievalWork {
    pub document_id: Uuid,
    /// The document's organization, whose corpus holds its vectors.
    pub organization_id: Uuid,
    pub corpus_generation: Option<Uuid>,
    pub operation_id: Uuid,
    /// Monotone document-local order enforced atomically by the projection store.
    pub retrieval_revision: i64,
    pub manifest: Manifest,
    pub retrievable: bool,
    /// The document's current space and folder path (`/<id>/…/`, empty for an
    /// attachment), which its chunks carry for search to narrow candidates.
    pub space_id: Uuid,
    pub folder_path: String,
    pub confirmed: bool,
    pub phase: ProjectionPhase,
}
/// The worker gives up a command it can never apply.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RetrievalAbandon {
    pub operation_id: Uuid,
}
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RetrievalConfirmation {
    pub step: RetrievalStep,
    pub operation_id: Uuid,
    pub retrievable: bool,
}

impl Processing {
    pub async fn published_retrievable(
        &self,
        document_id: Uuid,
        prefix: &str,
        manifest: &Manifest,
    ) -> AppResult<bool> {
        use sha2::{Digest, Sha256};
        use tokio::io::AsyncReadExt;
        let artifact = manifest
            .artifacts
            .iter()
            .find(|a| a.path == "metadata.json")
            .ok_or_else(invalid)?;
        if !(1..=2_097_152).contains(&artifact.size) {
            return Err(invalid());
        }
        let object = self
            .derived
            .get(&format!("{prefix}metadata.json"))
            .await
            .map_err(|_| super::unavailable())?;
        let mut bytes = Vec::new();
        tokio::time::timeout(
            Duration::from_secs(30),
            object
                .body
                .into_async_read()
                .take(artifact.size as u64 + 1)
                .read_to_end(&mut bytes),
        )
        .await
        .map_err(|_| super::unavailable())?
        .map_err(|_| super::unavailable())?;
        if bytes.len() as i64 != artifact.size
            || format!("{:x}", Sha256::digest(&bytes)) != artifact.sha256
        {
            return Err(invalid());
        }
        let metadata: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if metadata["identity"]["document_uid"].as_str() != Some(document_id.to_string().as_str()) {
            return Err(invalid());
        }
        super::preview::validate_email_metadata(&metadata)?;
        let value = metadata["source"]["retrievable"]
            .as_bool()
            .ok_or_else(invalid)?;
        let tabular = published_tabular(&metadata, manifest)?;
        if value != (manifest.vectors > 0 || tabular) {
            return Err(invalid());
        }
        if manifest.vectors > 0
            && metadata["processing"]["stages"]["vector"].as_str() != Some("done")
        {
            return Err(invalid());
        }
        Ok(value)
    }

    async fn retrieval_command(&self, id: Uuid) -> AppResult<Command> {
        let columns: Columns = sqlx::query_as(COMMAND)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(AppError::NotFound)?;
        command(columns).ok_or_else(|| conflict("retrieval_command_missing"))
    }

    pub async fn set_retrievable(
        &self,
        actor: &str,
        id: Uuid,
        input: SetRetrievable,
    ) -> AppResult<Document> {
        let document = db::document(&self.pool, id).await?;
        let (mut tx, space) =
            spaces::authorized_mutation(&self.pool, actor, document.space_id, Permission::Write)
                .await?;
        onboarding::require_accepted(&mut *tx, self.terms.as_deref(), actor).await?;
        crate::knowledge_bases::documents::require_manual_document(&mut *tx, id).await?;
        super::reindex::require_writable(&mut tx, space.organization).await?;
        let document: Document = sqlx::query_as(
            "select * from document_current where id=$1 and deletion_id is null for update",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if sqlx::query_scalar::<_, bool>("select exists(select 1 from document_processing where document_id=$1 and status in ('pending','running'))")
            .bind(id).fetch_one(&mut *tx).await?
        {
            return Err(conflict("processing_exists"));
        }
        let vectors: i64 = sqlx::query_scalar("select coalesce(cardinality(g.vector_ordinals),0)::bigint from document d left join generation g on g.id=d.published_generation where d.id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if vectors == 0 {
            // Publication already verified these generation-scoped Parquet descriptors.
            // With no vector projection, SQL inclusion is the complete operation.
            if document.retrievable_pending {
                return Err(conflict("retrieval_pending"));
            }
            let tabular: bool = sqlx::query_scalar("select exists(select 1 from document d join generation g on g.id=d.published_generation join artifact a on a.generation_id=g.id where d.id=$1 and g.rows is not null and a.path like 'datasets/%.parquet')")
                .bind(id).fetch_one(&mut *tx).await?;
            if !tabular {
                return Err(conflict("document_not_indexed"));
            }
            // The database runs local and organization used-byte accounting.
            let updated = sqlx::query_as("update document d set retrievable=$2,retrieval_id=null,retrieval_actor=null,retrieval_target=null,retrieval_phase=null,retrieval_confirmed=null from document_content c where d.id=$1 and c.id=d.current_content_id returning d.*,c.mime,c.size,c.sha256")
                .bind(id).bind(input.retrievable).fetch_one(&mut *tx).await?;
            tx.commit().await?;
            tracing::info!(document_id=%id,retrievable=input.retrievable,"Tabular inclusion updated");
            return Ok(updated);
        }
        let previous: Columns = sqlx::query_as(COMMAND).bind(id).fetch_one(&mut *tx).await?;
        let operation = match command(previous) {
            // The same inclusion requested again delivers the same command. One no writer
            // claimed yet goes on in the requester's name, so it is never stranded by an
            // author who lost Write; a move's re-projection needs nobody's.
            Some(c) if !c.confirmed => {
                if c.target != input.retrievable {
                    return Err(conflict("retrieval_pending"));
                }
                sqlx::query("update document set retrieval_actor=$2 where id=$1 and retrieval_phase='ready' and retrieval_actor is not null")
                    .bind(id).bind(actor).execute(&mut *tx).await?;
                c.id
            }
            // Publication and confirmation both record verified projection state.
            _ if document.retrievable == input.retrievable => return Ok(document),
            _ => start(&mut tx, &[id], Some(actor), Some(input.retrievable))
                .await?
                .first()
                .copied()
                .ok_or(AppError::NotFound)?,
        };
        tx.commit().await?;
        super::dispatch::deliver_retrieval(&self.config, self.installation, id, operation)
            .await
            .map_err(|_| pending())?;
        // No connection or authorization lock is held while KF applies the projection.
        for _ in 0..50 {
            let current = self.retrieval_command(id).await?;
            if current.id != operation {
                return Err(conflict("retrieval_changed"));
            }
            if current.phase == ProjectionPhase::Failed {
                return Err(conflict("retrieval_failed"));
            }
            if current.confirmed {
                return Ok(db::document(&self.pool, document.id).await?);
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err(pending())
    }

    pub async fn retrieval_work(&self, id: Uuid, operation: Uuid) -> AppResult<RetrievalWork> {
        let c = self.retrieval_command(id).await?;
        if c.id != operation {
            return Err(conflict("retrieval_changed"));
        }
        if let (ProjectionPhase::Ready, Some(actor)) = (c.phase, &c.actor) {
            let document = db::pipeline_document(&self.pool, id).await?;
            crate::authorization::authorize(
                &self.pool,
                actor,
                document.space_id,
                Permission::Write,
            )
            .await?;
            onboarding::require_accepted(&self.pool, self.terms.as_deref(), actor).await?;
        }
        // An admitted worker must still acknowledge its write after retirement.
        // This worker-only descriptor grants no new write; Claim checks retirement.

        let published: store::Generation = sqlx::query_as(
            "select g.* from document d join generation g on g.id=d.published_generation where d.id=$1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AppError::NotFound)?;
        // A move waits for this command's confirmation: the placement read here holds.
        let (organization_id, space_id, folder_path): (Uuid, Uuid, String) = sqlx::query_as(
            "select s.organization_id, d.space_id, coalesce(f.path, '') from document d
             join space s on s.id=d.space_id left join folder f on f.id=d.folder_id where d.id=$1",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await?;
        Ok(RetrievalWork {
            corpus_generation: sqlx::query_scalar(
                "select corpus_generation from organization_model_policy where organization_id=$1",
            )
            .bind(organization_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten(),
            document_id: id,
            organization_id,
            operation_id: operation,
            retrieval_revision: c.revision,
            manifest: store::manifest(&self.pool, &published).await?,
            retrievable: c.target,
            space_id,
            folder_path,
            confirmed: c.confirmed,
            phase: c.phase,
        })
    }

    pub async fn confirm_retrievable(
        &self,
        id: Uuid,
        input: RetrievalConfirmation,
    ) -> AppResult<()> {
        if matches!(input.step, RetrievalStep::Applied) {
            // The database runs local and organization used-byte accounting.
            let changed = sqlx::query("update document set retrieval_phase='applied' where id=$1 and retrieval_id=$2 and retrieval_target=$3 and retrieval_phase in ('writing','applied')")
                .bind(id).bind(input.operation_id).bind(input.retrievable).execute(&self.pool).await?.rows_affected();
            return if changed == 1 {
                Ok(())
            } else {
                Err(conflict("retrieval_projection_uncertain"))
            };
        }
        let work = self.retrieval_work(id, input.operation_id).await?;
        if input.retrievable != work.retrievable {
            return Err(invalid());
        }
        let document = db::pipeline_document(&self.pool, id).await?;
        let c = self.retrieval_command(id).await?;
        let mut tx = match &c.actor {
            Some(actor) => {
                let (mut tx, _) = spaces::authorized_mutation(
                    &self.pool,
                    actor,
                    document.space_id,
                    Permission::Write,
                )
                .await?;
                onboarding::require_accepted(&mut *tx, self.terms.as_deref(), actor).await?;
                tx
            }
            None => self.pool.begin().await?,
        };
        // The atomic phase fence survives worker/API restarts and Temporal history expiry.
        let changed = match input.step {
            // The database runs local and organization used-byte accounting.
            RetrievalStep::Claim => sqlx::query("update document set retrieval_phase='writing' where id=$1 and retrieval_id=$2 and retrieval_phase='ready' and not retrieval_confirmed and deletion_id is null")
                .bind(id).bind(input.operation_id).execute(&mut *tx).await?.rows_affected(),
            RetrievalStep::Applied => return Err(invalid()),
            // The database runs local and organization used-byte accounting.
            RetrievalStep::Confirm => sqlx::query("update document set retrievable=$3,retrieval_confirmed=true where id=$1 and retrieval_id=$2 and retrieval_phase='applied'")
                .bind(id).bind(input.operation_id).bind(input.retrievable).execute(&mut *tx).await?.rows_affected(),
        };
        if changed != 1 {
            return Err(conflict("retrieval_projection_uncertain"));
        }
        tx.commit().await?;
        tracing::info!(document_id=%id,operation_id=%input.operation_id,retrievable=input.retrievable,"Document search inclusion callback persisted");
        Ok(())
    }

    /// The worker abandons a command it can never apply: it ends failed, and the document
    /// stays out of search until included again, whatever its chunks carry. Needs no
    /// authorization of the command's actor, whose lost access may be the reason. A
    /// command that already ended or changed stays as it is.
    pub async fn abandon_retrieval(&self, id: Uuid, input: RetrievalAbandon) -> AppResult<()> {
        // The database runs local and organization used-byte accounting.
        let abandoned = sqlx::query("update document set retrievable=false,retrieval_phase='failed',retrieval_confirmed=true where id=$1 and retrieval_id=$2 and not retrieval_confirmed")
            .bind(id).bind(input.operation_id).execute(&self.pool).await?.rows_affected();
        if abandoned == 1 {
            tracing::warn!(document_id=%id, operation_id=%input.operation_id,
                error_code="retrieval_failed", "Search inclusion failed; the document is out of search");
        }
        Ok(())
    }
}
/// Starts a new inclusion command, in `actor`'s name or nobody's, on each of `documents`
/// that has published vectors and no unconfirmed command, in the caller's transaction,
/// and wakes the processing dispatcher, which delivers it once committed. `target` is the
/// inclusion to apply; none keeps each document's own, and only those in search get one.
/// Returns the commands' operations.
async fn start(
    conn: &mut sqlx::PgConnection,
    documents: &[Uuid],
    actor: Option<&str>,
    target: Option<bool>,
) -> AppResult<Vec<Uuid>> {
    // The database runs local and organization used-byte accounting.
    let started: Vec<Uuid> = sqlx::query_scalar(
        "update document d set retrieval_id=gen_random_uuid(), retrieval_revision=retrieval_revision+1, retrieval_actor=$2,
            retrieval_target=coalesce($3, d.retrievable), retrieval_phase='ready', retrieval_confirmed=false,
            retrieval_dispatch_at=clock_timestamp(), retrieval_setbacks=0
         from generation g
         where d.id=any($1) and g.id=d.published_generation and cardinality(g.vector_ordinals)>0
            and not d.retrievable_pending and ($3 is not null or d.retrievable)
         returning d.retrieval_id",
    )
    .bind(documents)
    .bind(actor)
    .bind(target)
    .fetch_all(&mut *conn)
    .await?;
    if !started.is_empty() {
        sqlx::query("select pg_notify($1, '')")
            .bind(super::dispatch::WAKE_CHANNEL)
            .execute(conn)
            .await?;
    }
    Ok(started)
}

/// After a move of `documents`, in the move's transaction: each one in search leaves it
/// until its chunks carry the new placement, then comes back. The re-projection is in
/// nobody's name: it does not depend on the mover keeping Write. Returns whether any
/// was in search.
pub(crate) async fn reproject(
    conn: &mut sqlx::PgConnection,
    documents: &[Uuid],
) -> AppResult<bool> {
    Ok(!start(conn, documents, None, None).await?.is_empty())
}

/// Tabular inclusion requires descriptors pointing only to verified manifest objects.
fn published_tabular(metadata: &serde_json::Value, manifest: &Manifest) -> AppResult<bool> {
    let extensions = &metadata["extensions"];
    let single = extensions.get("tabular_v1");
    let multi = extensions.get("tabular_multi_v1");
    let tables: Vec<&serde_json::Value> = match (single, multi) {
        (None, None) if manifest.rows.is_none() => return Ok(false),
        (Some(table), None) => vec![table],
        (None, Some(multi)) => multi["tables"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .collect(),
        _ => return Err(invalid()),
    };
    if tables.is_empty() || metadata["processing"]["stages"]["sql"].as_str() != Some("done") {
        return Err(invalid());
    }
    let uid = metadata["identity"]["document_uid"]
        .as_str()
        .ok_or_else(invalid)?;
    let revision = metadata["file"]["sha256"].as_str().ok_or_else(invalid)?;
    let mut rows = 0_i64;
    for table in tables {
        let path = table["object_key"].as_str().ok_or_else(invalid)?;
        let count = table["row_count"]
            .as_i64()
            .filter(|n| *n >= 0)
            .ok_or_else(invalid)?;
        rows = rows.checked_add(count).ok_or_else(invalid)?;
        if !path.starts_with("datasets/")
            || !path.ends_with(".parquet")
            || table["format"].as_str() != Some("parquet")
            || table["dataset_uid"].as_str() != Some(uid)
            || table["source_revision"].as_str() != Some(revision)
            || !manifest
                .artifacts
                .iter()
                .any(|a| a.path == path && Some(a.size) == table["file_size_bytes"].as_i64())
        {
            return Err(invalid());
        }
    }
    if manifest.rows != Some(rows) || metadata["file"]["row_count"].as_i64() != Some(rows) {
        return Err(invalid());
    }
    Ok(true)
}

fn pending() -> AppError {
    AppError::problem(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        "retrieval_pending",
        "Search inclusion is not confirmed. Refresh or repeat the same request; an opposite change is blocked while the projection is unconfirmed. An uncertain writer requires investigation; repeating never starts a second writer.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn table_publication(multi: bool) -> (serde_json::Value, Manifest) {
        let uid = Uuid::new_v4().to_string();
        let table = serde_json::json!({"dataset_uid":uid,"object_key":"datasets/table.parquet",
            "format":"parquet","source_revision":"a".repeat(64),"file_size_bytes":100,"row_count":2});
        let extensions = if multi {
            // Identical sheets may legitimately share a content-addressed artifact.
            serde_json::json!({"tabular_multi_v1":{"tables":[table.clone(),table]}})
        } else {
            serde_json::json!({"tabular_v1":table})
        };
        let rows = if multi { 4 } else { 2 };
        let metadata = serde_json::json!({"identity":{"document_uid":uid},
            "file":{"sha256":"a".repeat(64),"row_count":rows},
            "processing":{"stages":{"sql":"done"}},"extensions":extensions});
        let manifest = Manifest {
            generation: Uuid::new_v4(),
            chunks: 0,
            vectors: 0,
            vector_ordinals: vec![],
            rows: Some(rows),
            artifacts: vec![Artifact {
                path: "datasets/table.parquet".into(),
                size: 100,
                sha256: "b".repeat(64),
            }],
        };
        (metadata, manifest)
    }

    #[test]
    fn verified_csv_and_workbook_tables_are_retrievable_without_vectors() {
        for multi in [false, true] {
            let (metadata, manifest) = table_publication(multi);
            assert!(published_tabular(&metadata, &manifest).unwrap());
        }
    }

    #[test]
    fn table_publication_rejects_unfinished_or_foreign_artifacts() {
        let (metadata, manifest) = table_publication(false);
        for (key, value) in [
            ("object_key", serde_json::json!("datasets/foreign.parquet")),
            ("dataset_uid", serde_json::json!(Uuid::new_v4().to_string())),
            ("source_revision", serde_json::json!("c".repeat(64))),
            ("format", serde_json::json!("csv")),
            ("file_size_bytes", serde_json::json!(99)),
            ("row_count", serde_json::json!(3)),
        ] {
            let mut changed = metadata.clone();
            changed["extensions"]["tabular_v1"][key] = value;
            assert!(published_tabular(&changed, &manifest).is_err(), "{key}");
        }
        let mut unfinished = metadata.clone();
        unfinished["processing"]["stages"]["sql"] = serde_json::json!("failed");
        assert!(published_tabular(&unfinished, &manifest).is_err());
        let mut unpublished = manifest.clone();
        unpublished.artifacts.clear();
        assert!(published_tabular(&metadata, &unpublished).is_err());
        let mut empty = metadata.clone();
        empty["extensions"] = serde_json::json!({"tabular_multi_v1":{"tables":[]}});
        assert!(published_tabular(&empty, &manifest).is_err());
        empty["extensions"] = serde_json::json!({});
        assert!(published_tabular(&empty, &manifest).is_err());
        let mut text_only = manifest;
        text_only.rows = None;
        assert!(!published_tabular(&empty, &text_only).unwrap());
    }

    #[test]
    fn inclusion_requires_an_explicit_boolean_and_rejects_unknown_fields() {
        for body in [
            "{}",
            r#"{"retrievable":null}"#,
            r#"{"retrievable":true,"actor":"other"}"#,
        ] {
            assert!(
                serde_json::from_str::<SetRetrievable>(body).is_err(),
                "{body}"
            );
        }
        assert!(
            serde_json::from_str::<SetRetrievable>(r#"{"retrievable":false}"#)
                .is_ok_and(|s| !s.retrievable)
        );
    }
    #[test]
    fn confirmation_requires_its_step() {
        let operation = Uuid::nil();
        assert!(
            serde_json::from_str::<RetrievalConfirmation>(&format!(
                r#"{{"operation_id":"{operation}","retrievable":true}}"#
            ))
            .is_err()
        );
        assert!(
            serde_json::from_str::<RetrievalConfirmation>(&format!(
                r#"{{"operation_id":"{operation}","retrievable":true,"step":"confirm"}}"#
            ))
            .is_ok_and(|c| matches!(c.step, RetrievalStep::Confirm))
        );
    }
}
