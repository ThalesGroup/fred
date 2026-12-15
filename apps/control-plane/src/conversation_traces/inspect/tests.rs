// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
    response::IntoResponse,
};
use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, Ordering},
    },
};
use tower::ServiceExt;

const MODEL: &str = "11111111111111111111111111111111";
const LATE: &str = "22222222222222222222222222222222";
const HTTP: &str = "33333333333333333333333333333333";
const TOOL: &str = "44444444444444444444444444444444";
const SSE: &str = "55555555555555555555555555555555";
const OUTGOING: &str = "66666666666666666666666666666666";

struct Fixture {
    state: AppState,
    org: Uuid,
    session: Uuid,
    app: axum::Router,
    calls: Arc<Mutex<Vec<String>>>,
    effect: Arc<AtomicU8>,
    server: tokio::task::JoinHandle<()>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}
impl Fixture {
    async fn request(&self, method: &str, path: String, body: Value) -> axum::response::Response {
        self.app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("authorization", "Bearer observer")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    }
    fn masked(&self, kind: &str, reference: Option<&str>) -> String {
        format!(
            "/organizations/{}/conversation-traces/{}/masked/exchange/{kind}{}",
            self.org,
            self.session,
            reference.map(|v| format!("?ref={v}")).unwrap_or_default()
        )
    }
    async fn export(&self, mode: &str) -> axum::response::Response {
        self.request(
            "POST",
            format!("/organizations/{}/conversation-traces/export", self.org),
            json!({"session_ids":[self.session],"mode":mode}),
        )
        .await
    }
    async fn consent(&self) {
        sqlx::query("insert into conversation_trace_consent(session_id,version,cutoff,title,expires_at,source,actor_subject,source_note)
            values($1,$2,$3,'Private title',now()+interval '1 day','manual','admin','Private external consent')")
            .bind(self.session).bind(Uuid::new_v4()).bind(json!({"exchange_id":"exchange","first_rank":0,"last_rank":2,"turn_number":1,"started_at":Utc::now()}))
            .execute(&self.state.pool).await.unwrap();
    }
}

async fn fixture() -> Fixture {
    fixture_for_owner("owner").await
}
async fn fixture_for_owner(owner: &str) -> Fixture {
    let pool = crate::test_database::database().await;
    let org = Uuid::new_v4();
    let session = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Trace fixture',$1)")
        .bind(org).execute(&pool).await.unwrap();
    // Disabled authentication still evaluates the real SQL authorization for its 'admin' subject.
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','member'),($1,'admin','organization_observer')")
        .bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name)
        values($1,$1,$1,'runtime','fixture','Fixture','{}','owner','fixture')")
        .bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,title)
        values($1,$3,$2,$2,$2,'runtime','Fixture',1,'Private title')")
        .bind(session).bind(org).bind(owner).execute(&pool).await.unwrap();
    sqlx::query("insert into conversation_trace(id,session_id,organization_id,runtime_id,exchange_id,history_rank,expires_at)
        values($1,$2,$1,'runtime','exchange',0,now()+interval '1 day')")
        .bind(org).bind(session).execute(&pool).await.unwrap();
    let lane = |reference| json!({"ref":reference,"frame_count":257,"headers_available":true,"page_starts_ms":[0,10]});
    let facts = json!({"outcome":"completed","duration_ms":1,
        "model_calls":[{"ref":MODEL,"observed_through_rank":2,"completeness":"complete"},{"ref":LATE,"observed_through_rank":3,"completeness":"complete"}],
        "http_attempts":[{"ref":HTTP,"tool_ref":TOOL,"observed_through_rank":3,"completeness":"complete"}],
        "tool_calls":[{"ref":TOOL,"observed_through_rank":3,"completeness":"complete"}],
        "sse":{"observed_through_rank":3,"provider":[lane(SSE)],"outgoing":lane(OUTGOING)}});
    sqlx::query("insert into conversation_trace_segment(id,capture_id,facts,complete) values($1,$2,$3,true)")
        .bind(Uuid::new_v4()).bind(org).bind(facts).execute(&pool).await.unwrap();
    let config: crate::config::Configuration =
        serde_yaml_ng::from_str(include_str!("../../../config/configuration.yaml")).unwrap();
    let mut security = config.security().unwrap();
    security.enabled = false;
    security.profile_c3 = false;
    let mut state = AppState {
        pool: pool.clone(),
        auth: Arc::new(crate::auth::Authenticator::start(security).await.unwrap()),
        history: None,
        agent_catalog: Default::default(),
        onboarding: Default::default(),
        lifecycle: Default::default(),
        directory: None,
        content: None,
        processing: None,
    };
    let calls = Arc::new(Mutex::new(Vec::new()));
    let effect = Arc::new(AtomicU8::new(0));
    let cp: Arc<Mutex<Option<axum::Router>>> = Arc::new(Mutex::new(None));
    let (observed, action, callback) = (calls.clone(), effect.clone(), cp.clone());
    let runtime = axum::Router::new().route("/agents/sessions/{id}/{*suffix}", axum::routing::get(
        move |axum::extract::Path((id,suffix)): axum::extract::Path<(Uuid,String)>, headers: HeaderMap,
            axum::extract::Query(q): axum::extract::Query<BTreeMap<String,String>>| {
            let (observed, action, callback, pool) = (observed.clone(), action.clone(), callback.clone(), pool.clone());
            async move {
                assert_eq!(headers["authorization"], "Bearer observer");
                observed.lock().unwrap().push(format!("{suffix}?{q:?}"));
                if suffix.starts_with("trace-sse-index/") {
                    let parts: Vec<_> = suffix.split('/').collect();
                    let page: i64 = parts[3].parse().unwrap();
                    let app = callback.lock().unwrap().clone().unwrap();
                    let response = app.oneshot(Request::builder().uri(format!("/admin/conversation-traces/{id}/sse-access?runtime_id=runtime&exchange_id=exchange&ref={}&index={}&metadata_only=true",parts[2],page*256))
                        .body(Body::empty()).unwrap()).await.unwrap();
                    if response.status()!=StatusCode::OK { return response; }
                    return Json(json!({"start_index":page*256,"frames":[{"at_ms":12,"kind":"text","size":99}],"raw_data":"Private frame"})).into_response();
                }
                if suffix.starts_with("trace-masked/") {
                    let kind = suffix.rsplit('/').next().unwrap();
                    let app = callback.lock().unwrap().clone().unwrap();
                    let reference = q.get("ref").map(|v| format!("&ref={v}")).unwrap_or_default();
                    let response = app.oneshot(Request::builder().uri(format!("/admin/conversation-traces/{id}/masked-access?runtime_id=runtime&exchange_id=exchange&kind={kind}{reference}"))
                        .body(Body::empty()).unwrap()).await.unwrap();
                    if response.status() != StatusCode::OK { return response; }
                    match action.swap(0, Ordering::SeqCst) {
                        1 => {
                            let receipt = Uuid::new_v4();
                            sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at)
                                select $2,session_id,'session',space_id,$3,'owner',now(),now() from session_metadata where session_id=$1")
                                .bind(id).bind(receipt).bind(org).execute(&pool).await.unwrap();
                            sqlx::query("update session_metadata set deletion_id=$2 where session_id=$1")
                                .bind(id).bind(receipt).execute(&pool).await.unwrap();
                        }
                        2 => { sqlx::query("delete from space_role_grant where subject='admin' and role='organization_observer'")
                            .execute(&pool).await.unwrap(); }
                        3 => { return StatusCode::FORBIDDEN.into_response(); }
                        4 => { sqlx::query("delete from conversation_trace_consent where session_id=$1")
                            .bind(id).execute(&pool).await.unwrap(); }
                        _ => (),
                    }
                    return Json(json!({"documents":{"payload":{"data":{"content":"[REDACTED]"},"annotations":[]}},
                        "next_rank":if kind=="history" && q.get("after_rank").map(String::as_str)==Some("-1") {Some(1)} else {None}})).into_response();
                }
                if suffix == "trace-history-turns" {
                    if action.load(Ordering::SeqCst) == 5 && q.contains_key("exchange_ids") {
                        return Json(json!([{"exchange_id":"exchange","first_rank":0,"last_rank":7,"turn_number":1,"started_at":Utc::now()}])).into_response();
                    }
                    return Json(json!([])).into_response();
                }
                if suffix.starts_with("trace-history-turns/") {
                    return Json(json!({"available":true,"messages":[{"content":"Shared history"}],"next_rank":null})).into_response();
                }
                Json(json!({"version":1,"input":{"messages":[{"content":"Shared model"}]},"output":null,"output_state":"absent"})).into_response()
            }
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    state
        .agent_catalog
        .runtime_catalog_sources
        .push(crate::agents::RuntimeCatalogSource {
            runtime_id: "runtime".into(),
            base_url: format!("http://{}", listener.local_addr().unwrap()),
            public_base_url: None,
            enabled: true,
        });
    // Exercise the complete group, including its non-cacheable response boundary.
    let (app, _): (axum::Router, _) = crate::conversation_traces::routes()
        .with_state(state.clone())
        .split_for_parts();
    *cp.lock().unwrap() = Some(app.clone());
    let server = tokio::spawn(async move {
        axum::serve(listener, runtime).await.unwrap();
    });
    Fixture {
        state,
        org,
        session,
        app,
        calls,
        effect,
        server,
    }
}

async fn body(response: axum::response::Response) -> Value {
    serde_json::from_slice(
        &to_bytes(response.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap()
}
async fn archive(response: axum::response::Response) -> BTreeMap<String, Value> {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .unwrap();
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..zip.len())
        .map(|i| {
            let mut file = zip.by_index(i).unwrap();
            let mut data = String::new();
            file.read_to_string(&mut data).unwrap();
            (
                file.name().unwrap().into_owned(),
                serde_json::from_str(&data).unwrap(),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn masked_routes_check_provenance_indices_roles_and_complete_cutoff() {
    let f = fixture().await;
    for (kind, reference) in [
        ("history", None),
        ("model", Some(MODEL)),
        ("tool", Some(TOOL)),
        ("http", Some(HTTP)),
        ("sse", Some(SSE)),
        ("sse-headers", Some(SSE)),
    ] {
        let response = f
            .request("GET", f.masked(kind, reference), Value::Null)
            .await;
        assert_eq!(response.status(), StatusCode::OK, "{kind}");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert!(!body(response).await.to_string().contains("Shared"));
    }
    let access_path = |runtime, kind, reference| {
        format!(
            "/admin/conversation-traces/{}/masked-access?runtime_id={runtime}&exchange_id=exchange&kind={kind}&ref={reference}",
            f.session
        )
    };
    let remote = body(
        f.request("GET", access_path("runtime", "http", HTTP), Value::Null)
            .await,
    )
    .await;
    assert_eq!(remote["remote_tool"], true);
    let outgoing = body(
        f.request("GET", access_path("runtime", "sse", OUTGOING), Value::Null)
            .await,
    )
    .await;
    assert_eq!(outgoing["outgoing"], true);
    assert_eq!(
        f.request("GET", access_path("other", "http", HTTP), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        f.request("GET", f.masked("model", Some(HTTP)), Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let other_org = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Other organization',$1)")
        .bind(other_org).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','member')")
        .bind(other_org)
        .execute(&f.state.pool)
        .await
        .unwrap();
    let foreign = f
        .masked("model", Some(MODEL))
        .replace(&f.org.to_string(), &other_org.to_string());
    assert_eq!(
        f.request("GET", foreign.clone(), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','organization_observer')")
        .bind(other_org).execute(&f.state.pool).await.unwrap();
    assert_eq!(
        f.request("GET", foreign, Value::Null).await.status(),
        StatusCode::NOT_FOUND
    );
    let raw = format!(
        "/organizations/{}/conversation-traces/{}/model/exchange/",
        f.org, f.session
    );
    assert_eq!(
        f.request("GET", format!("{raw}{MODEL}"), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let history_only = format!(
        "/admin/conversation-traces/{}/masked-access?runtime_id=runtime&exchange_id=history-only&kind=history",
        f.session
    );
    assert_eq!(
        f.request("GET", history_only.clone(), Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    f.consent().await;
    let bounded = body(f.request("GET", history_only, Value::Null).await).await;
    assert_eq!(bounded["highest_rank"], 2);
    assert_eq!(
        f.request("GET", format!("{raw}{MODEL}"), Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        f.request("GET", format!("{raw}{LATE}"), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    sqlx::query("delete from space_role_grant where space_id=$1 and role='organization_observer'")
        .bind(f.org)
        .execute(&f.state.pool)
        .await
        .unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','organization_admin')").bind(f.org).execute(&f.state.pool).await.unwrap();
    assert_eq!(
        f.request("GET", f.masked("history", None), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        f.export("masked_content").await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn masked_and_mixed_exports_read_only_the_permitted_representation() {
    let f = fixture().await;
    let metadata = archive(f.export("metadata_only").await).await;
    assert!(f.calls.lock().unwrap().is_empty());
    assert!(!metadata.keys().any(|key| key.contains("masked.json")));
    let masked = archive(f.export("masked_content").await).await;
    assert!(
        masked
            .keys()
            .any(|key| key.ends_with("history-1.masked.json"))
    );
    assert!(
        masked
            .keys()
            .any(|key| key.ends_with(&format!("{SSE}-1.masked.json")))
    );
    assert!(
        f.calls
            .lock()
            .unwrap()
            .iter()
            .all(|call| call.starts_with("trace-masked/"))
    );
    f.calls.lock().unwrap().clear();
    let unshared = archive(f.export("shared_content").await).await;
    assert!(
        unshared
            .keys()
            .any(|key| key.contains(MODEL) && key.ends_with("masked.json"))
    );
    assert!(
        f.calls
            .lock()
            .unwrap()
            .iter()
            .all(|call| call.starts_with("trace-masked/"))
    );
    f.consent().await;
    let masked = archive(f.export("masked_content").await).await;
    assert_eq!(
        masked["manifest.json"]["conversations"][0]["title"],
        Value::Null
    );
    assert!(
        !serde_json::to_string(&masked)
            .unwrap()
            .contains("Shared model")
    );
    f.calls.lock().unwrap().clear();
    let mixed = archive(f.export("shared_content").await).await;
    let serialized = serde_json::to_string(&mixed).unwrap();
    assert!(serialized.contains("Shared model"));
    assert!(
        mixed
            .keys()
            .any(|key| key.contains(LATE) && key.ends_with("masked.json"))
    );
    assert!(!serialized.contains("Private external consent"));
    assert!(!serialized.contains("source_note"));
    let calls = f.calls.lock().unwrap();
    assert!(
        !calls
            .iter()
            .any(|call| call.starts_with(&format!("trace-model/exchange/{LATE}")))
    );
    assert!(!calls.iter().any(|call| call.starts_with("trace-http/")
        || call.starts_with("trace-sse/")
        || call.starts_with("trace-tool/")));
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn masked_reads_and_exports_recheck_deletion_revocation_and_runtime_denial() {
    let f = fixture().await;
    f.effect.store(3, Ordering::SeqCst);
    assert_eq!(
        f.export("masked_content").await.status(),
        StatusCode::FORBIDDEN
    );
    f.consent().await;
    f.effect.store(4, Ordering::SeqCst);
    assert_eq!(
        f.export("masked_content").await.status(),
        StatusCode::CONFLICT
    );
    f.effect.store(2, Ordering::SeqCst);
    assert_eq!(
        f.request("GET", f.masked("model", Some(MODEL)), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','organization_observer')").bind(f.org).execute(&f.state.pool).await.unwrap();
    f.effect.store(1, Ordering::SeqCst);
    assert_eq!(
        f.request("GET", f.masked("model", Some(MODEL)), Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        f.export("masked_content").await.status(),
        StatusCode::NOT_FOUND
    );
    let retired: bool = sqlx::query_scalar("select retired from conversation_trace where id=$1")
        .bind(f.org)
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert!(retired);
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn sse_index_without_consent_never_grants_full_frames() {
    let f = fixture().await;
    let index = format!(
        "/organizations/{}/conversation-traces/{}/sse-index/exchange/{SSE}/1",
        f.org, f.session
    );
    let response = f.request("GET", index.clone(), Value::Null).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let value = body(response).await;
    assert_eq!(
        value,
        json!({"start_index":256,"frames":[{"at_ms":12,"kind":"text"}]})
    );
    assert_eq!(
        f.request(
            "GET",
            format!("{}/2", index.strip_suffix("/1").unwrap()),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    let full = index.replace("/sse-index/", "/sse-frames/");
    assert_eq!(
        f.request("GET", full, Value::Null).await.status(),
        StatusCode::FORBIDDEN
    );
    let callback = format!(
        "/admin/conversation-traces/{}/sse-access?runtime_id=runtime&exchange_id=exchange&ref={SSE}&index=256",
        f.session
    );
    assert_eq!(
        f.request("GET", callback.clone(), Value::Null)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let safe = format!("{callback}&metadata_only=true");
    let permission = body(f.request("GET", safe.clone(), Value::Null).await).await;
    assert_eq!(permission["grant_id"], Value::Null);
    assert_eq!(permission["local_content_access"], false);
    assert_eq!(permission["index"], 256);
    assert_eq!(
        f.request(
            "GET",
            safe.replace("runtime_id=runtime", "runtime_id=other"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        f.request(
            "GET",
            safe.replace(&f.session.to_string(), &Uuid::new_v4().to_string()),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn catalog_projects_old_failures_totals_selection_and_stale_anchors() {
    let f = fixture().await;
    sqlx::query("update conversation_trace_segment set facts = facts || $2 where capture_id=$1")
        .bind(f.org)
        .bind(json!({"outcome":"failed","failure_category":"http_429","turn_number":1}))
        .execute(&f.state.pool)
        .await
        .unwrap();
    let second = Uuid::new_v4();
    sqlx::query("insert into conversation_trace(id,session_id,organization_id,runtime_id,exchange_id,history_rank,started_at,expires_at) values($1,$2,$3,'runtime','success',10,now()+interval '1 minute',now()+interval '1 day')")
        .bind(second).bind(f.session).bind(f.org).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into conversation_trace_segment(id,capture_id,facts,complete) values($1,$2,$3,true)")
        .bind(Uuid::new_v4()).bind(second).bind(json!({"outcome":"completed","turn_number":2})).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into conversation_trace_segment(id,capture_id,facts,complete,started_at) values($1,$2,$3,true,now()+interval '2 minutes')")
        .bind(Uuid::new_v4()).bind(second).bind(json!({"outcome":"unknown","failure_category":"stream_interrupted","chat_stream_end":"disconnected"})).execute(&f.state.pool).await.unwrap();
    let base = format!("/organizations/{}/conversation-traces", f.org);
    let result = body(
        f.request("GET", format!("{base}?include_total=true"), Value::Null)
            .await,
    )
    .await;
    assert_eq!(result["total"], 1);
    assert_eq!(result["offset"], 0);
    assert_eq!(result["conversations"][0]["outcome"], "completed");
    assert_eq!(result["conversations"][0]["recorded_turn_count"], 2);
    assert!(
        result["conversations"][0]["outcomes"]
            .as_array()
            .unwrap()
            .contains(&json!("http_429"))
    );
    let selection = body(
        f.request(
            "GET",
            format!("{base}?selection_only=true&outcomes=http_429"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(
        selection["selection"][0]["session_id"],
        f.session.to_string()
    );
    assert_eq!(selection["selection"][0]["access"], "masked");
    let failures = body(
        f.request("GET", format!("{base}/{}/failures", f.session), Value::Null)
            .await,
    )
    .await;
    assert_eq!(failures[0]["outcome"], "http_429");
    let none = body(
        f.request(
            "GET",
            format!("{base}?outcomes=http_5xx&include_total=true"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(none["total"], 0);
    let other = Uuid::new_v4();
    let personal = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id,personal_owner) values($1,'personal','Personal',$2,'owner')")
        .bind(personal).bind(f.org).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'owner',$3,$2,$2,'runtime','History only',1)")
        .bind(other).bind(f.org).bind(personal).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into conversation_trace_consent(session_id,version,cutoff,expires_at,source,actor_subject) values($1,$2,$3,now()+interval '1 day','owner','owner')")
        .bind(other).bind(Uuid::new_v4()).bind(json!({"exchange_id":"history","first_rank":0,"last_rank":3,"turn_number":1,"started_at":Utc::now()})).execute(&f.state.pool).await.unwrap();
    let page = body(
        f.request(
            "GET",
            format!("{base}?failed_only=false&sort=title&limit=1&include_total=true"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(page["total"], 2);
    let cursor = page["next_cursor"].as_str().unwrap();
    let next = body(
        f.request(
            "GET",
            format!(
                "{base}?failed_only=false&sort=title&limit=1&include_total=true&cursor={cursor}"
            ),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(next["offset"], 1);
    assert_eq!(next["conversations"].as_array().unwrap().len(), 1);
    let anchor = page["conversations"][0]["session_id"].as_str().unwrap();
    sqlx::query("update session_metadata set title='Changed',updated_at=now() where session_id=$1::text::uuid").bind(anchor).execute(&f.state.pool).await.unwrap();
    let stale = f
        .request(
            "GET",
            format!("{base}?failed_only=false&sort=title&limit=1&cursor={cursor}"),
            Value::Null,
        )
        .await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(body(stale).await["code"], "stale_trace_cursor");
    let shared = body(
        f.request(
            "GET",
            format!("{base}?failed_only=false&consent=shared"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(shared["conversations"][0]["availability"], "history_only");
    let personal_only = body(
        f.request(
            "GET",
            format!("{base}?failed_only=false&personal_spaces=true"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(
        personal_only["conversations"][0]["session_id"],
        other.to_string()
    );
    assert_eq!(personal_only["conversations"][0]["space_kind"], "personal");
    let chosen_team = body(
        f.request(
            "GET",
            format!("{base}?failed_only=false&team_ids={}", f.org),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(chosen_team["conversations"].as_array().unwrap().len(), 1);
    sqlx::query("update conversation_trace set retired=true where session_id=$1")
        .bind(f.session)
        .execute(&f.state.pool)
        .await
        .unwrap();
    let teams = body(f.request("GET", format!("{base}/teams"), Value::Null).await).await;
    assert_eq!(teams.as_array().unwrap().len(), 1);
    assert_eq!(teams[0]["team_id"], personal.to_string());
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn detail_uses_global_failure_identity_and_exact_masked_boundary() {
    let user = Uuid::new_v4();
    let f = fixture_for_owner(&user.to_string()).await;
    sqlx::query("insert into user_identity(id,username,first_name,last_name,email) values($1,'owner','First','Last','first@example.test')")
        .bind(user).execute(&f.state.pool).await.unwrap();
    f.effect.store(5, Ordering::SeqCst);
    let base = format!("/organizations/{}/conversation-traces/{}", f.org, f.session);
    let result = body(
        f.request("GET", format!("{base}?limit=1"), Value::Null)
            .await,
    )
    .await;
    assert_eq!(result["user_display_name"], "First Last");
    assert_eq!(result["user_email"], "first@example.test");
    assert_eq!(result["turns"][0]["retained_cutoff"]["last_rank"], 7);
    assert_eq!(result["turns"][0]["access"], "masked");
    assert!(result.get("local_content_access").is_none());
    assert!(result.get("retained_after_delete").is_none());
    assert_eq!(f.calls.lock().unwrap().len(), 2);
    let capture = Uuid::new_v4();
    sqlx::query("insert into conversation_trace(id,session_id,organization_id,runtime_id,exchange_id,history_rank,expires_at) values($1,$2,$3,'runtime','later-error',10,now()+interval '1 day')")
        .bind(capture).bind(f.session).bind(f.org).execute(&f.state.pool).await.unwrap();
    sqlx::query("insert into conversation_trace_segment(id,capture_id,facts,complete) values($1,$2,$3,true)")
        .bind(Uuid::new_v4()).bind(capture).bind(json!({"outcome":"failed","failure_category":"http_400","content_policy_blocked":true})).execute(&f.state.pool).await.unwrap();
    let result = body(
        f.request("GET", format!("{base}?limit=1"), Value::Null)
            .await,
    )
    .await;
    assert_eq!(result["has_failed_turn"], true);
    assert_eq!(result["turns"][0]["outcome"], "completed");
    let catalog = format!("/organizations/{}/conversation-traces", f.org);
    let policy = body(
        f.request(
            "GET",
            format!("{catalog}?include_content_policy_blocked=true"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(
        policy["conversations"][0]["content_policy_http_statuses"],
        json!([400])
    );
    let technical = body(
        f.request(
            "GET",
            format!("{catalog}?technical_failures_only=true"),
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(technical["conversations"], json!([]));
    let forbidden = f
        .request(
            "GET",
            format!(
                "/organizations/{}/conversation-traces/{}/failures",
                Uuid::new_v4(),
                f.session
            ),
            Value::Null,
        )
        .await;
    assert!(matches!(
        forbidden.status(),
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
    ));
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn catalog_selection_rejects_more_than_fifty_thousand_without_truncating() {
    let f = fixture().await;
    sqlx::query("with inserted as (insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select gen_random_uuid(),'owner',$1,$1,$1,'runtime','History only',1 from generate_series(1,50001) returning session_id) insert into conversation_trace_consent(session_id,version,cutoff,expires_at,source,actor_subject) select session_id,gen_random_uuid(),$2,now()+interval '1 day','owner','owner' from inserted")
        .bind(f.org).bind(json!({"exchange_id":"history","first_rank":0,"last_rank":1,"turn_number":1,"started_at":Utc::now()})).execute(&f.state.pool).await.unwrap();
    let response = f
        .request(
            "GET",
            format!(
                "/organizations/{}/conversation-traces?selection_only=true&failed_only=false",
                f.org
            ),
            Value::Null,
        )
        .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        body(response).await["detail"]
            .as_str()
            .unwrap()
            .contains("selection_too_large")
    );
}
