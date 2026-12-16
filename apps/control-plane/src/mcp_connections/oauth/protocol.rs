// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{denied, unavailable};
use crate::error::AppResult;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{sync::OnceLock, time::Duration};

pub(super) const ID_JAG_TYPE: &str = "urn:ietf:params:oauth:token-type:id-jag";
pub(super) const ID_JAG_PROFILE: &str = "urn:ietf:params:oauth:grant-profile:id-jag";
pub(super) const TOKEN_EXCHANGE: &str = "urn:ietf:params:oauth:grant-type:token-exchange";
pub(super) const JWT_BEARER: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Metadata {
    pub issuer: String,
    pub token_endpoint: String,
    pub authorization_endpoint: Option<String>,
    pub jwks_uri: Option<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
    #[serde(default)]
    code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub authorization_response_iss_parameter_supported: bool,
    #[serde(default = "default_auth")]
    token_endpoint_auth_methods_supported: Vec<String>,
    #[serde(default)]
    pub authorization_grant_profiles_supported: Vec<String>,
}
fn default_auth() -> Vec<String> {
    vec!["client_secret_basic".into()]
}
#[derive(Deserialize)]
pub(super) struct TokenReply {
    pub access_token: String,
    pub token_type: String,
    pub expires_in: Option<i64>,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub issued_token_type: Option<String>,
}

pub(super) fn url(value: &str, local: bool) -> AppResult<reqwest::Url> {
    let url = reqwest::Url::parse(value).map_err(|_| unavailable())?;
    if !(url.scheme() == "https"
        || local
            && url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || value.contains('\\')
        || value.bytes().any(|b| b <= 32 || b == 127)
    {
        return Err(unavailable());
    }
    Ok(url)
}
fn endpoint(issuer: &str, target: &str) -> AppResult<reqwest::Url> {
    let issuer = url(issuer, true)?;
    let target = url(target, issuer.scheme() == "http")?;
    // HTTPS metadata from the pinned issuer may legitimately name another origin
    // (e.g. Google). Local HTTP fixtures remain confined to the issuer's origin.
    if issuer.scheme() == "http" && issuer.origin() != target.origin() {
        return Err(unavailable());
    }
    Ok(target)
}
fn client() -> AppResult<&'static reqwest::Client> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .pool_max_idle_per_host(8)
        .build()
        .map_err(|_| unavailable())?;
    let _ = CLIENT.set(client);
    CLIENT.get().ok_or_else(unavailable)
}
static CONCURRENCY: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(32);

