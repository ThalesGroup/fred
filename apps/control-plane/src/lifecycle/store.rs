// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::policy::{Catalog, LifecycleConfig};
use crate::{
    authorization, bootstrap, db,
    domain::{Permission, Role, Space, SpaceKind},
    error::{AppError, AppResult},
    roles::PlatformPermission,
    spaces::{self, Join, Joined},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum Status {
    Queued,
    Running,
    Retrying,
    Blocked,
    Completed,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum TargetKind {
    Organization,
    Team,
    Project,
    Personal,
    Document,
    Folder,
    Session,
}
impl TryFrom<SpaceKind> for TargetKind {
    type Error = AppError;

    fn try_from(kind: SpaceKind) -> AppResult<Self> {
        match kind {
            SpaceKind::Organization => Ok(Self::Organization),
            SpaceKind::Team => Ok(Self::Team),
            SpaceKind::Project => Ok(Self::Project),
            SpaceKind::Personal => Err(AppError::Conflict(
                "standalone personal-space deletion is not supported".into(),
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct Receipt {
    pub id: Uuid,
    pub target_id: Uuid,
    pub target_kind: TargetKind,
    pub target_parent_id: Option<Uuid>,
    pub organization_id: Uuid,
    pub actor_subject: String,
    pub requested_at: DateTime<Utc>,
    pub due_at: DateTime<Utc>,
    pub rule_id: Option<String>,
    pub status: Status,
    pub completed_at: Option<DateTime<Utc>>,
    pub error_code: Option<String>,
    pub documents_deleted: i64,
    pub folders_deleted: i64,
    pub spaces_deleted: i64,
}
#[derive(Clone, Default)]
pub struct Lifecycle {
    pub config: LifecycleConfig,
    pub catalog: Catalog,
}

pub async fn status(pool: &PgPool, actor: &str, id: Uuid) -> AppResult<Receipt> {
    authorization::require_platform(pool, actor, PlatformPermission::DeleteSpace).await?;
    Ok(sqlx::query_as("select * from deletion where id = $1")
        .bind(id)
        .fetch_one(pool)
        .await?)
}

/// Read a project receipt belonging to the caller without initiating or replaying deletion.
pub async fn project_status(pool: &PgPool, actor: &str, target: Uuid) -> AppResult<Receipt> {
    authorization::require_platform(pool, actor, PlatformPermission::DeleteSpace).await?;
    Ok(sqlx::query_as("select * from deletion where target_id = $1 and target_kind = 'project' and actor_subject = $2")
        .bind(target)
        .bind(actor)
        .fetch_one(pool)
        .await?)
}

/// Use after mutation locks, and before any permission decision for reads.
/// Error code of a retired space, which authorization probes answer as not allowed.
pub const PENDING_DELETION: &str = "space_pending_deletion";

pub async fn require_active<'e>(ex: impl sqlx::PgExecutor<'e>, id: Uuid) -> AppResult<()> {
    let deletion: Option<Uuid> = sqlx::query_scalar("select deletion_id from space where id = $1")
        .bind(id)
        .fetch_one(ex)
        .await?;
    if deletion.is_some() {
        return Err(AppError::problem(
            axum::http::StatusCode::CONFLICT,
            PENDING_DELETION,
            "space is pending deletion",
        ));
    }
    Ok(())
}
/// Root placement stays reserved until the SQL deletion manifest is drained.
pub(crate) async fn reserved<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    parent: Uuid,
    name: &str,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar(concat!(
        "select exists(select 1 from deletion d join space s on s.id = d.target_id where ",
        space_target!(),
        " and d.status <> 'completed' and d.target_parent_id = $1 and s.name = $2)"
    ))
    .bind(parent)
    .bind(name)
    .fetch_one(ex)
    .await?)
}
impl Lifecycle {
    /// Retire an empty live subtree, with `join`, without taking ownership of document or
    /// child-folder deletions already in progress. Names are released at commit.
    pub async fn accept_folder(
        &self,
        pool: &PgPool,
        actor: &str,
        id: Uuid,
        empty_only: bool,
        mut join: impl Join<Receipt>,
    ) -> AppResult<Receipt> {
        // Resolve by identity, including receipts after physical purge. The
        // parent in a folder receipt is its owning space, as for documents.
        let space_id: Uuid = sqlx::query_scalar(
            "select space_id from folder where id=$1
             union select target_parent_id from deletion where target_kind='folder' and target_id=$1",
        )
        .bind(id)
        .fetch_one(pool)
        .await?;
        let (mut tx, space) =
            spaces::governance_mutation(pool, actor, space_id, Permission::Write).await?;
        join.begin(&mut tx).await?;
        // Recheck after the exclusive organization lock: another request may
        // have retired this folder (or its ancestor) while we were waiting.
        if let Some(receipt) = sqlx::query_as::<_, Receipt>(
            "select * from deletion where (target_kind='folder' and target_id=$1)
             or id=(select deletion_id from folder where id=$1)",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        {
            let joined = join.written(&mut tx, &receipt).await?;
            tx.commit().await?;
            joined.committed();
            return Ok(receipt);
        }
        let receipt = self
            .accept_folder_in(&mut tx, actor, &space, id, empty_only)
            .await?;
        let joined = join.written(&mut tx, &receipt).await?;
        tx.commit().await?;
        let agent = joined.committed();
        let change = crate::documents::Change::FolderDeleted {
            folder: id,
            operation: receipt.id,
        };
        change.audit(space_id, actor, agent);
        Ok(receipt)
    }

    /// Retires live folder `id` of `space` and its live subfolders, in the caller's
    /// transaction under the exclusive organization lock: none may hold a live document or
    /// a pending upload, nor, with `empty_only`, a live child folder. A folder already
    /// retired is not found.
    pub(crate) async fn accept_folder_in(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        actor: &str,
        space: &Space,
        id: Uuid,
        empty_only: bool,
    ) -> AppResult<Receipt> {
        let folder = db::folder(&mut **tx, id).await?;
        if folder.space_id != space.id {
            return Err(AppError::NotFound);
        }
        let managed: bool = sqlx::query_scalar("with recursive subtree as (select id from folder where id=$1 union all select f.id from folder f join subtree p on f.parent_id=p.id) select exists(select 1 from kb_instance i join subtree f on f.id=i.folder_id)")
            .bind(id).fetch_one(&mut **tx).await?;
        if managed {
            return Err(crate::knowledge_bases::documents::managed(
                "folder, or one of its subfolders,",
            ));
        }

        if !self.config.enabled {
            return Err(AppError::Unavailable(
                "folder deletion is disabled by configuration".into(),
            ));
        }
        // All content writers use the shared organization guard. No upload,
        // move or child creation can enter this subtree until retirement commits.
        let (documents, uploads, children): (bool, bool, bool) = sqlx::query_as(
            "with recursive subtree as (
                select id,space_id from folder where id=$1
                union all select f.id,f.space_id from folder f join subtree p on f.parent_id=p.id
             ) select
                exists(select 1 from document d join subtree f on f.id=d.folder_id and f.space_id=d.space_id where d.deletion_id is null),
                exists(select 1 from document_upload u join subtree f on f.id=u.folder_id where u.status='pending'),
                exists(select 1 from folder where parent_id=$1 and deletion_id is null)",
        )
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
        if uploads {
            return Err(crate::documents::conflict(
                "upload_pending",
                "Documents are being uploaded into this folder or its subfolders; try again once that is done.",
            ));
        }
        if documents || (empty_only && children) {
            return Err(crate::documents::conflict(
                "folder_not_empty",
                if documents {
                    "This folder, or one of its subfolders, still holds documents: delete or move them first."
                } else {
                    "This folder still holds subfolders."
                },
            ));
        }
        let requested_at = Utc::now();
        let (due_at, rule) = self.deadline(space, requested_at, false)?;
        let operation = Uuid::new_v4();
        let receipt: Receipt = sqlx::query_as(
            "insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id)
             values ($1,$2,'folder',$3,$4,$5,$6,$7,$8) returning *",
        )
        .bind(operation).bind(id).bind(space.id).bind(space.organization).bind(actor)
        .bind(requested_at).bind(due_at).bind(rule).fetch_one(&mut **tx).await?;
        sqlx::query(
            "with recursive subtree as (
                select id from folder where id=$1 and deletion_id is null
                union all select f.id from folder f join subtree p on f.parent_id=p.id where f.deletion_id is null
             ) update folder set deletion_id=$2 where id in (select id from subtree)",
        )
        .bind(id).bind(operation).execute(&mut **tx).await?;
        Ok(receipt)
    }

    fn deadline(
        &self,
        space: &Space,
        requested_at: DateTime<Utc>,
        immediate: bool,
    ) -> AppResult<(DateTime<Utc>, Option<&str>)> {
        if immediate {
            return Ok((requested_at, None));
        }
        let (action, rule) = self.catalog.resolve(space.id, space.kind);
        Ok((action.retention.after(requested_at)?, rule))
    }

    /// `conversation` is `(space_id, session_id)` for an attachment, which only its
    /// conversation owner deletes; each route answers 404 for the other kind of document.
    pub async fn accept_document(
        &self,
        pool: &PgPool,
        actor: &str,
        document_id: Uuid,
        conversation: Option<(Uuid, Uuid)>,
        immediate: bool,
        mut join: impl Join<Receipt>,
    ) -> AppResult<Receipt> {
        if immediate && conversation.is_some() {
            return Err(AppError::Forbidden);
        }
        let session = conversation.map(|(_, session)| session);
        if let Some(receipt) = sqlx::query_as::<_, Receipt>(
            "select * from deletion where target_id = $1 and target_kind = 'document'",
        )
        .bind(document_id)
        .fetch_optional(pool)
        .await?
        {
            let space_id = receipt
                .target_parent_id
                .ok_or_else(|| anyhow::anyhow!("document deletion has no parent"))?;
            // Until purge the route must match the placement; after it, only the deleter replays.
            let placed: Option<Option<Uuid>> =
                sqlx::query_scalar("select session_id from document where id = $1")
                    .bind(document_id)
                    .fetch_optional(pool)
                    .await?;
            let visible = match placed {
                Some(placed) => placed == session,
                None => receipt.actor_subject == actor,
            };
            if !visible || (immediate && receipt.actor_subject != actor) {
                return Err(AppError::NotFound);
            }
            if conversation.is_some_and(|(space, _)| space != space_id) {
                return Err(AppError::NotFound);
            }
            let (mut tx, _) = spaces::governance_mutation(
                pool,
                actor,
                space_id,
                if session.is_some() {
                    Permission::Read
                } else {
                    Permission::Write
                },
            )
            .await?;
            join.begin(&mut tx).await?;
            if immediate {
                authorization::require_platform(&mut *tx, actor, PlatformPermission::DeleteSpace)
                    .await?;
            }
            if let Some(session) = session {
                crate::sessions::owned(&mut *tx, space_id, actor, session).await?;
            }
            let joined = join.written(&mut tx, &receipt).await?;
            tx.commit().await?;
            joined.committed();
            return Ok(receipt);
        }
        if !self.config.enabled {
            return Err(AppError::Unavailable(
                "document deletion is disabled by configuration".into(),
            ));
        }
        let space_id: Uuid = sqlx::query_scalar(
            "select space_id from document where id = $1 and deletion_id is null and session_id is not distinct from $2 and purpose in ('source','output')",
        )
        .bind(document_id)
        .bind(session)
        .fetch_one(pool)
        .await?;
        if conversation.is_some_and(|(space, _)| space != space_id) {
            return Err(AppError::NotFound);
        }
        let (mut tx, space) = spaces::governance_mutation(
            pool,
            actor,
            space_id,
            if session.is_some() {
                Permission::Read
            } else {
                Permission::Write
            },
        )
        .await?;
        join.begin(&mut tx).await?;
        if immediate {
            authorization::require_platform(&mut *tx, actor, PlatformPermission::DeleteSpace)
                .await?;
        }
        if let Some(session) = session {
            crate::sessions::owned(&mut *tx, space_id, actor, session).await?;
        }
        // A concurrent acceptance may have retired the row while we waited for the lock.
        if let Some(receipt) = sqlx::query_as::<_, Receipt>(
            "select * from deletion where target_id = $1 and target_kind = 'document'",
        )
        .bind(document_id)
        .fetch_optional(&mut *tx)
        .await?
        {
            if immediate && receipt.actor_subject != actor {
                return Err(AppError::NotFound);
            }
            let joined = join.written(&mut tx, &receipt).await?;
            tx.commit().await?;
            joined.committed();
            return Ok(receipt);
        }
        let receipt = self
            .accept_document_in(&mut tx, actor, &space, document_id, session, immediate)
            .await?;
        let joined = join.written(&mut tx, &receipt).await?;
        tx.commit().await?;
        let agent = joined.committed();
        let change = crate::documents::Change::DocumentDeleted {
            document: document_id,
            operation: receipt.id,
        };
        change.audit(space_id, actor, agent);
        Ok(receipt)
    }

    /// Retires live document `document_id` of `space`, placed in conversation `session` or
    /// in its folders, in the caller's transaction under the exclusive organization lock:
    /// not one a knowledge base manages, and only its creator's for an immediate deletion.
    pub(crate) async fn accept_document_in(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        actor: &str,
        space: &Space,
        document_id: Uuid,
        session: Option<Uuid>,
        immediate: bool,
    ) -> AppResult<Receipt> {
        let creator: String = sqlx::query_scalar(
            "select created_by from document where id = $1 and space_id = $2
                and session_id is not distinct from $3 and purpose in ('source', 'output')
                and deletion_id is null for update",
        )
        .bind(document_id)
        .bind(space.id)
        .bind(session)
        .fetch_one(&mut **tx)
        .await?;
        if immediate && creator != actor {
            return Err(AppError::Forbidden);
        }
        crate::knowledge_bases::documents::require_manual_document(&mut **tx, document_id).await?;
        self.retire_document(tx, actor, space, document_id, session, immediate)
            .await
    }

    /// Shared retirement after the caller has established its human or admitted workload scope.
    pub(crate) async fn retire_document(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        actor: &str,
        space: &Space,
        document_id: Uuid,
        session: Option<Uuid>,
        immediate: bool,
    ) -> AppResult<Receipt> {
        if let Some(receipt) = sqlx::query_as::<_, Receipt>(
            "select * from deletion where target_id=$1 and target_kind='document'",
        )
        .bind(document_id)
        .fetch_optional(&mut **tx)
        .await?
        {
            return Ok(receipt);
        }
        if !self.config.enabled {
            return Err(AppError::Unavailable(
                "document deletion is disabled by configuration".into(),
            ));
        }
        // A writer holding an inclusion command finishes first; one no writer claimed yet
        // ends with the document: a deleted document holds no inclusion command.
        let writing: bool = sqlx::query_scalar(
            "select document_busy(id) or (retrievable_pending and retrieval_phase<>'ready')
             from document where id=$1",
        )
        .bind(document_id)
        .fetch_one(&mut **tx)
        .await?;
        if writing {
            return Err(crate::processing::conflict("processing_active"));
        }
        let space_id = space.id;
        let requested_at = Utc::now();
        let (due_at, rule) = self.deadline(space, requested_at, immediate)?;
        let operation = Uuid::new_v4();
        let receipt = sqlx::query_as("insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id,document_session_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *")
            .bind(operation).bind(document_id).bind(TargetKind::Document).bind(space_id).bind(space.organization).bind(actor).bind(requested_at).bind(due_at).bind(rule).bind(session).fetch_one(&mut **tx).await?;
        // The database adjusts used storage bytes and schedules obsolete content cleanup.
        sqlx::query(
            "update document set deletion_id = $2, purge_after = clock_timestamp(),
                retrieval_id = null, retrieval_actor = null, retrieval_target = null,
                retrieval_phase = null, retrieval_confirmed = null
             where id = $1",
        )
        .bind(document_id)
        .bind(operation)
        .execute(&mut **tx)
        .await?;
        Ok(receipt)
    }

    /// Only the owner deletes a session; its row answers replays until purge.
    pub async fn accept_session(
        &self,
        pool: &PgPool,
        actor: &str,
        space_id: Uuid,
        session_id: Uuid,
        immediate: bool,
    ) -> AppResult<Receipt> {
        let (mut tx, space) =
            spaces::governance_mutation(pool, actor, space_id, Permission::Read).await?;
        if immediate {
            authorization::require_platform(&mut *tx, actor, PlatformPermission::DeleteSpace)
                .await?;
        }
        let retired: Option<(Option<Uuid>, String)> = sqlx::query_as(
            "select deletion_id, runtime_id from session_metadata where space_id = $1 and user_id = $2 and session_id = $3 for update",
        )
        .bind(space_id)
        .bind(actor)
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?;
        let (deletion, runtime) = retired.ok_or(AppError::NotFound)?;
        if let Some(operation) = deletion {
            let receipt = sqlx::query_as("select * from deletion where id = $1")
                .bind(operation)
                .fetch_one(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(receipt);
        }
        if !self.config.enabled {
            return Err(AppError::Unavailable(
                "session deletion is disabled by configuration".into(),
            ));
        }
        let requested_at = Utc::now();
        let local_retention = matches!(space.kind, SpaceKind::Team | SpaceKind::Project);
        let (due_at, rule) = if !immediate && local_retention {
            let retention =
                super::conversation_retention::read(&mut *tx, &self.catalog, &space).await?;
            let selected = retention
                .configured_seconds
                .map(|v| v as u64)
                .unwrap_or(retention.inherited_seconds);
            let rule = if retention.effective_seconds < selected {
                self.catalog
                    .resolve(space.organization, SpaceKind::Organization)
                    .1
            } else if retention.configured_seconds.is_some() || retention.inherited_from_team {
                None // Local or team setting, not a matched catalog rule.
            } else {
                self.catalog.resolve(space.id, space.kind).1
            };
            (
                super::policy::Retention::from_seconds(retention.effective_seconds)?
                    .after(requested_at)?,
                rule,
            )
        } else {
            self.deadline(&space, requested_at, immediate)?
        };
        let operation = Uuid::new_v4();
        let receipt: Receipt = sqlx::query_as("insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *")
            .bind(operation).bind(session_id).bind(TargetKind::Session).bind(space_id).bind(space.organization).bind(actor).bind(requested_at).bind(due_at).bind(rule).fetch_one(&mut *tx).await?;
        sqlx::query("update session_metadata set deletion_id = $2 where session_id = $1")
            .bind(session_id)
            .bind(operation)
            .execute(&mut *tx)
            .await?;
        // Its attachments retire with it and free their quota; cleanup purges them as documents.
        // The database adjusts used storage bytes and schedules obsolete content cleanup.
        sqlx::query("update document set deletion_id = $3, purge_after = clock_timestamp() where session_id = $1 and space_id = $2 and deletion_id is null")
            .bind(session_id)
            .bind(space_id)
            .bind(operation)
            .execute(&mut *tx)
            .await?;
        // Delegated child conversations (#3799) are hidden from their owner: they retire
        // with the parent, each under its own receipt and the parent's deadline. Child
        // creation shares the parent lock held here, so none can appear afterwards.
        let children: Vec<Uuid> = sqlx::query_scalar(
            "select session_id from session_metadata
             where parent_session_id = $1 and deletion_id is null for update",
        )
        .bind(session_id)
        .fetch_all(&mut *tx)
        .await?;
        let mut retired = Vec::new();
        if !children.is_empty() {
            let receipts: Vec<Receipt> = sqlx::query_as(
                "insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id)
                 select gen_random_uuid(),s.session_id,'session',s.space_id,$2,$3,$4,$5,$6
                 from session_metadata s where s.session_id = any($1) returning *",
            )
            .bind(&children).bind(space.organization).bind(actor).bind(requested_at)
            .bind(due_at).bind(&receipt.rule_id).fetch_all(&mut *tx).await?;
            let ids: Vec<Uuid> = receipts.iter().map(|child| child.id).collect();
            let runtimes: Vec<(Uuid, String)> = sqlx::query_as(
                "update session_metadata s set deletion_id=d.id from deletion d
                 where d.id=any($1) and s.session_id=d.target_id returning s.session_id,s.runtime_id",
            )
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await?;
            sqlx::query("update document o set deletion_id = d.id, purge_after = clock_timestamp() from deletion d where d.id = any($1) and o.session_id = d.target_id and o.space_id = d.target_parent_id and o.deletion_id is null")
                .bind(&ids)
                .execute(&mut *tx)
                .await?;
            for child in receipts {
                if let Some((_, runtime)) = runtimes.iter().find(|(s, _)| *s == child.target_id) {
                    retired.push((child, runtime.clone()));
                }
            }
        }

        tx.commit().await?;
        super::audit::session(&receipt, &runtime);
        for (child, runtime) in &retired {
            super::audit::session(child, runtime);
        }
        Ok(receipt)
    }

    pub async fn accept(
        &self,
        pool: &PgPool,
        actor: &str,
        id: Uuid,
        immediate: bool,
    ) -> AppResult<Receipt> {
        // Serialize the decision with role changes and other deletion requests.
        let mut tx = bootstrap::locked(pool).await?;
        let admin =
            authorization::check_platform(&mut *tx, actor, PlatformPermission::DeleteSpace).await?;
        // A replay can outlive the space and its grants. Only return the caller's
        // own project receipt outside the platform administration path.
        const REPLAY: &str = concat!(
            "select * from deletion where target_id = $1 and ",
            space_target!()
        );
        if let Some(receipt) = sqlx::query_as::<_, Receipt>(REPLAY)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
        {
            if !admin
                && (immediate
                    || receipt.target_kind != TargetKind::Project
                    || receipt.actor_subject != actor)
            {
                return Err(AppError::Forbidden);
            }
            if immediate && receipt.actor_subject != actor {
                return Err(AppError::NotFound);
            }
            return Ok(receipt);
        }
        if !admin && (immediate || !authorization::owns_project_or_team(&mut tx, actor, id).await?)
        {
            return Err(AppError::Forbidden);
        }
        if !self.config.enabled {
            return Err(AppError::Unavailable("space deletion is disabled".into()));
        }
        require_active(&mut *tx, id).await?;
        let root = Space::from(db::space(&mut *tx, id).await?);
        spaces::lock_organization(&mut tx, &root).await?;
        require_active(&mut *tx, id).await?;
        let target_kind = TargetKind::try_from(root.kind)?;
        if immediate {
            if !matches!(root.kind, SpaceKind::Team | SpaceKind::Project)
                || !authorization::direct_roles_on(&mut *tx, actor, id)
                    .await?
                    .contains(&Role::Owner)
            {
                return Err(AppError::Forbidden);
            }
            let descendants: bool = sqlx::query_scalar(
                "select exists(select 1 from space where parent_id=$1)
                    or exists(select 1 from session_metadata where space_id=$1)",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            if descendants {
                return Err(AppError::Conflict(
                    "immediate deletion requires a space without children or sessions".into(),
                ));
            }
        }

        // Session and folder jobs drain their own manifests before the parent
        // space can disappear; accepting the space must not steal those jobs.
        let overlaps: bool = sqlx::query_scalar(concat!("select exists(select 1 from deletion where status <> 'completed' and target_kind not in ('session','folder') and organization_id = $1 and ($2 = 'organization' or (", space_target!(), " and target_id = $3) or target_parent_id = $3))"))
            .bind(root.organization).bind(match root.kind { SpaceKind::Organization => "organization", _ => "child" }).bind(id).fetch_one(&mut *tx).await?;
        if overlaps {
            return Err(AppError::Conflict("overlapping space deletion".into()));
        }
        let requested_at = Utc::now();
        let (due_at, rule) = self.deadline(&root, requested_at, immediate)?;
        let operation = Uuid::new_v4();
        sqlx::query("insert into deletion (id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
            .bind(operation).bind(id).bind(target_kind).bind(root.parent_id).bind(root.organization).bind(actor).bind(requested_at).bind(due_at).bind(rule).execute(&mut *tx).await?;
        mark(&mut tx, id, operation).await?;
        if root.kind != SpaceKind::Project {
            discover(&mut tx, &root, operation).await?;
        }

        let receipt = sqlx::query_as("select * from deletion where id = $1")
            .bind(operation)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        let target_kind = serde_json::json!(root.kind);
        tracing::info!(target: "fred.security.audit", audit_event="deletion.accepted", target_kind=target_kind.as_str(), actor_uid=actor, operation_id=%operation, space_id=%id, organization_id=%root.organization, "Space deletion accepted");
        Ok(receipt)
    }
}
async fn mark(tx: &mut Transaction<'_, Postgres>, id: Uuid, operation: Uuid) -> AppResult<()> {
    require_active(&mut **tx, id).await?;
    let has_documents: bool =
        sqlx::query_scalar("select exists(select 1 from document where space_id = $1 and session_id is null and purpose = 'source') or exists(select 1 from document_upload where space_id = $1 and session_id is null and purpose = 'source' and status = 'pending')")
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    if has_documents {
        return Err(AppError::Conflict(
            "document-bearing scopes cannot be deleted".into(),
        ));
    }
    mark_contents(tx, id, operation).await
}

async fn mark_contents(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    operation: Uuid,
) -> AppResult<()> {
    // Retiring an organization withdraws its catalogue, independently of installations.
    sqlx::query("delete from marketplace_entry where marketplace_space_id=$1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    // Attachments and domain copies retire with the space and release quota immediately.
    // Existing document/session receipts keep their own retention and cleanup ownership.
    // The database adjusts used storage bytes and schedules obsolete content cleanup.
    sqlx::query("update document set deletion_id = $1, purge_after = clock_timestamp() where space_id = $2 and (session_id is not null or purpose in ('wiki','marketplace')) and deletion_id is null")
        .bind(operation).bind(id).execute(&mut **tx).await?;
    // An in-flight domain copy can no longer be published: release its reservation now.
    sqlx::query("update document_upload set status = 'failed', error_code = 'destination_deleted', completed_at = clock_timestamp() where space_id = $1 and session_id is null and purpose in ('wiki', 'marketplace', 'preview') and status = 'pending'")
        .bind(id).execute(&mut **tx).await?;
    sqlx::query("update space set deletion_id = $1 where id = $2")
        .bind(operation)
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
async fn mark_children(
    tx: &mut Transaction<'_, Postgres>,
    parent: Uuid,
    personal: bool,
    operation: Uuid,
) -> AppResult<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(if personal {
        "select id from space where organization_id=$1 and kind='personal'"
    } else {
        "select id from space where parent_id=$1"
    })
    .bind(parent)
    .fetch_all(&mut **tx)
    .await?;
    for id in ids {
        mark(tx, id, operation).await?;
    }

    Ok(())
}
async fn discover(
    tx: &mut Transaction<'_, Postgres>,
    root: &Space,
    operation: Uuid,
) -> AppResult<()> {
    mark_children(tx, root.id, false, operation).await?;
    if root.kind == SpaceKind::Organization {
        mark_children(tx, root.id, true, operation).await?;
        let mut cursor = Uuid::nil();
        loop {
            let teams: Vec<Uuid> = sqlx::query_scalar("select id from space where deletion_id = $1 and kind = 'team' and id > $2 order by id limit 96")
                .bind(operation).bind(cursor).fetch_all(&mut **tx).await?;
            if teams.is_empty() {
                break;
            }
            for team in teams {
                mark_children(tx, team, false, operation).await?;
                cursor = team;
            }
        }
    }
    Ok(())
}

// Use the same organization lock as SSO reconciliation and manual grants. The
// candidate scan is only a hint: check the exact space and deadline again under lock.
pub(super) async fn expire_personal_spaces(pool: &PgPool, limit: u32) -> AppResult<()> {
    let due = sqlx::query_as::<_, (Uuid, Uuid)>(
        "select organization_id,id from space where kind='personal'
         and personal_expires_at<=now() and deletion_id is null
         order by personal_expires_at,id limit $1",
    )
    .bind(i64::from(limit))
    .fetch_all(pool)
    .await?;
    for (org, id) in due {
        let mut tx = bootstrap::locked(pool).await?;
        spaces::lock_organization_id(&mut tx, org).await?;
        // Never retire a collective space, a restored membership or an in-flight write.
        let eligible: bool = sqlx::query_scalar(
            "select exists(select 1 from space p
             join space o on o.id=p.organization_id and o.deletion_id is null
             where p.id=$1 and p.kind='personal' and o.id=$2 and p.deletion_id is null
             and o.personal_retention_days>0 and p.personal_expires_at<=now()
             and not exists(select from space_role_grant g join space s on s.id=g.space_id
                 where g.subject=p.personal_owner and s.organization_id=o.id and s.kind<>'personal')
             and not exists(select from document_upload where space_id=p.id and status='pending')
             and not exists(select from document d where d.space_id=p.id and d.deletion_id is null
                 and (document_busy(d.id) or (d.retrievable_pending and d.retrieval_phase<>'ready'))))")
            .bind(id).bind(org).fetch_one(&mut *tx).await?;
        if !eligible {
            continue;
        }
        let operation = Uuid::new_v4();
        sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at,rule_id)
            values($1,$2,'personal',$3,$3,'lifecycle',now(),now(),'personal_expiry')")
            .bind(operation).bind(id).bind(org).execute(&mut *tx).await?;
        // Source documents need the same retrieval reset as individual retirement.
        sqlx::query("update document set deletion_id=$1,purge_after=clock_timestamp(),
            retrieval_id=null,retrieval_actor=null,retrieval_target=null,retrieval_phase=null,retrieval_confirmed=null
            where space_id=$2 and deletion_id is null and session_id is null and purpose='source'")
            .bind(operation).bind(id).execute(&mut *tx).await?;
        mark_contents(&mut tx, id, operation).await?;
        tx.commit().await?;
        tracing::info!(target:"fred.security.audit", audit_event="deletion.accepted", target_kind="personal", actor_uid="lifecycle", operation_id=%operation, space_id=%id, organization_id=%org,"Personal space expired");
    }
    Ok(())
}
