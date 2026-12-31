// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! One bounded batch under SQL locks; metadata and cascading grants are removed last.
use super::{Receipt, Status, TargetKind};
use crate::{
    bootstrap,
    domain::{Space, SpaceKind, SpaceRow},
    error::AppResult,
    spaces,
};
use chrono::Utc;
use sqlx::PgPool;
use uuid::Uuid;

pub async fn candidates(pool: &PgPool, limit: u32) -> AppResult<Vec<Uuid>> {
    crate::mcp_connections::oauth::expire(pool, i64::from(limit)).await?;
    if let Err(error) = super::store::expire_personal_spaces(pool, limit).await {
        tracing::error!(
            ?error,
            "Personal space expiration will retry on the next sweep"
        );
    }
    Ok(sqlx::query_scalar("with selected as (select id from deletion where status <> 'completed' and due_at <= now() order by last_visit nulls first, due_at, id limit $1 for update skip locked) update deletion d set last_visit = now() from selected where d.id = selected.id returning d.id")
        .bind(i64::from(limit)).fetch_all(pool).await?)
}
/// Recording failure is separate because a failed batch must roll back its SQL progress.
pub async fn retrying(pool: &PgPool, id: Uuid) -> AppResult<()> {
    sqlx::query("update deletion set status = 'retrying', error_code = 'dependency_unavailable', last_visit = now() where id = $1 and status <> 'completed'")
        .bind(id).execute(pool).await?;
    Ok(())
}
pub async fn batch(
    pool: &PgPool,
    id: Uuid,
    runtime: &super::runtime_storage::RuntimeStorage,
    storage: Option<&crate::documents::Storage>,
) -> AppResult<()> {
    // Object deletion is idempotent and runs without a SQL transaction. Durable
    // manifests remain until absence is confirmed; uncertain PUTs are never expired.
    if let Some(storage) = storage {
        storage.purge_retired_originals(id).await?;
    }
    let mut tx = pool.begin().await?;
    // Server-side bounds also release a statement if its Rust future is cancelled.
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '45s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("select pg_advisory_xact_lock($1)")
        .bind(bootstrap::LOCK_KEY)
        .execute(&mut *tx)
        .await?;
    let receipt: Receipt = sqlx::query_as("select * from deletion where id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let target_kind = serde_json::json!(receipt.target_kind);
    tracing::Span::current().record("target_kind", target_kind.as_str());
    if receipt.status == Status::Completed || receipt.due_at > Utc::now() {
        return Ok(());
    }
    let organization = Space::from(SpaceRow {
        id: receipt.organization_id,
        kind: SpaceKind::Organization,
        name: String::new(),
        description: None,
        personal_owner: None,
        parent_id: None,
        organization_id: receipt.organization_id,
    });
    spaces::lock_organization(&mut tx, &organization).await?;
    sqlx::query("update deletion set status = 'running', last_visit = now(), error_code = null where id = $1").bind(id).execute(&mut *tx).await?;
    if receipt.target_kind == TargetKind::Folder {
        purge_folders(&mut tx, id, None).await?;
        let remaining: bool =
            sqlx::query_scalar("select exists(select 1 from folder where deletion_id=$1)")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        if !remaining {
            sqlx::query("update deletion set status='completed',completed_at=now() where id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        if !remaining {
            tracing::info!(target: "fred.security.audit", audit_event="deletion.completed", target_kind="folder", operation_id=%id, folder_id=%receipt.target_id, actor_uid=receipt.actor_subject, "Folder deletion completed");
        }
        return Ok(());
    }
    if !matches!(
        receipt.target_kind,
        TargetKind::Document | TargetKind::Session
    ) && crate::wiki::lifecycle::purge(&mut tx, id).await?
    {
        tx.commit().await?;
        return Ok(());
    }
    let docs: bool = sqlx::query_scalar("select exists(select 1 from document where deletion_id is distinct from $1 and (session_id is null or deletion_id is null) and space_id in (select id from space where deletion_id = $1)) or exists(select 1 from document_upload where status = 'pending' and session_id is null and space_id in (select id from space where deletion_id = $1))").bind(id).fetch_one(&mut *tx).await?;
    if docs {
        sqlx::query("update deletion set status = 'blocked', error_code = 'unsupported_documents' where id = $1")
            .bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(());
    }
    let uncertain: bool = sqlx::query_scalar(
        "select exists(select 1 from document_upload u where u.put_pending and
          (u.session_id=$2 or u.space_id in (select id from space where deletion_id=$1)))
         or exists(select 1 from generation g join document d on d.id=g.document_id
          where d.deletion_id=$1 and (cardinality(g.pending_writes)>0 or cardinality(g.pending_workspaces)>0))",
    )
    .bind(id)
    .bind(receipt.target_id)
    .fetch_one(&mut *tx)
    .await?;
    if uncertain {
        sqlx::query(
            "update deletion set status='blocked',error_code='document_writes_pending' where id=$1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(());
    }
    let originals: bool = sqlx::query_scalar(
        "select exists(select 1 from document where deletion_id=$1 and original_cleaned_at is null)
         or exists(select 1 from document_upload u where u.status<>'stored' and u.cleaned_at is null
          and (u.session_id=$2 or u.space_id in (select id from space where deletion_id=$1)))",
    )
    .bind(id)
    .bind(receipt.target_id)
    .fetch_one(&mut *tx)
    .await?;
    if originals && storage.is_none() {
        sqlx::query("update deletion set status='blocked',error_code='document_storage_unavailable' where id=$1")
            .bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(());
    }
    // The database runs local and organization reservation accounting.
    sqlx::query("delete from document_upload u where u.status='failed' and not u.put_pending and u.cleaned_at is not null and (u.session_id=$2 or u.space_id in (select id from space where deletion_id=$1))")
        .bind(id).bind(receipt.target_id).execute(&mut *tx).await?;
    let remaining: i64 = sqlx::query_scalar("select count(*) from document where deletion_id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if remaining > 0 {
        let ready: Vec<Uuid> = sqlx::query_scalar(
            "select d.id from document d
             where d.deletion_id = $1
               and d.original_cleaned_at is not null
               and not exists (select 1 from document_upload u where u.target_document_id=d.id and u.put_pending)
               and (d.purged_at is not null or not exists (
                   select 1 from document_processing p
                   left join generation g on g.processing_id = p.id
                   where p.document_id = d.id
                     and (p.status in ('pending', 'running') or g.id is not null)
               ))
             order by d.id limit 100 for update of d skip locked",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        if ready.is_empty() {
            tracing::info!(remaining, "waiting for derived purge");
        } else {
            // Delete all attempts together so retry_of references disappear in the same
            // statement; their generations cascade before the deferred publication check.
            sqlx::query("delete from document_processing where document_id = any($1)")
                .bind(&ready)
                .execute(&mut *tx)
                .await?;
            // The database runs local and organization reservation accounting.
            sqlx::query("delete from document_upload where target_document_id = any($1) and status = 'stored'")
                .bind(&ready)
                .execute(&mut *tx)
                .await?;
            let deleted =
                // The database runs local and organization used-byte accounting.
                sqlx::query("delete from document where id = any($1) and deletion_id = $2")
                    .bind(&ready)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected();

            sqlx::query(
                "update deletion set documents_deleted = documents_deleted + $2 where id = $1",
            )
            .bind(id)
            .bind(deleted as i64)
            .execute(&mut *tx)
            .await?;
            tracing::info!(documents_deleted = deleted, "Documents purged");
        }
        if receipt.target_kind != TargetKind::Document {
            tx.commit().await?;
            return Ok(());
        }
    }
    if receipt.target_kind == TargetKind::Session {
        let attachments: bool = sqlx::query_scalar("select exists(select 1 from document where session_id=$1) or exists(select 1 from document_upload where session_id=$1)")
            .bind(receipt.target_id).fetch_one(&mut *tx).await?;
        if attachments {
            sqlx::query("update deletion set status='blocked',error_code='document_purge_pending' where id=$1")
                .bind(id).execute(&mut *tx).await?;
            tx.commit().await?;
            return Ok(());
        }
        let (runtime_id, template_id): (String, Uuid) = sqlx::query_as(
            "select runtime_id, template_id from session_metadata where session_id = $1 and deletion_id = $2",
        ).bind(receipt.target_id).bind(id).fetch_one(&mut *tx).await?;
        let embedded = crate::embedded_agent::serves(&runtime_id, fred_rust_agent::AGENT_ID)
            && template_id
                == crate::agents::template_id(
                    receipt.organization_id,
                    &runtime_id,
                    fred_rust_agent::AGENT_ID,
                );
        if !embedded {
            tx.commit().await?;
            let blocked = match runtime.purge(&runtime_id, receipt.target_id).await? {
                super::runtime_storage::Purge::Ready => None,
                super::runtime_storage::Purge::Unavailable => Some("session_purge_unavailable"),
                super::runtime_storage::Purge::WritesPending => Some("session_writes_pending"),
            };
            if let Some(code) = blocked {
                sqlx::query("update deletion set status='blocked',error_code=$2 where id=$1 and status<>'completed'")
                    .bind(id).bind(code).execute(pool).await?;
                return Ok(());
            }
            // The network call holds no SQL transaction. Another activity may have
            // completed meanwhile; reacquire the existing lifecycle lock order.
            tx = pool.begin().await?;
            sqlx::query("set local lock_timeout = '5s'")
                .execute(&mut *tx)
                .await?;
            sqlx::query("set local statement_timeout = '10s'")
                .execute(&mut *tx)
                .await?;
            sqlx::query("select pg_advisory_xact_lock($1)")
                .bind(bootstrap::LOCK_KEY)
                .execute(&mut *tx)
                .await?;
            spaces::lock_organization(&mut tx, &organization).await?;
            let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
            if status == Status::Completed {
                return Ok(());
            }
        }
        // The runtime's existing fence closes history writes. Its diagnostic object
        // inventory is a second physical store, retired by the same session transition.
        // Keep this receipt pending until the existing trace cleanup worker confirms it.
        let trace_objects_pending: bool = sqlx::query_scalar(
            "select exists(select 1 from conversation_trace_object where session_id=$1)",
        )
        .bind(receipt.target_id)
        .fetch_one(&mut *tx)
        .await?;
        if trace_objects_pending {
            tracing::debug!(session_id = %receipt.target_id, purge_stage = "trace_objects_pending", "Conversation purge awaits trace object cleanup");
            sqlx::query("update deletion set status='blocked',error_code='session_writes_pending' where id=$1 and status<>'completed'")
                .bind(id).execute(&mut *tx).await?;
            tx.commit().await?;
            return Ok(());
        }
        let completed = complete_session(&mut tx, &receipt).await?;
        tx.commit().await?;
        super::audit::session(&completed, &runtime_id);
        return Ok(());
    }

    if receipt.target_kind == TargetKind::Document {
        let remaining: bool =
            sqlx::query_scalar("select exists(select 1 from document where deletion_id = $1)")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        if !remaining {
            sqlx::query("update deletion set status = 'completed', completed_at = now(), error_code = null where id = $1")
                .bind(id).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        if !remaining {
            tracing::info!(target: "fred.security.audit", audit_event="deletion.completed", target_kind="document", operation_id=%id, document_id=%receipt.target_id, space_id=?receipt.target_parent_id, actor_uid=receipt.actor_subject, "Document deletion completed");
        }
        return Ok(());
    }
    // The retired space already rejects admission and history reads. Materialize
    // its child receipts in bounded visits, retaining the original request clock.
    let children: Vec<Receipt> = sqlx::query_as(
        "insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id)
         select gen_random_uuid(),s.session_id,'session',s.space_id,$2,$3,$4,$5,$6
         from session_metadata s
         where s.deletion_id is null and s.space_id = (
             select p.id from space p where p.deletion_id=$1
               and exists(select 1 from session_metadata live where live.space_id=p.id and live.deletion_id is null)
             order by p.kind, p.id limit 1
         )
         order by s.space_id, s.session_id limit 100 returning *",
    ).bind(id).bind(receipt.organization_id).bind(&receipt.actor_subject)
        .bind(receipt.requested_at).bind(receipt.due_at).bind(&receipt.rule_id)
        .fetch_all(&mut *tx).await?;
    if !children.is_empty() {
        let ids: Vec<Uuid> = children.iter().map(|child| child.id).collect();
        let runtimes: Vec<(Uuid, String)> = sqlx::query_as(
            "update session_metadata s set deletion_id=d.id from deletion d
             where d.id=any($1) and s.session_id=d.target_id returning s.session_id,s.runtime_id",
        )
        .bind(ids)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        for child in children {
            if let Some((_, runtime)) = runtimes
                .iter()
                .find(|(session, _)| *session == child.target_id)
            {
                super::audit::session(&child, runtime);
            }
        }
        return Ok(());
    }
    let conversations: bool = sqlx::query_scalar(
        "select exists(select 1 from session_metadata s join space p on p.id=s.space_id where p.deletion_id=$1)",
    ).bind(id).fetch_one(&mut *tx).await?;
    if conversations {
        tx.commit().await?;
        return Ok(());
    }
    let row: Option<(Uuid, SpaceKind)> = sqlx::query_as(
        "select id, kind from space where deletion_id = $1 order by kind desc, id limit 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((space, kind)) = row else {
        return Err(anyhow::anyhow!("incomplete deletion lost its manifest").into());
    };
    let manifest_count: i64 =
        sqlx::query_scalar("select count(*) from space where deletion_id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    let mut completed = false;
    if purge_folders(&mut tx, id, Some(space)).await? == 0 {
        let folders: bool =
            sqlx::query_scalar("select exists(select 1 from folder where space_id = $1)")
                .bind(space)
                .fetch_one(&mut *tx)
                .await?;
        if folders {
            // Independent folder receipts retain their ownership and deadline.
            tx.commit().await?;
            return Ok(());
        }
        if kind == SpaceKind::Organization && manifest_count != 1 {
            return Err(anyhow::anyhow!("organization is not last").into());
        }
        // Storage sweeps perform network cleanup outside this SQL transaction.
        // The database releases quota, obsoletes preparations and clears retired template settings.
        sqlx::query("update powerpoint_file set status='retired',cleanup_due_at=greatest(expires_at,clock_timestamp()) where space_id=$1 and status<>'retired'")
            .bind(space).execute(&mut *tx).await?;
        let files_pending: bool = sqlx::query_scalar(
            "select exists(select 1 from powerpoint_file where space_id=$1 and cleaned_at is null) or exists(select 1 from capability_preparation where space_id=$1 and state='obsolete' and cleaned_at is null)",
        )
        .bind(space)
        .fetch_one(&mut *tx)
        .await?;
        if files_pending {
            sqlx::query("update deletion set status='running',error_code='powerpoint_cleanup_pending' where id=$1")
                .bind(id).execute(&mut *tx).await?;
            tx.commit().await?;
            return Ok(());
        }
        // The database also retires PowerPoint files and marks agent preparations obsolete.
        sqlx::query("delete from agent_instance where space_id = $1")
            .bind(space)
            .execute(&mut *tx)
            .await?;
        // The database also retires the space PowerPoint files and schedules their cleanup.
        sqlx::query("delete from space where id = $1 and deletion_id = $2")
            .bind(space)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("update deletion set spaces_deleted = spaces_deleted + 1 where id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if manifest_count == 1 {
            completed = true;
            sqlx::query("update deletion set status = 'completed', completed_at = now(), error_code = null where id = $1").bind(id).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    if completed {
        tracing::info!(target:"fred.security.audit", audit_event="deletion.completed", operation_id=%id, space_id=%receipt.target_id, actor_uid=receipt.actor_subject, "Space deletion completed");
    }
    Ok(())
}

/// Physical deletion follows dependencies, never names or display paths. A space
/// only owns folders without an earlier receipt; folder jobs own their manifest.
async fn purge_folders(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    operation: Uuid,
    space: Option<Uuid>,
) -> AppResult<u64> {
    // The storage sweeper confirms failed PUT cleanup before their receipts go.
    sqlx::query(
        "delete from document_upload where id in (
            select u.id from document_upload u join folder f on f.id=u.folder_id
            where (f.deletion_id=$1 or (f.deletion_id is null and f.space_id=$2))
              and u.status='failed' and not u.put_pending and u.cleaned_at is not null
            order by u.id limit 1000)",
    )
    .bind(operation)
    .bind(space)
    .execute(&mut **tx)
    .await?;
    let deleted = sqlx::query(
        "delete from folder where id in (
            select f.id from folder f
            where (f.deletion_id=$1 or (f.deletion_id is null and f.space_id=$2))
              and not exists(select 1 from folder child where child.parent_id=f.id)
              and not exists(select 1 from document d where d.space_id=f.space_id and d.folder_id=f.id)
              and not exists(select 1 from document_upload u where u.folder_id=f.id)
            order by f.id limit 1000)",
    ).bind(operation).bind(space).execute(&mut **tx).await?.rows_affected();
    if deleted > 0 {
        sqlx::query("update deletion set folders_deleted=folders_deleted+$2 where id=$1")
            .bind(operation)
            .bind(deleted as i64)
            .execute(&mut **tx)
            .await?;
    }
    Ok(deleted)
}

async fn complete_session(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    receipt: &Receipt,
) -> AppResult<Receipt> {
    // Keep only immutable accounting attribution in the existing receipt. Late
    // runtime usage reports need it after conversation and parent metadata vanish.
    sqlx::query("update deletion d set session_user_id=s.user_id, session_agent_instance_id=s.agent_instance_id from session_metadata s where d.id=$1 and s.session_id=d.target_id and s.deletion_id=d.id")
        .bind(receipt.id).execute(&mut **tx).await?;
    sqlx::query("delete from session_metadata where session_id = $1 and deletion_id = $2")
        .bind(receipt.target_id)
        .bind(receipt.id)
        .execute(&mut **tx)
        .await?;
    Ok(sqlx::query_as("update deletion set status = 'completed', completed_at = now(), error_code = null where id = $1 returning *")
        .bind(receipt.id).fetch_one(&mut **tx).await?)
}
