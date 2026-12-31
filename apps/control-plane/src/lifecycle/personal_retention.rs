// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Retention of private spaces after organization membership ends.
use crate::{
    api::AppState,
    authorization,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
    roles::SpacePermission,
    spaces::{self, MutationTarget},
};
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub(crate) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(personal_retention, set_personal_retention))
}

// Only an actual organization membership transition starts or cancels the clock.
// A team or project role change never matches the organization below.
pub(crate) async fn membership_changed(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    space: Uuid,
    grant: bool,
) -> sqlx::Result<()> {
    sqlx::query("update space p set access_lost_at=case when not $3::bool then now() end,
        personal_expires_at=case when not $3 then now()+nullif(o.personal_retention_days,0)*interval '24 hours' end
        from space o where o.id=$1 and o.kind='organization' and p.organization_id=o.id
        and p.kind='personal' and p.personal_owner=$2 and p.deletion_id is null
        and (not $3 or p.access_lost_at is not null)")
        .bind(space).bind(subject).bind(grant).execute(conn).await?;
    Ok(())
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct PersonalRetention {
    /// Zero disables expiry. Otherwise allow at least one full week of notice.
    days: i32,
}

#[utoipa::path(get, path="/spaces/{organization_id}/personal-retention", params(("organization_id"=Uuid,Path)),
    responses((status=200,body=PersonalRetention),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn personal_retention(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<PersonalRetention>> {
    authorization::authorize_organization(
        &s.pool,
        &user.uid,
        id,
        SpacePermission::AdministerOrganization,
    )
    .await?;
    let days = sqlx::query_scalar("select personal_retention_days from space where id=$1")
        .bind(id)
        .fetch_one(&s.pool)
        .await?;
    Ok(Json(PersonalRetention { days }))
}

#[utoipa::path(put, path="/spaces/{organization_id}/personal-retention", params(("organization_id"=Uuid,Path)), request_body=PersonalRetention,
    responses((status=204),(status=400,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn set_personal_retention(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(PersonalRetention { days }): ApiJson<PersonalRetention>,
) -> AppResult<StatusCode> {
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        MutationTarget::Organization(id),
        SpacePermission::AdministerOrganization,
    )
    .await?;
    if days != 0 && !(7..=365).contains(&days) {
        return Err(AppError::BadRequest("Expected 0 or 7 to 365 days".into()));
    }
    let previous: i32 = sqlx::query_scalar("select personal_retention_days from space where id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if previous == days {
        return Ok(StatusCode::NO_CONTENT);
    }
    sqlx::query("update space set personal_retention_days=$2 where id=$1")
        .bind(id)
        .bind(days)
        .execute(&mut *tx)
        .await?;
    // Shortening the policy cannot immediately delete an already suspended space.
    sqlx::query(
        "update space set personal_expires_at=case when $2::integer<>0
        then greatest(access_lost_at+$2*interval '24 hours',now()+interval '168 hours') end
        where organization_id=$1 and kind='personal' and deletion_id is null and access_lost_at is not null",
    )
    .bind(id)
    .bind(days)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!(target:"fred.security.audit",audit_event="personal.retention_changed",actor_uid=user.uid,organization_id=%id,previous,days);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(crate) struct PersonalExpiry {
    organization: String,
    expires_at: chrono::DateTime<chrono::Utc>,
    /// Null for one's own space. Organization admins see only aggregate counts.
    admin_count: Option<i64>,
}

pub(crate) async fn expiry_notices(
    pool: &sqlx::PgPool,
    subject: &str,
) -> AppResult<Vec<PersonalExpiry>> {
    Ok(sqlx::query_as(
        "select o.name as organization,min(p.personal_expires_at) as expires_at,
             case when p.personal_owner<>$1 then count(*) end as admin_count
         from space p
         join space o on o.id=p.organization_id and o.deletion_id is null
         where p.kind='personal' and p.deletion_id is null and p.personal_expires_at is not null and (p.personal_owner=$1 or
             (p.personal_expires_at<=now()+interval '168 hours' and exists(
             select from space_role_grant where subject=$1 and space_id=o.id and role='organization_admin')))
         group by o.id,(p.personal_owner<>$1) order by min(p.personal_expires_at)")
        .bind(subject).fetch_all(pool).await?)
}
