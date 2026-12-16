// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::{body::to_bytes, response::Response};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};

fn log(messages: Vec<Value>) -> Vec<u8> {
    let store = rig_memory::MemoryStore::default();
    let mut conversation = rig_memory::load(&store, "fixture").unwrap();
    for mut message in messages {
        if message["role"] != "system"
            && let Some(text) = message["content"].as_str()
        {
            message["content"] = json!([{ "type": "text", "text": text }]);
        }
        conversation.push(serde_json::from_value::<rig_core::message::Message>(message).unwrap());
    }
    rig_memory::save(&store, "fixture", &mut conversation).unwrap();
    store.read_log("fixture").unwrap()
}

#[test]
fn ralph_search_uses_browser_ranks_and_excludes_tool_and_reasoning_text() {
    let bytes = log(vec![
        json!({"role":"system","content":"hidden secret"}),
        json!({"role":"user","content":"needle first"}),
        json!({"role":"assistant","content":[
            {"type":"reasoning","text":"hidden secret"},
            {"type":"text","text":"hidden secret before tool"},
            {"type":"toolcall","id":{"provider":"call"},"function":{"name":"search_documents","arguments":{"query":"hidden secret"}}}
        ]}),
        json!({"role":"user","content":[{"type":"toolresult","call":{"provider":"call"},"name":"search_documents","is_error":true,"content":[{"type":"text","text":"hidden secret"}]}]}),
        json!({"role":"assistant","content":"NEEDLE answer"}),
    ]);
    let session = Uuid::new_v4();
    let matched = search_log(bytes.clone(), session, "needle").unwrap();
    assert_eq!(matched.len(), 1);
    assert_eq!(matched[0].role, ConversationSearchRole::Assistant);
    assert_eq!(matched[0].message_rank, 3);
    assert_eq!(matched[0].matching_messages, 2);
    assert!(
        search_log(bytes, session, "hidden secret")
            .unwrap()
            .is_empty()
    );
}

#[test]
fn ralph_literal_unicode_search_preserves_excerpt_offsets_and_rejects_bad_logs() {
    let text = format!("{}ÉTÉ [a.b]{}", "💬".repeat(100), " fin".repeat(150));
    let bytes = log(vec![json!({"role":"user","content":text})]);
    let matched = search_log(bytes.clone(), Uuid::new_v4(), "été [a.b]").unwrap();
    assert_eq!(matched[0].excerpt.chars().count(), 286);
    assert!(
        matched[0]
            .excerpt
            .starts_with(&format!("...{}ÉTÉ", "💬".repeat(40)))
    );
    assert!(matched[0].excerpt.ends_with("..."));
    assert!(
        search_log(bytes, Uuid::new_v4(), "été [aXb]")
            .unwrap()
            .is_empty()
    );
    assert!(search_log(b"not a Rig log\n{}\n".to_vec(), Uuid::new_v4(), "needle").is_err());
    // The public Rig reader recovers a torn final line, just like native history.
    assert!(
        search_log(b"torn tail\n".to_vec(), Uuid::new_v4(), "needle")
            .unwrap()
            .is_empty()
    );
    assert!(
        search_log(vec![], Uuid::new_v4(), "needle")
            .unwrap()
            .is_empty()
    );
}

fn candidate(id: u128) -> Candidate {
    Candidate {
        session_id: Uuid::from_u128(id),
        created_at: Utc::now(),
        runtime_id: "runtime".into(),
        agent_instance_id: Uuid::nil(),
        agent_display_name: "Fixture".into(),
        title: None,
    }
}

fn matched(id: Uuid) -> Value {
    json!({"session_id":id,"role":"user","excerpt":"needle", "message_rank":2,"message_timestamp":"2026-01-01T00:00:00Z","matching_messages":3})
}

