// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{
    Grant, OAuthFlow, OAuthGrantReference, denied, protocol, required, resource_secret, secret,
    settings, store, unavailable,
};
use crate::{
    api::AppState,
    error::AppResult,
    mcp_connections::{Connection, McpAuthentication},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn random() -> AppResult<String> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| unavailable())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn state_hash(state: &str, cookie: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("{state}\n{cookie}").as_bytes())
    )
}
fn access(
    reply: protocol::TokenReply,
    previous: Option<&Grant>,
    workforce_id: Option<Uuid>,
) -> AppResult<Grant> {
    if !reply.token_type.eq_ignore_ascii_case("bearer") {
        return Err(denied());
    }
    Ok(Grant {
        access_token: Some(reply.access_token),
        refresh_token: reply
            .refresh_token
            .or_else(|| previous.and_then(|g| g.refresh_token.clone())),
        id_token: None,
        expires_at: Utc::now() + Duration::seconds(reply.expires_in.unwrap_or(300)),
        workforce_id,
    })
}
async fn identity(
    s: &AppState,
    metadata: &protocol::Metadata,
    reply: protocol::TokenReply,
    person: &str,
    nonce: Option<&str>,
    previous: Option<&Grant>,
) -> AppResult<Grant> {
    let token = reply.id_token.ok_or_else(denied)?;
    let client = settings(s)?.workforce.as_ref().ok_or_else(unavailable)?;
    let claims = protocol::identity(metadata, &token, &client.client_id, nonce).await?;
    if s.auth
        .assertion_subject(&metadata.issuer, &claims)
        .as_deref()
        != Some(person)
    {
        return Err(denied());
    }
    let expires_at = DateTime::from_timestamp(claims["exp"].as_i64().ok_or_else(denied)?, 0)
        .ok_or_else(denied)?;
    Ok(Grant {
        access_token: None,
        refresh_token: reply
            .refresh_token
            .or_else(|| previous.and_then(|g| g.refresh_token.clone())),
        id_token: Some(token),
        expires_at,
        workforce_id: None,
    })
}
pub(super) async fn connected(s: &AppState, c: &Connection, person: &str) -> bool {
    let Ok(record) = store::resource(&s.pool, c, person, None).await else {
        return false;
    };
    if matches!(
        c.configuration.authentication,
        McpAuthentication::Oauth {
            flow: OAuthFlow::IdJag,
            ..
        }
    ) {
        let Some(client) = s
            .agent_catalog
            .mcp_oauth
            .as_ref()
            .and_then(|v| v.workforce.as_ref())
        else {
            return false;
        };
        let Ok(session) = store::workforce(&s.pool, c.space_id, person, client).await else {
            return false;
        };
        return store::grant(
            &session,
            &store::workforce_aad(person, c.space_id, client, session.id),
        )
        .ok()
        .flatten()
        .is_some_and(|g| g.expires_at > Utc::now() || g.refresh_token.is_some());
    }
    store::grant(&record, &store::resource_aad(person, c, record.id))
        .ok()
        .flatten()
        .is_some_and(|g| g.expires_at > Utc::now() || g.refresh_token.is_some())
}
/// Browser binding is independent of the Fred bearer, which never leaves Fred.
pub(super) async fn start(
    s: &AppState,
    c: &Connection,
    user: &crate::auth::CurrentUser,
    return_path: &str,
) -> AppResult<(String, String, String)> {
    if user.is_workload() || !s.auth.enabled() {
        return Err(denied());
    }
    let cfg = settings(s)?;
    cfg.return_url(return_path)?;
    store::expire(&s.pool, 100).await?;
    let McpAuthentication::Oauth {
        flow, client_id, ..
    } = &c.configuration.authentication
    else {
        return Err(denied());
    };
    let state = random()?;
    let cookie = random()?;
    let verifier = random()?;
    let workforce = if *flow == OAuthFlow::IdJag {
        Some(cfg.workforce.as_ref().ok_or_else(unavailable)?)
    } else {
        None
    };
    if workforce.is_some_and(|w| {
        user.token_issuer
            .as_deref()
            .map(|s| s.trim_end_matches('/'))
            != Some(w.issuer.trim_end_matches('/'))
    }) {
        return Err(denied());
    }
    let (metadata, scope, client, resource, nonce) = if let Some(workforce) = workforce {
        let metadata = protocol::issuer(&workforce.issuer).await?;
        let scope = if metadata
            .scopes_supported
            .iter()
            .any(|s| s == "offline_access")
        {
            "openid offline_access"
        } else {
            "openid"
        };
        (
            metadata,
            scope.to_string(),
            workforce.client_id.as_str(),
            None,
            Some(random()?),
        )
    } else {
        let (metadata, mut scope) = protocol::resource(&c.configuration).await?;
        if !scope.is_empty()
            && metadata
                .scopes_supported
                .iter()
                .any(|s| s == "offline_access")
            && !scope.split_whitespace().any(|s| s == "offline_access")
        {
            scope.push_str(" offline_access");
        }
        resource_secret(cfg, c)?;
        (
            metadata,
            scope,
            client_id.as_str(),
            Some(c.configuration.url.as_str()),
            None,
        )
    };
    let redirect = protocol::authorization(
        &metadata,
        protocol::Authorization {
            client,
            callback: &cfg.callback_url(),
            state: &state,
            verifier: &verifier,
            scope: &scope,
            resource,
            nonce: nonce.as_deref(),
        },
    )?;
    let mut tx = s.pool.begin().await?;
    crate::spaces::lock_organization_id(&mut tx, c.space_id).await?;
    let current = super::super::store::get(&mut *tx, c.space_id, c.id).await?;
    if current.configuration_id != c.configuration_id {
        return Err(denied());
    }
    let (grant_id, workforce_id) = store::reserve(&mut tx, c, &user.uid, workforce).await?;
    let pending = store::Pending {
        grant_id,
        workforce_id,
        metadata,
        verifier,
        nonce,
        return_path: return_path.into(),
    };
    store::save_callback(
        &mut tx,
        c,
        &user.uid,
        &state_hash(&state, &cookie),
        &pending,
    )
    .await?;
    tx.commit().await?;
    Ok((redirect, state, cookie))
}
pub(super) async fn finish(
    s: &AppState,
    state: &str,
    cookie: &str,
    code: Option<&str>,
    issuer: Option<&str>,
) -> AppResult<String> {
    let callback = store::consume(&s.pool, &state_hash(state, cookie)).await?;
    let c =
        super::super::store::get(&s.pool, callback.organization_id, callback.connection_id).await?;
    let pending = store::pending(&callback, &c)?;
    let code = code
        .filter(|s| !s.is_empty() && s.len() <= 4096)
        .ok_or_else(denied)?;
    if (issuer.is_some()
        || pending
            .metadata
            .authorization_response_iss_parameter_supported)
        && issuer != Some(pending.metadata.issuer.as_str())
    {
        return Err(denied());
    }
    let cfg = settings(s)?;
    let McpAuthentication::Oauth {
        flow, client_id, ..
    } = &c.configuration.authentication
    else {
        return Err(denied());
    };
    let mut params = vec![
        ("grant_type", "authorization_code".into()),
        ("code", code.into()),
        ("code_verifier", pending.verifier.clone()),
        ("redirect_uri", cfg.callback_url()),
    ];
    let (owner, id, payload) = if *flow == OAuthFlow::IdJag {
        let client = cfg.workforce.as_ref().ok_or_else(unavailable)?;
        if pending.metadata.issuer != client.issuer {
            return Err(denied());
        }
        let id = pending.workforce_id.ok_or_else(denied)?;
        if store::workforce(&s.pool, c.space_id, &callback.person, client)
            .await?
            .id
            != id
        {
            return Err(denied());
        }
        let reply = protocol::exchange(
            &pending.metadata,
            &client.client_id,
            Some(&secret(&client.secret_env)?),
            params,
        )
        .await?;
        let grant = identity(
            s,
            &pending.metadata,
            reply,
            &callback.person,
            pending.nonce.as_deref(),
            None,
        )
        .await?;
        (
            store::Owner::Workforce,
            id,
            store::seal(
                &store::workforce_aad(&callback.person, c.space_id, client, id),
                &grant,
            )?,
        )
    } else {
        params.push(("resource", c.configuration.url.clone()));
        let reply = protocol::exchange(
            &pending.metadata,
            client_id,
            resource_secret(cfg, &c)?.as_deref(),
            params,
        )
        .await?;
        let grant = access(reply, None, None)?;
        (
            store::Owner::Resource,
            pending.grant_id,
            store::seal(
                &store::resource_aad(&callback.person, &c, pending.grant_id),
                &grant,
            )?,
        )
    };
    let mut tx = s.pool.begin().await?;
    crate::spaces::lock_organization_id(&mut tx, c.space_id).await?;
    let current: Option<Uuid>=sqlx::query_scalar("select id from mcp_oauth_grant where id=$1 and connection_id=$2 and person=$3 and configuration_id=$4 for update")
        .bind(pending.grant_id).bind(c.id).bind(&callback.person).bind(c.configuration_id).fetch_optional(&mut *tx).await?;
    if current.is_none() {
        return Err(denied());
    }
    store::replace(&mut tx, owner, id, None, Some(payload)).await?;
    tx.commit().await?;
    cfg.return_url(&pending.return_path)
}
async fn workforce(s: &AppState, c: &Connection, person: &str) -> AppResult<(Uuid, Grant)> {
    let client = settings(s)?.workforce.as_ref().ok_or_else(unavailable)?;
    loop {
        let record = store::workforce(&s.pool, c.space_id, person, client).await?;
        let aad = store::workforce_aad(person, c.space_id, client, record.id);
        let grant = store::grant(&record, &aad)?.ok_or_else(required)?;
        if grant.id_token.is_some() && grant.expires_at > Utc::now() + Duration::seconds(10) {
            return Ok((record.id, grant));
        }
        let refresh = grant.refresh_token.as_ref().ok_or_else(required)?;
        let Some(lease) = store::claim(
            &s.pool,
            store::Owner::Workforce,
            record.id,
            record.encrypted_payload.as_deref(),
        )
        .await?
        else {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            continue;
        };
        let outcome = async {
            let metadata = protocol::issuer(&client.issuer).await?;
            let reply = protocol::exchange(
                &metadata,
                &client.client_id,
                Some(&secret(&client.secret_env)?),
                vec![
                    ("grant_type", "refresh_token".into()),
                    ("refresh_token", refresh.clone()),
                ],
            )
            .await?;
            let refreshed = identity(s, &metadata, reply, person, None, Some(&grant)).await?;
            let encrypted = store::seal(&aad, &refreshed)?;
            store::replace(
                &mut *s.pool.acquire().await?,
                store::Owner::Workforce,
                record.id,
                Some(lease),
                Some(encrypted),
            )
            .await?;
            Ok((record.id, refreshed))
        }
        .await;
        if matches!(
            &outcome,
            Err(crate::error::AppError::Problem {
                code: "mcp_oauth_invalid_grant",
                ..
            })
        ) {
            store::replace(
                &mut *s.pool.acquire().await?,
                store::Owner::Workforce,
                record.id,
                Some(lease),
                None,
            )
            .await?;
        }
        store::release(&s.pool, store::Owner::Workforce, record.id, lease).await?;
        return outcome;
    }
}
async fn exchange_resource(
    s: &AppState,
    c: &Connection,
    person: &str,
    previous: Option<&Grant>,
    rejected: Option<&str>,
) -> AppResult<Grant> {
    let cfg = settings(s)?;
    let McpAuthentication::Oauth {
        flow,
        issuer,
        client_id,
        ..
    } = &c.configuration.authentication
    else {
        return Err(denied());
    };
    if *flow == OAuthFlow::IdJag {
        let (workforce_id, session) = workforce(s, c, person).await?;
        let client = cfg.workforce.as_ref().ok_or_else(unavailable)?;
        let (target, scope) = protocol::resource(&c.configuration).await?;
        if !target
            .authorization_grant_profiles_supported
            .iter()
            .any(|s| s == protocol::ID_JAG_PROFILE)
        {
            return Err(unavailable());
        }
        let metadata = protocol::issuer(&client.issuer).await?;
        let mut params = vec![
            ("grant_type", protocol::TOKEN_EXCHANGE.into()),
            ("requested_token_type", protocol::ID_JAG_TYPE.into()),
            (
                "subject_token_type",
                "urn:ietf:params:oauth:token-type:id_token".into(),
            ),
            ("subject_token", session.id_token.ok_or_else(required)?),
            ("audience", target.issuer.clone()),
            ("resource", c.configuration.url.clone()),
        ];
        if !scope.is_empty() {
            params.push(("scope", scope));
        }
        let assertion = protocol::exchange(
            &metadata,
            &client.client_id,
            Some(&secret(&client.secret_env)?),
            params,
        )
        .await?;
        if assertion.issued_token_type.as_deref() != Some(protocol::ID_JAG_TYPE) {
            return Err(denied());
        }
        let reply = protocol::exchange(
            &target,
            client_id,
            resource_secret(cfg, c)?.as_deref(),
            vec![
                ("grant_type", protocol::JWT_BEARER.into()),
                ("assertion", assertion.access_token),
            ],
        )
        .await?;
        access(reply, previous, Some(workforce_id))
    } else {
        let refresh = previous
            .and_then(|g| g.refresh_token.as_ref())
            .ok_or_else(|| {
                if rejected.is_some()
                    && previous.and_then(|g| g.access_token.as_deref()) == rejected
                {
                    super::invalid_grant()
                } else {
                    required()
                }
            })?;
        let metadata = protocol::issuer(issuer).await?;
        let reply = protocol::exchange(
            &metadata,
            client_id,
            resource_secret(cfg, c)?.as_deref(),
            vec![
                ("grant_type", "refresh_token".into()),
                ("refresh_token", refresh.clone()),
                ("resource", c.configuration.url.clone()),
            ],
        )
        .await?;
        access(reply, previous, None)
    }
}
async fn resolve(
    s: &AppState,
    c: &Connection,
    person: &str,
    reference: Option<&OAuthGrantReference>,
    rejected: Option<&str>,
) -> AppResult<Grant> {
    if reference.is_some_and(|r| r.configuration_id != c.configuration_id) {
        return Err(required());
    }
    loop {
        let record = store::resource(&s.pool, c, person, reference.map(|r| r.grant_id)).await?;
        let aad = store::resource_aad(person, c, record.id);
        let grant = store::grant(&record, &aad)?;
        if let Some(grant) = &grant
            && grant
                .access_token
                .as_deref()
                .is_some_and(|token| Some(token) != rejected)
            && grant.expires_at > Utc::now() + Duration::seconds(10)
        {
            return Ok(grant.clone());
        }
        let Some(lease) = store::claim(
            &s.pool,
            store::Owner::Resource,
            record.id,
            record.encrypted_payload.as_deref(),
        )
        .await?
        else {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            continue;
        };
        let outcome = async {
            let refreshed = exchange_resource(s, c, person, grant.as_ref(), rejected).await?;
            let encrypted = store::seal(&aad, &refreshed)?;
            let mut tx = s.pool.begin().await?;
            // Match callback/disconnect order: grant before workforce. An absent
            // session rolls this lease-checked replacement back with the transaction.
            store::replace(
                &mut tx,
                store::Owner::Resource,
                record.id,
                Some(lease),
                Some(encrypted),
            )
            .await?;
            if let Some(id) = refreshed.workforce_id {
                let session: Option<Uuid> = sqlx::query_scalar(
                    "select id from mcp_oauth_workforce_session where id=$1 for share",
                )
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
                if session.is_none() {
                    return Err(required());
                }
            }
            tx.commit().await?;
            Ok(refreshed)
        }
        .await;
        // A permanent ID-JAG policy denial invalidates this resource grant only.
        // Retryable provider outages retain it; the workforce session is separate.
        if matches!(
            &outcome,
            Err(crate::error::AppError::Problem {
                code: "mcp_oauth_invalid_grant",
                ..
            })
        ) || (matches!(
            c.configuration.authentication,
            McpAuthentication::Oauth {
                flow: OAuthFlow::IdJag,
                ..
            }
        ) && matches!(
            &outcome,
            Err(crate::error::AppError::Problem {
                code: "mcp_oauth_denied",
                ..
            })
        )) {
            store::replace(
                &mut *s.pool.acquire().await?,
                store::Owner::Resource,
                record.id,
                Some(lease),
                None,
            )
            .await?;
        }
        store::release(&s.pool, store::Owner::Resource, record.id, lease).await?;
        return outcome;
    }
}
pub(crate) async fn access_token(
    s: &AppState,
    c: &Connection,
    person: &str,
    reference: Option<&OAuthGrantReference>,
    rejected: Option<&str>,
) -> AppResult<(String, DateTime<Utc>)> {
    let grant = tokio::time::timeout(
        std::time::Duration::from_secs(25),
        resolve(s, c, person, reference, rejected),
    )
    .await
    .map_err(|_| unavailable())??;
    Ok((grant.access_token.ok_or_else(required)?, grant.expires_at))
}
