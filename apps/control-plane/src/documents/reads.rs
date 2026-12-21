// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{Storage, conflict, dependency_error, invalid, models::*, unavailable};
use crate::{
    authorization, db,
    domain::{Document, Folder, Permission, Space},
    error::{AppError, AppResult},
};
use axum::{
    body::{Body, Bytes},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

impl Storage {
    pub async fn receipt(&self, actor: &str, key: Uuid) -> AppResult<UploadReceipt> {
        let mut row: UploadReceipt =
            sqlx::query_as(concat!(receipt!(), " where actor=$1 and request_key=$2"))
                .bind(actor)
                .bind(key)
                .fetch_one(&self.pool)
                .await?;
        authorization::authorize(&self.pool, actor, row.space_id, Permission::Read)
            .await
            .map_err(dependency_error)?;
        if let Some(id) = row.content_id {
            row.processing = crate::processing::store::content_summaries(&self.pool, &[id])
                .await?
                .remove(&id);
        }
        Ok(row)
    }

    pub async fn receipts(
        &self,
        actor: &str,
        space: Uuid,
        query: ReceiptQuery,
    ) -> AppResult<Vec<UploadReceipt>> {
        authorization::authorize(&self.pool, actor, space, Permission::Read)
            .await
            .map_err(dependency_error)?;
        if query.before.is_some() != query.before_key.is_some() {
            return Err(invalid("Both receipt cursor fields are required"));
        }
        // An agent action's failed attempt is retried from its card, not from this list.
        let mut receipts:Vec<UploadReceipt>=sqlx::query_as(concat!(receipt!(), " u where actor=$1 and space_id=$2 and session_id is null and purpose='source' and (acknowledged_at is null or exists(select 1 from document_processing p where p.content_id=u.id and p.status in ('pending','running'))) and successor_key is null and not (status='failed' and agent_instance_id is not null) and ($3::timestamptz is null or (created_at,request_key)<($3,$4)) order by created_at desc,request_key desc limit $5"))
            .bind(actor).bind(space).bind(query.before).bind(query.before_key).bind(query.limit.unwrap_or(50).clamp(1,200)).fetch_all(&self.pool).await?;
        let ids: Vec<Uuid> = receipts.iter().filter_map(|r| r.content_id).collect();
        let mut summaries = crate::processing::store::content_summaries(&self.pool, &ids).await?;
        for receipt in &mut receipts {
            receipt.processing = receipt.content_id.and_then(|id| summaries.remove(&id));
        }
        Ok(receipts)
    }

    pub async fn acknowledge(&self, actor: &str, key: Uuid) -> AppResult<()> {
        let row = self.receipt(actor, key).await?;
        if row.status == UploadStatus::Pending {
            return Err(conflict(
                "upload_in_progress",
                "An active upload cannot be dismissed",
            ));
        }
        let mut tx = self.pool.begin().await?;
        if let (UploadStatus::Stored, Some(id)) = (row.status, row.document_id) {
            sqlx::query("select pg_advisory_xact_lock(991,hashtext($1))")
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?;
            let active:bool=sqlx::query_scalar("select exists(select 1 from document_processing where document_id=$1 and status in ('pending','running'))").bind(id).fetch_one(&mut *tx).await?;
            if active {
                return Err(crate::processing::conflict("processing_active"));
            }
        }
        // The database runs local and organization reservation accounting.
        sqlx::query("update document_upload set acknowledged_at=coalesce(acknowledged_at,clock_timestamp()) where actor=$1 and request_key=$2 and status<>'pending'")
            .bind(actor).bind(key).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn summary(&self, actor: &str, id: Uuid) -> AppResult<StorageSummary> {
        let space = authorization::authorize(&self.pool, actor, id, Permission::Read)
            .await
            .map_err(dependency_error)?;
        self.usage(&space).await
    }

    async fn usage(&self, space: &Space) -> AppResult<StorageSummary> {
        let (owner, quota_bytes) = self.quota(space)?;
        let mut tx = self.pool.begin().await?;
        sqlx::query("set transaction isolation level repeatable read, read only")
            .execute(&mut *tx)
            .await?;
        // The quota counts attachments; the space's own document figures do not.
        let (used_bytes,reserved_bytes,quota_bytes): (i64,i64,i64) = sqlx::query_as("select coalesce(b.used_bytes,0),coalesce(b.reserved_bytes,0),coalesce(b.limit_bytes,$2) from (select 1) seed left join storage_budget b on b.space_id=$1 and b.scope='local'")
            .bind(owner).bind(quota_bytes).fetch_one(&mut *tx).await?;
        let (documents,bytes):(i64,i64) = sqlx::query_as("select count(*),coalesce(sum(size),0)::bigint from document_current where space_id=$1 and deletion_id is null and session_id is null and purpose='source'")
            .bind(space.id).fetch_one(&mut *tx).await?;
        let types = sqlx::query_as("with grouped as (select mime,count(*)::bigint as documents,sum(size)::bigint as bytes from document_current where space_id=$1 and deletion_id is null and session_id is null and purpose='source' group by mime), ranked as (select *,row_number() over(order by bytes desc,mime) as rank from grouped) select case when rank<=20 then mime else 'other' end as mime,sum(documents)::bigint as documents,sum(bytes)::bigint as bytes from ranked group by 1 order by bytes desc,mime")
            .bind(space.id).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        Ok(StorageSummary {
            quota_bytes,
            used_bytes,
            reserved_bytes,
            documents,
            bytes,
            types,
            max_file_bytes: self.config.limits.file_bytes,
            uploads_enabled: self.config.uploads_enabled,
            processing_enabled: false,
        })
    }

    pub async fn preflight(
        &self,
        actor: &str,
        id: Uuid,
        input: Preflight,
    ) -> AppResult<PreflightResult> {
        let folder = db::folder(&self.pool, id).await?;
        let space = authorization::authorize(&self.pool, actor, folder.space_id, Permission::Write)
            .await
            .map_err(dependency_error)?;
        if input.files.is_empty() || input.files.len() > 200 {
            return Err(invalid("Preflight accepts 1..200 files"));
        }
        let mut names = Vec::with_capacity(input.files.len());
        for file in input.files {
            names.push(super::names::canonical(&file.name)?);
            if file.size > self.config.limits.file_bytes {
                return Err(AppError::problem(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "file_too_large",
                    "A selected file exceeds the configured limit",
                ));
            }
        }
        let mut conflicts = super::names::taken(
            &mut *self.pool.acquire().await?,
            space.id,
            super::models::Destination::Folder(id),
            &names,
            None,
        )
        .await?;
        conflicts.sort();
        Ok(PreflightResult {
            conflicts,
            storage: self.usage(&space).await?,
        })
    }

    pub async fn directory(
        pool: &sqlx::PgPool,
        actor: &str,
        space: Uuid,
        query: EntryQuery,
    ) -> AppResult<Directory> {
        if query
            .search
            .as_ref()
            .is_some_and(|s| s.chars().count() > 255)
        {
            return Err(invalid("Directory search exceeds 255 characters"));
        }
        if query.search_all_documents
            && (query.parent_id.is_some()
                || query
                    .search
                    .as_ref()
                    .is_none_or(|search| search.trim().is_empty()))
        {
            return Err(invalid(
                "Searching all documents requires search and no parent_id",
            ));
        }
        let facts = authorization::load_facts(pool, actor, space)
            .await
            .map_err(dependency_error)?;
        authorization::decide(&facts, Permission::Read.into())?;
        let mut can_write = authorization::decide(&facts, Permission::Write.into()).is_ok();
        let mut tx = pool.begin().await?;
        sqlx::query("set transaction isolation level repeatable read, read only")
            .execute(&mut *tx)
            .await?;
        let ancestors = db::folder_ancestors(&mut *tx, space, query.parent_id).await?;
        // A managed folder holds no folder (`folder_immutable`): only its own flag counts.
        if let Some(id) = query.parent_id {
            let managed: bool =
                sqlx::query_scalar("select exists(select 1 from kb_instance where folder_id=$1)")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?;
            can_write &= !managed;
        }
        let total: i64 = directory_selection("select count(*)", space, &query)
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await?;
        let order = match query.order.unwrap_or_default() {
            EntryOrder::SizeAsc => " order by kind,size asc nulls last,name,id",
            EntryOrder::SizeDesc => " order by kind,size desc nulls last,name,id",
            EntryOrder::NameAsc => " order by kind,name,id",
            EntryOrder::NameDesc => " order by kind,name desc,id desc",
            EntryOrder::CreatedAsc => " order by kind,created_at,id",
            EntryOrder::CreatedDesc => " order by kind,created_at desc,id desc",
        };
        let offset = query.offset.unwrap_or(0).max(0);
        let limit = query.limit.unwrap_or(50).clamp(1, 200);
        let mut sql = directory_selection("select kind,id,name,created_at", space, &query);
        sql.push(order)
            .push(" limit ")
            .push_bind(limit)
            .push(" offset ")
            .push_bind(offset);
        let rows: Vec<(i32, Uuid, String, chrono::DateTime<chrono::Utc>)> =
            sql.build_query_as().fetch_all(&mut *tx).await?;
        let folders: Vec<Uuid> = rows.iter().filter(|r| r.0 == 0).map(|r| r.1).collect();
        let documents: Vec<Uuid> = rows.iter().filter(|r| r.0 == 1).map(|r| r.1).collect();
        let mut folder_rows: std::collections::HashMap<Uuid, Folder> = sqlx::query_as::<_, Folder>(
            "select * from folder where id=any($1) and deletion_id is null",
        )
        .bind(&folders)
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(|f| (f.id, f))
        .collect();
        let mut document_rows: std::collections::HashMap<Uuid, Document> =
            sqlx::query_as::<_, Document>(
                "select * from document_current where id=any($1) and deletion_id is null",
            )
            .bind(&documents)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .map(|d| (d.id, d))
            .collect();
        let folder_paths = if query.search_all_documents {
            let ids: Vec<Uuid> = document_rows.values().filter_map(|d| d.folder_id).collect();
            Some(db::folder_paths(&mut *tx, space, &ids).await?)
        } else {
            None
        };
        let items = rows
            .into_iter()
            .map(|r| {
                if r.0 == 0 {
                    folder_rows.remove(&r.1).map(Entry::Folder)
                } else {
                    document_rows.remove(&r.1).map(Entry::Document)
                }
                .ok_or_else(unavailable)
            })
            .collect::<AppResult<Vec<_>>>()?;
        let processing = crate::processing::store::summaries(&mut *tx, &documents).await?;
        // A document's ID is the ID of the upload that created it, which holds its provenance.
        let agents: Vec<(Uuid, String)> = sqlx::query_as(
            "select id, agent_name from document_upload where id=any($1) and agent_name is not null",
        )
        .bind(&documents)
        .fetch_all(&mut *tx)
        .await?;
        let deliverables = crate::process::filled_by(&mut tx, space, &documents).await?;
        let with_subfolders: Vec<Uuid> = sqlx::query_scalar(
            "select distinct parent_id from folder where parent_id=any($1) and deletion_id is null",
        )
        .bind(&folders)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Directory {
            items,
            ancestors,
            folder_paths,
            total,
            offset,
            limit,
            can_write,
            processing_enabled: false,
            processing,
            uploaders: Default::default(),
            agents: agents.into_iter().collect(),
            deliverables,
            with_subfolders,
        })
    }

    /// Hold one chunk until EOF/checksum verification so corruption cannot look complete.
    pub async fn content(&self, actor: &str, id: Uuid) -> AppResult<Response> {
        if let Some((content, key, name, size, sha256)) =
            crate::marketplaces::file(&self.pool, actor, id).await?
        {
            return self
                .stream_content(content, &key, &name, size, &sha256)
                .await;
        }
        let document = db::document(&self.pool, id).await?;
        authorization::authorize(&self.pool, actor, document.space_id, Permission::Read)
            .await
            .map_err(dependency_error)?;
        self.stream_original(document).await
    }

    /// The caller has already checked the document's exact owning-space authority.
    pub(crate) async fn stream_original(&self, document: Document) -> AppResult<Response> {
        let id = document.id;
        let (key, name, size, sha256): (String, String, i64, String) = sqlx::query_as(
            "select object_key,name,size,sha256 from document_current where id=$1 and deletion_id is null",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await?;
        self.stream_file(id, &key, &name, size, &sha256).await
    }

    /// A domain copy names the identity of the returned bytes.
    pub(crate) async fn stream_content(
        &self,
        id: Uuid,
        key: &str,
        name: &str,
        size: i64,
        sha256: &str,
    ) -> AppResult<Response> {
        let mut response = self.stream_file(id, key, name, size, sha256).await?;
        // This identity and the immutable object key come from the same SQL row.
        response.headers_mut().insert(
            "x-content-id",
            id.to_string().parse().map_err(|_| unavailable())?,
        );
        Ok(response)
    }

    /// The caller resolves the immutable key and authorizes its exact usage first.
    pub(crate) async fn stream_file(
        &self,
        id: Uuid,
        key: &str,
        name: &str,
        size: i64,
        sha256: &str,
    ) -> AppResult<Response> {
        let permit = self.downloads.clone().try_acquire_owned().map_err(|_| {
            AppError::problem(
                StatusCode::TOO_MANY_REQUESTS,
                "transfer_capacity",
                "All document transfer slots are busy",
            )
        })?;
        if !key.starts_with(&self.prefix) {
            return Err(unavailable());
        }
        let object = self.objects.get(key).await.map_err(|_| unavailable())?;
        if object.content_length() != Some(size) {
            return Err(unavailable());
        }
        let reader = object.body.into_async_read();
        let deadline = tokio::time::Instant::now() + self.deadline();
        let idle = self.idle();
        let expected = sha256.to_owned();
        let (sender, receiver) = tokio::sync::mpsc::channel(1);
        let task = tokio::spawn(async move {
            let _permit = permit;
            let outcome=async {
                let mut reader=reader;
                let mut pending=Vec::new();
                let mut hash=Sha256::new();
                let mut read=0_i64;
                loop {
                    let mut buffer=[0_u8;64*1024];
                    let n=tokio::time::timeout_at(deadline.min(tokio::time::Instant::now()+idle),reader.read(&mut buffer)).await
                        .map_err(|_|std::io::Error::other("original download timed out"))??;
                    if n==0 {
                        if read!=size || format!("{:x}",hash.finalize())!=expected {
                            tracing::error!(document_id=%id, outcome="integrity_failure", "original download interrupted");
                            return Err(std::io::Error::other("original integrity failure"));
                        }
                        if !pending.is_empty() {
                            tokio::time::timeout_at(deadline,sender.send(Ok(Bytes::from(pending)))).await
                                .map_err(|_|std::io::Error::other("original download timed out"))?
                                .map_err(|_|std::io::Error::other("original download cancelled"))?;
                        }
                        return Ok(());
                    }
                    read+=n as i64;
                    if read>size { return Err(std::io::Error::other("original length mismatch")); }
                    hash.update(&buffer[..n]);
                    let emit=std::mem::replace(&mut pending,buffer[..n].to_vec());
                    if !emit.is_empty() {
                        tokio::time::timeout_at(deadline,sender.send(Ok(Bytes::from(emit)))).await
                            .map_err(|_|std::io::Error::other("original download timed out"))?
                            .map_err(|_|std::io::Error::other("original download cancelled"))?;
                    }
                }
            }.await;
            if let Err(error) = outcome {
                let _ = sender.try_send(Err(error));
            }
        });
        let stream = futures::stream::unfold(
            (receiver, AbortDownload(task)),
            |(mut receiver, task)| async move {
                receiver.recv().await.map(|chunk| (chunk, (receiver, task)))
            },
        );
        let disposition = format!(
            "attachment; filename=\"document\"; filename*=UTF-8''{}",
            percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC)
        );
        Ok((
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
                (header::CONTENT_LENGTH, size.to_string()),
                (header::CONTENT_DISPOSITION, disposition),
                (header::CACHE_CONTROL, "private, no-store".to_owned()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
            ],
            Body::from_stream(stream),
        )
            .into_response())
    }
}

// Dropping an HTTP response cancels its producer, including a stalled upstream read.
struct AbortDownload(tokio::task::JoinHandle<()>);
impl Drop for AbortDownload {
    fn drop(&mut self) {
        self.0.abort();
    }
}

// Count and page share the same root/child and literal-search predicates.
fn directory_selection(
    select: &'static str,
    space: Uuid,
    query: &EntryQuery,
) -> sqlx::QueryBuilder<sqlx::Postgres> {
    let mut sql = sqlx::QueryBuilder::new(select);
    sql.push(" from (");
    // Attachments have no folder, so the root would list them without their exclusion.
    for (index, (projection, table, live, parent)) in [
        (
            "0 as kind,id,name,created_at,null::bigint as size",
            "folder",
            "deletion_id is null",
            "parent_id",
        ),
        (
            "1 as kind,id,name,created_at,size",
            "document_current",
            "deletion_id is null and session_id is null and purpose='source'",
            "folder_id",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        if query.search_all_documents && index == 0 {
            continue;
        }
        if index != 0 && !query.search_all_documents {
            sql.push(" union all ");
        }
        sql.push("select ")
            .push(projection)
            .push(" from ")
            .push(table)
            .push(" where ")
            .push(live)
            .push(" and space_id=")
            .push_bind(space);
        if query.search_all_documents {
            continue;
        }
        sql.push(" and ").push(parent);
        match query.parent_id {
            Some(id) => {
                sql.push("=").push_bind(id);
            }
            None => {
                sql.push(" is null");
            }
        }
    }
    sql.push(") entries");
    if let Some(search) = query.search.as_ref().filter(|s| !s.is_empty()) {
        sql.push(" where strpos(lower(name),lower(")
            .push_bind(search.clone())
            .push("))>0");
    }
    sql
}
