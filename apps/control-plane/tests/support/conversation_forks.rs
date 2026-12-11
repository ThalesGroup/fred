// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::{Json, Router, routing::get};
use control_plane::{
    agents::{PlatformConfig, RuntimeCatalogSource},
    api::{AppState, routes},
    processing::config::WorkerIdentity,
};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

struct Fixture {
    pool: PgPool,
    app: Router,
    state: AppState,
    identity: support::IdentityServer,
    advertised: Arc<AtomicBool>,
    catalog: tokio::task::JoinHandle<()>,
    space: Uuid,
    source: Uuid,
    agent: Uuid,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.catalog.abort();
    }
}
impl Fixture {
    async fn new() -> Self {
        let e = env().await;
        let (_, team) = org_and_team(&e).await;
        let identity = support::IdentityServer::start().await;
        let advertised = Arc::new(AtomicBool::new(false));
        let offers = advertised.clone();
        let catalog = Router::new().route(
            "/agents/templates",
            get(move || {
                let enabled = offers.load(Ordering::SeqCst);
                async move {
                    Json(
                        json!([{"template_agent_id":"fork-agent","title":"Fork agent",
                "description":"Fixture","kind":"react","supports_conversation_fork":enabled,
                "default_tuning":{"fields":[]}}]),
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let catalog = tokio::spawn(async move { axum::serve(listener, catalog).await.unwrap() });
        let template =
            control_plane::agents::template_id(team.organization, "fixture", "fork-agent");
        sqlx::query("insert into agent_template_policy(organization_id,template_id) values($1,$2)")
            .bind(team.organization)
            .bind(template)
            .execute(&e.pool)
            .await
            .unwrap();
        let agent = Uuid::new_v4();
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$3,'fixture','fork-agent','Agent','{}','alice','fork-agent')")
            .bind(agent).bind(team.id).bind(template).execute(&e.pool).await.unwrap();
        let source = Uuid::new_v4();
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,title) values($1,'alice',$2,$3,$4,'fixture','Agent',1,'Copied title')")
            .bind(source).bind(team.id).bind(agent).bind(template).execute(&e.pool).await.unwrap();
        sqlx::query("insert into document_storage(namespace,endpoint,bucket,prefix) values($1,'http://fixture','fixture','fixture')")
            .bind(Uuid::new_v4()).execute(&e.pool).await.unwrap();
        let mut platform = PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "fixture".into(),
                base_url: base,
                public_base_url: Some("/fixture".into()),
                enabled: true,
            }],
            ..Default::default()
        };
        platform.capability_preparation.workers.insert(
            "fixture".into(),
            WorkerIdentity {
                issuer: identity.realm.clone(),
                audience: "app".into(),
                client_id: "fork-worker".into(),
            },
        );
        let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
        lifecycle.config.enabled = true;
        let state = AppState {
            pool: e.pool.clone(),
            history: None,
            auth: Arc::new(identity.auth().await),
            directory: None,
            onboarding: Default::default(),
            agent_catalog: platform,
            lifecycle,
            content: None,
            processing: None,
        };
        let app = routes(state.clone());
        Self {
            pool: e.pool,
            app,
            state,
            identity,
            advertised,
            catalog,
            space: team.id,
            source,
            agent,
        }
    }
    fn path(&self, id: Uuid) -> String {
        format!("/spaces/{}/sessions/{id}", self.space)
    }
    async fn fork(&self, id: Uuid, exchange: &str) -> (u16, Value) {
        self.person(
            "POST",
            &format!("{}/forks", self.path(self.source)),
            json!({"session_id":id,"source_exchange_id":exchange}),
        )
        .await
    }
    async fn person(&self, method: &str, path: &str, body: Value) -> (u16, Value) {
        support::request(&self.app, &self.identity, Some("alice"), method, path, body).await
    }
    async fn attempt(&self, id: Uuid) -> Uuid {
        sqlx::query_scalar("select fork_attempt_id from session_metadata where session_id=$1")
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
    async fn worker(&self, method: &str, path: &str, body: Value, client: &str) -> (u16, Value) {
        let now = chrono::Utc::now().timestamp();
        let token=self.identity.sign(json!({"sub":"worker","preferred_username":format!("service-account-{client}"),"iss":self.identity.realm,"aud":"app","azp":client,"client_id":client,"iat":now,"exp":now+600}));
        support::request_with_headers(
            &self.app,
            &self.identity,
            None,
            method,
            path,
            body,
            &[("authorization", format!("Bearer {token}"))],
        )
        .await
    }
    async fn confirm(&self, id: Uuid, attempt: Uuid, error: Option<&str>) -> (u16, Value) {
        self.worker(
            "POST",
            &format!("/session-forks/{id}/confirm"),
            json!({"attempt_id":attempt,"error":error,"warnings":[]}),
            "fork-worker",
        )
        .await
    }
    async fn assert_absent(&self, id: Uuid) {
        assert!(
            !sqlx::query_scalar::<_, bool>(
                "select exists(select 1 from session_metadata where session_id=$1)"
            )
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_reservation_is_visible_idempotent_and_requires_complete_runtime_support() {
    let f = Fixture::new().await;
    let id = Uuid::new_v4();
    let rejected = f.fork(id, "reply").await;
    assert_eq!(rejected.0, 409, "{rejected:?}");
    assert_eq!(rejected.1["code"], "conversation_fork_unsupported");
    f.assert_absent(id).await;
    f.advertised.store(true, Ordering::SeqCst);
    // Historical source revision may differ: the target uses CURRENT configuration.
    sqlx::query("update agent_instance set configuration_revision=2 where agent_instance_id=$1")
        .bind(f.agent)
        .execute(&f.pool)
        .await
        .unwrap();
    let (a, b) = tokio::join!(f.fork(id, "reply"), f.fork(id, "reply"));
    for result in [a, b] {
        assert_eq!(result.0, 202, "{result:?}");
        assert_eq!(result.1["fork"]["state"], "pending");
        assert_eq!(result.1["agent_configuration_revision"], 2);
    }
    let (title, pending, parent): (String, bool, Option<Uuid>) = sqlx::query_as(
        "select title,title_pending,parent_session_id from session_metadata where session_id=$1",
    )
    .bind(id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(title, "Copied title");
    assert!(!pending);
    assert!(parent.is_none());
    let before = f.attempt(id).await;
    assert_eq!(f.fork(id, "other-reply").await.0, 409);
    assert_eq!(f.attempt(id).await, before);
    let detail = f.person("GET", &f.path(id), Value::Null).await;
    assert_eq!(detail.0, 200);
    assert_eq!(detail.1["fork"]["state"], "pending");
    let list = f
        .person("GET", &format!("/spaces/{}/sessions", f.space), Value::Null)
        .await;
    assert!(
        list.1
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["session_id"] == id.to_string() && row["fork"]["state"] == "pending")
    );
    // Ordinary registration cannot steal/revive the reserved identifier.
    let replay = f
        .person(
            "POST",
            &format!("/spaces/{}/sessions", f.space),
            json!({"session_id":id,"agent_instance_id":f.agent,"agent_configuration_revision":2}),
        )
        .await;
    assert_eq!(replay.0, 409, "{replay:?}");
    // Browser admission, attachment/trace access and child creation all retain the barrier.
    let admission = f
        .person(
            "POST",
            &format!(
                "/spaces/{}/agent-instances/{}/prepare-execution?session_id={id}",
                f.space, f.agent
            ),
            json!({}),
        )
        .await;
    assert_eq!(admission.0, 409, "{admission:?}");
    assert_eq!(admission.1["code"], "session_fork_not_ready");
    let consent = f
        .person("GET", &format!("{}/trace-consent", f.path(id)), Value::Null)
        .await;
    assert_eq!(consent.0, 409);
    assert_eq!(consent.1["code"], "session_fork_not_ready");
    let second = Uuid::new_v4();
    let foreign = support::request(
        &f.app,
        &f.identity,
        Some("bob"),
        "POST",
        &format!("{}/forks", f.path(f.source)),
        json!({"session_id":second,"source_exchange_id":"reply"}),
    )
    .await;
    assert!(matches!(foreign.0, 403 | 404));
    f.assert_absent(second).await;
    sqlx::query("update agent_instance set enabled=false where agent_instance_id=$1")
        .bind(f.agent)
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(f.fork(second, "reply").await.0, 409);
    f.assert_absent(second).await;
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_callbacks_fence_attempts_and_ready_data_survives_source_and_delivery_removal() {
    let f = Fixture::new().await;
    f.advertised.store(true, Ordering::SeqCst);
    let id = Uuid::new_v4();
    assert_eq!(f.fork(id, "reply").await.0, 202);
    let first = f.attempt(id).await;
    let context = format!("/session-forks/{id}/work?attempt_id={first}");
    assert_eq!(
        f.worker("GET", &context, Value::Null, "other-pod").await.0,
        403
    );
    let work = f.worker("GET", &context, Value::Null, "fork-worker").await;
    assert_eq!(work.0, 200, "{work:?}");
    assert_eq!(work.1["subject_id"], "alice");
    assert_eq!(work.1["source_session_id"], f.source.to_string());
    assert_eq!(
        f.confirm(id, first, Some("Preparation failed.")).await.0,
        204
    );
    assert_eq!(
        f.person("GET", &f.path(id), Value::Null).await.1["fork"]["state"],
        "failed"
    );
    assert_eq!(f.fork(id, "reply").await.0, 202);
    let second = f.attempt(id).await;
    assert_ne!(first, second);
    assert_eq!(f.confirm(id, first, None).await.0, 409);
    assert_eq!(
        f.worker("GET", &context, Value::Null, "fork-worker")
            .await
            .0,
        409
    );
    let pending = f.person("GET", &f.path(id), Value::Null).await;
    assert_eq!(pending.1["fork"]["state"], "pending");
    let success=f.worker("POST",&format!("/session-forks/{id}/confirm"),json!({"attempt_id":second,"error":null,"warnings":["One source file is unavailable."]}),"fork-worker").await;
    assert_eq!(success.0, 204, "{success:?}");
    let ready = f.person("GET", &f.path(id), Value::Null).await;
    assert_eq!(ready.1["fork"]["state"], "ready");
    assert_eq!(ready.1["fork"]["warnings"].as_array().unwrap().len(), 1);
    // No Temporal observation is needed to interpret ready conversation data.
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from session_fork_delivery where session_id=$1)"
        )
        .bind(id)
        .fetch_one(&f.pool)
        .await
        .unwrap()
    );
    let deleted = f.person("DELETE", &f.path(f.source), Value::Null).await;
    assert_eq!(deleted.0, 202, "{deleted:?}");
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(f.source)
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(f.fork(id, "reply").await.0, 200);
    assert_eq!(
        f.person("GET", &f.path(id), Value::Null).await.1["fork"]["state"],
        "ready"
    );
    assert_eq!(f.confirm(id, second, Some("Late failure")).await.0, 409);
    assert!(
        sqlx::query("update session_metadata set fork_state='pending' where session_id=$1")
            .bind(id)
            .execute(&f.pool)
            .await
            .is_err()
    );
    assert!(
        sqlx::query("update session_metadata set fork_source_session_id=$2 where session_id=$1")
            .bind(id)
            .bind(Uuid::new_v4())
            .execute(&f.pool)
            .await
            .is_err()
    );
    assert_eq!(f.person("DELETE", &f.path(id), Value::Null).await.0, 202);
    assert_eq!(f.confirm(id, second, None).await.0, 404);
    assert_eq!(f.fork(id, "reply").await.0, 404);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_retirement_and_retry_observe_current_configuration_and_never_resurrect() {
    let f = Fixture::new().await;
    f.advertised.store(true, Ordering::SeqCst);
    let id = Uuid::new_v4();
    assert_eq!(f.fork(id, "reply").await.0, 202);
    let attempt = f.attempt(id).await;
    assert_eq!(f.confirm(id, attempt, Some("Failed")).await.0, 204);
    sqlx::query("update agent_instance set configuration_revision=2 where agent_instance_id=$1")
        .bind(f.agent)
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(f.fork(id, "reply").await.0, 409);
    assert_eq!(f.attempt(id).await, attempt);
    assert_eq!(f.person("DELETE", &f.path(id), Value::Null).await.0, 202);
    assert_eq!(f.confirm(id, attempt, None).await.0, 404);
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(id)
        .execute(&f.pool)
        .await
        .unwrap();
    let replay = f.fork(id, "reply").await;
    assert_eq!(replay.0, 404, "{replay:?}");
    f.assert_absent(id).await;
}

#[path = "conversation_fork_files.rs"]
mod files;
