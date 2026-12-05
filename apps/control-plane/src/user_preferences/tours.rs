// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Guided tours reuse the preference row lock; progress never grants access.
use super::*;
use sqlx::{Postgres, Transaction};
use std::collections::BTreeMap;

const MENU_HINT: &str = "tutorial-menu";
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
pub(super) fn validate_progress(progress: &BTreeMap<String, u32>) -> AppResult<()> {
    if progress.len() > 50
        || progress
            .iter()
            .any(|(id, version)| !valid_id(id) || *version == 0)
    {
        return Err(AppError::Unprocessable("invalid tour progress".into()));
    }
    Ok(())
}
pub(super) async fn merge_progress(
    tx: &mut Transaction<'_, Postgres>,
    uid: &str,
    updates: Option<&BTreeMap<String, u32>>,
    reset_empty: bool,
) -> AppResult<serde_json::Value> {
    let value: serde_json::Value = sqlx::query_scalar(
        "select completed_tours from users_preferences where user_id=$1 for update",
    )
    .bind(uid)
    .fetch_one(&mut **tx)
    .await?;
    let mut progress: BTreeMap<String, u32> =
        serde_json::from_value(value).map_err(|e| AppError::Internal(e.into()))?;
    if reset_empty && updates.is_none_or(|p| p.is_empty()) {
        progress.clear();
    }
    for (id, version) in updates.into_iter().flatten() {
        if progress.contains_key(id) || progress.len() < 50 {
            let v = progress.entry(id.clone()).or_default();
            *v = (*v).max(*version);
        }
    }
    let value = serde_json::to_value(progress).map_err(|e| AppError::Internal(e.into()))?;
    sqlx::query(
        "update users_preferences set completed_tours=$2, updated_at=now() where user_id=$1",
    )
    .bind(uid)
    .bind(&value)
    .execute(&mut **tx)
    .await?;
    Ok(value)
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct OnboardingRequest {
    automatic: bool,
    #[serde(default)]
    tutorial_menu_hint: bool,
    #[serde(default)]
    discover_tour_ids: Vec<String>,
}
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
enum OnboardingOffer {
    None,
    Starter,
    Discover,
    TutorialMenu,
}
#[derive(Serialize, ToSchema)]
struct OnboardingResponse {
    offer: OnboardingOffer,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct CompleteOnboardingRequest {
    skipped: bool,
    completed_tours: Option<BTreeMap<String, u32>>,
}

async fn lock(
    tx: &mut Transaction<'_, Postgres>,
    uid: &str,
) -> AppResult<(Option<String>, Vec<String>, serde_json::Value)> {
    sqlx::query("insert into users_preferences(user_id) values ($1) on conflict do nothing")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    Ok(sqlx::query_as("select onboarding_state,announced_discover_tours,completed_tours from users_preferences where user_id=$1 for update").bind(uid).fetch_one(&mut **tx).await?)
}
#[utoipa::path(post,path="/users/me/onboarding",request_body=OnboardingRequest,responses((status=200,body=OnboardingResponse),(status=422,body=crate::error::ErrorBody)))]
async fn begin_onboarding(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
    ApiJson(req): ApiJson<OnboardingRequest>,
) -> AppResult<Json<OnboardingResponse>> {
    crate::onboarding::require_admitted(&s.pool, &s.auth, &user.uid).await?;
    if req.discover_tour_ids.len() > 50 || req.discover_tour_ids.iter().any(|id| !valid_id(id)) {
        return Err(AppError::Unprocessable("invalid tour ids".into()));
    }
    let mut tx = s.pool.begin().await?;
    let (state, mut announced, progress) = lock(&mut tx, &user.uid).await?;
    let state = state.as_deref().unwrap_or("seen");
    let mut offer = OnboardingOffer::None;
    if req.automatic {
        let hint = req.tutorial_menu_hint
            && state == "seen"
            && !announced.iter().any(|id| id == MENU_HINT);
        let mut discover = false;
        for id in &req.discover_tour_ids {
            if announced
                .iter()
                .filter(|id| id.as_str() != MENU_HINT)
                .count()
                < 50
                && !announced.contains(id)
            {
                discover |= progress.get(id).is_none();
                announced.push(id.clone());
            }
        }
        if hint {
            announced.push(MENU_HINT.into());
        }
        offer = if state == "starter" {
            OnboardingOffer::Starter
        } else if hint {
            OnboardingOffer::TutorialMenu
        } else if discover {
            OnboardingOffer::Discover
        } else {
            OnboardingOffer::None
        };
    }
    sqlx::query("update users_preferences set onboarding_state=$2,announced_discover_tours=$3,updated_at=now() where user_id=$1").bind(&user.uid).bind(state).bind(announced).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(OnboardingResponse { offer }))
}
#[utoipa::path(post,path="/users/me/onboarding/complete",request_body=CompleteOnboardingRequest,responses((status=200,body=OnboardingResponse),(status=422,body=crate::error::ErrorBody)))]
async fn complete_onboarding(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
    ApiJson(req): ApiJson<CompleteOnboardingRequest>,
) -> AppResult<Json<OnboardingResponse>> {
    crate::onboarding::require_admitted(&s.pool, &s.auth, &user.uid).await?;
    if let Some(p) = &req.completed_tours {
        validate_progress(p)?;
    }
    let mut tx = s.pool.begin().await?;
    let (state, _, _) = lock(&mut tx, &user.uid).await?;
    let completing = state.as_deref() == Some("starter");
    if completing || (req.skipped && req.completed_tours.is_some()) {
        sqlx::query("update users_preferences set onboarding_state=case when onboarding_state='starter' then 'done' else onboarding_state end where user_id=$1").bind(&user.uid).execute(&mut *tx).await?;
        merge_progress(&mut tx, &user.uid, req.completed_tours.as_ref(), false).await?;
    }
    tx.commit().await?;
    Ok(Json(OnboardingResponse {
        offer: if completing && !req.skipped {
            OnboardingOffer::Discover
        } else {
            OnboardingOffer::None
        },
    }))
}
pub(super) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(begin_onboarding))
        .routes(routes!(complete_onboarding))
}
