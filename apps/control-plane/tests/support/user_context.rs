// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{env, support};
use control_plane::{
    api::{AppState, routes},
    onboarding::Onboarding,
};
use serde_json::{Value, json};
use std::sync::Arc;

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn profile_context_is_self_only_and_clear_removes_it() {
    let e = env().await;
    control_plane::bootstrap::grant_root(&e.pool, "root")
        .await
        .unwrap();
    let identity = support::IdentityServer::start().await;
    let app = routes(AppState {
        history: None,
        agent_catalog: Default::default(),
        auth: Arc::new(identity.auth().await),
        pool: e.pool.clone(),
        directory: None,
        content: None,
        processing: None,
        lifecycle: Default::default(),
        onboarding: Onboarding {
            gcu_version: Some("v1".into()),
            ..Default::default()
        },
    });
    let path = "/users/me/context";
    let now = chrono::Utc::now().timestamp();
    let service = identity.sign(json!({
        "sub": "service", "preferred_username": "service-account-manager", "iss": identity.realm,
        "aud": "app", "iat": now, "exp": now + 300,
        "azp": "manager", "client_id": "manager"
    }));
    for method in ["GET", "PUT"] {
        assert_eq!(
            support::request_with_headers(
                &app,
                &identity,
                None,
                method,
                path,
                json!({"text": "Service input"}),
                &[("authorization", format!("Bearer {service}"))],
            )
            .await
            .0,
            403
        );
    }
    let request =
        |actor, method, body| support::request(&app, &identity, actor, method, path, body);
    assert_eq!(request(None, "GET", Value::Null).await.0, 401);
    assert_eq!(
        request(Some("alice"), "GET", Value::Null).await,
        (200, json!({"text":null,"updated_at":null}))
    );
    assert_eq!(
        request(Some("alice"), "PUT", json!({"text":"Buyer"}))
            .await
            .0,
        403
    );
    support::member_organization(&e.pool, "Profiles", "alice")
        .await
        .unwrap();
    assert_eq!(
        request(Some("alice"), "PUT", json!({"text":"  Buyer  "}))
            .await
            .0,
        204
    );
    let (status, profile) = request(Some("alice"), "GET", Value::Null).await;
    assert_eq!(status, 200);
    assert_eq!(profile["text"], "Buyer");
    assert!(profile["updated_at"].is_string());
    assert_eq!(
        request(Some("bob"), "GET", Value::Null).await.1["text"],
        Value::Null
    );
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "GET",
            "/users/me/context?person=alice",
            Value::Null
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            Some("alice"),
            "PUT",
            json!({"text":"Other", "user_id":"bob"})
        )
        .await
        .0,
        422
    );
    assert_eq!(
        request(Some("alice"), "PUT", json!({"text":"😀".repeat(1500)}))
            .await
            .0,
        204
    );
    assert_eq!(
        request(Some("alice"), "PUT", json!({"text":"😀".repeat(1501)}))
            .await
            .0,
        422
    );
    assert_eq!(
        request(Some("alice"), "PUT", json!({"text":" \n "}))
            .await
            .0,
        204
    );
    assert_eq!(
        request(Some("alice"), "GET", Value::Null).await.1,
        json!({"text":null,"updated_at":null})
    );
    assert_eq!(
        control_plane::user_context::read(&e.pool, "alice")
            .await
            .unwrap(),
        None
    );
}