#[tokio::test]
async fn runtime_transport_forwards_person_only_to_enabled_source_and_bounds_responses() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let redirected = Arc::new(AtomicBool::new(false));
    let observed = redirected.clone();
    let runtime = axum::Router::new()
        .route(
            "/agents/spaces/{space}/sessions/search",
            axum::routing::post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                assert_eq!(headers[header::AUTHORIZATION], "Bearer person-fixture");
                assert_eq!(body["limit"], 5);
                let id = Uuid::parse_str(body["session_ids"][0].as_str().unwrap()).unwrap();
                match body["query"].as_str().unwrap() {
                    "redirect" => (
                        StatusCode::TEMPORARY_REDIRECT,
                        [(header::LOCATION, "/unexpected")],
                    )
                        .into_response(),
                    "oversized" => "x".repeat(MAX_BODY + 1).into_response(),
                    "slow" => {
                        tokio::time::sleep(Duration::from_secs(16)).await;
                        Json(vec![matched(id)]).into_response()
                    }
                    "private error" => {
                        (StatusCode::INTERNAL_SERVER_ERROR, "secret error").into_response()
                    }
                    "unknown id" => Json(vec![matched(Uuid::new_v4())]).into_response(),
                    "duplicate" => Json(vec![matched(id), matched(id)]).into_response(),
                    "invalid role" => {
                        Json(json!([{"session_id":id,"role":"system","excerpt":"secret"}]))
                            .into_response()
                    }
                    "long excerpt" => {
                        let mut row = matched(id);
                        row["excerpt"] = json!("x".repeat(287));
                        Json(vec![row]).into_response()
                    }
                    _ => Json(vec![matched(id)]).into_response(),
                }
            }),
        )
        .route(
            "/unexpected",
            axum::routing::post(move || {
                let observed = observed.clone();
                async move {
                    observed.store(true, Ordering::SeqCst);
                    StatusCode::OK
                }
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, runtime).await.unwrap() });
    let mut config = crate::agents::PlatformConfig::default();
    config
        .runtime_catalog_sources
        .push(crate::agents::RuntimeCatalogSource {
            runtime_id: "runtime".into(),
            base_url: base,
            public_base_url: None,
            enabled: true,
        });
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        "Bearer person-fixture".parse().unwrap(),
    );
    let block = [candidate(1)];
    assert_eq!(
        remote(&config, &headers, Uuid::new_v4(), &block, "needle", 5)
            .await
            .unwrap()
            .len(),
        1
    );
    for query in [
        "redirect",
        "oversized",
        "private error",
        "unknown id",
        "duplicate",
        "invalid role",
        "long excerpt",
    ] {
        assert!(
            remote(&config, &headers, Uuid::new_v4(), &block, query, 5)
                .await
                .is_err(),
            "{query}"
        );
    }
    assert!(matches!(
        remote(&config, &headers, Uuid::new_v4(), &block, "slow", 5).await,
        Err(SearchFailure::TimedOut)
    ));
    assert!(!redirected.load(Ordering::SeqCst));
    config.runtime_catalog_sources[0].enabled = false;
    assert!(
        remote(&config, &headers, Uuid::new_v4(), &block, "needle", 5)
            .await
            .is_err()
    );
    server.abort();
}

async fn fixture() -> (AppState, Uuid) {
    let pool = crate::test_database::database().await;
    let space = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Search fixture',$1)").bind(space).execute(&pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'owner','member')")
        .bind(space)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$1,$1,'runtime','fixture','Current name','{}','owner','fixture')").bind(space).execute(&pool).await.unwrap();
    let config: crate::config::Configuration =
        serde_yaml_ng::from_str(include_str!("../../../config/configuration.yaml")).unwrap();
    let mut security = config.security().unwrap();
    security.enabled = false;
    security.profile_c3 = false;
    (
        AppState {
            pool,
            auth: Arc::new(crate::auth::Authenticator::start(security).await.unwrap()),
            history: None,
            agent_catalog: Default::default(),
            onboarding: Default::default(),
            lifecycle: Default::default(),
            directory: None,
            content: None,
            processing: None,
        },
        space,
    )
}

