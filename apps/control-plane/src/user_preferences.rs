// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Personal display choices, available before consent and isolated by verified subject.
mod tours;
pub(crate) mod ui_settings;

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, header},
};
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::PgPool;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

use crate::{
    api::AppState,
    error::{AppError, AppResult},
    extract::ApiJson,
    onboarding::OwnUser,
};

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum ThemeMode {
    Light,
    Dark,
    #[default]
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum Language {
    En,
    Fr,
}

impl Language {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Fr => "fr",
        }
    }

    /// The first of the interface's languages an `Accept-Language` header lists,
    /// browsers listing them by preference; a range refused with `q=0` is skipped.
    fn from_accept_language(headers: &HeaderMap) -> Option<Self> {
        let value = headers.get(header::ACCEPT_LANGUAGE)?.to_str().ok()?;
        value.split(',').find_map(|range| {
            let mut parts = range.split(';').map(str::trim);
            let tag = parts.next()?;
            let refused = parts.any(|param| {
                param
                    .strip_prefix("q=")
                    .and_then(|q| q.parse::<f32>().ok())
                    .is_some_and(|q| q <= 0.0)
            });
            if refused {
                return None;
            }
            match tag.split('-').next()? {
                primary if primary.eq_ignore_ascii_case("fr") => Some(Self::Fr),
                primary if primary.eq_ignore_ascii_case("en") => Some(Self::En),
                _ => None,
            }
        })
    }
}

/// The language to write in for a person: their saved preference, else the first
/// language their browser asks for, else English like the interface's fallback.
fn resolve_language(saved: Option<Language>, headers: &HeaderMap) -> Language {
    saved
        .or_else(|| Language::from_accept_language(headers))
        .unwrap_or(Language::En)
}

/// The person's language for content the platform writes on their behalf.
pub(crate) async fn person_language(
    pool: &PgPool,
    uid: &str,
    headers: &HeaderMap,
) -> AppResult<Language> {
    let saved: Option<Language> =
        sqlx::query_scalar("SELECT language FROM users_preferences WHERE user_id = $1")
            .bind(uid)
            .fetch_optional(pool)
            .await?
            .flatten();
    Ok(resolve_language(saved, headers))
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum TeamSortMode {
    #[default]
    Recent,
    Alpha,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, ToSchema, sqlx::Type)]
#[sqlx(type_name = "text")]
pub enum AgentSort {
    #[default]
    #[serde(rename = "name")]
    #[sqlx(rename = "name")]
    Name,
    #[serde(rename = "created_at:desc")]
    #[sqlx(rename = "created_at:desc")]
    CreatedAtDesc,
    #[serde(rename = "updated_at:desc")]
    #[sqlx(rename = "updated_at:desc")]
    UpdatedAtDesc,
}

#[derive(Debug, Default, Serialize, ToSchema, sqlx::FromRow)]
pub struct UserPreferences {
    pub initialized: bool,
    pub ui_theme_id: Option<String>,
    pub theme_mode: ThemeMode,
    pub language: Option<Language>,
    pub sidebar_collapsed: bool,
    pub team_sort_mode: TeamSortMode,
    pub agent_sort: AgentSort,
    #[schema(value_type = std::collections::BTreeMap<String,u32>)]
    pub completed_tours: serde_json::Value,
}