async fn json(request: reqwest::RequestBuilder, missing: bool) -> AppResult<Option<Value>> {
    let _permit = tokio::time::timeout(Duration::from_secs(5), CONCURRENCY.acquire())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    let mut response = request
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| unavailable())?;
    if missing && matches!(response.status().as_u16(), 404 | 405) {
        return Ok(None);
    }
    let status = response.status();
    if status.as_u16() != 200 && !matches!(status.as_u16(), 400 | 401 | 403) {
        return Err(unavailable());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if bytes.len() + chunk.len() > 65536 {
            return Err(unavailable());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    if !value.is_object() {
        return Err(unavailable());
    }
    if !status.is_success() {
        if value["error"].as_str() == Some("invalid_grant") {
            return Err(super::invalid_grant());
        }
        return Err(denied());
    }
    Ok(Some(value))
}
pub(super) async fn issuer(issuer: &str) -> AppResult<Metadata> {
    let base = url(issuer, true)?;
    let origin = base.origin().ascii_serialization();
    let path = base.path().trim_end_matches('/');
    for candidate in [
        format!("{origin}/.well-known/oauth-authorization-server{path}"),
        format!(
            "{}/.well-known/openid-configuration",
            issuer.trim_end_matches('/')
        ),
    ] {
        if let Some(value) = json(client()?.get(endpoint(issuer, &candidate)?), true).await? {
            let metadata: Metadata = serde_json::from_value(value).map_err(|_| unavailable())?;
            if metadata.issuer != issuer {
                return Err(denied());
            }
            endpoint(issuer, &metadata.token_endpoint)?;
            if let Some(value) = &metadata.authorization_endpoint {
                endpoint(issuer, value)?;
            }
            if let Some(value) = &metadata.jwks_uri {
                endpoint(issuer, value)?;
            }
            return Ok(metadata);
        }
    }
    Err(unavailable())
}
pub(super) async fn resource(
    config: &super::super::McpConfiguration,
) -> AppResult<(Metadata, String)> {
    let super::super::McpAuthentication::Oauth {
        issuer: pinned,
        scopes,
        ..
    } = &config.authentication
    else {
        return Err(denied());
    };
    let target = url(&config.url, config.allow_insecure_http)?;
    let issuer_url = url(pinned, config.allow_insecure_http)?;
    let permit = tokio::time::timeout(Duration::from_secs(5), CONCURRENCY.acquire())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    let response=client()?.post(target.clone()).header("Accept","application/json, text/event-stream")
        .json(&serde_json::json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"Fred","version":"1"}}}))
        .send().await.map_err(|_| unavailable())?;
    let challenge = response
        .headers()
        .get("www-authenticate")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let parameter = |name: &str| -> Option<String> {
        let prefix = format!("{name}=\"");
        challenge
            .split(&prefix)
            .nth(1)
            .and_then(|s| s.split('"').next())
            .map(str::to_owned)
    };
    let mut candidates = Vec::new();
    if let Some(candidate) = parameter("resource_metadata") {
        let candidate = url(&candidate, config.allow_insecure_http)?;
        if candidate.origin() != target.origin() && candidate.origin() != issuer_url.origin() {
            return Err(denied());
        }
        candidates.push(candidate.to_string());
    }
    let challenged_scope = parameter("scope");
    drop(response);
    drop(permit);
    candidates.push(format!(
        "{}/.well-known/oauth-protected-resource{}",
        target.origin().ascii_serialization(),
        target.path().trim_end_matches('/')
    ));
    candidates.push(format!(
        "{}/.well-known/oauth-protected-resource",
        target.origin().ascii_serialization()
    ));
    for candidate in candidates {
        if let Some(value) = json(
            client()?.get(url(&candidate, config.allow_insecure_http)?),
            true,
        )
        .await?
        {
            if value["resource"].as_str() != Some(config.url.as_str())
                || !value["authorization_servers"]
                    .as_array()
                    .is_some_and(|values| {
                        values.iter().any(|v| {
                            v.as_str().is_some_and(|s| {
                                s.trim_end_matches('/') == pinned.trim_end_matches('/')
                            })
                        })
                    })
            {
                return Err(denied());
            }
            let scope = if !scopes.is_empty() {
                scopes.join(" ")
            } else {
                challenged_scope.unwrap_or_else(|| {
                    value["scopes_supported"]
                        .as_array()
                        .map(|v| {
                            v.iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .unwrap_or_default()
                })
            };
            return Ok((issuer(pinned).await?, scope));
        }
    }
    Err(unavailable())
}
pub(super) struct Authorization<'a> {
    pub client: &'a str,
    pub callback: &'a str,
    pub state: &'a str,
    pub verifier: &'a str,
    pub scope: &'a str,
    pub resource: Option<&'a str>,
    pub nonce: Option<&'a str>,
}
pub(super) fn authorization(metadata: &Metadata, request: Authorization<'_>) -> AppResult<String> {
    let Authorization {
        client,
        callback,
        state,
        verifier,
        scope,
        resource,
        nonce,
    } = request;
    if !metadata
        .code_challenge_methods_supported
        .iter()
        .any(|s| s == "S256")
    {
        return Err(unavailable());
    }
    let mut target = endpoint(
        &metadata.issuer,
        metadata
            .authorization_endpoint
            .as_deref()
            .ok_or_else(unavailable)?,
    )?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    {
        let mut query = target.query_pairs_mut();
        query.extend_pairs([
            ("response_type", "code"),
            ("client_id", client),
            ("redirect_uri", callback),
            ("state", state),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ]);
        if !scope.is_empty() {
            query.append_pair("scope", scope);
        }
        if scope.split_whitespace().any(|s| s == "offline_access") {
            query.append_pair("prompt", "consent");
        }
        if let Some(resource) = resource {
            query.append_pair("resource", resource);
        }
        if let Some(nonce) = nonce {
            query.append_pair("nonce", nonce);
        }
    }
    Ok(target.into())
}
pub(super) async fn exchange(
    metadata: &Metadata,
    client_id: &str,
    secret: Option<&str>,
    mut params: Vec<(&str, String)>,
) -> AppResult<TokenReply> {
    let mut request = client()?.post(endpoint(&metadata.issuer, &metadata.token_endpoint)?);
    if let Some(secret) = secret {
        if metadata
            .token_endpoint_auth_methods_supported
            .iter()
            .any(|s| s == "client_secret_basic")
        {
            fn encoded(value: &str) -> String {
                reqwest::Url::parse_with_params("https://localhost", [("", value)])
                    .ok()
                    .and_then(|v| v.query().map(|s| s[1..].to_string()))
                    .unwrap_or_default()
            }
            request = request.basic_auth(encoded(client_id), Some(encoded(secret)));
        } else if metadata
            .token_endpoint_auth_methods_supported
            .iter()
            .any(|s| s == "client_secret_post")
        {
            params.push(("client_id", client_id.into()));
            params.push(("client_secret", secret.into()));
        } else {
            return Err(unavailable());
        }
    } else {
        params.push(("client_id", client_id.into()));
    }
    let reply: TokenReply = serde_json::from_value(
        json(request.form(&params), false)
            .await?
            .ok_or_else(unavailable)?,
    )
    .map_err(|_| unavailable())?;
    if reply.access_token.is_empty()
        || reply.access_token.len() > 32768
        || reply.expires_in.is_some_and(|v| v <= 0 || v > 31536000)
    {
        return Err(unavailable());
    }
    Ok(reply)
}
pub(super) async fn identity(
    metadata: &Metadata,
    token: &str,
    audience: &str,
    nonce: Option<&str>,
) -> AppResult<Value> {
    use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
    let value = json(
        client()?.get(endpoint(
            &metadata.issuer,
            metadata.jwks_uri.as_deref().ok_or_else(unavailable)?,
        )?),
        false,
    )
    .await?
    .ok_or_else(unavailable)?;
    let keys: JwkSet = serde_json::from_value(value).map_err(|_| unavailable())?;
    let header = decode_header(token).map_err(|_| denied())?;
    if !matches!(
        header.alg,
        Algorithm::RS256
            | Algorithm::RS384
            | Algorithm::RS512
            | Algorithm::PS256
            | Algorithm::ES256
            | Algorithm::ES384
    ) {
        return Err(denied());
    }
    let matching: Vec<_> = keys
        .keys
        .iter()
        .filter(|k| k.common.key_id == header.kid && header.kid.is_some())
        .collect();
    if matching.len() != 1 {
        return Err(denied());
    }
    let common = &matching[0].common;
    if common
        .public_key_use
        .as_ref()
        .is_some_and(|usage| *usage != jsonwebtoken::jwk::PublicKeyUse::Signature)
        || common
            .key_operations
            .as_ref()
            .is_some_and(|ops| !ops.contains(&jsonwebtoken::jwk::KeyOperations::Verify))
        || common
            .key_algorithm
            .as_ref()
            .is_some_and(|algorithm| algorithm.to_string() != format!("{:?}", header.alg))
    {
        return Err(denied());
    }
    let key = DecodingKey::from_jwk(matching[0]).map_err(|_| denied())?;
    let mut validation = Validation::new(header.alg);
    validation.set_issuer(&[metadata.issuer.as_str()]);
    validation.set_audience(&[audience]);
    validation.set_required_spec_claims(&["iss", "aud", "iat", "exp", "sub"]);
    validation.leeway = 0;
    let claims = decode::<Value>(token, &key, &validation)
        .map_err(|_| denied())?
        .claims;
    if claims
        .get("azp")
        .is_some_and(|v| v.as_str() != Some(audience))
        || claims["aud"].as_array().is_some_and(|v| v.len() > 1)
            && claims["azp"].as_str() != Some(audience)
        || nonce.is_some_and(|nonce| claims["nonce"].as_str() != Some(nonce))
        || claims["iat"]
            .as_i64()
            .is_none_or(|iat| iat > chrono::Utc::now().timestamp())
        || claims["sub"].as_str().is_none_or(str::is_empty)
    {
        return Err(denied());
    }
    Ok(claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_https_metadata_accepts_google_endpoint_origins_but_local_http_stays_local() {
        assert!(
            endpoint(
                "https://accounts.google.com",
                "https://oauth2.googleapis.com/token"
            )
            .is_ok()
        );
        assert!(
            endpoint(
                "https://accounts.google.com",
                "https://www.googleapis.com/oauth2/v3/certs"
            )
            .is_ok()
        );
        assert!(endpoint("http://localhost:9000", "http://localhost:9001/token").is_err());
        assert!(endpoint("https://accounts.google.com", "http://127.0.0.1/token").is_err());
    }

    #[tokio::test]
    async fn metadata_responses_are_bounded_and_redirects_never_followed() {
        use axum::{Router, http::StatusCode, routing::get};
        for oversized in [false, true] {
            let app = Router::new()
                .route(
                    "/.well-known/oauth-authorization-server",
                    get(move || async move {
                        if oversized {
                            (
                                StatusCode::OK,
                                [("location", "/unexpected")],
                                "x".repeat(65537),
                            )
                        } else {
                            (
                                StatusCode::FOUND,
                                [("location", "/unexpected")],
                                String::new(),
                            )
                        }
                    }),
                )
                .route(
                    "/unexpected",
                    get(|| async {
                        panic!("OAuth redirect was followed");
                        #[allow(unreachable_code)]
                        ""
                    }),
                );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            assert!(issuer(&base).await.is_err());
            task.abort();
        }
    }
}