async fn insert(state: &AppState, space: Uuid, id: u128, owner: &str) {
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,created_at) values($1,$2,$3,$3,$3,'runtime','Snapshot name',1,'2026-01-01')")
        .bind(Uuid::from_u128(id)).bind(owner).bind(space).execute(&state.pool).await.unwrap();
}

async fn search(state: &AppState, space: Uuid, owner: &str, before: Value) -> Response {
    let mut user = state.auth.authenticate(None).await.unwrap();
    user.uid = owner.into();
    search_sessions(
        State(state.clone()),
        AdmittedUser(user),
        ApiPath(space),
        HeaderMap::new(),
        ApiJson(serde_json::from_value(json!({"query":"  needle  ","before":before})).unwrap()),
    )
    .await
    .into_response()
}

async fn body(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn sparse_pages_limit_and_retry_never_skip_candidates_or_duplicate_results() {
    let (mut state, space) = fixture().await;
    for id in 1..=120 {
        insert(&state, space, id, "owner").await;
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let runtime = axum::Router::new().route(
        "/agents/spaces/{space}/sessions/search",
        axum::routing::post(|Json(request): Json<Value>| async move {
            assert_eq!(request["query"], "needle");
            let matches: Vec<_> = request["session_ids"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| Uuid::parse_str(id.as_str().unwrap()).unwrap())
                .filter(|id| id.as_u128() <= 6)
                .take(request["limit"].as_u64().unwrap() as usize)
                .map(matched)
                .collect();
            Json(matches)
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, runtime).await.unwrap() });
    // Unavailable source: preserve an initial retry anchor, never claim exhaustion.
    let unavailable = body(search(&state, space, "owner", Value::Null).await).await;
    assert_eq!(unavailable["history_unavailable"], true);
    assert!(unavailable["next_page"].is_object());
    state
        .agent_catalog
        .runtime_catalog_sources
        .push(crate::agents::RuntimeCatalogSource {
            runtime_id: "runtime".into(),
            base_url: base,
            public_base_url: None,
            enabled: true,
        });
    let first = body(search(&state, space, "owner", unavailable["next_page"].clone()).await).await;
    assert_eq!(first["results"].as_array().unwrap().len(), 5);
    assert_eq!(
        first["results"][0]["session_id"],
        Uuid::from_u128(6).to_string()
    );
    assert_eq!(
        first["next_page"]["session_id"],
        Uuid::from_u128(2).to_string()
    );
    assert_eq!(first["history_unavailable"], false);
    assert_eq!(first["results"][0]["matching_messages"], 3);
    // Updating activity cannot move a candidate across the created_at cursor.
    sqlx::query("update session_metadata set updated_at=clock_timestamp() where session_id=$1")
        .bind(Uuid::from_u128(1))
        .execute(&state.pool)
        .await
        .unwrap();
    let second = body(search(&state, space, "owner", first["next_page"].clone()).await).await;
    assert_eq!(second["results"].as_array().unwrap().len(), 1);
    assert_eq!(
        second["results"][0]["session_id"],
        Uuid::from_u128(1).to_string()
    );
    assert!(second["next_page"].is_null());
    assert_ne!(
        search(&state, space, "intruder", Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    server.abort();
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn candidates_isolate_owner_space_and_lifecycle_but_preserve_removed_agents() {
    let (mut state, space) = fixture().await;
    insert(&state, space, 1, "owner").await;
    insert(&state, space, 2, "someone-else").await;
    insert(&state, space, 3, "owner").await;
    state.lifecycle.config.enabled = true;
    state
        .lifecycle
        .accept_session(&state.pool, "owner", space, Uuid::from_u128(3), false)
        .await
        .unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,parent_session_id,parent_exchange_id) values($1,'owner',$2,$2,$2,'runtime','Child',1,$3,'exchange')")
        .bind(Uuid::from_u128(4)).bind(space).bind(Uuid::from_u128(1)).execute(&state.pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,fork_source_session_id,fork_source_exchange_id,fork_state,fork_attempt_id) values($1,'owner',$2,$2,$2,'runtime','Pending',1,$3,'exchange','pending',$4)")
        .bind(Uuid::from_u128(5)).bind(space).bind(Uuid::from_u128(1)).bind(Uuid::new_v4()).execute(&state.pool).await.unwrap();
    let cursor = ConversationSearchCursor {
        created_at: Utc::now() + chrono::Duration::days(1),
        session_id: Uuid::max(),
    };
    sqlx::query("update agent_instance set enabled=false where agent_instance_id=$1")
        .bind(space)
        .execute(&state.pool)
        .await
        .unwrap();
    let rows = candidates(&state.pool, "owner", space, &cursor)
        .await
        .unwrap();
    assert_eq!(
        rows.iter().map(|c| c.session_id).collect::<Vec<_>>(),
        [Uuid::from_u128(1)]
    );
    assert_eq!(rows[0].agent_display_name, "Current name");
    assert!(
        candidates(&state.pool, "owner", Uuid::new_v4(), &cursor)
            .await
            .unwrap()
            .is_empty()
    );
    sqlx::query("delete from agent_instance where agent_instance_id=$1")
        .bind(space)
        .execute(&state.pool)
        .await
        .unwrap();
    let rows = candidates(&state.pool, "owner", space, &cursor)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].agent_display_name, "Snapshot name");
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn empty_ralph_logs_and_partial_failure_resume_before_first_unread_history() {
    let (mut state, space) = fixture().await;
    for id in [1, 3] {
        insert(&state, space, id, "owner").await;
    }
    let agent = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'control-plane','fred.github.ralph','Ralph','{}','owner','ralph')").bind(agent).bind(space).execute(&state.pool).await.unwrap();
    for id in [2, 4, 5] {
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,created_at) values($1,'owner',$2,$3,$3,'control-plane','Ralph',1,'2026-01-01')")
            .bind(Uuid::from_u128(id)).bind(space).bind(agent).execute(&state.pool).await.unwrap();
    }
    let store = crate::embedded_agent::store::ConversationStore(state.pool.clone());
    let name = Uuid::from_u128(2).to_string();
    store
        .replace_log_async(&name, 0, b"corrupt Rig log\n{}\n")
        .await
        .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let runtime = axum::Router::new().route(
        "/agents/spaces/{space}/sessions/search",
        axum::routing::post(|Json(request): Json<Value>| async move {
            Json(
                request["session_ids"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| matched(Uuid::parse_str(id.as_str().unwrap()).unwrap()))
                    .collect::<Vec<_>>(),
            )
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, runtime).await.unwrap() });
    state
        .agent_catalog
        .runtime_catalog_sources
        .push(crate::agents::RuntimeCatalogSource {
            runtime_id: "runtime".into(),
            base_url: base,
            public_base_url: None,
            enabled: true,
        });
    let first = body(search(&state, space, "owner", Value::Null).await).await;
    assert_eq!(first["results"].as_array().unwrap().len(), 1);
    assert_eq!(
        first["results"][0]["session_id"],
        Uuid::from_u128(3).to_string()
    );
    assert_eq!(
        first["next_page"]["session_id"],
        Uuid::from_u128(3).to_string()
    );
    assert_eq!(first["history_unavailable"], true);
    let saved = log(vec![json!({"role":"user","content":"needle from Ralph"})]);
    store.replace_log_async(&name, 19, &saved).await.unwrap();
    let second = body(search(&state, space, "owner", first["next_page"].clone()).await).await;
    assert_eq!(second["results"].as_array().unwrap().len(), 2);
    assert_eq!(
        second["results"][0]["session_id"],
        Uuid::from_u128(2).to_string()
    );
    assert_eq!(second["results"][0]["message_rank"], 0);
    assert_eq!(second["results"][0]["matching_messages"], 1);
    assert_eq!(second["history_unavailable"], false);
    assert!(second["next_page"].is_null());
    server.abort();
}
