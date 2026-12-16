// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use crate::{
    api::AppState,
    mcp_connections::{Connection, McpAuthentication, McpConfiguration},
};
use axum::{
    Json, Router,
    extract::{Form, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration, Utc};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use rsa::{RsaPrivateKey, pkcs1::EncodeRsaPrivateKey, rand_core::OsRng, traits::PublicKeyParts};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use tokio::sync::Mutex;
use tower::ServiceExt;

use crate::test_database as database;
#[derive(Clone)]
struct Provider {
    base: String,
    key: Arc<EncodingKey>,
    jwks: Value,
    exchanges: Arc<Mutex<Vec<BTreeMap<String, String>>>>,
    codes: Arc<Mutex<BTreeMap<String, BTreeMap<String, String>>>>,
    refresh_gate: Arc<Mutex<Option<Arc<Gate>>>>,
    resource_failures: Arc<Mutex<BTreeMap<String, StatusCode>>>,
}
#[derive(Default)]
struct Gate {
    entered: tokio::sync::Notify,
    release: tokio::sync::Notify,
}
struct Fixture {
    provider: Provider,
    task: tokio::task::JoinHandle<()>,
    state: AppState,
    organization: Uuid,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Provider {
    fn sign(&self, claims: Value) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some("fixture".into());
        jsonwebtoken::encode(&header, &claims, &self.key).unwrap()
    }
    fn user_token(&self, person: &str) -> String {
        self.sign(json!({"sub":person,"preferred_username":person,"iss":format!("{}/workforce",self.base),"aud":"app","iat":Utc::now().timestamp(),"exp":Utc::now().timestamp()+300}))
    }
    fn id_token(&self, person: &str, nonce: Option<&str>, aud: &str) -> String {
        self.sign(json!({"sub":person,"iss":format!("{}/workforce",self.base),"aud":aud,"azp":aud,"nonce":nonce,"iat":Utc::now().timestamp(),"exp":Utc::now().timestamp()+300}))
    }
}
async fn metadata(State(p): State<Provider>, Path(realm): Path<String>) -> Json<Value> {
    Json(
        json!({"issuer":format!("{}/{realm}",p.base),"authorization_endpoint":format!("{}/{realm}/authorize",p.base),"token_endpoint":format!("{}/{realm}/token",p.base),"jwks_uri":format!("{}/jwks",p.base),"code_challenge_methods_supported":["S256"],"authorization_response_iss_parameter_supported":true,"scopes_supported":["openid","tools","offline_access"],"token_endpoint_auth_methods_supported":["client_secret_basic"],"authorization_grant_profiles_supported":[protocol::ID_JAG_PROFILE]}),
    )
}
async fn authorize(
    State(p): State<Provider>,
    Path(realm): Path<String>,
    Query(mut query): Query<BTreeMap<String, String>>,
) -> Response {
    assert_eq!(query["code_challenge_method"], "S256");
    let code = Uuid::new_v4().to_string();
    let mut callback = reqwest::Url::parse(&query["redirect_uri"]).unwrap();
    callback.query_pairs_mut().extend_pairs([
        ("state", query["state"].as_str()),
        ("code", code.as_str()),
        ("iss", format!("{}/{realm}", p.base).as_str()),
    ]);
    query.insert("realm".into(), realm);
    p.codes.lock().await.insert(code, query);
    Redirect::to(callback.as_str()).into_response()
}
async fn token(
    State(p): State<Provider>,
    Path(realm): Path<String>,
    headers: HeaderMap,
    Form(form): Form<BTreeMap<String, String>>,
) -> Response {
    assert!(!headers.keys().any(|k| k.as_str().starts_with("x-fred-")));
    assert!(
        !headers
            .get("authorization")
            .is_some_and(|v| v.as_bytes().starts_with(b"Bearer "))
    );
    p.exchanges.lock().await.push(form.clone());
    let grant = form["grant_type"].as_str();
    if matches!(grant, "refresh_token" | protocol::TOKEN_EXCHANGE)
        && let Some(gate) = p.refresh_gate.lock().await.take()
    {
        gate.entered.notify_one();
        gate.release.notified().await;
    }
    let (person, resource, nonce, client) = match grant {
        "authorization_code" => {
            let query = p.codes.lock().await.remove(&form["code"]).unwrap();
            assert_eq!(query["realm"], realm);
            assert_eq!(query["redirect_uri"], form["redirect_uri"]);
            assert_eq!(
                query["code_challenge"],
                URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes()))
            );
            let person = query.get("login_hint").cloned().unwrap_or("alice".into());
            let resource = query.get("resource").cloned().unwrap_or_default();
            if realm == "resource" {
                assert_eq!(form["resource"], resource);
            }
            (
                person,
                resource,
                query.get("nonce").cloned(),
                query["client_id"].clone(),
            )
        }
        "refresh_token" => {
            let pieces: Vec<_> = form["refresh_token"].split('|').collect();
            (pieces[0].into(), pieces[1].into(), None, pieces[2].into())
        }
        protocol::TOKEN_EXCHANGE => {
            if let Some(status) = p.resource_failures.lock().await.get(&form["resource"]) {
                return (*status,Json(json!({"error":if status.is_server_error() {"temporarily_unavailable"} else {"access_denied"}}))).into_response();
            }
            assert_eq!(realm, "workforce");
            assert_eq!(form["requested_token_type"], protocol::ID_JAG_TYPE);
            assert_eq!(form["audience"], format!("{}/resource", p.base));
            assert_eq!(
                form["subject_token_type"],
                "urn:ietf:params:oauth:token-type:id_token"
            );
            let body = form["subject_token"].split('.').nth(1).unwrap();
            let claims: Value =
                serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).unwrap()).unwrap();
            return Json(json!({"access_token":format!("{}|{}",claims["sub"].as_str().unwrap(),form["resource"]),"token_type":"N_A","issued_token_type":protocol::ID_JAG_TYPE})).into_response();
        }
        protocol::JWT_BEARER => {
            assert_eq!(realm, "resource");
            let (person, resource) = form["assertion"].split_once('|').unwrap();
            (
                person.into(),
                resource.into(),
                None,
                "resource-client".into(),
            )
        }
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":"invalid_grant"})),
            )
                .into_response();
        }
    };
    if realm == "workforce" {
        assert!(headers.get("authorization").is_some());
        Json(json!({"access_token":"workforce-unused","token_type":"Bearer","id_token":p.id_token(&person,nonce.as_deref(),&client),"refresh_token":format!("{person}|{resource}|{client}"),"expires_in":300})).into_response()
    } else {
        Json(json!({"access_token":format!("{person}|{resource}|{}",Uuid::new_v4()),"token_type":"Bearer","refresh_token":format!("{person}|{resource}|{client}"),"expires_in":300})).into_response()
    }
}
async fn resource(State(p): State<Provider>, Path(name): Path<String>) -> Json<Value> {
    Json(
        json!({"resource":format!("{}/mcp/{name}",p.base),"authorization_servers":[format!("{}/resource",p.base)],"scopes_supported":["tools"]}),
    )
}
async fn mcp(
    State(p): State<Provider>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let Some(token) = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    else {
        return (StatusCode::UNAUTHORIZED,[("www-authenticate",format!("Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp/{name}\"",p.base))]).into_response();
    };
    assert!(token.contains(&format!("{}/mcp/{name}", p.base)));
    let id = body["id"].clone();
    match body["method"].as_str().unwrap_or_default() {
        "initialize"=>Json(json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}})).into_response(),
        "notifications/initialized"=>StatusCode::ACCEPTED.into_response(),
        "tools/list"=>{
            let mut tools=vec![json!({"name":"search","inputSchema":{"type":"object"}})];
            if token.starts_with("alice|") {tools.push(json!({"name":"write","inputSchema":{"type":"object"}}));}
            Json(json!({"jsonrpc":"2.0","id":id,"result":{"tools":tools}})).into_response()
        },
        _=>StatusCode::BAD_REQUEST.into_response(),
    }
}
impl Fixture {
    async fn new() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let private = RsaPrivateKey::new(&mut OsRng, 2048).unwrap();
        let public = private.to_public_key();
        let provider = Provider {
            base: format!("http://{}", listener.local_addr().unwrap()),
            key: Arc::new(EncodingKey::from_rsa_der(
                private.to_pkcs1_der().unwrap().as_bytes(),
            )),
            jwks: json!({"keys":[{"kty":"RSA","alg":"RS256","use":"sig","kid":"fixture","n":URL_SAFE_NO_PAD.encode(public.n().to_bytes_be()),"e":URL_SAFE_NO_PAD.encode(public.e().to_bytes_be())}]}),
            exchanges: Default::default(),
            codes: Default::default(),
            refresh_gate: Default::default(),
            resource_failures: Default::default(),
        };
        let app = Router::new()
            .route(
                "/.well-known/oauth-authorization-server/{realm}",
                get(metadata),
            )
            .route("/{realm}/authorize", get(authorize))
            .route("/{realm}/token", post(token))
            .route(
                "/jwks",
                get(|State(p): State<Provider>| async move { Json(p.jwks) }),
            )
            .route(
                "/.well-known/oauth-protected-resource/mcp/{name}",
                get(resource),
            )
            .route("/mcp/{name}", post(mcp))
            .with_state(provider.clone());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut configuration: crate::config::Configuration =
            serde_yaml_ng::from_str(include_str!("../../../config/configuration.yaml")).unwrap();
        configuration.security.user.realm_url = format!("{}/workforce", provider.base);
        configuration.security.user.jwks_url = Some(format!("{}/jwks", provider.base));
        configuration.security.m2m = None;
        configuration.security.delegation.accept_delegated_calls = true;
        configuration.security.delegation.service_accounts_only = true;
        let auth = crate::auth::Authenticator::start(configuration.security().unwrap())
            .await
            .unwrap();
        let pool = database::database().await;
        let organization = Uuid::new_v4();
        sqlx::query(
            "insert into space(id,kind,name,organization_id) values($1,'organization','OAuth',$1)",
        )
        .bind(organization)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'alice','member'),($1,'alice','owner')").bind(organization).execute(&pool).await.unwrap();
        crate::bootstrap::grant_root(&pool, "root").await.unwrap();
        let settings = OAuthSettings {
            public_base_url: "http://localhost:9000/cp".into(),
            clients: vec![],
            workforce: Some(WorkforceClient {
                issuer: format!("{}/workforce", provider.base),
                client_id: "workforce-client".into(),
                secret_env: "MCP_OAUTH_TEST_SECRET".into(),
            }),
        };
        let state = AppState {
            agent_catalog: crate::agents::PlatformConfig {
                mcp_oauth: Some(settings),
                ..Default::default()
            },
            auth: Arc::new(auth),
            pool,
            onboarding: Default::default(),
            lifecycle: Default::default(),
            directory: None,
            content: None,
            processing: None,
        };
        Self {
            provider,
            task,
            state,
            organization,
        }
    }
    async fn connection(&mut self, name: &str, flow: OAuthFlow) -> Connection {
        let id = Uuid::new_v4();
        let config = McpConfiguration {
            url: format!("{}/mcp/{name}", self.provider.base),
            authentication: McpAuthentication::Oauth {
                flow,
                issuer: format!("{}/resource", self.provider.base),
                client_id: "resource-client".into(),
                scopes: vec!["tools".into()],
                credential_binding: (flow == OAuthFlow::IdJag).then(|| name.into()),
            },
            allow_insecure_http: true,
        };
        if flow == OAuthFlow::IdJag {
            self.state
                .agent_catalog
                .mcp_oauth
                .as_mut()
                .unwrap()
                .clients
                .push(OAuthClientBinding {
                    space_id: self.organization,
                    credential_binding: name.into(),
                    resource: config.url.clone(),
                    issuer: format!("{}/resource", self.provider.base),
                    client_id: "resource-client".into(),
                    secret_env: "MCP_OAUTH_TEST_SECRET".into(),
                });
        }
        sqlx::query("insert into mcp_connection(id,space_id,logical_name,display_name,description,configuration,updated_by) values($1,$2,$3,$3,'OAuth fixture',$4,'alice')").bind(id).bind(self.organization).bind(name).bind(sqlx::types::Json(config)).execute(&self.state.pool).await.unwrap();
        super::super::store::get(&self.state.pool, self.organization, id)
            .await
            .unwrap()
    }
    async fn user(&self, person: &str) -> crate::auth::CurrentUser {
        self.state
            .auth
            .authenticate(Some(&self.provider.user_token(person)))
            .await
            .unwrap()
    }
    async fn pending(&self, c: &Connection, person: &str) -> (String, String, String, String) {
        let (url, state, cookie) = service::start(
            &self.state,
            c,
            &self.user(person).await,
            "/chat#mcp-oauth-complete",
        )
        .await
        .unwrap();
        let mut url = reqwest::Url::parse(&url).unwrap();
        url.query_pairs_mut().append_pair("login_hint", person);
        let response = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap();
        let callback =
            reqwest::Url::parse(response.headers()["location"].to_str().unwrap()).unwrap();
        let values: BTreeMap<_, _> = callback.query_pairs().into_owned().collect();
        (state, cookie, values["code"].clone(), values["iss"].clone())
    }
    async fn connect(&self, c: &Connection, person: &str) {
        let (state, cookie, code, issuer) = self.pending(c, person).await;
        assert_eq!(
            service::finish(
                &self.state.clone(),
                &state,
                &cookie,
                Some(&code),
                Some(&issuer)
            )
            .await
            .unwrap(),
            "http://localhost:9000/chat#mcp-oauth-complete"
        );
    }
    async fn reference(&self, c: &Connection, person: &str) -> OAuthGrantReference {
        store::admit(&mut self.state.pool.acquire().await.unwrap(), c, person)
            .await
            .unwrap()
            .unwrap()
    }
    async fn expire(&self, c: &Connection, person: &str) {
        let record = store::resource(&self.state.pool, c, person, None)
            .await
            .unwrap();
        let aad = store::resource_aad(person, c, record.id);
        let mut grant = store::grant(&record, &aad).unwrap().unwrap();
        grant.expires_at = Utc::now() - Duration::seconds(1);
        store::replace(
            &mut self.state.pool.acquire().await.unwrap(),
            store::Owner::Resource,
            record.id,
            None,
            Some(store::seal(&aad, &grant).unwrap()),
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn personal_oauth_callbacks_refresh_and_private_binding_lifecycle() {
    let mut f = Fixture::new().await;
    let c = f.connection("personal", OAuthFlow::AuthorizationCode).await;
    let (state, cookie, code, issuer) = f.pending(&c, "alice").await;
    assert!(
        service::finish(
            &f.state,
            &state,
            "different-browser",
            Some(&code),
            Some(&issuer)
        )
        .await
        .is_err()
    );
    service::finish(
        &f.state.clone(),
        &state,
        &cookie,
        Some(&code),
        Some(&issuer),
    )
    .await
    .unwrap();
    assert!(
        service::finish(&f.state, &state, &cookie, Some(&code), Some(&issuer))
            .await
            .is_err()
    );
    let reference = f.reference(&c, "alice").await;
    let (first, _) = service::access_token(&f.state, &c, "alice", Some(&reference), None)
        .await
        .unwrap();
    assert!(first.starts_with("alice|"));
    assert!(
        service::access_token(&f.state, &c, "bob", Some(&reference), None)
            .await
            .is_err()
    );
    f.connect(&c, "bob").await;
    let (bob, _) = service::access_token(&f.state, &c, "bob", None, None)
        .await
        .unwrap();
    assert!(bob.starts_with("bob|") && bob != first);
    let alice_tools = super::super::discovery::discover_with_token(
        f.organization,
        &c.configuration,
        &[],
        Some(first.clone()),
    )
    .await
    .unwrap();
    let bob_tools = super::super::discovery::discover_with_token(
        f.organization,
        &c.configuration,
        &[],
        Some(bob),
    )
    .await
    .unwrap();
    assert_eq!(alice_tools.len(), 2);
    assert_eq!(bob_tools.len(), 1);
    let before = f.provider.exchanges.lock().await.len();
    f.expire(&c, "alice").await;
    let (left, right) = tokio::join!(
        service::access_token(&f.state, &c, "alice", Some(&reference), None),
        service::access_token(&f.state, &c, "alice", Some(&reference), None)
    );
    let refreshed = left.unwrap().0;
    assert_eq!(refreshed, right.unwrap().0);
    assert_ne!(refreshed, first);
    assert_eq!(f.provider.exchanges.lock().await.len(), before + 1);
    let forced = service::access_token(&f.state, &c, "alice", Some(&reference), Some(&refreshed))
        .await
        .unwrap()
        .0;
    assert_ne!(forced, refreshed);
    assert_eq!(
        service::access_token(&f.state, &c, "alice", Some(&reference), Some(&refreshed))
            .await
            .unwrap()
            .0,
        forced
    );
    let record = store::resource(&f.state.pool, &c, "alice", None)
        .await
        .unwrap();
    assert!(!String::from_utf8_lossy(&record.encrypted_payload.unwrap()).contains("alice"));
    let mut tx = f.state.pool.begin().await.unwrap();
    store::disconnect(&mut tx, &c, "alice").await.unwrap();
    tx.commit().await.unwrap();
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reference), None)
            .await
            .is_err()
    );
    assert!(service::connected(&f.state, &c, "bob").await);
    f.connect(&c, "alice").await;
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reference), None)
            .await
            .is_err()
    );
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn workforce_id_jag_isolates_two_people_and_two_resources() {
    let mut f = Fixture::new().await;
    let first = f.connection("first", OAuthFlow::IdJag).await;
    let second = f.connection("second", OAuthFlow::IdJag).await;
    for person in ["alice", "bob"] {
        f.connect(&first, person).await;
        f.connect(&second, person).await;
        let a = service::access_token(&f.state, &first, person, None, None)
            .await
            .unwrap()
            .0;
        let b = service::access_token(&f.state, &second, person, None, None)
            .await
            .unwrap()
            .0;
        assert!(a.starts_with(&format!("{person}|")) && b.starts_with(&format!("{person}|")));
        assert!(a.contains("/mcp/first|") && b.contains("/mcp/second|"));
        assert_ne!(a, b);
    }
    let sessions: i64 = sqlx::query_scalar("select count(*) from mcp_oauth_workforce_session")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(sessions, 2);
    let exchanges = f.provider.exchanges.lock().await;
    assert_eq!(
        exchanges
            .iter()
            .filter(|v| v["grant_type"] == protocol::TOKEN_EXCHANGE)
            .count(),
        4
    );
    assert_eq!(
        exchanges
            .iter()
            .filter(|v| v["grant_type"] == protocol::JWT_BEARER)
            .count(),
        4
    );
    drop(exchanges);
    let mut tx = f.state.pool.begin().await.unwrap();
    store::disconnect(&mut tx, &first, "alice").await.unwrap();
    tx.commit().await.unwrap();
    assert!(!service::connected(&f.state, &first, "alice").await);
    assert!(service::connected(&f.state, &second, "alice").await);
    assert!(service::connected(&f.state, &first, "bob").await);
    let mut tx = f.state.pool.begin().await.unwrap();
    store::purge_subject(&mut tx, "alice").await.unwrap();
    tx.commit().await.unwrap();
    assert!(!service::connected(&f.state, &second, "alice").await);
    assert!(service::connected(&f.state, &first, "bob").await);
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn refresh_disconnect_and_configuration_change_cannot_resurrect_grants() {
    let mut f = Fixture::new().await;
    let c = f.connection("races", OAuthFlow::AuthorizationCode).await;
    f.connect(&c, "alice").await;
    f.expire(&c, "alice").await;
    let gate = Arc::new(Gate::default());
    *f.provider.refresh_gate.lock().await = Some(gate.clone());
    let state = f.state.clone();
    let connection = c.clone();
    let refresh = tokio::spawn(async move {
        service::access_token(&state, &connection, "alice", None, None).await
    });
    gate.entered.notified().await;
    let mut tx = f.state.pool.begin().await.unwrap();
    store::disconnect(&mut tx, &c, "alice").await.unwrap();
    tx.commit().await.unwrap();
    gate.release.notify_one();
    assert!(refresh.await.unwrap().is_err());
    assert!(!service::connected(&f.state, &c, "alice").await);
    let (state, cookie, code, issuer) = f.pending(&c, "alice").await;
    let mut tx = f.state.pool.begin().await.unwrap();
    store::invalidate(&mut tx, c.id).await.unwrap();
    sqlx::query("update mcp_connection set configuration_id=gen_random_uuid() where id=$1")
        .bind(c.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(
        service::finish(&f.state, &state, &cookie, Some(&code), Some(&issuer))
            .await
            .is_err()
    );
    let updated = super::super::store::get(&f.state.pool, f.organization, c.id)
        .await
        .unwrap();
    f.connect(&updated, "alice").await;
    sqlx::query("delete from mcp_connection where id=$1")
        .bind(c.id)
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from mcp_oauth_grant")
            .fetch_one(&f.state.pool)
            .await
            .unwrap(),
        0
    );
}

async fn call(
    f: &Fixture,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: Value,
    cookie: Option<&str>,
) -> (StatusCode, HeaderMap, Value) {
    let mut request = axum::http::Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if let Some(token) = token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    if let Some(cookie) = cookie {
        request = request.header("cookie", cookie);
    }
    let request = request
        .body(axum::body::Body::from(if body.is_null() {
            String::new()
        } else {
            body.to_string()
        }))
        .unwrap();
    let response = crate::api::routes(f.state.clone())
        .oneshot(request)
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (
        status,
        headers,
        serde_json::from_slice(&bytes).unwrap_or_else(|_| json!(String::from_utf8_lossy(&bytes))),
    )
}
#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn administrator_connects_before_publication_and_private_credentials_never_reach_browser() {
    let mut f = Fixture::new().await;
    let c = f.connection("admin", OAuthFlow::AuthorizationCode).await;
    let token = f.provider.user_token("alice");
    let list = format!("/spaces/{}/mcp-oauth/connections", f.organization);
    let (status, _, view) = call(&f, Some(&token), "GET", &list, Value::Null, None).await;
    assert_eq!(status, 200, "{view}");
    assert_eq!(view[0]["connected"], false);
    let path = format!("{list}/{}", c.id);
    let (status, headers, body) = call(
        &f,
        Some(&token),
        "POST",
        &path,
        json!({"return_path":"/chat#mcp-oauth-complete"}),
        None,
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let cookie = headers["set-cookie"].to_str().unwrap();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"));
    let url = reqwest::Url::parse(body["authorization_url"].as_str().unwrap()).unwrap();
    let provider = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
        .get(url)
        .send()
        .await
        .unwrap();
    let callback = reqwest::Url::parse(provider.headers()["location"].to_str().unwrap()).unwrap();
    let callback = format!("/mcp-oauth/callback?{}", callback.query().unwrap());
    // The public callback still requires its browser-bound secret, and never
    // reflects the provider's error description or authorization code.
    let (status, headers, body) = call(&f, None, "GET", &callback, Value::Null, None).await;
    assert_eq!(status, 400);
    assert_eq!(headers["content-type"], "application/json");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(body["code"], "invalid_request");
    assert_eq!(body.as_object().unwrap().len(), 2);
    let (status, _, body) = call(
        &f,
        None,
        "GET",
        "/mcp-oauth/callback?state=bad&error=access_denied&error_description=provider-secret",
        Value::Null,
        None,
    )
    .await;
    assert_eq!(status, 400);
    assert!(!body.to_string().contains("provider-secret"));
    let (status, headers, body) = call(
        &f,
        None,
        "GET",
        &callback,
        Value::Null,
        Some(cookie.split(';').next().unwrap()),
    )
    .await;
    assert_eq!(status, 303, "{body}");
    assert_eq!(
        headers["location"],
        "http://localhost:9000/chat#mcp-oauth-complete"
    );
    assert_eq!(headers["cache-control"], "no-store");
    let (status, headers, body) = call(
        &f,
        None,
        "GET",
        &callback,
        Value::Null,
        Some(cookie.split(';').next().unwrap()),
    )
    .await;
    assert_eq!(status, 400, "callback replay must fail");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(body["code"], "invalid_request");
    let (status, _, view) = call(&f, Some(&token), "GET", &list, Value::Null, None).await;
    assert_eq!(status, 200);
    assert_eq!(view[0]["connected"], true);
    assert!(!view.to_string().contains("grant_id"));
    assert!(!view.to_string().contains("access_token"));
    let test = format!("/spaces/{}/mcp-connections/{}/test", f.organization, c.id);
    let (status, _, view) = call(
        &f,
        Some(&token),
        "POST",
        &test,
        json!({"expected_revision":1}),
        None,
    )
    .await;
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["observed_by"], "alice");
    assert_eq!(view["observed_tools"].as_array().unwrap().len(), 2);
    let publish = format!(
        "/spaces/{}/mcp-connections/{}/publish",
        f.organization, c.id
    );
    let (status, _, view) = call(
        &f,
        Some(&token),
        "POST",
        &publish,
        json!({"expected_revision":1,"expected_checked_at":view["checked_at"]}),
        None,
    )
    .await;
    assert_eq!(status, 200, "{view}");
    let update = format!("/spaces/{}/mcp-connections/{}", f.organization, c.id);
    let (status,_,view)=call(&f,Some(&token),"PUT",&update,json!({"expected_revision":view["revision"],"display_name":"New label","description":"","configuration":view["configuration"],"enabled":true}),None).await;
    assert_eq!(status, 200, "{view}");
    let current = super::super::store::get(&f.state.pool, f.organization, c.id)
        .await
        .unwrap();
    assert_eq!(current.configuration_id, c.configuration_id);
    let selected = vec![current.capability_id()];
    let mut conn = f.state.pool.acquire().await.unwrap();
    let public =
        super::super::store::bindings(&mut conn, f.organization, &[], &selected, None, None)
            .await
            .unwrap();
    assert!(!serde_json::to_string(&public).unwrap().contains("grant_id"));
    let private = super::super::store::bindings(
        &mut conn,
        f.organization,
        &[],
        &selected,
        None,
        Some("alice"),
    )
    .await
    .unwrap();
    let private = serde_json::to_value(private).unwrap();
    assert!(private[0]["oauth_grant"]["grant_id"].is_string());
    drop(conn);
    let credential = format!(
        "/mcp-oauth/credentials/{}?person=alice&run=run-1&agent={}",
        c.id,
        Uuid::new_v4()
    );
    assert_eq!(
        call(
            &f,
            Some(&token),
            "POST",
            &credential,
            private[0]["oauth_grant"].clone(),
            None
        )
        .await
        .0,
        403
    );
    let now = Utc::now().timestamp();
    let worker=f.provider.sign(json!({"sub":"worker","preferred_username":"service-account-agentic","iss":format!("{}/workforce",f.provider.base),"aud":"fred-delegation","azp":"agentic","client_id":"agentic","resource_access":{"fred-delegation":{"roles":["delegation_caller"]}},"iat":now,"exp":now+300}));
    let (status, headers, reply) = call(
        &f,
        Some(&worker),
        "POST",
        &credential,
        private[0]["oauth_grant"].clone(),
        None,
    )
    .await;
    assert_eq!(status, 200, "{reply}");
    assert!(
        reply["access_token"]
            .as_str()
            .unwrap()
            .starts_with("alice|")
    );
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(
        call(
            &f,
            Some(&worker),
            "POST",
            &credential.replace("person=alice", "person=bob"),
            private[0]["oauth_grant"].clone(),
            None
        )
        .await
        .0,
        409
    );
    // Revoking a role affects subsequent admissions, not this admitted credential.
    sqlx::query(
        "delete from space_role_grant where space_id=$1 and subject='alice' and role='owner'",
    )
    .bind(f.organization)
    .execute(&f.state.pool)
    .await
    .unwrap();
    assert_eq!(
        call(
            &f,
            Some(&worker),
            "POST",
            &credential,
            private[0]["oauth_grant"].clone(),
            None
        )
        .await
        .0,
        200
    );
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'alice','owner')")
        .bind(f.organization)
        .execute(&f.state.pool)
        .await
        .unwrap();
    let mut config = view["configuration"].clone();
    config["authentication"]["scopes"] = json!(["other"]);
    let (status,_,view)=call(&f,Some(&token),"PUT",&update,json!({"expected_revision":view["revision"],"display_name":"New label","description":"","configuration":config,"enabled":true}),None).await;
    assert_eq!(status, 200, "{view}");
    assert!(!service::connected(&f.state, &c, "alice").await);
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn workforce_assertions_reject_wrong_identity_nonce_client_issuer_and_expiry() {
    let mut f = Fixture::new().await;
    let c = f.connection("identity", OAuthFlow::IdJag).await;
    let metadata = protocol::issuer(&format!("{}/workforce", f.provider.base))
        .await
        .unwrap();
    let good = f
        .provider
        .id_token("alice", Some("nonce"), "workforce-client");
    assert!(
        protocol::identity(&metadata, &good, "workforce-client", Some("nonce"))
            .await
            .is_ok()
    );
    for (token,audience,nonce) in [
        (good.clone(),"wrong-client",Some("nonce")),
        (good.clone(),"workforce-client",Some("wrong")),
        (f.provider.id_token("alice",Some("nonce"),"different"),"workforce-client",Some("nonce")),
        (f.provider.sign(json!({"sub":"alice","iss":metadata.issuer,"aud":["workforce-client","another"],"iat":Utc::now().timestamp(),"exp":Utc::now().timestamp()+300})),"workforce-client",None),
        (f.provider.sign(json!({"sub":"alice","iss":metadata.issuer,"aud":"workforce-client","azp":"another","iat":Utc::now().timestamp(),"exp":Utc::now().timestamp()+300})),"workforce-client",None),
        (f.provider.sign(json!({"sub":"alice","iss":"https://wrong.invalid","aud":"workforce-client","iat":Utc::now().timestamp(),"exp":Utc::now().timestamp()+300})),"workforce-client",None),
        (f.provider.sign(json!({"sub":"alice","iss":metadata.issuer,"aud":"workforce-client","iat":Utc::now().timestamp()-400,"exp":Utc::now().timestamp()-10})),"workforce-client",None),
    ] {assert!(protocol::identity(&metadata,&token,audience,nonce).await.is_err());}
    let (state, cookie, _, issuer) = f.pending(&c, "alice").await;
    // The provider authenticates Bob inside a callback initiated by Alice.
    let mut codes = f.provider.codes.lock().await;
    let (code, query) = codes.iter_mut().last().unwrap();
    query.insert("login_hint".into(), "bob".into());
    let code = code.clone();
    drop(codes);
    assert!(
        service::finish(&f.state, &state, &cookie, Some(&code), Some(&issuer))
            .await
            .is_err()
    );
}

