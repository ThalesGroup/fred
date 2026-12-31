// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use control_plane::lifecycle::{Lifecycle, Status, cleanup};
use serde_json::json;

async fn session(e: &Env, team: &Space, runtime: &str) -> Uuid {
    let id = Uuid::new_v4();
    let actor = team.personal_owner.as_deref().unwrap_or("alice");
    let template =
        control_plane::agents::template_id(team.organization, runtime, fred_rust_agent::AGENT_ID);
    let agent = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$3,$4,$5,$6,'{}',$7,$6)")
        .bind(agent).bind(team.id).bind(template).bind(runtime).bind(fred_rust_agent::AGENT_ID).bind(format!("agent-{agent}")).bind(actor).execute(&e.pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,$6,$2,$3,$4,$5,'Agent',1)")
        .bind(id).bind(team.id).bind(agent).bind(template).bind(runtime).bind(actor).execute(&e.pool).await.unwrap();
    id
}
fn lifecycle(retention: &str) -> Lifecycle {
    let mut lifecycle = Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle.catalog.space_policies.purge.default.retention =
        serde_yaml_ng::from_str(retention).unwrap();
    lifecycle
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn immediate_session_deletion_requires_platform_owner_and_preserves_accepted_deadline() {
    use control_plane::{api, authorization, roles::PlatformRole};
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    let mut lifecycle = lifecycle("P7D");
    lifecycle.config.temporal.host = "127.0.0.1:1".into();
    lifecycle.config.temporal.connect_timeout_seconds = 1;
    let retained = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let receipt = lifecycle
        .accept_session(&e.pool, "alice", team.id, retained, false)
        .await
        .unwrap();
    assert!(receipt.due_at > receipt.requested_at);
    let fresh = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let identity = support::IdentityServer::start().await;
    let app = api::routes(api::AppState {
        pool: e.pool.clone(),
        auth: std::sync::Arc::new(identity.auth().await),
        directory: None,
        agent_catalog: Default::default(),
        onboarding: Default::default(),
        lifecycle,
        content: None,
        processing: None,
    });
    let path = format!("/spaces/{}/sessions/{fresh}?immediate=true", team.id);
    let (status, _) =
        support::request(&app, &identity, Some("alice"), "DELETE", &path, json!(null)).await;
    assert_eq!(status, 403);
    for actor in ["alice", "bob"] {
        authorization::write_platform(
            &mut e.pool.acquire().await.unwrap(),
            actor,
            PlatformRole::PlatformAdmin,
            true,
        )
        .await
        .unwrap();
    }
    let (status, _) =
        support::request(&app, &identity, Some("bob"), "DELETE", &path, json!(null)).await;
    assert_eq!(status, 404);
    let (status, accepted) =
        support::request(&app, &identity, Some("alice"), "DELETE", &path, json!(null)).await;
    assert_eq!(status, 202);
    assert_eq!(accepted["target_id"], fresh.to_string());
    assert_eq!(accepted["due_at"], accepted["requested_at"]);

    let path = format!("/spaces/{}/sessions/{retained}?immediate=true", team.id);
    let (status, replay) =
        support::request(&app, &identity, Some("alice"), "DELETE", &path, json!(null)).await;
    assert_eq!(status, 202);
    assert_eq!(replay, serde_json::to_value(receipt).unwrap());
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn embedded_session_purge_observes_retention_and_is_idempotent() {
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    let id = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    sqlx::query("insert into embedded_agent_conversation(session_id,log) values($1,$2)")
        .bind(id)
        .bind(b"retained log".as_slice())
        .execute(&e.pool)
        .await
        .unwrap();
    let receipt = lifecycle("P7D")
        .accept_session(&e.pool, "alice", team.id, id, false)
        .await
        .unwrap();
    cleanup::batch(&e.pool, receipt.id, &Default::default(), None)
        .await
        .unwrap();
    let before: i64 =
        sqlx::query_scalar("select count(*) from embedded_agent_conversation where session_id=$1")
            .bind(id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(before, 1);
    sqlx::query("update deletion set due_at=now() where id=$1")
        .bind(receipt.id)
        .execute(&e.pool)
        .await
        .unwrap();
    for _ in 0..2 {
        cleanup::batch(&e.pool, receipt.id, &Default::default(), None)
            .await
            .unwrap();
    }
    let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
        .bind(receipt.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(status, Status::Completed);
    for table in ["session_metadata", "embedded_agent_conversation"] {
        let count: i64 = sqlx::query_scalar(AssertSqlSafe(format!(
            "select count(*) from {table} where session_id=$1"
        )))
        .bind(id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
        assert_eq!(count, 0);
    }
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn session_deletion_audit_has_runtime_independent_provenance() {
    use tracing::instrument::WithSubscriber;
    use tracing_subscriber::prelude::*;
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    let pod = PythonPurge::start(e.pool.clone()).await;
    let capture = AuditCapture::default();
    // A second live dispatcher keeps parallel tests from disabling the audit callsite.
    let _other = tracing::Dispatch::new(tracing::subscriber::NoSubscriber::default());
    let subscriber = tracing_subscriber::registry().with(capture.clone());
    async {
        for runtime in [fred_rust_agent::DEFINITION.provider, "python"] {
            let id = session(&e, &team, runtime).await;
            let receipt = lifecycle("PT0S")
                .accept_session(&e.pool, "alice", team.id, id, false)
                .await
                .unwrap();
            cleanup::batch(&e.pool, receipt.id, &pod.runtime, None)
                .await
                .unwrap();
            {
                let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
                    .bind(receipt.id)
                    .fetch_one(&e.pool)
                    .await
                    .unwrap();
                assert_eq!(status, Status::Completed);
            }
            let events = capture.0.lock().unwrap();
            let accepted = events
                .iter()
                .find(|event| {
                    event["audit_event"] == "deletion.accepted"
                        && event["session_id"] == id.to_string()
                })
                .unwrap_or_else(|| panic!("missing acceptance: {events:?}"));
            for field in [
                "operation_id",
                "session_id",
                "space_id",
                "organization_id",
                "actor_uid",
                "runtime_id",
                "rule_id",
                "requested_at",
                "due_at",
            ] {
                assert!(accepted.get(field).is_some(), "missing {field}: {accepted}");
            }
            assert_eq!(accepted["space_id"], team.id.to_string());
            assert_eq!(accepted["runtime_id"], runtime);
            {
                let completed = events
                    .iter()
                    .find(|event| {
                        event["audit_event"] == "deletion.completed"
                            && event["session_id"] == id.to_string()
                    })
                    .unwrap_or_else(|| panic!("missing completion: {events:?}"));
                for field in [
                    "operation_id",
                    "session_id",
                    "space_id",
                    "organization_id",
                    "actor_uid",
                    "runtime_id",
                    "rule_id",
                    "requested_at",
                    "due_at",
                ] {
                    assert_eq!(accepted[field], completed[field]);
                }
                assert!(completed.get("completed_at").is_some());
            }
        }
    }
    .with_subscriber(subscriber)
    .await;
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn team_retirement_hides_sessions_before_bounded_receipts_and_preserves_retention() {
    use control_plane::api::{AppState, routes};
    let e = env().await;
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (_, team) = org_and_team(&e).await;
    let old = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let old_receipt = lifecycle("P7D")
        .accept_session(&e.pool, "alice", team.id, old, false)
        .await
        .unwrap();
    let fresh = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    // 101 fresh conversations prove one visit never materializes an unbounded manifest.
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select gen_random_uuid(),user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision from session_metadata cross join generate_series(1,100) where session_id=$1")
        .bind(fresh).execute(&e.pool).await.unwrap();
    let parent = lifecycle("PT0S")
        .accept(&e.pool, "root", team.id, false)
        .await
        .unwrap();
    let still_unmarked: Option<Uuid> =
        sqlx::query_scalar("select deletion_id from session_metadata where session_id=$1")
            .bind(fresh)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(still_unmarked, None);
    let identity = support::IdentityServer::start().await;
    let app = routes(AppState {
        pool: e.pool.clone(),
        auth: std::sync::Arc::new(identity.auth().await),
        directory: Some(identity.directory()),
        agent_catalog: Default::default(),
        onboarding: Default::default(),
        lifecycle: Default::default(),
        content: None,
        processing: None,
    });
    for (path, expected) in [
        (format!("/spaces/{}/sessions/{fresh}", team.id), 409),
        (format!("/agents/sessions/{fresh}/messages"), 404),
    ] {
        let (status, _) = support::request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &path,
            serde_json::Value::Null,
        )
        .await;
        assert_eq!(status, expected, "{path}");
    }
    cleanup::batch(&e.pool, parent.id, &Default::default(), None)
        .await
        .unwrap();
    let first: i64 = sqlx::query_scalar(
        "select count(*) from deletion where target_kind='session' and actor_subject='root'",
    )
    .fetch_one(&e.pool)
    .await
    .unwrap();
    assert_eq!(first, 100);
    cleanup::batch(&e.pool, parent.id, &Default::default(), None)
        .await
        .unwrap();
    let children: Vec<control_plane::lifecycle::Receipt> = sqlx::query_as(
        "select * from deletion where target_kind='session' and actor_subject='root'",
    )
    .fetch_all(&e.pool)
    .await
    .unwrap();
    assert_eq!(children.len(), 101);
    for child in &children {
        assert_eq!(child.requested_at, parent.requested_at);
        assert_eq!(child.due_at, parent.due_at);
        cleanup::batch(&e.pool, child.id, &Default::default(), None)
            .await
            .unwrap();
    }
    cleanup::batch(&e.pool, parent.id, &Default::default(), None)
        .await
        .unwrap();
    let retained: control_plane::lifecycle::Receipt =
        sqlx::query_as("select * from deletion where id=$1")
            .bind(old_receipt.id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(retained.due_at, old_receipt.due_at);
    assert!(db::space(&e.pool, team.id).await.is_ok());
    sqlx::query("update deletion set due_at=now() where id=$1")
        .bind(old_receipt.id)
        .execute(&e.pool)
        .await
        .unwrap();
    cleanup::batch(&e.pool, old_receipt.id, &Default::default(), None)
        .await
        .unwrap();
    cleanup::batch(&e.pool, parent.id, &Default::default(), None)
        .await
        .unwrap();
    let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
        .bind(parent.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(status, Status::Completed);
    assert!(db::space(&e.pool, team.id).await.is_err());
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn organization_retirement_keeps_python_conversations_and_their_space_until_safe_purge() {
    let e = env().await;
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (org, team) = org_and_team(&e).await;
    let project = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Project,
        team.id,
        "Project".into(),
        "alice",
    )
    .await
    .unwrap();
    let ralph = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let python = session(&e, &project, "python").await;
    let parent = lifecycle("PT0S")
        .accept(&e.pool, "root", org.id, false)
        .await
        .unwrap();
    for _ in 0..2 {
        cleanup::batch(&e.pool, parent.id, &Default::default(), None)
            .await
            .unwrap();
    }
    let children: Vec<(Uuid, Uuid)> =
        sqlx::query_as("select id,target_id from deletion where target_kind='session'")
            .fetch_all(&e.pool)
            .await
            .unwrap();
    assert_eq!(children.len(), 2);
    for (id, _) in &children {
        cleanup::batch(&e.pool, *id, &Default::default(), None)
            .await
            .unwrap();
    }
    cleanup::batch(&e.pool, parent.id, &Default::default(), None)
        .await
        .unwrap();
    let remains: Vec<Uuid> = sqlx::query_scalar("select session_id from session_metadata")
        .fetch_all(&e.pool)
        .await
        .unwrap();
    assert_eq!(remains, vec![python]);
    assert!(!remains.contains(&ralph));
    let python_receipt = children
        .iter()
        .find(|(_, session)| *session == python)
        .unwrap()
        .0;
    let blocked: (Status, Option<String>) =
        sqlx::query_as("select status,error_code from deletion where id=$1")
            .bind(python_receipt)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(
        blocked,
        (Status::Blocked, Some("session_purge_unavailable".into()))
    );
    assert!(db::space(&e.pool, org.id).await.is_ok());
    assert!(db::space(&e.pool, project.id).await.is_ok());
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn organization_purge_drains_conversations_and_attachments_in_teams_projects_and_personal_spaces()
 {
    let e = env().await;
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (org, team) = org_and_team(&e).await;
    let project = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Project,
        team.id,
        "Project".into(),
        "alice",
    )
    .await
    .unwrap();
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    for space in [&team, &project, &personal] {
        let conversation = session(&e, space, fred_rust_agent::DEFINITION.provider).await;
        sqlx::query("select fixture_document(p_id=>$1,p_space_id=>$2,p_session_id=>$3,p_name=>'attachment.txt',p_mime=>'text/plain',p_size=>1,p_sha256=>$4,p_created_by=>'alice',p_object_key=>$5,p_quota_owner=>$6)")
            .bind(Uuid::new_v4()).bind(space.id).bind(conversation).bind("a".repeat(64)).bind(format!("fixture/{conversation}"))
            .bind(if space.kind == SpaceKind::Project { team.id } else { space.id })
            .execute(&e.pool).await.unwrap();
    }
    let parent = lifecycle("PT0S")
        .accept(&e.pool, "root", org.id, false)
        .await
        .unwrap();
    let retired_attachments: i64 =
        sqlx::query_scalar("select count(*) from document where deletion_id=$1")
            .bind(parent.id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(retired_attachments, 3);
    // This hierarchy fixture creates SQL manifests only, with no object store.
    // Physical original deletion is covered by document-storage integration tests.
    sqlx::query("update document set original_cleaned_at=now() where deletion_id=$1")
        .bind(parent.id)
        .execute(&e.pool)
        .await
        .unwrap();
    for _ in 0..10 {
        for candidate in cleanup::candidates(&e.pool, 100).await.unwrap() {
            cleanup::batch(&e.pool, candidate, &Default::default(), None)
                .await
                .unwrap();
        }
    }
    let done: control_plane::lifecycle::Receipt =
        sqlx::query_as("select * from deletion where id=$1")
            .bind(parent.id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(done.status, Status::Completed);
    assert_eq!(done.spaces_deleted, 4);
    assert_eq!(done.documents_deleted, 3);
    let remains: bool = sqlx::query_scalar(
        "select exists(select 1 from session_metadata) or exists(select 1 from document)",
    )
    .fetch_one(&e.pool)
    .await
    .unwrap();
    assert!(!remains);
}

struct PythonPurge {
    runtime: control_plane::lifecycle::runtime_storage::RuntimeStorage,
    status: std::sync::Arc<std::sync::atomic::AtomicU16>,
    purged: std::sync::Arc<std::sync::atomic::AtomicBool>,
    calls: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    gate: std::sync::Arc<support::Gate>,
    pause: std::sync::Arc<std::sync::atomic::AtomicBool>,
    task: tokio::task::JoinHandle<()>,
    _identity: support::IdentityServer,
}
impl Drop for PythonPurge {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl PythonPurge {
    async fn start(pool: sqlx::PgPool) -> Self {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering},
        };
        let identity = support::IdentityServer::start().await;
        let status = Arc::new(AtomicU16::new(200));
        let purged = Arc::new(AtomicBool::new(true));
        let calls = Arc::new(AtomicUsize::new(0));
        let pause = Arc::new(AtomicBool::new(false));
        let gate = Arc::new(support::Gate::default());
        let app = axum::Router::new().route(
            "/private/agents/sessions/{session}",
            axum::routing::delete({
                let (status, purged, calls, pause, gate) = (
                    status.clone(),
                    purged.clone(),
                    calls.clone(),
                    pause.clone(),
                    gate.clone(),
                );
                move |headers: axum::http::HeaderMap| {
                    let (status, purged, calls, pause, gate, pool) = (
                        status.clone(),
                        purged.clone(),
                        calls.clone(),
                        pause.clone(),
                        gate.clone(),
                        pool.clone(),
                    );
                    async move {
                        assert_eq!(headers["authorization"], "Bearer service-token");
                        // The lifecycle's global lock must be released during HTTP.
                        let mut tx = pool.begin().await.unwrap();
                        let free: bool = sqlx::query_scalar("select pg_try_advisory_xact_lock($1)")
                            .bind(bootstrap::LOCK_KEY)
                            .fetch_one(&mut *tx)
                            .await
                            .unwrap();
                        assert!(
                            free,
                            "runtime purge must not run inside the lifecycle SQL transaction"
                        );
                        tx.rollback().await.unwrap();
                        calls.fetch_add(1, Ordering::SeqCst);
                        gate.entered.notify_one();
                        if pause.load(Ordering::SeqCst) {
                            gate.release.notified().await;
                        }
                        (
                            axum::http::StatusCode::from_u16(status.load(Ordering::SeqCst))
                                .unwrap(),
                            axum::Json(
                                if status.load(Ordering::SeqCst) == 503
                                    && purged.load(Ordering::SeqCst)
                                {
                                    json!({"detail":"session_writes_pending"})
                                } else if purged.load(Ordering::SeqCst) {
                                    json!({"purged":true})
                                } else {
                                    json!({"deleted":3})
                                },
                            ),
                        )
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let runtime = control_plane::lifecycle::runtime_storage::RuntimeStorage {
            directory: Some(identity.directory()),
            sources: vec![control_plane::agents::RuntimeCatalogSource {
                runtime_id: "python".into(),
                base_url: format!("http://{address}/private"),
                public_base_url: Some("/browser-must-not-be-used".into()),
                enabled: true,
            }],
        };
        Self {
            runtime,
            status,
            purged,
            calls,
            gate,
            pause,
            task,
            _identity: identity,
        }
    }
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn python_purge_retries_blocked_receipts_and_requires_effective_erasure() {
    use std::sync::atomic::Ordering;
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    let id = session(&e, &team, "python").await;
    let untouched = session(&e, &team, "python").await;
    let receipt = lifecycle("PT0S")
        .accept_session(&e.pool, "alice", team.id, id, false)
        .await
        .unwrap();
    cleanup::batch(&e.pool, receipt.id, &Default::default(), None)
        .await
        .unwrap();
    assert!(
        cleanup::candidates(&e.pool, 100)
            .await
            .unwrap()
            .contains(&receipt.id)
    );
    let pod = PythonPurge::start(e.pool.clone()).await;
    // Disabled sources cannot trigger a call, even when they have a URL.
    let mut disabled = pod.runtime.clone();
    disabled.sources[0].enabled = false;
    cleanup::batch(&e.pool, receipt.id, &disabled, None)
        .await
        .unwrap();
    assert_eq!(pod.calls.load(Ordering::SeqCst), 0);
    pod.purged.store(false, Ordering::SeqCst);
    for status in [503, 404, 401, 302] {
        pod.status.store(status, Ordering::SeqCst);
        assert!(
            cleanup::batch(&e.pool, receipt.id, &pod.runtime, None)
                .await
                .is_err()
        );
        cleanup::retrying(&e.pool, receipt.id).await.unwrap();
        let exists: bool =
            sqlx::query_scalar("select exists(select 1 from session_metadata where session_id=$1)")
                .bind(id)
                .fetch_one(&e.pool)
                .await
                .unwrap();
        assert!(exists);
    }
    pod.status.store(503, Ordering::SeqCst);
    pod.purged.store(true, Ordering::SeqCst);
    cleanup::batch(&e.pool, receipt.id, &pod.runtime, None)
        .await
        .unwrap();
    let reason: String = sqlx::query_scalar("select error_code from deletion where id=$1")
        .bind(receipt.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(reason, "session_writes_pending");
    pod.status.store(200, Ordering::SeqCst);
    pod.purged.store(false, Ordering::SeqCst);
    assert!(
        cleanup::batch(&e.pool, receipt.id, &pod.runtime, None)
            .await
            .is_err(),
        "a success without an explicit purge acknowledgement must not complete erasure"
    );
    pod.purged.store(true, Ordering::SeqCst);
    for _ in 0..2 {
        cleanup::batch(&e.pool, receipt.id, &pod.runtime, None)
            .await
            .unwrap();
    }
    assert_eq!(pod.calls.load(Ordering::SeqCst), 7);
    let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
        .bind(receipt.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(status, Status::Completed);
    let remaining: Vec<Uuid> = sqlx::query_scalar("select session_id from session_metadata")
        .fetch_all(&e.pool)
        .await
        .unwrap();
    assert_eq!(remaining, vec![untouched]);
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn python_purge_resumes_after_cancelled_call_and_unblocks_parent_deletion() {
    use std::sync::atomic::Ordering;
    let e = env().await;
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (org, team) = org_and_team(&e).await;
    let id = session(&e, &team, "python").await;
    let parent = lifecycle("PT0S")
        .accept(&e.pool, "root", org.id, false)
        .await
        .unwrap();
    let pod = PythonPurge::start(e.pool.clone()).await;
    cleanup::batch(&e.pool, parent.id, &pod.runtime, None)
        .await
        .unwrap();
    let receipt: Uuid = sqlx::query_scalar("select id from deletion where target_id=$1")
        .bind(id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    pod.pause.store(true, Ordering::SeqCst);
    let task = tokio::spawn({
        let pool = e.pool.clone();
        let runtime = pod.runtime.clone();
        async move { cleanup::batch(&pool, receipt, &runtime, None).await }
    });
    pod.gate.entered.notified().await;
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    pod.pause.store(false, Ordering::SeqCst);
    pod.gate.release.notify_one();
    // Fresh activity state retries an ambiguous call, then parent sweeps progress.
    let runtime = pod.runtime.clone();
    for _ in 0..5 {
        for candidate in cleanup::candidates(&e.pool, 100).await.unwrap() {
            cleanup::batch(&e.pool, candidate, &runtime, None)
                .await
                .unwrap();
        }
    }
    let status: Status = sqlx::query_scalar("select status from deletion where id=$1")
        .bind(parent.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(status, Status::Completed);
    assert_eq!(pod.calls.load(Ordering::SeqCst), 2);
    assert!(db::space(&e.pool, org.id).await.is_err());
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn attachment_deletion_retains_its_private_scope_outside_team_activity() {
    use control_plane::documents::activity::{self, ActivityQuery};
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    let session_id = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let document_id = Uuid::new_v4();
    sqlx::query("select fixture_document(p_id=>$1,p_space_id=>$2,p_session_id=>$3,p_name=>'private.txt',p_mime=>'text/plain',p_size=>1,p_sha256=>$4,p_created_by=>'alice',p_object_key=>$5,p_quota_owner=>$2)")
        .bind(document_id).bind(team.id).bind(session_id).bind("a".repeat(64)).bind(format!("private/{document_id}"))
        .execute(&e.pool).await.unwrap();
    let receipt = lifecycle("P7D")
        .accept_document(
            &e.pool,
            "alice",
            document_id,
            Some((team.id, session_id)),
            false,
            (),
        )
        .await
        .unwrap();
    let retained: Option<Uuid> =
        sqlx::query_scalar("select document_session_id from deletion where id=$1")
            .bind(receipt.id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(retained, Some(session_id));
    assert!(
        activity::list(&e.pool, "alice", team.id, ActivityQuery::default())
            .await
            .unwrap()
            .items
            .is_empty()
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn team_conversation_retention_is_owner_only_bounded_and_frozen_at_admission() {
    use control_plane::api;
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Owner, "bob").await;
    grant(&e, org.id, Role::Member, "charlie").await;
    grant(&e, team.id, Role::Member, "charlie").await;
    let mut lifecycle = lifecycle("PT90S");
    lifecycle.catalog.space_policies.purge.rules = serde_yaml_ng::from_str(&format!(
        "- rule_id: organization-ceiling\n  match: {{space_id: '{}', space_kind: organization}}\n  action: {{conversation_retention_ceiling: PT60S}}", org.id
    )).unwrap();
    let identity = support::IdentityServer::start().await;
    let app = api::routes(api::AppState {
        pool: e.pool.clone(),
        auth: std::sync::Arc::new(identity.auth().await),
        directory: None,
        agent_catalog: Default::default(),
        onboarding: Default::default(),
        lifecycle: lifecycle.clone(),
        content: None,
        processing: None,
    });
    let path = format!("/spaces/{}/conversation-retention", team.id);
    let (status, initial) =
        support::request(&app, &identity, Some("bob"), "GET", &path, json!(null)).await;
    assert_eq!(status, 200);
    assert_eq!(
        initial,
        json!({"configured_seconds":null,"inherited_seconds":90,"inherited_from_team":false,"organization_ceiling_seconds":60,"effective_seconds":60})
    );
    for method in ["GET", "PUT"] {
        assert_eq!(
            support::request(
                &app,
                &identity,
                Some("charlie"),
                method,
                &path,
                json!({"configured_seconds":0})
            )
            .await
            .0,
            403
        );
    }
    for seconds in [json!(-1), json!(61), json!(i64::MAX)] {
        assert_eq!(
            support::request(
                &app,
                &identity,
                Some("bob"),
                "PUT",
                &path,
                json!({"configured_seconds": seconds})
            )
            .await
            .0,
            400
        );
    }
    assert_eq!(
        support::request(&app, &identity, Some("bob"), "PUT", &path, json!({}))
            .await
            .0,
        422
    );
    let (status, explicit) = support::request(
        &app,
        &identity,
        Some("bob"),
        "PUT",
        &path,
        json!({"configured_seconds":30}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(explicit["effective_seconds"], 30);
    let id = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    // The managing owner is a member, never the conversation's owner.
    assert!(matches!(
        lifecycle
            .accept_session(&e.pool, "bob", team.id, id, false)
            .await,
        Err(AppError::NotFound)
    ));
    let receipt = lifecycle
        .accept_session(&e.pool, "alice", team.id, id, false)
        .await
        .unwrap();
    assert_eq!((receipt.due_at - receipt.requested_at).num_seconds(), 30);
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &path,
            json!({"configured_seconds":0})
        )
        .await
        .0,
        200
    );
    let replay = lifecycle
        .accept_session(&e.pool, "alice", team.id, id, false)
        .await
        .unwrap();
    assert_eq!(replay.due_at, receipt.due_at);
    let fresh = session(&e, &team, fred_rust_agent::DEFINITION.provider).await;
    let immediate = lifecycle
        .accept_session(&e.pool, "alice", team.id, fresh, false)
        .await
        .unwrap();
    assert_eq!(immediate.due_at, immediate.requested_at);
    cleanup::batch(&e.pool, immediate.id, &Default::default(), None)
        .await
        .unwrap();
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from session_metadata where session_id=$1)"
        )
        .bind(fresh)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    );
    // A project without its own value follows the team's value, then the policy.
    let project = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Project,
        team.id,
        "Tender".into(),
        "alice",
    )
    .await
    .unwrap();
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &path,
            json!({"configured_seconds":45})
        )
        .await
        .0,
        200
    );
    let project_path = format!("/spaces/{}/conversation-retention", project.id);
    let (status, from_team) = support::request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &project_path,
        json!(null),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        from_team,
        json!({"configured_seconds":null,"inherited_seconds":45,"inherited_from_team":true,"organization_ceiling_seconds":60,"effective_seconds":45})
    );
    grant(&e, project.id, Role::Member, "alice").await;
    let in_project = session(&e, &project, fred_rust_agent::DEFINITION.provider).await;
    let receipt = lifecycle
        .accept_session(&e.pool, "alice", project.id, in_project, false)
        .await
        .unwrap();
    assert_eq!((receipt.due_at - receipt.requested_at).num_seconds(), 45);
    assert_eq!(receipt.rule_id, None);
    let (status, inherited) = support::request(
        &app,
        &identity,
        Some("bob"),
        "PUT",
        &path,
        json!({"configured_seconds":null}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(inherited["effective_seconds"], 60);
    let (status, from_policy) = support::request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &project_path,
        json!(null),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(from_policy["inherited_seconds"], 90);
    assert_eq!(from_policy["inherited_from_team"], false);
    assert_eq!(from_policy["effective_seconds"], 60);
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &format!("/spaces/{}/conversation-retention", org.id),
            json!({"configured_seconds":0})
        )
        .await
        .0,
        404
    );
    assert!(
        sqlx::query("update space set conversation_retention_seconds=0 where id=$1")
            .bind(org.id)
            .execute(&e.pool)
            .await
            .is_err()
    );
    assert!(
        sqlx::query("update space set conversation_retention_seconds=-1 where id=$1")
            .bind(team.id)
            .execute(&e.pool)
            .await
            .is_err()
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres and SeaweedFS: make test-integration"]
async fn manual_departure_expires_only_the_removed_members_personal_space() {
    use sha2::{Digest, Sha256};
    let e = env().await;
    let bucket = crate::content_bucket::Bucket::start().await;
    let spool = tempfile::tempdir().unwrap();
    let mut config = bucket.config.clone();
    config.temp_dir = spool.path().to_str().unwrap().into();
    let storage = control_plane::documents::Storage::start(
        &e.pool,
        None,
        config,
        "fixture-access".into(),
        "fixture-secret".into(),
    )
    .await
    .unwrap();
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (org, team, project) = tree(&e).await;
    grant(&e, org.id, Role::Member, "bob").await;
    let (personal, _) = spaces::create_personal_space(&e.pool, "bob", org.id)
        .await
        .unwrap();
    let other = support::member_organization(&e.pool, "Other", "alice")
        .await
        .unwrap();
    grant(&e, other.id, Role::Member, "bob").await;
    let (kept, _) = spaces::create_personal_space(&e.pool, "bob", other.id)
        .await
        .unwrap();
    grant(&e, org.id, Role::Member, "carol").await;
    let (later, _) = spaces::create_personal_space(&e.pool, "carol", org.id)
        .await
        .unwrap();
    let (active, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    // Same names in six spaces, each with distinct bytes, a session and an attachment.
    let mut originals = Vec::new();
    for space in [&personal, &later, &active, &team, &project, &kept] {
        let thread = session(&e, space, fred_rust_agent::DEFINITION.provider).await;
        for (name, session_id) in [("private.txt", None), ("attachment.txt", Some(thread))] {
            let id = Uuid::new_v4();
            let key = format!("fixture/{id}");
            let digest: [u8; 32] = Sha256::digest(id.as_bytes()).into();
            let path = spool.path().join(name);
            std::fs::write(&path, id.as_bytes()).unwrap();
            bucket
                .store
                .put_verified(&key, &path, 16, &digest)
                .await
                .unwrap();
            sqlx::query("select fixture_document(p_id=>$1,p_space_id=>$2,p_name=>$3,p_mime=>'text/plain',p_size=>16,p_sha256=>$4,p_created_by=>$5,p_object_key=>$6,p_quota_owner=>$7,p_session_id=>$8)")
                .bind(id).bind(space.id).bind(name).bind(format!("{:x}",Sha256::digest(id.as_bytes())))
                .bind(space.personal_owner.as_deref().unwrap_or("alice")).bind(&key)
                .bind(if space.id==project.id {team.id} else {space.id}).bind(session_id)
                .execute(&e.pool).await.unwrap();
            originals.push((space.id, id, key, digest));
        }
    }
    let backdate = async || {
        sqlx::query("update space set access_lost_at=now()-interval '100 days', personal_expires_at=now()-interval '10 days' where id=$1")
            .bind(personal.id).execute(&e.pool).await.unwrap();
    };
    // A live grant always wins over a stale deadline.
    backdate().await;
    assert!(cleanup::candidates(&e.pool, 100).await.unwrap().is_empty());
    spaces::remove_member(&e.pool, "alice", org.id, "bob")
        .await
        .unwrap();
    assert!(cleanup::candidates(&e.pool, 100).await.unwrap().is_empty());
    spaces::remove_member(&e.pool, "alice", org.id, "carol")
        .await
        .unwrap();
    let later_deadline = async || {
        sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
            "select personal_expires_at from space where id=$1",
        )
        .bind(later.id)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    };
    let deadline = later_deadline().await;
    assert!(deadline > chrono::Utc::now() + chrono::Duration::days(89));
    backdate().await;
    let jobs = cleanup::candidates(&e.pool, 100).await.unwrap();
    assert_eq!(jobs.len(), 1);
    let id = jobs[0];
    assert_eq!(
        sqlx::query_scalar::<_, Uuid>(
            "select target_id from deletion where id=$1 and target_kind='personal'"
        )
        .bind(id)
        .fetch_one(&e.pool)
        .await
        .unwrap(),
        personal.id
    );
    for _ in 0..10 {
        for job in cleanup::candidates(&e.pool, 100).await.unwrap() {
            cleanup::batch(&e.pool, job, &Default::default(), Some(&storage))
                .await
                .unwrap();
        }
    }
    let done: control_plane::lifecycle::Receipt =
        sqlx::query_as("select * from deletion where id=$1")
            .bind(id)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(done.status, Status::Completed);
    assert_eq!((done.spaces_deleted, done.documents_deleted), (1, 2));
    assert_eq!(deadline, later_deadline().await);
    for (space, doc, key, digest) in originals {
        let expired = space == personal.id;
        assert_eq!(bucket.store.absent(&key).await.unwrap(), expired);
        assert_eq!(sqlx::query_scalar::<_,bool>("select exists(select from document where id=$1 and space_id=$2 and deletion_id is null)").bind(doc).bind(space).fetch_one(&e.pool).await.unwrap(),!expired);
        if !expired {
            bucket.store.verify(&key, 16, &digest).await.unwrap();
        }
    }
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "select exists(select from session_metadata where space_id=$1)"
        )
        .bind(personal.id)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    );
    for space in [team.id, project.id, kept.id, later.id, active.id] {
        assert!(sqlx::query_scalar::<_,bool>("select exists(select from session_metadata where space_id=$1 and deletion_id is null)").bind(space).fetch_one(&e.pool).await.unwrap());
    }
}
