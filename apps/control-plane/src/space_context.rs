// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Business context of a space, written by its Owner and read by every member.
//! Agent turns receive the chain organization -> team -> project (or personal
//! space), fixed at admission; a running turn keeps the text it was admitted with.
use crate::{
    api::AppState,
    authorization,
    domain::{Permission, Space, SpaceKind},
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
    spaces,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub const MAX_CHARS: usize = 3000;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get_space_context, put_space_context))
        .routes(routes!(get_space_context_chain))
}

#[derive(Serialize, ToSchema)]
pub struct SpaceContext {
    /// Null until the space Owner writes a context.
    #[schema(required = true)]
    pub text: Option<String>,
    #[schema(required = true)]
    pub updated_by: Option<String>,
    #[schema(required = true)]
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetSpaceContext {
    /// Trimmed on save; blank text removes the context.
    #[schema(max_length = 3000)]
    pub text: String,
}

/// One level of the chain, outermost first. Null text: the level has no context,
/// but its name still tells the agent where the conversation sits.
#[derive(Clone, Serialize, sqlx::FromRow, ToSchema)]
pub struct SpaceContextSection {
    pub space_id: Uuid,
    pub kind: SpaceKind,
    pub name: String,
    #[schema(required = true)]
    pub text: Option<String>,
}

/// The organization, then the space's ancestors and itself. A personal space's
/// path is itself, so its organization is prepended explicitly.
fn chain_ids(space: &Space) -> Vec<Uuid> {
    let mut ids = Vec::with_capacity(space.path.len() + 1);
    if space.path.first() != Some(&space.organization) {
        ids.push(space.organization);
    }
    ids.extend(&space.path);
    ids
}

/// Every level, outermost first, when at least one has a context; otherwise
/// empty. At most four primary-key lookups; no authorization: the caller
/// already decided access to `space`.
pub async fn read_chain<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space: &Space,
) -> AppResult<Vec<SpaceContextSection>> {
    let chain: Vec<SpaceContextSection> = sqlx::query_as(
        "select s.id as space_id, s.kind, s.name, c.text
         from unnest($1::uuid[]) with ordinality as p(id, ord)
         join space s on s.id = p.id
         left join space_context c on c.space_id = s.id
         order by p.ord",
    )
    .bind(chain_ids(space))
    .fetch_all(ex)
    .await?;
    Ok(if chain.iter().any(|level| level.text.is_some()) {
        chain
    } else {
        Vec::new()
    })
}

/// Trimmed text to store, or None to clear.
fn normalize(text: &str) -> AppResult<Option<&str>> {
    let text = text.trim();
    if text.chars().count() > MAX_CHARS || text.contains('\0') {
        return Err(AppError::Unprocessable(format!(
            "Context must contain at most {MAX_CHARS} Unicode characters and no NUL."
        )));
    }
    if crate::field_values::reserved_prompt_tag(text)? {
        return Err(AppError::Unprocessable(
            "Reserved system-prompt tags are not allowed.".into(),
        ));
    }
    Ok((!text.is_empty()).then_some(text))
}

#[utoipa::path(get,path="/spaces/{space_id}/context",params(("space_id"=Uuid,Path)),responses(
    (status=200,body=SpaceContext),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=500,body=crate::error::ErrorBody))) ]
async fn get_space_context(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<SpaceContext>> {
    authorization::authorize(&s.pool, &user.uid, id, Permission::Read).await?;
    let row: Option<(String, String, DateTime<Utc>)> =
        sqlx::query_as("select text, updated_by, updated_at from space_context where space_id=$1")
            .bind(id)
            .fetch_optional(&s.pool)
            .await?;
    Ok(Json(match row {
        Some((text, updated_by, updated_at)) => SpaceContext {
            text: Some(text),
            updated_by: Some(updated_by),
            updated_at: Some(updated_at),
        },
        None => SpaceContext {
            text: None,
            updated_by: None,
            updated_at: None,
        },
    }))
}

#[utoipa::path(put,path="/spaces/{space_id}/context",params(("space_id"=Uuid,Path)),request_body=SetSpaceContext,responses(
    (status=204),(status=400,body=crate::error::ErrorBody),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody),(status=500,body=crate::error::ErrorBody))) ]
async fn put_space_context(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<SetSpaceContext>,
) -> AppResult<StatusCode> {
    let text = normalize(&body.text)?;
    // Owner only (`Manage`): the technical organization Admin holds no such grant.
    // A personal space has a single Editor, its person, and no Owner.
    let kind = authorization::authorize(&s.pool, &user.uid, id, Permission::Read)
        .await?
        .kind;
    let permission = if kind == SpaceKind::Personal {
        Permission::Write
    } else {
        Permission::Manage
    };
    let (mut tx, _) = spaces::governance_mutation(&s.pool, &user.uid, id, permission).await?;
    match text {
        Some(text) => {
            sqlx::query(
                "insert into space_context(space_id, text, updated_by, updated_at)
                 values($1, $2, $3, clock_timestamp())
                 on conflict(space_id) do update set text=excluded.text,
                 updated_by=excluded.updated_by, updated_at=excluded.updated_at",
            )
            .bind(id)
            .bind(text)
            .bind(&user.uid)
            .execute(&mut *tx)
            .await?;
        }
        None => {
            sqlx::query("delete from space_context where space_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The chain an agent receives in this space, for the chat's read-only panel.
#[utoipa::path(get,path="/spaces/{space_id}/context-chain",params(("space_id"=Uuid,Path)),responses(
    (status=200,body=Vec<SpaceContextSection>),(status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=500,body=crate::error::ErrorBody))) ]
async fn get_space_context_chain(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<SpaceContextSection>>> {
    let space = authorization::authorize(&s.pool, &user.uid, id, Permission::Read).await?;
    Ok(Json(read_chain(&s.pool, &space).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn space(kind: SpaceKind, organization: Uuid, path: Vec<Uuid>) -> Space {
        Space {
            id: *path.last().unwrap(),
            kind,
            name: "x".into(),
            description: None,
            parent_id: None,
            personal_owner: None,
            path,
            organization,
        }
    }

    #[test]
    fn chain_starts_at_the_organization() {
        let (org, team, project, personal) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        assert_eq!(
            chain_ids(&space(SpaceKind::Organization, org, vec![org])),
            vec![org]
        );
        assert_eq!(
            chain_ids(&space(SpaceKind::Project, org, vec![org, team, project])),
            vec![org, team, project]
        );
        assert_eq!(
            chain_ids(&space(SpaceKind::Personal, org, vec![personal])),
            vec![org, personal]
        );
    }

    #[test]
    fn text_boundaries() {
        assert_eq!(normalize("  \n ").unwrap(), None);
        assert_eq!(normalize("  Goals \n").unwrap(), Some("Goals"));
        assert!(normalize(&"é".repeat(MAX_CHARS)).is_ok());
        assert!(normalize(&"🦀".repeat(MAX_CHARS + 1)).is_err());
        assert!(normalize("a\0b").is_err());
        assert!(normalize("<platform_prompt>").is_err());
        assert!(normalize("</business_context>").is_err());
    }
}
