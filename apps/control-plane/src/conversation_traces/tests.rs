// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use tower::ServiceExt;

async fn request(
    s: &AppState,
    method: &str,
    path: String,
    body: Value,
) -> axum::response::Response {
    let (app, _): (axum::Router, _) = routes().with_state(s.clone()).split_for_parts();
    let response = app
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    response
}
async fn fixture(owner: &str) -> (AppState, Conversation, Uuid) {
    let (s, c, _) = consent::tests::fixture_for_owner(owner).await;
    let segment = Uuid::new_v4();
    sqlx::query("insert into conversation_trace_segment(id,capture_id) values($1,$2)")
        .bind(segment)
        .bind(c.organization_id)
        .execute(&s.pool)
        .await
        .unwrap();
    (s, c, segment)
}
fn stop_path(c: &Conversation, segment: Uuid) -> String {
    format!(
        "/spaces/{}/sessions/{}/trace-stop/{segment}",
        c.space_id, c.session_id
    )
}
fn finalization(segment: Uuid, outcome: &str, pending: bool) -> TraceFinalization {
    decode(
        json!({"segment_id":segment,"outcome":outcome,"failure_category":"stream_interrupted",
        "duration_ms":10,"checkpoint_status":"unknown","evidence_pending":pending}),
    )
    .unwrap()
}
async fn facts(s: &AppState, segment: Uuid) -> Value {
    sqlx::query_scalar("select facts from conversation_trace_segment where id=$1")
        .bind(segment)
        .fetch_one(&s.pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn stop_survives_either_finalization_order_and_late_retries() {
    for stop_first in [true, false] {
        let (s, c, segment) = fixture("admin").await;
        if stop_first {
            assert_eq!(
                request(&s, "PUT", stop_path(&c, segment), Value::Null)
                    .await
                    .status(),
                204
            );
            assert!(facts(&s, segment).await["chat_stream_end"].is_null());
        }
        ingest::finalize(
            &s,
            "runtime",
            c.organization_id,
            finalization(segment, "unknown", true),
        )
        .await
        .unwrap();
        assert_eq!(
            facts(&s, segment).await["chat_stream_end"],
            if stop_first {
                "stop_requested"
            } else {
                "disconnected"
            }
        );
        ingest::finalize(
            &s,
            "runtime",
            c.organization_id,
            finalization(segment, "unknown", false),
        )
        .await
        .unwrap();
        assert_eq!(
            request(&s, "PUT", stop_path(&c, segment), Value::Null)
                .await
                .status(),
            204
        );
        let stopped = facts(&s, segment).await;
        assert_eq!(stopped["chat_stream_end"], "stop_requested");
        assert_eq!(
            request(&s, "PUT", stop_path(&c, segment), Value::Null)
                .await
                .status(),
            204
        );
        ingest::finalize(
            &s,
            "runtime",
            c.organization_id,
            finalization(segment, "unknown", true),
        )
        .await
        .unwrap();
        assert_eq!(facts(&s, segment).await, stopped);
    }
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn stop_does_not_change_success_failure_or_discarded_segments() {
    for outcome in ["completed", "failed"] {
        for stop_first in [true, false] {
            let (s, c, segment) = fixture("admin").await;
            if stop_first {
                assert_eq!(
                    request(&s, "PUT", stop_path(&c, segment), Value::Null)
                        .await
                        .status(),
                    204
                );
            }
            ingest::finalize(
                &s,
                "runtime",
                c.organization_id,
                finalization(segment, outcome, false),
            )
            .await
            .unwrap();
            let before = facts(&s, segment).await;
            assert!(before["chat_stream_end"].is_null());
            assert_eq!(
                request(&s, "PUT", stop_path(&c, segment), Value::Null)
                    .await
                    .status(),
                204
            );
            ingest::finalize(
                &s,
                "runtime",
                c.organization_id,
                finalization(segment, "unknown", false),
            )
            .await
            .unwrap();
            assert_eq!(facts(&s, segment).await, before);
        }
    }
    let (s, c, segment) = fixture("admin").await;
    let mut body = finalization(segment, "unknown", false);
    body.discarded = true;
    ingest::finalize(&s, "runtime", c.organization_id, body)
        .await
        .unwrap();
    assert!(facts(&s, segment).await["chat_stream_end"].is_null());
    assert_eq!(
        request(&s, "PUT", stop_path(&c, segment), Value::Null)
            .await
            .status(),
        404
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn stop_and_publication_enforce_session_owner_runtime_and_lifecycle() {
    let (s, c, segment) = fixture("admin").await;
    assert!(
        ingest::finalize(
            &s,
            "other",
            c.organization_id,
            finalization(segment, "unknown", false)
        )
        .await
        .is_err()
    );
    for path in [
        stop_path(&c, Uuid::new_v4()),
        format!(
            "/spaces/{}/sessions/{}/trace-stop/{segment}",
            c.space_id,
            Uuid::new_v4()
        ),
        format!(
            "/spaces/{}/sessions/{}/trace-stop/{segment}",
            Uuid::new_v4(),
            c.session_id
        ),
    ] {
        assert!(
            !request(&s, "PUT", path, Value::Null)
                .await
                .status()
                .is_success()
        );
    }
    let (owner_state, owner_conversation, owner_segment) = fixture("owner").await;
    assert_eq!(
        request(
            &owner_state,
            "PUT",
            stop_path(&owner_conversation, owner_segment),
            Value::Null
        )
        .await
        .status(),
        404
    );
    let other_org = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Other trace organization',$1)")
        .bind(other_org).execute(&s.pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','member'),($1,'admin','organization_admin')")
        .bind(other_org).execute(&s.pool).await.unwrap();
    assert_eq!(
        request(
            &s,
            "PUT",
            format!(
                "/spaces/{other_org}/sessions/{}/trace-stop/{segment}",
                c.session_id
            ),
            Value::Null
        )
        .await
        .status(),
        404
    );
    sqlx::query("update conversation_trace set runtime_id='other' where id=$1")
        .bind(c.organization_id)
        .execute(&s.pool)
        .await
        .unwrap();
    assert_eq!(
        request(&s, "PUT", stop_path(&c, segment), Value::Null)
            .await
            .status(),
        404
    );
    sqlx::query("update conversation_trace set runtime_id='runtime',retired=true where id=$1")
        .bind(c.organization_id)
        .execute(&s.pool)
        .await
        .unwrap();
    assert_eq!(
        request(&s, "PUT", stop_path(&c, segment), Value::Null)
            .await
            .status(),
        404
    );
    assert!(
        ingest::finalize(
            &s,
            "runtime",
            c.organization_id,
            finalization(segment, "unknown", false)
        )
        .await
        .is_err()
    );
    assert_eq!(facts(&s, segment).await, json!({}));
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn active_routes_keep_settings_and_evidence_permissions_separate() {
    let (s, c, _) = fixture("admin").await;
    let settings = format!(
        "/organizations/{}/conversation-traces/settings",
        c.organization_id
    );
    let evidence = format!(
        "/organizations/{}/conversation-traces/{}/model/exchange",
        c.organization_id, c.session_id
    );
    let response = request(&s, "GET", settings.clone(), Value::Null).await;
    assert_eq!(response.status(), 200);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(body["enabled"], false);
    assert_eq!(
        request(&s, "PUT", settings.clone(), json!({"enabled":true}))
            .await
            .status(),
        200
    );
    assert_eq!(
        request(&s, "GET", evidence.clone(), Value::Null)
            .await
            .status(),
        403
    );
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='admin' and role='organization_admin'").bind(c.organization_id).execute(&s.pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'admin','organization_observer')").bind(c.organization_id).execute(&s.pool).await.unwrap();
    assert_eq!(
        request(&s, "GET", settings.clone(), Value::Null)
            .await
            .status(),
        200
    );
    assert_eq!(
        request(&s, "PUT", settings.clone(), json!({"enabled":false}))
            .await
            .status(),
        403
    );
    assert_eq!(
        request(&s, "GET", evidence.clone(), Value::Null)
            .await
            .status(),
        200
    );
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='admin' and role='organization_observer'").bind(c.organization_id).execute(&s.pool).await.unwrap();
    assert_eq!(
        request(&s, "GET", settings.clone(), Value::Null)
            .await
            .status(),
        403
    );
    assert_eq!(
        request(&s, "GET", evidence, Value::Null).await.status(),
        403
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn stop_and_publication_serialize_with_session_retirement() {
    for retire in [false, true] {
        let (s, c, segment) = fixture("admin").await;
        let mut guard = crate::sessions::lock_owner(&s.pool, "admin", c.space_id, c.session_id)
            .await
            .unwrap();
        if retire {
            let deletion = Uuid::new_v4();
            sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at)
                values($1,$2,'session',$3,$3,'admin',now(),now())")
                .bind(deletion).bind(c.session_id).bind(c.space_id).execute(&mut *guard).await.unwrap();
            sqlx::query("update session_metadata set deletion_id=$2 where session_id=$1")
                .bind(c.session_id)
                .bind(deletion)
                .execute(&mut *guard)
                .await
                .unwrap();
        }
        let state = s.clone();
        let capture = c.organization_id;
        let mut publisher = tokio::spawn(async move {
            ingest::finalize(
                &state,
                "runtime",
                capture,
                finalization(segment, "unknown", false),
            )
            .await
        });
        let state = s.clone();
        let path = stop_path(&c, segment);
        let mut stopper =
            tokio::spawn(async move { request(&state, "PUT", path, Value::Null).await });
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(30), &mut publisher)
                .await
                .is_err()
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(30), &mut stopper)
                .await
                .is_err()
        );
        guard.commit().await.unwrap();
        let result = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            (publisher.await.unwrap(), stopper.await.unwrap().status())
        })
        .await
        .unwrap();
        if retire {
            assert!(result.0.is_err());
            assert_eq!(result.1, StatusCode::NOT_FOUND);
            assert_eq!(facts(&s, segment).await, json!({}));
        } else {
            result.0.unwrap();
            assert_eq!(result.1, StatusCode::NO_CONTENT);
            assert_eq!(
                facts(&s, segment).await["chat_stream_end"],
                "stop_requested"
            );
        }
    }
}
