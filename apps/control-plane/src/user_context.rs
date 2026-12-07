// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! What a person tells agents about themselves. Private to that person and
//! global to the account: every agent turn the person starts receives it,
//! fixed at admission, as turn context below every system-prompt block.
use crate::{
    api::AppState,
    error::{AppError, AppResult},
    extract::ApiJson,
    onboarding::OwnUser,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

pub const MAX_CHARS: usize = 1500;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(get_my_context, put_my_context))
}

#[derive(Serialize, ToSchema)]
pub struct UserContext {
    /// Null until the person writes a context.
    #[schema(required = true)]
    pub text: Option<String>,
    #[schema(required = true)]
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetUserContext {
    /// Trimmed on save; blank text removes the context.
    #[schema(max_length = 1500)]
    pub text: String,
}

/// The person's context, read within the caller's admission transaction.
pub async fn read<'e>(ex: impl sqlx::PgExecutor<'e>, subject: &str) -> AppResult<Option<String>> {
    Ok(
        sqlx::query_scalar("select text from user_context where user_id=$1")
            .bind(subject)
            .fetch_optional(ex)
            .await?,
    )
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

#[utoipa::path(get, path = "/users/me/context", responses(
    (status = 200, body = UserContext),
    (status = 401, body = crate::error::ErrorBody),
    (status = 403, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)
))]
async fn get_my_context(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
) -> AppResult<Json<UserContext>> {
    let row: Option<(String, DateTime<Utc>)> =
        sqlx::query_as("select text, updated_at from user_context where user_id=$1")
            .bind(&user.uid)
            .fetch_optional(&s.pool)
            .await?;
    Ok(Json(UserContext {
        text: row.as_ref().map(|(text, _)| text.clone()),
        updated_at: row.map(|(_, at)| at),
    }))
}

#[utoipa::path(put, path = "/users/me/context", request_body = SetUserContext, responses(
    (status = 204),
    (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody),
    (status = 403, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)
))]
async fn put_my_context(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
    ApiJson(body): ApiJson<SetUserContext>,
) -> AppResult<StatusCode> {
    crate::onboarding::require_admitted(&s.pool, &s.auth, &user.uid).await?;
    match normalize(&body.text)? {
        Some(text) => {
            sqlx::query(
                "insert into user_context(user_id, text, updated_at)
                 values($1, $2, clock_timestamp())
                 on conflict(user_id) do update set text=excluded.text, updated_at=excluded.updated_at",
            )
            .bind(&user.uid)
            .bind(text)
            .execute(&s.pool)
            .await?;
        }
        None => {
            sqlx::query("delete from user_context where user_id=$1")
                .bind(&user.uid)
                .execute(&s.pool)
                .await?;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_boundaries() {
        assert_eq!(normalize(" \n ").unwrap(), None);
        assert_eq!(normalize("  Buyer \n").unwrap(), Some("Buyer"));
        assert!(normalize(&"é".repeat(MAX_CHARS)).is_ok());
        assert!(normalize(&"🦀".repeat(MAX_CHARS + 1)).is_err());
        assert!(normalize("a\0b").is_err());
        assert!(normalize("<business_context>").is_err());
    }
}
