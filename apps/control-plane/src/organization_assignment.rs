// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Automatic organization membership from verified SSO attributes.
use crate::{
    api::AppState,
    auth::{AdditionalClaims, CurrentUser},
    authorization,
    domain::Role,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath},
    onboarding::{self, AdmittedUser, OwnUser},
    roles::SpacePermission,
    spaces::{self, MutationTarget},
};
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

// Standard profile and protocol fields are unsuitable for assigning access.
// Custom attributes must be managed by the identity provider. "sub" permits
// matching one immutable subject even on a minimal OIDC installation.
fn eligible(name: &str) -> bool {
    const RESERVED: &[&str] = &[
        "iss",
        "aud",
        "exp",
        "iat",
        "nbf",
        "jti",
        "azp",
        "sid",
        "auth_time",
        "scope",
        "acr",
        "amr",
        "nonce",
        "typ",
        "at_hash",
        "c_hash",
        "session_state",
        "client_id",
        "allowed-origins",
        "name",
        "email",
        "preferred_username",
        "given_name",
        "middle_name",
        "family_name",
        "nickname",
        "profile",
        "picture",
        "website",
        "locale",
        "zoneinfo",
        "gender",
        "birthdate",
        "phone_number",
        "address",
        "updated_at",
        "access_token",
        "refresh_token",
        "id_token",
        "password",
        "client_secret",
        "token",
    ];
    valid(name) && !RESERVED.contains(&name)
}

pub(crate) fn assignment_claim(name: &str) -> bool {
    name == "iat" || eligible(name)
}

fn valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value.trim() == value
        && !value.contains(char::is_control)
}

fn values(field: &Value) -> &[Value] {
    match field {
        Value::Array(values) => values,
        _ => std::slice::from_ref(field),
    }
}

fn selectable(field: &Value) -> bool {
    !values(field).is_empty() && values(field).iter().all(|v| v.as_str().is_some_and(valid))
}

fn issuer<'a>(s: &'a AppState, user: &CurrentUser) -> AppResult<&'a str> {
    let issuer = s.onboarding.user_auth.realm_url.trim_end_matches('/');
    if !s.auth.enabled()
        || user.token_issuer.as_deref() != Some(issuer)
        || user.is_workload()
        || !crate::domain::valid_subject(&user.uid)
    {
        return Err(AppError::Forbidden);
    }
    Ok(issuer)
}

const MAX_CONDITIONS: usize = 4;

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SsoCondition {
    claim: String,
    expected_value: String,
}

#[derive(Serialize, Deserialize, ToSchema, sqlx::FromRow)]
#[serde(deny_unknown_fields)]
struct SsoRule {
    match_any: bool,
    #[sqlx(json)]
    conditions: Vec<SsoCondition>,
}

#[derive(Serialize, ToSchema, sqlx::FromRow)]
struct SsoDiscovery {
    claim: String,
    known_values: Vec<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetSsoDiscovery {
    claim: String,
    enabled: bool,
}

#[derive(Serialize, ToSchema)]
struct SsoSettings {
    discovery: Vec<SsoDiscovery>,
    claims: Vec<String>,
    rule: Option<SsoRule>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct SetSsoRule {
    rule: Option<SsoRule>,
}

#[derive(Serialize, ToSchema)]
struct SsoAssignment {
    organization_id: Option<Uuid>,
}

pub(crate) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(sso_settings, set_sso_rule))
        .routes(routes!(set_sso_discovery))
        .routes(routes!(apply_sso_assignment))
        .layer(axum::Extension(AdditionalClaims(assignment_claim)))
}