/// Omitted fields are preserved; explicit null restores the field's default.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PatchUserPreferences {
    #[serde(default, deserialize_with = "present")]
    #[schema(pattern = "^[a-z][a-z0-9-]{0,31}$")]
    pub ui_theme_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub theme_mode: Option<Option<ThemeMode>>,
    #[serde(default, deserialize_with = "present")]
    pub language: Option<Option<Language>>,
    #[serde(default, deserialize_with = "present")]
    pub sidebar_collapsed: Option<Option<bool>>,
    #[serde(default, deserialize_with = "present")]
    pub team_sort_mode: Option<Option<TeamSortMode>>,
    #[serde(default, deserialize_with = "present")]
    pub agent_sort: Option<Option<AgentSort>>,
    #[serde(default, deserialize_with = "present")]
    pub completed_tours: Option<Option<std::collections::BTreeMap<String, u32>>>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl PatchUserPreferences {
    fn validate(&self) -> AppResult<()> {
        if self.ui_theme_id.is_none()
            && self.theme_mode.is_none()
            && self.language.is_none()
            && self.sidebar_collapsed.is_none()
            && self.team_sort_mode.is_none()
            && self.agent_sort.is_none()
            && self.completed_tours.is_none()
        {
            return Err(AppError::Unprocessable(
                "at least one preference is required".into(),
            ));
        }
        if let Some(Some(id)) = &self.ui_theme_id
            && (!(1..=32).contains(&id.len())
                || !id.as_bytes()[0].is_ascii_lowercase()
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        {
            return Err(AppError::Unprocessable("invalid theme ID".into()));
        }
        if let Some(Some(progress)) = &self.completed_tours {
            tours::validate_progress(progress)?;
        }
        Ok(())
    }
}

async fn get(pool: &PgPool, uid: &str) -> AppResult<UserPreferences> {
    Ok(sqlx::query_as::<_, UserPreferences>(
        "SELECT true AS initialized, ui_theme_id, theme_mode, language,
                sidebar_collapsed, team_sort_mode, agent_sort, completed_tours
         FROM users_preferences WHERE user_id = $1",
    )
    .bind(uid)
    .fetch_optional(pool)
    .await?
    .unwrap_or_else(|| UserPreferences {
        completed_tours: serde_json::json!({}),
        ..Default::default()
    }))
}

async fn patch(
    pool: &PgPool,
    uid: &str,
    patch: PatchUserPreferences,
) -> AppResult<UserPreferences> {
    patch.validate()?;
    let mut tx = pool.begin().await?;
    let progress = patch.completed_tours.as_ref();
    // The upsert merges only submitted columns under PostgreSQL's row lock.
    // Concurrent changes to distinct preferences cannot overwrite one another.
    let mut result = sqlx::query_as::<_, UserPreferences>(
        "INSERT INTO users_preferences
            (user_id, ui_theme_id, theme_mode, language, sidebar_collapsed, team_sort_mode, agent_sort)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id) DO UPDATE SET
            ui_theme_id = CASE WHEN $8 THEN EXCLUDED.ui_theme_id ELSE users_preferences.ui_theme_id END,
            theme_mode = CASE WHEN $9 THEN EXCLUDED.theme_mode ELSE users_preferences.theme_mode END,
            language = CASE WHEN $10 THEN EXCLUDED.language ELSE users_preferences.language END,
            sidebar_collapsed = CASE WHEN $11 THEN EXCLUDED.sidebar_collapsed ELSE users_preferences.sidebar_collapsed END,
            team_sort_mode = CASE WHEN $12 THEN EXCLUDED.team_sort_mode ELSE users_preferences.team_sort_mode END,
            agent_sort = CASE WHEN $13 THEN EXCLUDED.agent_sort ELSE users_preferences.agent_sort END,
            updated_at = now()
         RETURNING true AS initialized, ui_theme_id, theme_mode, language,
                   sidebar_collapsed, team_sort_mode, agent_sort, completed_tours",
    )
    .bind(uid)
    .bind(patch.ui_theme_id.as_ref().and_then(|value| value.as_deref()))
    .bind(patch.theme_mode.flatten().unwrap_or_default())
    .bind(patch.language.flatten())
    .bind(patch.sidebar_collapsed.flatten().unwrap_or_default())
    .bind(patch.team_sort_mode.flatten().unwrap_or_default())
    .bind(patch.agent_sort.flatten().unwrap_or_default())
    .bind(patch.ui_theme_id.is_some())
    .bind(patch.theme_mode.is_some())
    .bind(patch.language.is_some())
    .bind(patch.sidebar_collapsed.is_some())
    .bind(patch.team_sort_mode.is_some())
    .bind(patch.agent_sort.is_some())
    .fetch_one(&mut *tx)
    .await?;
    if let Some(progress) = progress {
        result.completed_tours =
            tours::merge_progress(&mut tx, uid, progress.as_ref(), true).await?;
    }
    tx.commit().await?;
    Ok(result)
}

#[utoipa::path(get, path = "/users/me/preferences", responses(
    (status = 200, body = UserPreferences),
    (status = 401, body = crate::error::ErrorBody),
    (status = 403, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)
))]
async fn get_my_preferences(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
) -> AppResult<Json<UserPreferences>> {
    Ok(Json(get(&s.pool, &user.uid).await?))
}

#[utoipa::path(patch, path = "/users/me/preferences", request_body = PatchUserPreferences, responses(
    (status = 200, body = UserPreferences),
    (status = 401, body = crate::error::ErrorBody),
    (status = 403, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)
))]
async fn patch_my_preferences(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
    ApiJson(body): ApiJson<PatchUserPreferences>,
) -> AppResult<Json<UserPreferences>> {
    crate::onboarding::require_admitted(&s.pool, &s.auth, &user.uid).await?;
    Ok(Json(patch(&s.pool, &user.uid, body).await?))
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get_my_preferences, patch_my_preferences))
        .merge(tours::routes())
        .merge(ui_settings::routes())
}

#[cfg(test)]
mod tests {
    use axum::http::{HeaderMap, header};

    use super::{Language, resolve_language};

    fn accepting(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT_LANGUAGE, value.parse().unwrap());
        headers
    }

    #[test]
    fn the_saved_preference_beats_the_browser() {
        let french_browser = accepting("fr-FR,fr;q=0.9,en;q=0.8");
        assert_eq!(
            resolve_language(Some(Language::En), &french_browser),
            Language::En
        );
        assert_eq!(
            resolve_language(Some(Language::Fr), &accepting("en-US")),
            Language::Fr
        );
    }

    #[test]
    fn without_a_preference_the_browser_decides() {
        assert_eq!(
            resolve_language(None, &accepting("fr-FR,fr;q=0.9,en;q=0.8")),
            Language::Fr
        );
        assert_eq!(
            resolve_language(None, &accepting("en-US,fr;q=0.5")),
            Language::En
        );
        // The first language the interface offers wins over the ones it does not.
        assert_eq!(
            resolve_language(None, &accepting("de-DE, FR;q=0.8, en;q=0.5")),
            Language::Fr
        );
        // A refused language is not a choice.
        assert_eq!(
            resolve_language(None, &accepting("fr;q=0, en;q=0.5")),
            Language::En
        );
        // `fry` (Frisian) is not French.
        assert_eq!(resolve_language(None, &accepting("fry")), Language::En);
    }

    #[test]
    fn english_by_default() {
        assert_eq!(resolve_language(None, &HeaderMap::new()), Language::En);
        assert_eq!(resolve_language(None, &accepting("de, *")), Language::En);
    }
}
