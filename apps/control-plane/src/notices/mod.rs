// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Finite organization/platform announcements and personal, durable dismissals.
mod http;
pub use http::routes;

use crate::{
    authorization, bootstrap,
    domain::SpaceKind,
    error::{AppError, AppResult},
    roles::{PlatformPermission, SpacePermission},
    spaces::{self, MutationTarget},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum NoticeSeverity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct Notice {
    pub id: Uuid,
    #[schema(required = true)]
    pub organization_id: Option<Uuid>,
    pub severity: NoticeSeverity,
    pub body: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NoticeWrite {
    pub severity: NoticeSeverity,
    #[schema(min_length = 1, max_length = 1000)]
    pub body: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

impl NoticeWrite {
    fn normalize(mut self) -> AppResult<Self> {
        self.body = self.body.trim().to_owned();
        if self.body.is_empty() || self.body.chars().count() > 1000 || self.body.contains('\0') {
            return Err(AppError::Unprocessable(
                "Notice text must contain 1..1000 characters.".into(),
            ));
        }
        if self.ends_at <= self.starts_at {
            return Err(AppError::Unprocessable(
                "Notice end must follow its start.".into(),
            ));
        }
        Ok(self)
    }
}

#[derive(Serialize, ToSchema)]
pub struct NoticePage {
    pub items: Vec<Notice>,
    #[schema(required = true)]
    pub next_cursor: Option<Uuid>,
}

async fn authorize_management(
    conn: &mut PgConnection,
    user: &str,
    org: Option<Uuid>,
) -> AppResult<()> {
    if let Some(org) = org {
        let facts = authorization::load_facts(&mut *conn, user, org).await?;
        if facts.space.kind != SpaceKind::Organization {
            return Err(AppError::NotFound);
        }
        match authorization::decide(&facts, SpacePermission::Manage) {
            Err(AppError::Forbidden) => {
                authorization::decide(&facts, SpacePermission::AdministerOrganization)
            }
            decision => decision,
        }
    } else {
        authorization::require_platform(conn, user, PlatformPermission::ManagePlatform).await
    }
}

async fn mutation(
    pool: &PgPool,
    user: &str,
    org: Option<Uuid>,
    management: bool,
) -> AppResult<Transaction<'static, Postgres>> {
    let mut tx = if let Some(org) = org {
        if management {
            spaces::governance_mutation(
                pool,
                user,
                MutationTarget::Organization(org),
                SpacePermission::Read,
            )
            .await?
            .0
        } else {
            spaces::authorized_mutation(
                pool,
                user,
                MutationTarget::Organization(org),
                SpacePermission::Read,
            )
            .await?
            .0
        }
    } else if management {
        tokio::time::timeout(std::time::Duration::from_secs(5), bootstrap::locked(pool))
            .await
            .map_err(|_| AppError::Unavailable("database temporarily busy".into()))??
    } else {
        pool.begin().await?
    };
    sqlx::query("set local lock_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout='15s'")
        .execute(&mut *tx)
        .await?;
    if management {
        authorize_management(&mut tx, user, org).await?;
    }
    Ok(tx)
}

pub async fn list(
    pool: &PgPool,
    user: &str,
    org: Option<Uuid>,
    after: Option<Uuid>,
    active: bool,
) -> AppResult<NoticePage> {
    let mut tx = pool.begin().await?;
    // Permission and content belong to one coherent read, including during revocation.
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    if active {
        if let Some(org) = org {
            authorization::authorize_organization(&mut *tx, user, org, SpacePermission::Read)
                .await?;
        }
    } else {
        authorize_management(&mut tx, user, org).await?;
    }
    let mut items: Vec<Notice> = sqlx::query_as(
        "select n.* from notice n where ($3::uuid is null or n.id>$3)
         and (n.organization_id is not distinct from $1 or ($4 and n.organization_id is null))
         and (not $4 or (n.starts_at<=statement_timestamp() and n.ends_at>statement_timestamp()
           and not exists(select 1 from notice_acknowledgement a where a.notice_id=n.id and a.user_id=$2)))
         order by n.id limit 101")
        .bind(org).bind(user).bind(after).bind(active).fetch_all(&mut *tx).await?;
    let next_cursor = if items.len() > 100 {
        items.truncate(100);
        items.last().map(|n| n.id)
    } else {
        None
    };
    tx.commit().await?;
    Ok(NoticePage { items, next_cursor })
}

pub async fn create(
    pool: &PgPool,
    user: &str,
    org: Option<Uuid>,
    body: NoticeWrite,
) -> AppResult<Notice> {
    let body = body.normalize()?;
    let mut tx = mutation(pool, user, org, true).await?;
    let row = sqlx::query_as("insert into notice(id,organization_id,severity,body,starts_at,ends_at) values($1,$2,$3,$4,$5,$6) returning *")
        .bind(Uuid::new_v4()).bind(org).bind(body.severity).bind(body.body).bind(body.starts_at).bind(body.ends_at).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(row)
}

async fn existing(
    pool: &PgPool,
    user: &str,
    id: Uuid,
    management: bool,
) -> AppResult<(Transaction<'static, Postgres>, Notice)> {
    let org: Option<Uuid> = sqlx::query_scalar("select organization_id from notice where id=$1")
        .bind(id)
        .fetch_one(pool)
        .await?;
    let mut tx = mutation(pool, user, org, management).await?;
    // Scope cannot move. Re-read after the governance lock and serialize with delete/update/dismiss.
    let query = if management {
        "select * from notice where id=$1 for update"
    } else {
        "select * from notice where id=$1 for share"
    };
    let row = sqlx::query_as(query).bind(id).fetch_one(&mut *tx).await?;
    Ok((tx, row))
}

pub async fn update(pool: &PgPool, user: &str, id: Uuid, body: NoticeWrite) -> AppResult<Notice> {
    let body = body.normalize()?;
    let (mut tx, _) = existing(pool, user, id, true).await?;
    // This statement samples time after all lock waits. Its predicate also prevents a
    // start boundary crossing between an application comparison and the SQL write.
    let row = sqlx::query_as("update notice set severity=$2,body=$3,starts_at=$4,ends_at=$5 where id=$1
        and (clock_timestamp()<starts_at or (severity=$2 and body=$3 and starts_at=$4)) returning *")
        .bind(id).bind(body.severity).bind(body.body).bind(body.starts_at).bind(body.ends_at)
        .fetch_optional(&mut *tx).await.map_err(|error| {
            if error.as_database_error().is_some_and(|db| db.constraint()==Some("notice_immutable")) {
                return AppError::problem(axum::http::StatusCode::CONFLICT,"notice_started","Only the end of a started notice can change.");
            }
            AppError::from(error)
        })?;
    let row = row.ok_or_else(|| {
        AppError::problem(
            axum::http::StatusCode::CONFLICT,
            "notice_started",
            "Only the end of a started notice can change.",
        )
    })?;
    tx.commit().await?;
    Ok(row)
}

pub async fn delete(pool: &PgPool, user: &str, id: Uuid) -> AppResult<()> {
    let (mut tx, _) = existing(pool, user, id, true).await?;
    sqlx::query("delete from notice where id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn acknowledge(pool: &PgPool, user: &str, id: Uuid) -> AppResult<()> {
    let (mut tx, _) = existing(pool, user, id, false).await?;
    // Replays stay successful after expiry; a first closure requires a currently visible notice.
    let allowed: bool = sqlx::query_scalar("select (starts_at<=clock_timestamp() and ends_at>clock_timestamp())
        or exists(select 1 from notice_acknowledgement where notice_id=$1 and user_id=$2) from notice where id=$1")
        .bind(id).bind(user).fetch_one(&mut *tx).await?;
    if !allowed {
        return Err(AppError::Conflict("Notice is not active.".into()));
    }
    sqlx::query("insert into notice_acknowledgement(notice_id,user_id) values($1,$2) on conflict do nothing")
        .bind(id).bind(user).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}
