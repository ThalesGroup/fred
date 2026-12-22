// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::{Router, http::StatusCode, routing::get};
use control_plane::{
    agents::{PlatformConfig, RuntimeCatalogSource, template_id},
    api::{AppState, routes},
};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use support::request;

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn default_off_is_authorized_idempotent_and_independent_of_catalogs() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    let identity = support::IdentityServer::start().await;
    let hits = Arc::new(AtomicUsize::new(0));
    let observed = hits.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let pod = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new().route(
                "/agents/templates",
                get(move || {
                    observed.fetch_add(1, Ordering::SeqCst);
                    async { StatusCode::SERVICE_UNAVAILABLE }
                }),
            ),
        )
        .await
        .unwrap();
    });
    let app = routes(AppState {
        pool: e.pool.clone(),
        agent_catalog: PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "offline".into(),
                base_url,
                public_base_url: None,
                enabled: true,
            }],
            ..Default::default()
        },
        auth: Arc::new(identity.auth().await),
        directory: Some(identity.directory()),
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    let template = template_id(org.id, "offline", "custom");
    super::agent_enablement::activate_template(
        &mut e.pool.acquire().await.unwrap(),
        org.id,
        "offline",
        "custom",
        true,
    )
    .await
    .unwrap();
    assert!(
        authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    let path = format!("/organizations/{}/resource-activation", org.id);
    let target = json!({"kind":"agent","source_id":"offline","resource_id":"custom"});
    let body = |revision, enabled| json!({"target":target,"expected_revision":revision,"enabled":enabled,"team_scope":"all","personal_enabled":true,"team_ids":[]});
    let (status, _) = request(&app, &identity, Some("bob"), "PUT", &path, body(1, false)).await;
    assert_eq!(status, 403);
    assert!(
        authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    for revision in [1, 2] {
        let (status, response) = request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &path,
            body(revision, false),
        )
        .await;
        assert_eq!(status, 200, "{response}");
        assert_eq!(response["enabled"], false);
    }
    assert!(
        !authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    // A withdrawn retained identity cannot be newly enabled, with no network request.
    sqlx::query("update agent_template_offer set advertised=false where runtime_id='offline'")
        .execute(&e.pool)
        .await
        .unwrap();
    let (status, body) = request(&app, &identity, Some("alice"), "PUT", &path, body(3, true)).await;
    assert_eq!(status, 409, "{body}");
    assert!(
        !authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    let (status, catalog) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("/organizations/{}/agents", org.id),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{catalog}");
    let retained = catalog
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["runtime_id"] == "offline" && row["source_id"] == "custom")
        .unwrap();
    assert_eq!(retained["id"], json!(template));
    assert_eq!(retained["default_on"], false);
    pod.abort();
}
