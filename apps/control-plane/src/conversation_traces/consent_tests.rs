// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use std::sync::Arc;
use tower::ServiceExt;

use crate::test_database as database;

async fn fixture() -> (AppState, Conversation, TraceHistoryBoundary) {
    fixture_for_owner("owner").await
}

pub(in crate::conversation_traces) async fn fixture_for_owner(
    owner: &str,
) -> (AppState, Conversation, TraceHistoryBoundary) {
    let pool = database::database().await;
    let org = Uuid::new_v4();
    let session = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Trace fixture',$1)").bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'owner','member'),($1,'observer','member'),($1,'admin','member'),($1,'observer','organization_observer'),($1,'admin','organization_admin')").bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$1,$1,'runtime','fixture','Fixture','{}','owner','fixture')").bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,$3,$2,$2,$2,'runtime','Fixture',1)").bind(session).bind(org).bind(owner).execute(&pool).await.unwrap();
    sqlx::query("insert into conversation_trace(id,session_id,organization_id,runtime_id,exchange_id,history_rank,expires_at) values($1,$2,$1,'runtime','exchange',0,now()+interval '1 day')").bind(org).bind(session).execute(&pool).await.unwrap();
    let config: crate::config::Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    let mut security = config.security().unwrap();
    security.enabled = false;
    security.profile_c3 = false;
    let state = AppState {
        pool,
        auth: Arc::new(crate::auth::Authenticator::start(security).await.unwrap()),
        history: None,
        agent_catalog: Default::default(),
        onboarding: Default::default(),
        lifecycle: Default::default(),
        directory: None,
        content: None,
        processing: None,
    };
    let c = conversation(&state.pool, session).await.unwrap();
    let cutoff = TraceHistoryBoundary {
        exchange_id: "exchange".into(),
        first_rank: 0,
        last_rank: 2,
        turn_number: 1,
        started_at: Utc::now(),
    };
    (state, c, cutoff)
}

fn request(version: Option<String>) -> TraceConsentRequest {
    TraceConsentRequest {
        exchange_id: "exchange".into(),
        last_rank: 2,
        expected_version: version,
    }
}

