//! Bounded cleanup candidates for the current person's organization home.
use super::*;
use crate::{authorization::subject_spaces, domain::SpaceKind, roles::SpacePermission};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InactiveQuery {
    before_updated_at: Option<DateTime<Utc>>,
    before_session_id: Option<Uuid>,
    limit: Option<usize>,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct InactiveSession {
    pub space_id: Uuid,
    pub session_id: Uuid,
    pub title: Option<String>,
    pub agent_instance_id: Uuid,
    pub agent_display_name: String,
    pub updated_at: DateTime<Utc>,
}
#[derive(Serialize, ToSchema)]
pub struct InactiveSessionCursor {
    pub updated_at: DateTime<Utc>,
    pub session_id: Uuid,
}
#[derive(Serialize, ToSchema)]
pub struct InactiveSessionPage {
    pub items: Vec<InactiveSession>,
    #[schema(required = true)]
    pub next_cursor: Option<InactiveSessionCursor>,
    /// Every inactive conversation of the person here, all pages together.
    pub total: i64,
}

/// The person's root conversations here left untouched for five days.
macro_rules! inactive_roots {
    () => {
        " from subject_spaces s join session_metadata m on m.space_id=s.id
        where s.organization_id=$3 and s.active and s.direct_roles && $4::text[]
        and (s.kind <> 'personal' or exists(select 1 from organization_participants p where p.organization_id=s.organization_id))
        and m.user_id=$1 and m.parent_session_id is null and m.deletion_id is null
        and m.updated_at <= now()-interval '5 days'"
    };
}

#[utoipa::path(get,path="/spaces/{organization_id}/inactive-sessions",params(
    ("organization_id"=Uuid,Path),("before_updated_at"=Option<DateTime<Utc>>,Query),
    ("before_session_id"=Option<Uuid>,Query),("limit"=Option<usize>,Query,minimum=1,maximum=100)),
    responses((status=200,body=InactiveSessionPage),(status=401,body=crate::error::ErrorBody),
    (status=404,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
pub(super) async fn inactive_sessions(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(organization): ApiPath<Uuid>,
    ApiQuery(query): ApiQuery<InactiveQuery>,
) -> AppResult<Json<InactiveSessionPage>> {
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit)
        || query.before_updated_at.is_some() != query.before_session_id.is_some()
    {
        return Err(AppError::Unprocessable(
            "Expected limit 1..100 and both cursor fields together.".into(),
        ));
    }
    let mut tx = s.pool.begin().await?;
    sqlx::query("set transaction isolation level repeatable read, read only")
        .execute(&mut *tx)
        .await?;
    let facts = authorization::load_facts(&mut *tx, &user.uid, organization).await?;
    if facts.space.kind != SpaceKind::Organization || !facts.in_organization {
        return Err(AppError::NotFound);
    }
    facts.require_active()?;
    let roles = (
        authorization::roles_granting(SpacePermission::CreatePersonalSpace),
        authorization::roles_granting(SpacePermission::Read),
    );
    let mut items: Vec<InactiveSession> = sqlx::query_as(concat!(subject_spaces!(),
        "select m.space_id,m.session_id,m.title,m.agent_instance_id,m.agent_display_name,m.updated_at",
        inactive_roots!(), " and ($5::timestamptz is null or (m.updated_at,m.session_id)<($5,$6))
        order by m.updated_at desc,m.session_id desc limit $7"))
        .bind(&user.uid).bind(&roles.0).bind(organization).bind(&roles.1)
        .bind(query.before_updated_at).bind(query.before_session_id).bind((limit+1) as i64)
        .fetch_all(&mut *tx).await?;
    let total: i64 = sqlx::query_scalar(concat!(
        subject_spaces!(),
        "select count(*)",
        inactive_roots!()
    ))
    .bind(&user.uid)
    .bind(&roles.0)
    .bind(organization)
    .bind(&roles.1)
    .fetch_one(&mut *tx)
    .await?;
    let next_cursor = (items.len() > limit).then(|| InactiveSessionCursor {
        updated_at: items[limit - 1].updated_at,
        session_id: items[limit - 1].session_id,
    });
    items.truncate(limit);
    tx.commit().await?;
    Ok(Json(InactiveSessionPage {
        items,
        next_cursor,
        total,
    }))
}