#[test]
fn oauth_destinations_and_return_paths_are_confined() {
    for url in [
        "http://external.invalid/token",
        "https://user:password@example.test/token",
        "https://example.test/a#fragment",
        "https://example.test/\\bad",
    ] {
        assert!(protocol::url(url, true).is_err());
    }
    let cfg = OAuthSettings {
        public_base_url: "https://fred.example.test/cp".into(),
        clients: vec![],
        workforce: None,
    };
    for path in ["//evil.test", "https://evil.test", "/\\evil", "/\r\nheader"] {
        assert!(cfg.return_url(path).is_err());
    }
    assert_eq!(
        cfg.return_url("/chat#mcp-oauth-complete").unwrap(),
        "https://fred.example.test/chat#mcp-oauth-complete"
    );
}

#[test]
fn key_rotation_and_owner_aad_never_decrypt_retired_credentials() {
    use ring::aead;
    let aad = b"oauth purpose/person/org/connection/issuer/config";
    let key =
        aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &[255; 32]).unwrap());
    let mut bytes = b"old-refresh-token".to_vec();
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key([0; 12]),
        aead::Aad::from(aad),
        &mut bytes,
    )
    .unwrap();
    let envelope = [vec![0; 12], bytes].concat();
    assert!(crate::credential_cipher::open("MCP_OAUTH_ENCRYPTION_KEY", aad, envelope).is_none());
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn credential_storage_confines_organizations_and_purges_expired_callbacks_and_owners() {
    let mut f = Fixture::new().await;
    let c = f.connection("purge", OAuthFlow::IdJag).await;
    f.connect(&c, "alice").await;
    f.pending(&c, "bob").await;
    let foreign = Uuid::new_v4();
    sqlx::query(
        "insert into space(id,kind,name,organization_id) values($1,'organization','Other',$1)",
    )
    .bind(foreign)
    .execute(&f.state.pool)
    .await
    .unwrap();
    let forged=sqlx::query("insert into mcp_oauth_grant(organization_id,connection_id,configuration_id,person) values($1,$2,$3,'mallory')").bind(foreign).bind(c.id).bind(c.configuration_id).execute(&f.state.pool).await.unwrap_err();
    assert_eq!(
        forged.as_database_error().unwrap().code().as_deref(),
        Some("23503")
    );
    for reader in ["fred_runtime", "fred_kf", "fred_monitor"] {
        let allowed: bool = sqlx::query_scalar(
            "select has_table_privilege($1,'control_plane.mcp_oauth_grant','select')",
        )
        .bind(reader)
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
        assert!(!allowed);
    }
    let count: i64 = sqlx::query_scalar("select count(*) from mcp_oauth_callback")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    sqlx::query("update mcp_oauth_callback set expires_at=clock_timestamp()-interval '1 second'")
        .execute(&f.state.pool)
        .await
        .unwrap();
    store::expire(&f.state.pool, 1).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from mcp_oauth_callback")
            .fetch_one(&f.state.pool)
            .await
            .unwrap(),
        0
    );
    sqlx::query("delete from space where id=$1")
        .bind(f.organization)
        .execute(&f.state.pool)
        .await
        .unwrap();
    for table in [
        "mcp_oauth_callback",
        "mcp_oauth_grant",
        "mcp_oauth_workforce_session",
    ] {
        let count: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("select count(*) from {table}")))
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(count, 0);
    }
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn rejected_access_only_grant_is_invalidated_without_touching_other_people_or_reconnections()
{
    let mut f = Fixture::new().await;
    let c = f
        .connection("access-only", OAuthFlow::AuthorizationCode)
        .await;
    f.connect(&c, "alice").await;
    f.connect(&c, "bob").await;
    let reference = f.reference(&c, "alice").await;
    let record = store::resource(&f.state.pool, &c, "alice", None)
        .await
        .unwrap();
    let aad = store::resource_aad("alice", &c, record.id);
    let mut grant = store::grant(&record, &aad).unwrap().unwrap();
    let rejected = grant.access_token.clone().unwrap();
    grant.refresh_token = None;
    store::replace(
        &mut f.state.pool.acquire().await.unwrap(),
        store::Owner::Resource,
        record.id,
        None,
        Some(store::seal(&aad, &grant).unwrap()),
    )
    .await
    .unwrap();
    let error = service::access_token(&f.state, &c, "alice", Some(&reference), Some(&rejected))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        crate::error::AppError::Problem {
            code: "mcp_oauth_invalid_grant",
            ..
        }
    ));
    assert!(!service::connected(&f.state, &c, "alice").await);
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reference), None)
            .await
            .is_err()
    );
    assert!(service::connected(&f.state, &c, "bob").await);
    assert!(
        service::access_token(&f.state, &c, "bob", None, None)
            .await
            .is_ok()
    );
    // A holder of the rejected generation cannot clear a later browser reconnect.
    let empty = store::resource(&f.state.pool, &c, "alice", None)
        .await
        .unwrap();
    let lease = store::claim(&f.state.pool, store::Owner::Resource, empty.id, None)
        .await
        .unwrap()
        .unwrap();
    f.connect(&c, "alice").await;
    assert!(
        store::replace(
            &mut f.state.pool.acquire().await.unwrap(),
            store::Owner::Resource,
            empty.id,
            Some(lease),
            None
        )
        .await
        .is_err()
    );
    assert!(service::connected(&f.state, &c, "alice").await);
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reference), Some(&rejected))
            .await
            .is_err()
    );
    assert!(
        service::access_token(&f.state, &c, "alice", None, None)
            .await
            .is_ok()
    );
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn rejected_id_jag_token_is_not_reused_after_permanent_exchange_denial() {
    let mut f = Fixture::new().await;
    let c = f.connection("denied-resource", OAuthFlow::IdJag).await;
    let other = f.connection("available-resource", OAuthFlow::IdJag).await;
    f.connect(&c, "alice").await;
    f.connect(&other, "alice").await;
    f.connect(&c, "bob").await;
    let rejected = service::access_token(&f.state, &c, "alice", None, None)
        .await
        .unwrap()
        .0;
    let bob = service::access_token(&f.state, &c, "bob", None, None)
        .await
        .unwrap()
        .0;
    let other_token = service::access_token(&f.state, &other, "alice", None, None)
        .await
        .unwrap()
        .0;
    // A provider outage is retryable; it must not destroy the persisted grant.
    f.provider
        .resource_failures
        .lock()
        .await
        .insert(c.configuration.url.clone(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(matches!(
        service::access_token(&f.state, &c, "alice", None, Some(&rejected)).await,
        Err(crate::error::AppError::Problem {
            code: "mcp_oauth_unavailable",
            ..
        })
    ));
    assert!(
        store::resource(&f.state.pool, &c, "alice", None)
            .await
            .unwrap()
            .encrypted_payload
            .is_some()
    );
    // A policy denial after the MCP rejected this token must prevent redistributing it.
    f.provider
        .resource_failures
        .lock()
        .await
        .insert(c.configuration.url.clone(), StatusCode::FORBIDDEN);
    assert!(matches!(
        service::access_token(&f.state, &c, "alice", None, Some(&rejected)).await,
        Err(crate::error::AppError::Problem {
            code: "mcp_oauth_denied",
            ..
        })
    ));
    assert!(
        store::resource(&f.state.pool, &c, "alice", None)
            .await
            .unwrap()
            .encrypted_payload
            .is_none()
    );
    assert!(
        service::access_token(&f.state, &c, "alice", None, None)
            .await
            .is_err()
    );
    assert_eq!(
        service::access_token(&f.state, &c, "bob", None, None)
            .await
            .unwrap()
            .0,
        bob
    );
    assert_eq!(
        service::access_token(&f.state, &other, "alice", None, None)
            .await
            .unwrap()
            .0,
        other_token
    );
    let client = f
        .state
        .agent_catalog
        .mcp_oauth
        .as_ref()
        .unwrap()
        .workforce
        .as_ref()
        .unwrap();
    assert!(
        store::workforce(&f.state.pool, f.organization, "alice", client)
            .await
            .unwrap()
            .encrypted_payload
            .is_some()
    );
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn id_jag_exchange_and_last_disconnect_follow_the_same_lock_order() {
    let mut f = Fixture::new().await;
    let c = f.connection("lock-order", OAuthFlow::IdJag).await;
    f.connect(&c, "alice").await;
    f.connect(&c, "bob").await;
    let reference = f.reference(&c, "alice").await;
    let gate = Arc::new(Gate::default());
    *f.provider.refresh_gate.lock().await = Some(gate.clone());
    let state = f.state.clone();
    let connection = c.clone();
    let admitted = reference.clone();
    let exchange = tokio::spawn(async move {
        service::access_token(&state, &connection, "alice", Some(&admitted), None).await
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    // The exchange already owns its durable lease. Pause disconnect after its
    // first row lock, then let the real HTTP exchange reach SQL finalization.
    let mut tx = f.state.pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query("select id from mcp_oauth_grant where id=$1 for update")
        .bind(reference.grant_id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    gate.release.notify_one();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let waiting: bool = sqlx::query_scalar("select exists(select 1 from pg_stat_activity where datname=current_database() and query like 'update mcp_oauth_grant set encrypted_payload%' and $1=any(pg_blocking_pids(pid)))")
                .bind(blocker).fetch_one(&f.state.pool).await.unwrap();
            if waiting { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    let disconnected = store::disconnect(&mut tx, &c, "alice").await;
    if disconnected.is_ok() {
        tx.commit().await.unwrap();
    } else {
        tx.rollback().await.unwrap();
    }
    let exchanged = exchange.await.unwrap();
    assert!(
        disconnected.is_ok(),
        "disconnect must not deadlock: {disconnected:?}"
    );
    assert!(
        matches!(
            exchanged,
            Err(crate::error::AppError::Problem {
                code: "mcp_oauth_connection_required",
                ..
            })
        ),
        "the old exchange must lose its grant without a SQL deadlock: {exchanged:?}"
    );
    assert!(!service::connected(&f.state, &c, "alice").await);
    let sessions: Vec<String> =
        sqlx::query_scalar("select person from mcp_oauth_workforce_session order by person")
            .fetch_all(&f.state.pool)
            .await
            .unwrap();
    assert_eq!(sessions, ["bob"]);
    assert!(
        service::access_token(&f.state, &c, "bob", None, None)
            .await
            .is_ok()
    );
    f.connect(&c, "alice").await;
    let reconnected = f.reference(&c, "alice").await;
    assert_ne!(reference.grant_id, reconnected.grant_id);
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reference), None)
            .await
            .is_err()
    );
    assert!(
        service::access_token(&f.state, &c, "alice", Some(&reconnected), None)
            .await
            .is_ok()
    );
}

#[tokio::test]
#[ignore = "disposable Postgres + synthetic MCP_OAUTH_ENCRYPTION_KEY/MCP_OAUTH_TEST_SECRET"]
async fn id_jag_finalization_rolls_back_if_its_workforce_session_disappears() {
    let mut f = Fixture::new().await;
    let c = f.connection("session-rollback", OAuthFlow::IdJag).await;
    f.connect(&c, "alice").await;
    let before = store::resource(&f.state.pool, &c, "alice", None)
        .await
        .unwrap();
    let gate = Arc::new(Gate::default());
    *f.provider.refresh_gate.lock().await = Some(gate.clone());
    let state = f.state.clone();
    let connection = c.clone();
    let exchange = tokio::spawn(async move {
        service::access_token(&state, &connection, "alice", None, None).await
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    sqlx::query("delete from mcp_oauth_workforce_session where person='alice'")
        .execute(&f.state.pool)
        .await
        .unwrap();
    gate.release.notify_one();
    assert!(matches!(
        exchange.await.unwrap(),
        Err(crate::error::AppError::Problem {
            code: "mcp_oauth_connection_required",
            ..
        })
    ));
    let after = store::resource(&f.state.pool, &c, "alice", Some(before.id))
        .await
        .unwrap();
    assert_eq!(after.encrypted_payload, before.encrypted_payload);
    let lease: Option<Uuid> = sqlx::query_scalar("select lease from mcp_oauth_grant where id=$1")
        .bind(before.id)
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert!(lease.is_none());
}
