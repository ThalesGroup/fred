// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Independent platform initialization, including installations sharing an SSO with Swift.
//!
//! Reading the authenticated identity must not persist an account. A verified person
//! first claims platform administration with this installation's bootstrap secret;
//! only then can personal consent and other user writes proceed. Consent still gates
//! business handlers. The existing bootstrap transaction owns the one-time role grant.
//! See docs/architecture/A6-security.md, "Independent platform initialization".
use std::sync::Arc;

use axum::{
    extract::{FromRef, FromRequestParts},
    http::request::Parts,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;

use crate::{
    auth::{Authenticator, CurrentUser},
    config::Configuration,
    error::{AppError, AppResult},
};

#[derive(Clone, Default)]
pub struct Onboarding {
    pub gcu_version: Option<String>,
    pub bootstrap_token_env_var: Option<String>,
    pub user_auth: PublicAuth,
    pub user_directory: crate::users::DirectoryKind,
}

#[derive(Clone, Default, Serialize, utoipa::ToSchema)]
pub struct PublicAuth {
    pub enabled: bool,
    pub realm_url: String,
    pub client_id: String,
    pub provider: String,
    pub uid_claim: String,
    pub roles_claim: Option<Vec<String>>,
}

impl From<&Configuration> for Onboarding {
    fn from(config: &Configuration) -> Self {
        let user = &config.security.user;
        Self {
            user_directory: config.security.user_directory,
            gcu_version: config.app.gcu_version.clone().filter(|_| user.enabled),
            bootstrap_token_env_var: config.app.bootstrap_token_env_var.clone(),
            user_auth: PublicAuth {
                enabled: user.enabled,
                realm_url: user.realm_url.clone(),
                client_id: user.client_id.clone(),
                provider: user.provider.clone(),
                uid_claim: user.claims.uid.clone().unwrap_or_else(|| "sub".into()),
                roles_claim: user.roles_claim.clone(),
            },
        }
    }
}

#[derive(sqlx::FromRow, Serialize, utoipa::ToSchema)]
pub struct Acceptance {
    pub version: String,
    #[schema(value_type = String, format = DateTime)]
    pub accepted_at: DateTime<Utc>,
}

pub async fn acceptance(pool: &PgPool, uid: &str) -> AppResult<Option<Acceptance>> {
    Ok(
        sqlx::query_as("select version, accepted_at from terms_acceptance where user_id = $1")
            .bind(uid)
            .fetch_optional(pool)
            .await?,
    )
}

pub async fn require_accepted<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    version: Option<&str>,
    uid: &str,
) -> AppResult<()> {
    if let Some(version) = version
        && !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from terms_acceptance where user_id = $1 and version = $2)",
        )
        .bind(uid)
        .bind(version)
        .fetch_one(ex)
        .await?
    {
        return Err(AppError::Denied("user_not_accept_gcu".into()));
    }
    Ok(())
}

pub async fn accept(
    pool: &PgPool,
    active: Option<&str>,
    uid: &str,
    version: &str,
) -> AppResult<()> {
    if active != Some(version) {
        return Err(AppError::Conflict("gcu_version_changed".into()));
    }
    let mut tx = pool.begin().await?;
    let first_acceptance: bool =
        sqlx::query_scalar("select not exists(select 1 from terms_acceptance where user_id=$1)")
            .bind(uid)
            .fetch_one(&mut *tx)
            .await?;
    // Retrying the same consent keeps its original evidence; only a new version replaces it.
    let result = sqlx::query("insert into terms_acceptance (user_id, version) values ($1, $2) on conflict (user_id) do update set version = excluded.version, accepted_at = now() where terms_acceptance.version <> excluded.version")
        .bind(uid).bind(version).execute(&mut *tx).await?;
    if first_acceptance {
        sqlx::query("insert into users_preferences(user_id,onboarding_state) select $1, 'starter' where not exists(select 1 from session_metadata where user_id=$1) and exists(select 1 from platform_ui_settings where singleton and onboarding_tour_enabled) on conflict(user_id) do update set onboarding_state='starter' where users_preferences.onboarding_state is null").bind(uid).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    if result.rows_affected() != 0 {
        tracing::info!(target: "fred.security.audit", audit_event = "terms.accepted", actor_uid = uid, version, outcome = "succeeded", "[SECURITY] terms.accepted");
    }
    Ok(())
}

pub async fn bootstrap_completed(pool: &PgPool) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists(select 1 from platform_bootstrap where granted_at is not null)",
    )
    .fetch_one(pool)
    .await?)
}

/// Authentication alone grants neither initialization nor platform admission.
pub async fn require_admitted(pool: &PgPool, auth: &Authenticator, uid: &str) -> AppResult<()> {
    if auth.enabled() && !bootstrap_completed(pool).await? {
        return Err(AppError::Denied("platform_bootstrap_required".into()));
    }
    if auth.enabled() {
        require_membership(pool, uid).await?;
    }
    Ok(())
}

async fn require_membership(pool: &PgPool, uid: &str) -> AppResult<()> {
    if !crate::authorization::is_admitted(pool, uid).await? {
        return Err(AppError::Denied("user_not_admitted".into()));
    }
    Ok(())
}

#[derive(Clone)]
pub struct AdmissionState {
    pub auth: Arc<Authenticator>,
    pub pool: PgPool,
    pub version: Option<String>,
    pub user_directory: crate::users::DirectoryKind,
}

/// Business handlers use the same consent check as authenticated CLI import.
pub struct AdmittedUser(pub CurrentUser);
impl<S> FromRequestParts<S> for AdmittedUser
where
    S: Send + Sync,
    AdmissionState: FromRef<S>,
    Arc<Authenticator>: FromRef<S>,
{
    type Rejection = Response;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let settings = parts
            .extensions
            .get::<crate::auth::AdditionalClaims>()
            .is_some();
        parts.extensions.insert(crate::auth::AdditionalClaims(
            crate::organization_assignment::assignment_claim,
        ));
        let mut user = CurrentUser::from_request_parts(parts, state)
            .await
            .map_err(IntoResponse::into_response)?;
        let admission = AdmissionState::from_ref(state);
        if admission.auth.enabled() {
            if !crate::organization_assignment::check_session(&admission.pool, &user)
                .await
                .map_err(IntoResponse::into_response)?
            {
                return Err(AppError::Denied("platform_bootstrap_required".into()).into_response());
            }
            if !settings {
                user.additional_claims.clear();
            }
            require_membership(&admission.pool, &user.uid)
                .await
                .map_err(IntoResponse::into_response)?;
            require_accepted(&admission.pool, admission.version.as_deref(), &user.uid)
                .await
                .map_err(IntoResponse::into_response)?;
        }
        crate::users::snapshot(&admission, &user).await;
        Ok(Self(user))
    }
}

/// Read-only authentication: consent and bootstrap never assert another subject or use a service identity.
pub struct OwnUser(pub CurrentUser);
impl<S> FromRequestParts<S> for OwnUser
where
    S: Send + Sync,
    Arc<Authenticator>: FromRef<S>,
{
    type Rejection = Response;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let user = CurrentUser::from_request_parts(parts, state)
            .await
            .map_err(IntoResponse::into_response)?;
        if user.service_account
            || user.roles.iter().any(|role| role == "service_agent")
            || parts.uri.query().is_some()
        {
            return Err(AppError::Forbidden.into_response());
        }
        Ok(Self(user))
    }
}