async fn user(s: &AppState, uid: &str) -> AdmittedUser {
    let mut user = s.auth.authenticate(None).await.unwrap();
    user.uid = uid.into();
    AdmittedUser(user)
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn operator_consent_checks_runtime_boundary_and_keeps_provenance_private() {
    let (mut s, c, cutoff) = fixture().await;
    let reply = wire(vec![cutoff]).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let runtime = axum::Router::new().route(
        "/agents/sessions/{id}/trace-history-turns",
        axum::routing::get(
            move |headers: HeaderMap,
                  axum::extract::Query(query): axum::extract::Query<
                std::collections::HashMap<String, String>,
            >| {
                let reply = reply.clone();
                async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture");
                    assert_eq!(query.get("exchange_id").unwrap(), "exchange");
                    Json(reply)
                }
            },
        ),
    );
    let server = tokio::spawn(async move { axum::serve(listener, runtime).await.unwrap() });
    s.agent_catalog
        .runtime_catalog_sources
        .push(crate::agents::RuntimeCatalogSource {
            runtime_id: "runtime".into(),
            base_url: url,
            public_base_url: None,
            enabled: true,
        });
    let mut headers = HeaderMap::new();
    headers.insert(header::AUTHORIZATION, "Bearer fixture".parse().unwrap());
    let body = ManualTraceConsentRequest {
        exchange_id: "exchange".into(),
        last_rank: 2,
        expected_version: None,
        source_note: "  ticket with external consent  ".into(),
    };
    let mut forged = body.clone();
    forged.last_rank = 3;
    assert!(matches!(
        record_trace_consent(
            State(s.clone()),
            user(&s, "observer").await,
            ApiPath((c.organization_id, c.session_id)),
            headers.clone(),
            ApiJson(forged)
        )
        .await,
        Err(AppError::Conflict(_))
    ));
    for denied in ["admin", "outsider"] {
        assert!(
            record_trace_consent(
                State(s.clone()),
                user(&s, denied).await,
                ApiPath((c.organization_id, c.session_id)),
                headers.clone(),
                ApiJson(body.clone())
            )
            .await
            .is_err()
        );
    }
    let result = record_trace_consent(
        State(s.clone()),
        user(&s, "observer").await,
        ApiPath((c.organization_id, c.session_id)),
        headers,
        ApiJson(body),
    )
    .await
    .unwrap()
    .0;
    let stored: (String,String,String) = sqlx::query_as("select actor_subject,source,source_note from conversation_trace_consent where session_id=$1").bind(c.session_id).fetch_one(&s.pool).await.unwrap();
    assert_eq!(
        stored,
        (
            "observer".into(),
            "manual".into(),
            "ticket with external consent".into()
        )
    );
    let response = wire(&result).unwrap().to_string();
    assert!(!response.contains("source_note"));
    assert!(!response.contains("external consent"));
    assert!(matches!(
        save(
            &s,
            Author::Operator {
                subject: "observer",
                source_note: "ticket"
            },
            &c,
            request(None),
            result.consent.as_ref().unwrap().cutoff.clone(),
            None,
            false
        )
        .await,
        Err(AppError::Conflict(_))
    ));
    revoke_trace_consent(
        State(s.clone()),
        user(&s, "owner").await,
        ApiPath((c.space_id, c.session_id)),
    )
    .await
    .unwrap();
    let revoked: (String,String,Option<String>,Option<Value>) = sqlx::query_as("select actor_subject,source,source_note,cutoff from conversation_trace_consent where session_id=$1").bind(c.session_id).fetch_one(&s.pool).await.unwrap();
    assert_eq!(revoked, ("owner".into(), "owner".into(), None, None));
    server.abort();
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn consent_serializes_versions_and_rechecks_revoked_authority() {
    let (s, c, cutoff) = fixture().await;
    let (a, b) = tokio::join!(
        save(
            &s,
            Author::Operator {
                subject: "observer",
                source_note: "ticket A"
            },
            &c,
            request(None),
            cutoff.clone(),
            None,
            false
        ),
        save(
            &s,
            Author::Operator {
                subject: "observer",
                source_note: "ticket B"
            },
            &c,
            request(None),
            cutoff.clone(),
            None,
            false
        ),
    );
    assert_ne!(a.is_ok(), b.is_ok());
    let version = a.or(b).unwrap().consent_version;
    sqlx::query("delete from space_role_grant where subject='observer'")
        .execute(&s.pool)
        .await
        .unwrap();
    assert!(
        save(
            &s,
            Author::Operator {
                subject: "observer",
                source_note: "ticket"
            },
            &c,
            request(version.clone()),
            cutoff.clone(),
            None,
            false
        )
        .await
        .is_err()
    );
    save(
        &s,
        Author::Owner("owner"),
        &c,
        request(version),
        cutoff.clone(),
        None,
        false,
    )
    .await
    .unwrap();
    let receipt = Uuid::new_v4();
    sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at) values($1,$2,'session',$3,$3,'owner',now(),now())").bind(receipt).bind(c.session_id).bind(c.organization_id).execute(&s.pool).await.unwrap();
    sqlx::query("update session_metadata set deletion_id=$2 where session_id=$1")
        .bind(c.session_id)
        .bind(receipt)
        .execute(&s.pool)
        .await
        .unwrap();
    assert!(consent(&s.pool, c.session_id).await.unwrap().is_none());
    assert!(
        save(
            &s,
            Author::Owner("owner"),
            &c,
            request(None),
            cutoff,
            None,
            false
        )
        .await
        .is_err()
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn provenance_constraints_reject_invalid_sources_and_actor() {
    let (s, c, cutoff) = fixture().await;
    save(
        &s,
        Author::Owner("owner"),
        &c,
        request(None),
        cutoff,
        None,
        false,
    )
    .await
    .unwrap();
    for statement in [
        "update conversation_trace_consent set actor_subject=' '",
        "update conversation_trace_consent set source='other'",
        "update conversation_trace_consent set source='manual',source_note=null",
        "update conversation_trace_consent set source='manual',source_note=' '",
        "update conversation_trace_consent set source='manual',source_note=repeat('a',2001)",
        "update conversation_trace_consent set source_note='owner note'",
    ] {
        let error = sqlx::query(statement).execute(&s.pool).await.unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().code().as_deref(),
            Some("23514")
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn boundary_access_without_consent_never_grants_content_or_hidden_sessions() {
    let (s, c, _) = fixture().await;
    let actor = s.auth.authenticate(None).await.unwrap().uid;
    sqlx::query(
        "insert into space_role_grant(space_id,subject,role) values($1,$2,'member'),($1,$2,'organization_observer') on conflict do nothing",
    )
    .bind(c.organization_id)
    .bind(actor)
    .execute(&s.pool)
    .await
    .unwrap();
    let (app, _): (axum::Router, _) = super::super::inspect::routes()
        .with_state(s.clone())
        .split_for_parts();
    let uri = format!(
        "/admin/conversation-traces/{}/history-access?runtime_id=runtime",
        c.session_id
    );
    let response = app
        .clone()
        .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert!(body["cutoff"].is_null());
    assert!(body["grant_id"].is_null());
    assert_eq!(body["local_content_access"], false);
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("{uri}&exchange_id=exchange"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    sqlx::query("update conversation_trace set retired=true")
        .execute(&s.pool)
        .await
        .unwrap();
    let response = app
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

/// Observe PostgreSQL's actual wait queue instead of assuming timing with sleeps.
async fn wait_for_session_waiters(pool: &PgPool, blocker: i32, count: i64) {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            // A second row-lock waiter can wait on the first waiter's tuple lock,
            // rather than directly on the transaction currently owning the row.
            let waiting: i64 = sqlx::query_scalar(
                "with recursive waiters(pid) as (
                    select pid from pg_stat_activity
                    where datname=current_database() and $1=any(pg_blocking_pids(pid))
                    union
                    select a.pid from pg_stat_activity a join waiters w
                        on w.pid=any(pg_blocking_pids(a.pid))
                    where a.datname=current_database()
                 ) select count(*) from waiters",
            )
            .bind(blocker)
            .fetch_one(pool)
            .await
            .unwrap();
            if waiting >= count {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("both operations must reach the session lock");
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL"]
async fn diagnostic_deletion_and_consent_publication_share_the_session_lock() {
    for consent_first in [true, false] {
        let (s, c, cutoff) = fixture().await;
        let mut blocker = crate::sessions::lock_owner(&s.pool, "owner", c.space_id, c.session_id)
            .await
            .unwrap();
        let pid: i32 = sqlx::query_scalar("select pg_backend_pid()")
            .fetch_one(&mut *blocker)
            .await
            .unwrap();
        let publish = {
            let s = s.clone();
            let c = c.clone();
            async move {
                save(
                    &s,
                    Author::Operator {
                        subject: "observer",
                        source_note: "ticket",
                    },
                    &c,
                    request(None),
                    cutoff,
                    None,
                    false,
                )
                .await
            }
        };
        let (app, _): (axum::Router, _) = super::super::policy::routes()
            .with_state(s.clone())
            .split_for_parts();
        let delete = app.oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/organizations/{}/conversation-traces/delete",
                    c.organization_id
                ))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"session_ids":[c.session_id]}).to_string(),
                ))
                .unwrap(),
        );
        let (publisher, deleter) = if consent_first {
            let publisher = tokio::spawn(publish);
            wait_for_session_waiters(&s.pool, pid, 1).await;
            let deleter = tokio::spawn(delete);
            (publisher, deleter)
        } else {
            let deleter = tokio::spawn(delete);
            wait_for_session_waiters(&s.pool, pid, 1).await;
            let publisher = tokio::spawn(publish);
            (publisher, deleter)
        };
        wait_for_session_waiters(&s.pool, pid, 2).await;
        blocker.commit().await.unwrap();
        let published = publisher.await.unwrap();
        let deleted = deleter.await.unwrap().unwrap();
        assert_eq!(deleted.status(), StatusCode::OK);
        if consent_first {
            assert!(published.is_ok());
        } else {
            assert!(matches!(published, Err(AppError::NotFound)));
        }
        assert!(consent(&s.pool, c.session_id).await.unwrap().is_none());
        assert!(require_visible(&s.pool, c.session_id).await.is_err());
    }
}