#[utoipa::path(get, path="/spaces/{organization_id}/sso", params(("organization_id"=Uuid,Path)),
    responses((status=200,body=SsoSettings),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn sso_settings(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
) -> AppResult<Json<SsoSettings>> {
    let issuer = issuer(&s, &user)?;
    authorization::authorize_organization(
        &s.pool,
        &user.uid,
        id,
        SpacePermission::AdministerOrganization,
    )
    .await?;
    let rule = sqlx::query_as("select match_any, conditions from organization_sso_rule where organization_id=$1 and issuer=$2")
        .bind(id).bind(issuer).fetch_optional(&s.pool).await?;
    let claims = user
        .additional_claims
        .iter()
        .filter(|(name, field)| eligible(name) && selectable(field))
        .map(|(name, _)| name.clone())
        .collect();
    let discovery = sqlx::query_as("select claim, known_values from organization_sso_discovery where organization_id=$1 and issuer=$2 order by claim")
        .bind(id).bind(issuer).fetch_all(&s.pool).await?;
    Ok(Json(SsoSettings {
        claims,
        rule,
        discovery,
    }))
}

#[utoipa::path(put, path="/spaces/{organization_id}/sso/discovery", params(("organization_id"=Uuid,Path)), request_body=SetSsoDiscovery,
    responses((status=204),(status=400,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn set_sso_discovery(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<SetSsoDiscovery>,
) -> AppResult<StatusCode> {
    let issuer = issuer(&s, &user)?;
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        MutationTarget::Organization(id),
        SpacePermission::AdministerOrganization,
    )
    .await?;
    let claim = body.claim;
    if body.enabled {
        if claim == "sub" || !user.additional_claims.get(&claim).is_some_and(selectable) {
            return Err(AppError::BadRequest(
                "Choose a shared verified field".into(),
            ));
        }
        let count = sqlx::query_scalar::<_, i64>(
            "select count(*) from organization_sso_discovery
            where organization_id=$1 and issuer=$2 and claim<>$3",
        )
        .bind(id)
        .bind(issuer)
        .bind(&claim)
        .fetch_one(&mut *tx)
        .await?;
        if count >= MAX_CONDITIONS as i64 {
            return Err(AppError::BadRequest(
                "Stop collecting another field first".into(),
            ));
        }
        sqlx::query(
            "insert into organization_sso_discovery(organization_id,issuer,claim)
            values($1,$2,$3) on conflict do nothing",
        )
        .bind(id)
        .bind(issuer)
        .bind(claim)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("delete from organization_sso_discovery where organization_id=$1 and issuer=$2 and claim=$3")
            .bind(id).bind(issuer).bind(claim).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(put, path="/spaces/{organization_id}/sso", params(("organization_id"=Uuid,Path)), request_body=SetSsoRule,
    responses((status=204),(status=409,body=crate::error::ErrorBody),(status=400,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn set_sso_rule(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<SetSsoRule>,
) -> AppResult<StatusCode> {
    let issuer = issuer(&s, &user)?;
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        MutationTarget::Organization(id),
        SpacePermission::AdministerOrganization,
    )
    .await?;
    if let Some(mut rule) = body.rule {
        // Canonical order keeps the uniqueness constraint independent of UI order.
        let conditions = &mut rule.conditions;
        conditions.sort_by(|a, b| a.claim.cmp(&b.claim));
        if !(1..=MAX_CONDITIONS).contains(&conditions.len())
            || conditions
                .windows(2)
                .any(|pair| pair[0].claim == pair[1].claim)
            || conditions.iter().any(|c| {
                !eligible(&c.claim)
                    || !valid(&c.expected_value)
                    || !user.additional_claims.get(&c.claim).is_some_and(selectable)
            })
        {
            return Err(AppError::BadRequest(
                "Choose distinct verified fields with exact values".into(),
            ));
        }
        sqlx::query("insert into organization_sso_rule(organization_id,issuer,match_any,conditions,updated_by)
            values($1,$2,$3,$4,$5) on conflict (organization_id) do update set
            issuer=excluded.issuer, match_any=excluded.match_any, conditions=excluded.conditions,
            updated_by=excluded.updated_by, updated_at=now()")
            .bind(id).bind(issuer).bind(rule.match_any && conditions.len()>1)
            .bind(sqlx::types::Json(conditions)).bind(&user.uid).execute(&mut *tx).await?;
    } else {
        sqlx::query("delete from organization_sso_rule where organization_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct Rule {
    organization_id: Uuid,
    #[sqlx(flatten)]
    rule: SsoRule,
    state: Option<String>,
}

// A renewal alone can change access. Fold the indexed freshness check into the
// existing bootstrap read. Only a new verified user token needs reconciliation.
pub(crate) async fn check_session(pool: &sqlx::PgPool, user: &CurrentUser) -> AppResult<bool> {
    let (ready, latest) = sqlx::query_as::<_, (bool, Option<i64>)>(
        "select exists(select 1 from platform_bootstrap where granted_at is not null),
                (select max(last_iat) from organization_sso_match where subject=$1 and state <> 'manual')"
    ).bind(&user.uid).fetch_one(pool).await?;
    if ready
        && !user.is_workload()
        && let (Some(last), Some(issuer), Some(iat)) =
            (latest, user.token_issuer.as_deref(), issued_at(user))
        && iat > last
    {
        assign(pool, user, issuer).await?;
    }
    Ok(ready)
}

fn issued_at(user: &CurrentUser) -> Option<i64> {
    user.additional_claims.get("iat").and_then(Value::as_i64)
}

async fn changes(
    conn: &mut sqlx::PgConnection,
    issuer: &str,
    user: &CurrentUser,
) -> AppResult<Vec<(Uuid, bool)>> {
    let rules = sqlx::query_as::<_, Rule>(
        "select r.organization_id, r.match_any, r.conditions, m.state
         from organization_sso_rule r join space s on s.id=r.organization_id
         left join organization_sso_match m on m.organization_id=r.organization_id and m.subject=$2
         where r.issuer=$1 and s.deletion_id is null and s.kind='organization'
         order by r.organization_id",
    )
    .bind(issuer)
    .bind(&user.uid)
    .fetch_all(conn)
    .await?;
    Ok(rules
        .into_iter()
        .filter_map(|r| {
            let matches = r.rule.matches(user);
            (matches || r.state.as_deref() == Some("active"))
                .then_some((r.organization_id, matches))
        })
        .collect())
}

impl SsoRule {
    fn matches(&self, user: &CurrentUser) -> bool {
        let matches = |condition: &SsoCondition| {
            user.additional_claims
                .get(&condition.claim)
                .is_some_and(|field| {
                    selectable(field)
                        && values(field).iter().any(|v| v == &condition.expected_value)
                })
        };
        if self.match_any {
            self.conditions.iter().any(matches)
        } else {
            !self.conditions.is_empty() && self.conditions.iter().all(matches)
        }
    }
}

// A receipt by itself is not evidence that SSO created a grant. Only manage
// memberships we inserted, and never undo a manual removal.
async fn reconcile(
    conn: &mut sqlx::PgConnection,
    subject: &str,
    id: Uuid,
    matches: bool,
    iat: i64,
) -> AppResult<bool> {
    let state: Option<String> = sqlx::query_scalar(
        "select state from organization_sso_match where organization_id=$1 and subject=$2",
    )
    .bind(id)
    .bind(subject)
    .fetch_optional(&mut *conn)
    .await?;
    let member = authorization::direct_roles_on(&mut *conn, subject, id)
        .await?
        .contains(&Role::Member);
    let next = match (state.as_deref(), member, matches) {
        (None, false, true) | (Some("suspended"), false, true) => {
            authorization::write_sso_role(conn, subject, Role::Member, id, true).await?;
            if state.is_some() {
                restore_roles(conn, subject, id).await?;
            }
            "active"
        }
        (Some("active"), true, false) => {
            if !suspend_roles(conn, subject, id).await? {
                return Ok(false);
            }
            authorization::write_sso_role(conn, subject, Role::Member, id, false).await?;
            "suspended"
        }
        (None, true, _) | (Some("active"), false, _) | (Some("suspended"), true, _) => "manual",
        _ => return Ok(member && matches),
    };
    sqlx::query(
        "insert into organization_sso_match(organization_id,subject,state,last_iat)
        values($1,$2,$3,$4) on conflict(organization_id,subject)
        do update set state=excluded.state,last_iat=excluded.last_iat",
    )
    .bind(id)
    .bind(subject)
    .bind(next)
    .bind(iat)
    .execute(conn)
    .await?;
    Ok(matches && (member || next == "active"))
}

async fn suspend_roles(conn: &mut sqlx::PgConnection, subject: &str, id: Uuid) -> AppResult<bool> {
    let roles = sqlx::query_as::<_, (Uuid, String)>(
        "select g.space_id,g.role from space_role_grant g join space s on s.id=g.space_id
         where s.organization_id=$1 and g.subject=$2 and s.kind <> 'personal'
         and (g.space_id<>$1 or g.role<>'member')",
    )
    .bind(id)
    .bind(subject)
    .fetch_all(&mut *conn)
    .await?;
    if roles.iter().any(|(_, role)| {
        matches!(
            Role::parse(role),
            Some(Role::Owner | Role::OrganizationAdmin)
        )
    }) {
        return Ok(false);
    }
    for (space, name) in roles {
        let role = Role::parse(&name).ok_or(AppError::Forbidden)?;
        sqlx::query(
            "insert into organization_sso_suspended_role(organization_id,subject,space_id,role)
            values($1,$2,$3,$4)",
        )
        .bind(id)
        .bind(subject)
        .bind(space)
        .bind(name)
        .execute(&mut *conn)
        .await?;
        authorization::write_sso_role(conn, subject, role, space, false).await?;
    }
    Ok(true)
}

async fn restore_roles(conn: &mut sqlx::PgConnection, subject: &str, id: Uuid) -> AppResult<()> {
    let roles = sqlx::query_as::<_, (Uuid, String)>(
        "delete from organization_sso_suspended_role r using space s
         where r.organization_id=$1 and r.subject=$2 and r.space_id=s.id and s.organization_id=$1
         returning r.space_id,r.role",
    )
    .bind(id)
    .bind(subject)
    .fetch_all(&mut *conn)
    .await?;
    for (space, name) in roles {
        let role = Role::parse(&name).ok_or(AppError::Forbidden)?;
        authorization::write_sso_role(conn, subject, role, space, true).await?;
    }
    Ok(())
}

async fn assign(pool: &sqlx::PgPool, user: &CurrentUser, issuer: &str) -> AppResult<Option<Uuid>> {
    let iat = issued_at(user).ok_or(AppError::Forbidden)?;
    let mut tx = pool.begin().await?;
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    // Serialize tabs for this person, then lock affected organizations in UUID order.
    sqlx::query("select pg_advisory_xact_lock(32, hashtext($1))")
        .bind(&user.uid)
        .execute(&mut *tx)
        .await?;
    let latest: Option<i64> =
        sqlx::query_scalar("select max(last_iat) from organization_sso_match where subject=$1")
            .bind(&user.uid)
            .fetch_one(&mut *tx)
            .await?;
    if latest.is_some_and(|last| iat < last) {
        return Ok(None);
    }
    let pending = changes(&mut tx, issuer, user).await?;
    for &(id, _) in &pending {
        spaces::lock_organization_id(&mut tx, id).await?;
    }
    if !pending.is_empty() && changes(&mut tx, issuer, user).await? != pending {
        return Err(AppError::Conflict(
            "SSO rules changed, retry assignment".into(),
        ));
    }
    let mut destinations = Vec::new();
    for (id, matches) in pending {
        if reconcile(&mut tx, &user.uid, id, matches, iat).await? {
            destinations.push(id);
        }
    }
    sqlx::query("update organization_sso_match set last_iat=$2 where subject=$1 and state <> 'manual' and last_iat < $2")
        .bind(&user.uid).bind(iat).execute(&mut *tx).await?;
    tx.commit().await?;
    // This is a navigation hint only. Never choose between multiple matches.
    Ok((destinations.len() == 1).then(|| destinations[0]))
}

// Only send the selected, unambiguous attribute to storage. Never save a token.
async fn collect_suggestions(
    pool: &sqlx::PgPool,
    user: &CurrentUser,
    issuer: &str,
) -> AppResult<()> {
    let fields = sqlx::query_as::<_, (Uuid, String)>(
        "select d.organization_id, d.claim from organization_sso_discovery d
         join space s on s.id=d.organization_id and s.deletion_id is null
         join space_role_grant g on g.space_id=d.organization_id and g.role='member'
         where d.issuer=$1 and g.subject=$2 and cardinality(d.known_values)<200",
    )
    .bind(issuer)
    .bind(&user.uid)
    .fetch_all(pool)
    .await?;
    for (id, claim) in fields {
        let Some(field) = user.additional_claims.get(&claim).filter(|v| selectable(v)) else {
            continue;
        };
        let items = values(field);
        if items.iter().all(|v| v == &items[0]) {
            sqlx::query(
                "update organization_sso_discovery set known_values=array_append(known_values,$4)
                where organization_id=$1 and issuer=$2 and claim=$3
                and cardinality(known_values)<200 and not ($4=any(known_values))",
            )
            .bind(id)
            .bind(issuer)
            .bind(claim)
            .bind(items[0].as_str())
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

#[utoipa::path(post, path="/me/organization-assignment", responses((status=200,body=SsoAssignment),
    (status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn apply_sso_assignment(
    State(s): State<AppState>,
    OwnUser(user): OwnUser,
) -> AppResult<Json<SsoAssignment>> {
    let issuer = issuer(&s, &user)?;
    if !onboarding::bootstrap_completed(&s.pool).await? {
        return Err(AppError::Forbidden);
    }
    let organization_id = assign(&s.pool, &user, issuer).await?;
    // Suggestions must never block admission or change the assignment result.
    if collect_suggestions(&s.pool, &user, issuer).await.is_err() {
        tracing::warn!("Could not update SSO suggestions");
    }
    Ok(Json(SsoAssignment { organization_id }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn selectable_attributes_are_strings_and_exclude_protocol_and_profile_fields() {
        for key in ["sub", "department", "https://example.test/teams"] {
            assert!(eligible(key));
        }
        for key in [
            "iss",
            "aud",
            "email",
            "name",
            "preferred_username",
            "scope",
            "",
        ] {
            assert!(!eligible(key));
        }
        assert!(selectable(&json!(["A", "B"])));
        for field in [
            json!(""),
            json!([]),
            json!(false),
            json!({"key":"value"}),
            json!(["A", null]),
        ] {
            assert!(!selectable(&field));
        }
    }
}
