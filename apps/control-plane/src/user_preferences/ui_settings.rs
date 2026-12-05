// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Platform presentation choices; authorization shares the platform mutation lock.
use super::*;
use crate::{authorization, bootstrap, roles::PlatformPermission};
use chrono::{DateTime, Utc};
#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(crate) struct PublicUiSettings {
    default_theme: Option<String>,
    hidden_themes: Vec<String>,
    pub(crate) onboarding_tour_enabled: bool,
}
#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(crate) struct PlatformUiSettings {
    default_theme: Option<String>,
    hidden_themes: Vec<String>,
    pub(crate) onboarding_tour_enabled: bool,
    updated_by: Option<String>,
    updated_at: DateTime<Utc>,
    #[sqlx(skip)]
    updated_by_name: Option<String>,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetPlatformUiSettingsRequest {
    #[serde(default, deserialize_with = "present")]
    default_theme: Option<Option<String>>,
    hidden_themes: Option<Vec<String>>,
    onboarding_tour_enabled: Option<bool>,
}
pub(crate) async fn public_settings(pool: &PgPool) -> AppResult<PublicUiSettings> {
    Ok(sqlx::query_as("select default_theme,hidden_themes,onboarding_tour_enabled from platform_ui_settings where singleton").fetch_one(pool).await?)
}
async fn settings(pool: &PgPool) -> AppResult<PlatformUiSettings> {
    Ok(sqlx::query_as("select default_theme,hidden_themes,onboarding_tour_enabled,updated_by,updated_at from platform_ui_settings where singleton").fetch_one(pool).await?)
}
#[utoipa::path(get,path="/admin/platform/ui-settings",responses((status=200,body=PlatformUiSettings),(status=403,body=crate::error::ErrorBody)))]
async fn platform_ui_settings(
    State(s): State<AppState>,
    user: crate::onboarding::AdmittedUser,
) -> AppResult<Json<PlatformUiSettings>> {
    authorization::require_platform(&s.pool, &user.0.uid, PlatformPermission::ManagePlatform)
        .await?;
    let mut result = settings(&s.pool).await?;
    if let Some(uid) = &result.updated_by {
        result.updated_by_name = crate::api::organization_directory(&s)?
            .display_names([uid.clone()].into())
            .await
            .unwrap_or_default()
            .remove(uid);
    }
    Ok(Json(result))
}
#[utoipa::path(put,path="/admin/platform/ui-settings",request_body=SetPlatformUiSettingsRequest,responses((status=200,body=PlatformUiSettings),(status=403,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn set_platform_ui_settings(
    State(s): State<AppState>,
    user: crate::onboarding::AdmittedUser,
    ApiJson(req): ApiJson<SetPlatformUiSettingsRequest>,
) -> AppResult<Json<PlatformUiSettings>> {
    let valid = |id: &str| {
        !id.is_empty()
            && id.len() <= 32
            && id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    };
    if req
        .default_theme
        .as_ref()
        .and_then(|v| v.as_deref())
        .is_some_and(|id| !valid(id))
        || req
            .hidden_themes
            .as_ref()
            .is_some_and(|ids| ids.len() > 50 || ids.iter().any(|id| !valid(id)))
    {
        return Err(AppError::Unprocessable("invalid theme settings".into()));
    }
    let mut tx = bootstrap::locked(&s.pool).await?;
    authorization::require_platform(&mut *tx, &user.0.uid, PlatformPermission::ManagePlatform)
        .await?;
    let result=sqlx::query_as::<_,PlatformUiSettings>("update platform_ui_settings set default_theme=case when $1 then $2 else default_theme end,hidden_themes=coalesce($3,hidden_themes),onboarding_tour_enabled=coalesce($4,onboarding_tour_enabled),updated_by=$5,updated_at=now() where singleton returning default_theme,hidden_themes,onboarding_tour_enabled,updated_by,updated_at")
        .bind(req.default_theme.is_some()).bind(req.default_theme.flatten()).bind(req.hidden_themes).bind(req.onboarding_tour_enabled).bind(&user.0.uid).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(result))
}
pub(super) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new().routes(routes!(platform_ui_settings, set_platform_ui_settings))
}
