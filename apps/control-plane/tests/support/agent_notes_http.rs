// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::support::{IdentityServer, request, request_with_headers};
use control_plane::{
    api::{AppState, routes},
    auth::Authenticator,
    config::Configuration,
};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn agent_notes_http_roles_delegation_and_common_wiki_separation() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let space = Uuid::new_v4();
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let session = Uuid::new_v4();
    sqlx::query(
        "insert into space(id,kind,name,organization_id) values($1,'organization','Notes',$1)",
    )
    .bind(space)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'member','member'),($1,'editor','member'),($1,'editor','editor')")
        .bind(space).execute(&pool).await.unwrap();
    for agent in [first, second] {
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name)
            values($1,$2,$1,'python','assistant','Helper-'||$1::text,'{}','member',$1::text)")
            .bind(agent).bind(space).execute(&pool).await.unwrap();
    }
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision)
        values($1,'member',$2,$3,$3,'python','Helper-'||$3::text,1)")
        .bind(session).bind(space).bind(second).execute(&pool).await.unwrap();
    let identity = IdentityServer::start().await;
    let mut config: Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = identity.realm.clone();
    config.security.m2m = None;
    config.security.delegation.accept_delegated_calls = true;
    config.security.delegation.service_accounts_only = true;
    let app = routes(AppState {
        pool: pool.clone(),
        auth: Arc::new(
            Authenticator::start(config.security().unwrap())
                .await
                .unwrap(),
        ),
        agent_catalog: Default::default(),
        history: None,
        directory: None,
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    let notes = format!("/spaces/{space}/agent-instances/{first}/notes");
    let wiki = format!("/spaces/{space}/wiki");
    assert_eq!(
        request(&app, &identity, Some("member"), "GET", &notes, Value::Null)
            .await
            .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("outsider"),
            "GET",
            &notes,
            Value::Null
        )
        .await
        .0,
        403
    );
    let (status, pending) = request(
        &app,
        &identity,
        Some("member"),
        "POST",
        &notes,
        json!({"content_md":"Member proposal"}),
    )
    .await;
    assert_eq!(status, 201, "{pending}");
    assert_eq!(pending["status"], "pending");
    let accept = format!(
        "{wiki}/proposals/{}/accept",
        pending["proposal_id"].as_str().unwrap()
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("member"),
            "POST",
            &accept,
            Value::Null
        )
        .await
        .0,
        403
    );
    let (status, published) = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &accept,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{published}");
    let (status, edited) = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &notes,
        json!({"content_md":"Editor notes","base_revision_id":published["proposal_id"]}),
    )
    .await;
    assert_eq!(status, 201, "{edited}");
    assert_eq!(edited["status"], "published");
    let (_, current) = request(&app, &identity, Some("member"), "GET", &notes, Value::Null).await;
    let page = current["page"]["page_id"].as_str().unwrap();
    assert_eq!(current["content_md"], "Editor notes");
    // Even membership in both spaces cannot address an instance in the wrong one.
    let other_space = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id) values($1,'organization','Other notes',$1)")
        .bind(other_space).execute(&pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'member','member')")
        .bind(other_space)
        .execute(&pool)
        .await
        .unwrap();
    for (method, body) in [
        ("GET", Value::Null),
        (
            "POST",
            json!({"content_md":"Cross-space replacement","base_revision_id":current["revision_id"]}),
        ),
    ] {
        let response = request(
            &app,
            &identity,
            Some("member"),
            method,
            &format!("/spaces/{other_space}/agent-instances/{first}/notes"),
            body,
        )
        .await;
        assert_eq!(response.0, 404, "{response:?}");
    }
    assert_eq!(
        request(
            &app,
            &identity,
            Some("member"),
            "GET",
            &format!("{wiki}/pages/{page}/revisions"),
            Value::Null
        )
        .await
        .0,
        200
    );
    for path in [
        format!("{wiki}/pages"),
        format!("{wiki}/rules"),
        format!("{wiki}/proposals"),
    ] {
        assert_eq!(
            request(&app, &identity, Some("member"), "GET", &path, Value::Null)
                .await
                .0,
            404
        );
    }
    for (method, path, body) in [
        (
            "PUT",
            format!("{wiki}/pages/{page}/content"),
            json!({"content_md":"bypass"}),
        ),
        (
            "PATCH",
            format!("{wiki}/pages/{page}"),
            json!({"title":"bypass"}),
        ),
        ("DELETE", format!("{wiki}/pages/{page}"), Value::Null),
    ] {
        assert_eq!(
            request(&app, &identity, Some("editor"), method, &path, body)
                .await
                .0,
            404
        );
    }
    let now = chrono::Utc::now().timestamp();
    let token = identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
    let headers = [("authorization", format!("Bearer {token}"))];
    let delegation = format!("person=member&run=fixture&agent={second}&session_id={session}");
    for path in [
        notes.clone(),
        format!(
            "{wiki}/proposals/{}",
            edited["proposal_id"].as_str().unwrap()
        ),
        format!("{wiki}/pages/{page}/revisions"),
        format!("{wiki}/pages/{}", current["page"]["slug"].as_str().unwrap()),
    ] {
        let response = request_with_headers(
            &app,
            &identity,
            None,
            "GET",
            &format!("{path}?{delegation}"),
            Value::Null,
            &headers,
        )
        .await;
        assert_eq!(response.0, 404, "{path}: {response:?}");
    }
    let other_notes = format!("/spaces/{space}/agent-instances/{second}/notes?{delegation}");
    let (status, draft) = request_with_headers(
        &app,
        &identity,
        None,
        "POST",
        &other_notes,
        json!({"content_md":"Bound agent notes"}),
        &headers,
    )
    .await;
    assert_eq!(status, 201, "{draft}");
    assert_eq!(draft["status"], "draft");
    let (status, inactive) = request_with_headers(
        &app,
        &identity,
        None,
        "GET",
        &other_notes,
        Value::Null,
        &headers,
    )
    .await;
    assert_eq!(status, 200, "{inactive}");
    assert_eq!(inactive["content_md"], "");
    assert_eq!(inactive["revision_id"], Value::Null);
    let submit = format!(
        "{wiki}/proposals/{}/submit",
        draft["proposal_id"].as_str().unwrap()
    );
    assert_eq!(
        request_with_headers(
            &app,
            &identity,
            None,
            "POST",
            &format!("{submit}?{delegation}"),
            Value::Null,
            &headers
        )
        .await
        .0,
        403
    );
    let (status, confirmed) = request(
        &app,
        &identity,
        Some("member"),
        "POST",
        &submit,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{confirmed}");
    assert_eq!(confirmed["status"], "pending");
    let (status, inactive) = request_with_headers(
        &app,
        &identity,
        None,
        "GET",
        &other_notes,
        Value::Null,
        &headers,
    )
    .await;
    assert_eq!(status, 200, "{inactive}");
    assert_eq!(inactive["content_md"], "");
    assert_eq!(inactive["revision_id"], Value::Null);
    let (status, list) = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("{wiki}/proposals?owner_agent_instance_id={second}"),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{list}");
    assert_eq!(list["proposals"].as_array().unwrap().len(), 1);
    let proposal = format!(
        "{wiki}/proposals/{}",
        draft["proposal_id"].as_str().unwrap()
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "DELETE",
            &proposal,
            Value::Null
        )
        .await
        .0,
        204
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("member"),
            "GET",
            &proposal,
            Value::Null
        )
        .await
        .0,
        404
    );
    let (status, inactive) = request_with_headers(
        &app,
        &identity,
        None,
        "GET",
        &other_notes,
        Value::Null,
        &headers,
    )
    .await;
    assert_eq!(status, 200, "{inactive}");
    assert_eq!(inactive["content_md"], "");
    assert_eq!(inactive["revision_id"], Value::Null);
}
