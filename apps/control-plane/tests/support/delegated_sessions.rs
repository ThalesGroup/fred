// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Agent delegation (#3799): a runtime opens the callee conversation of a call only
//! under the caller conversation's person, space and agent.

use super::*;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use control_plane::{
    api::{AppState, routes},
    auth::Authenticator,
    config::Configuration,
};
use serde_json::{Value, json};
use tower::ServiceExt;

struct Fixture {
    pool: PgPool,
    app: Router,
    // Kept alive: tokens are verified against its keys.
    _identity: support::IdentityServer,
    workload: String,
    space: Uuid,
    caller: Uuid,
    callee: Uuid,
    parent: Uuid,
}

impl Fixture {
    async fn new() -> Self {
        let e = env().await;
        let (_, team) = org_and_team(&e).await;
        let runtime = fred_rust_agent::DEFINITION.provider;
        let template = control_plane::agents::template_id(
            team.organization,
            runtime,
            fred_rust_agent::AGENT_ID,
        );
        super::agent_enablement::activate_template(
            &mut e.pool.acquire().await.unwrap(),
            team.organization,
            runtime,
            fred_rust_agent::AGENT_ID,
            true,
        )
        .await
        .unwrap();
        let (caller, callee) = (Uuid::new_v4(), Uuid::new_v4());
        for (agent, name) in [(caller, "writer"), (callee, "legal")] {
            sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$3,$4,$5,$6,'{}','alice',$6)")
                .bind(agent).bind(team.id).bind(template).bind(runtime)
                .bind(fred_rust_agent::AGENT_ID).bind(name).execute(&e.pool).await.unwrap();
        }
        let parent = Uuid::new_v4();
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'alice',$2,$3,$4,$5,'writer',1)")
            .bind(parent).bind(team.id).bind(caller).bind(template).bind(runtime)
            .execute(&e.pool).await.unwrap();
        let identity = support::IdentityServer::start().await;
        let mut config: Configuration =
            serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
        config.security.user.realm_url = identity.realm.clone();
        config.security.m2m = None;
        config.security.delegation.accept_delegated_calls = true;
        config.security.delegation.service_accounts_only = true;
        let auth = Authenticator::start(config.security().unwrap())
            .await
            .unwrap();
        let app = routes(AppState {
            pool: e.pool.clone(),
            auth: std::sync::Arc::new(auth),
            onboarding: Default::default(),
            agent_catalog: Default::default(),
            lifecycle: Default::default(),
            directory: None,
            content: None,
            processing: None,
        });
        let now = chrono::Utc::now().timestamp();
        let workload = identity.sign(json!({
            "sub":"service-account-runtime", "preferred_username":"service-account-runtime",
            "azp":"runtime", "client_id":"runtime", "iss":identity.realm,
            "aud":"fred-delegation", "iat":now, "exp":now+300,
            "resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}
        }));
        Self {
            pool: e.pool,
            app,
            _identity: identity,
            workload,
            space: team.id,
            caller,
            callee,
            parent,
        }
    }

    async fn post(&self, path: &str, person: &str, agent: Uuid, body: &Value) -> (u16, Value) {
        let uri = format!("{path}?person={person}&run=run-1&agent={agent}");
        let response = self
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("authorization", format!("Bearer {}", self.workload))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn open_child(
        &self,
        parent: Uuid,
        person: &str,
        agent: Uuid,
        body: &Value,
    ) -> (u16, Value) {
        let path = format!("/spaces/{}/sessions/{parent}/children", self.space);
        self.post(&path, person, agent, body).await
    }

    fn child(&self, session: Uuid) -> Value {
        json!({"session_id": session, "parent_exchange_id": "exchange-1",
            "agent_instance_id": self.callee, "title": "Asked legal"})
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_runtime_opens_a_child_conversation_only_for_the_parent_owner() {
    let f = Fixture::new().await;
    let child = Uuid::new_v4();

    // Another person, or another caller agent, cannot hang a child on alice's conversation.
    let (status, _) = f
        .open_child(f.parent, "bob", f.caller, &f.child(child))
        .await;
    assert!(matches!(status, 403 | 404), "{status}");
    let (status, body) = f
        .open_child(f.parent, "alice", f.callee, &f.child(child))
        .await;
    assert_eq!(
        (status, body["code"].as_str()),
        (403, Some("delegation_target_mismatch"))
    );
    let (status, _) = f
        .open_child(Uuid::new_v4(), "alice", f.caller, &f.child(child))
        .await;
    assert_eq!(status, 404);

    let (status, body) = f
        .open_child(f.parent, "alice", f.caller, &f.child(child))
        .await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["parent_session_id"], json!(f.parent));
    assert_eq!(body["agent_instance_id"], json!(f.callee));
    assert_eq!(body["title"], "Asked legal");
    let pending: bool =
        sqlx::query_scalar("select title_pending from session_metadata where session_id=$1")
            .bind(child)
            .fetch_one(&f.pool)
            .await
            .unwrap();
    assert!(!pending, "a child never claims a generated title");

    // A retry of the same call returns the same conversation; a different call cannot reuse it.
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &f.child(child))
        .await;
    assert_eq!(status, 200);
    let mut other = f.child(child);
    other["parent_exchange_id"] = json!("exchange-2");
    let (status, _) = f.open_child(f.parent, "alice", f.caller, &other).await;
    assert_eq!(status, 409);

    // Depth 1: a child conversation cannot delegate again.
    let (status, body) = f
        .open_child(child, "alice", f.callee, &f.child(Uuid::new_v4()))
        .await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("delegation_depth_exceeded"))
    );

    // Children stay out of the sidebar listing.
    let listed: i64 = sqlx::query_scalar(
        "select count(*) from session_metadata where space_id=$1 and parent_session_id is null",
    )
    .bind(f.space)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(listed, 1);

    // A retired parent gains no child.
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle
        .accept_session(&f.pool, "alice", f.space, f.parent, false)
        .await
        .unwrap();
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &f.child(Uuid::new_v4()))
        .await;
    assert_eq!(status, 404);
}

// One user message opens at most three delegated calls (runtime MAX_CALLS_PER_TURN);
// retries never count again, race into a conflict or recreate a retired child.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_parent_exchange_opens_at_most_three_children_and_retries_stay_idempotent() {
    let f = Fixture::new().await;
    let call = |session: Uuid, exchange: &str| {
        let mut body = f.child(session);
        body["parent_exchange_id"] = json!(exchange);
        body
    };
    // Identical concurrent retries both get the same conversation.
    let first = Uuid::new_v4();
    let retried = call(first, "limit");
    let (a, b) = tokio::join!(
        f.open_child(f.parent, "alice", f.caller, &retried),
        f.open_child(f.parent, "alice", f.caller, &retried),
    );
    let mut statuses = [a.0, b.0];
    statuses.sort();
    assert_eq!(statuses, [200, 201], "{a:?} {b:?}");
    let mut children = vec![first];
    for _ in 0..2 {
        let child = Uuid::new_v4();
        let (status, body) = f
            .open_child(f.parent, "alice", f.caller, &call(child, "limit"))
            .await;
        assert_eq!(status, 201, "{body}");
        children.push(child);
    }
    let (status, body) = f
        .open_child(f.parent, "alice", f.caller, &call(Uuid::new_v4(), "limit"))
        .await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("call_limit_reached"))
    );
    for child in &children {
        let (status, _) = f
            .open_child(f.parent, "alice", f.caller, &call(*child, "limit"))
            .await;
        assert_eq!(status, 200);
    }
    // The limit is per exchange.
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &call(Uuid::new_v4(), "next"))
        .await;
    assert_eq!(status, 201);

    // A retired, then purged, child is not recreated by a runtime retry.
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    let receipt = lifecycle
        .accept_session(&f.pool, "alice", f.space, first, false)
        .await
        .unwrap();
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &call(first, "limit"))
        .await;
    assert_eq!(status, 404);
    sqlx::query("update deletion set due_at=requested_at where id=$1")
        .bind(receipt.id)
        .execute(&f.pool)
        .await
        .unwrap();
    control_plane::lifecycle::cleanup::batch(&f.pool, receipt.id, &Default::default(), None)
        .await
        .unwrap();
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &call(first, "limit"))
        .await;
    assert_eq!(status, 404);
}

// The parent link is part of the immutable association.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_child_parent_link_is_immutable() {
    let f = Fixture::new().await;
    let child = Uuid::new_v4();
    let (status, _) = f
        .open_child(f.parent, "alice", f.caller, &f.child(child))
        .await;
    assert_eq!(status, 201);
    for update in [
        "update session_metadata set parent_session_id=null, parent_exchange_id=null where session_id=$1",
        "update session_metadata set parent_exchange_id='exchange-2' where session_id=$1",
    ] {
        let error = sqlx::query(update)
            .bind(child)
            .execute(&f.pool)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("immutable"), "{error}");
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_runtime_reads_profiles_of_usable_agents_for_the_person() {
    let f = Fixture::new().await;
    let path = format!("/spaces/{}/agent-instances/profiles", f.space);
    let ids = json!({"agent_instance_ids": [f.callee, Uuid::new_v4()]});
    let (status, body) = f.post(&path, "alice", f.caller, &ids).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body.as_array().map(Vec::len), Some(1));
    assert_eq!(body[0]["display_name"], "legal");
    let (status, _) = f.post(&path, "bob", f.caller, &ids).await;
    assert!(matches!(status, 403 | 404), "{status}");
    // No ids: every agent callable from the space, the delegation default.
    let (status, body) = f
        .post(&path, "alice", f.caller, &json!({"agent_instance_ids": []}))
        .await;
    assert_eq!(status, 200, "{body}");
    let mut every = ids_of(&body);
    every.sort();
    let mut expected = vec![f.callee.to_string(), f.caller.to_string()];
    expected.sort();
    assert_eq!(every, expected);
    // Up to 200 agents, the caller among them, read in one request.
    let mut many: Vec<Uuid> = (0..199).map(|_| Uuid::new_v4()).collect();
    many.push(f.caller);
    let (status, body) = f
        .post(
            &path,
            "alice",
            f.caller,
            &json!({"agent_instance_ids": many}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body[0]["display_name"], "writer");
    many.push(Uuid::new_v4());
    let (status, _) = f
        .post(
            &path,
            "alice",
            f.caller,
            &json!({"agent_instance_ids": many}),
        )
        .await;
    assert_eq!(status, 422);
}

impl Fixture {
    async fn agent(&self, space: Uuid, name: &str) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) select $1,$2,template_id,source_runtime_id,source_agent_id,$3,'{\"selected_capability_ids\":[]}','alice',$3 from agent_instance where agent_instance_id=$4")
            .bind(id).bind(space).bind(name).bind(self.caller).execute(&self.pool).await.unwrap();
        id
    }

    async fn get(&self, path: &str, person: &str) -> (u16, Value) {
        let response = self
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header(
                        "authorization",
                        format!("Bearer {}", self._identity.token(person)),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }
}

/// Adds a team agent to a project, as the project's Agents page does.
async fn add_to_project(pool: &sqlx::PgPool, project: Uuid, agent: Uuid) {
    sqlx::query("insert into project_team_agent(project_space_id,team_space_id,agent_instance_id) select $1,space_id,agent_instance_id from agent_instance where agent_instance_id=$2")
        .bind(project).bind(agent).execute(pool).await.unwrap();
}

fn ids(body: &Value) -> Vec<Value> {
    body.as_array()
        .map(|items| {
            items
                .iter()
                .map(|i| i["agent_instance_id"].clone())
                .collect()
        })
        .unwrap_or_default()
}

// Strictly upward (#3799): a project agent calls its own and its team's agents; a team
// agent never calls a project agent, and a project never reaches a sibling project.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_project_agent_calls_its_team_agents_never_downward_or_sideways() {
    let f = Fixture::new().await;
    let team = f.space;
    let project = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        team,
        "P".into(),
        "alice",
    )
    .await
    .unwrap();
    let sibling = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        team,
        "Q".into(),
        "alice",
    )
    .await
    .unwrap();
    let analyst = f.agent(project.id, "analyst").await;
    let other = f.agent(sibling.id, "other").await;
    sqlx::query("update agent_instance set tuning='{\"selected_capability_ids\":[]}' where agent_instance_id=$1")
        .bind(f.callee).execute(&f.pool).await.unwrap();
    add_to_project(&f.pool, project.id, f.callee).await;
    let parent = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select $1,'alice',$2,agent_instance_id,template_id,source_runtime_id,display_name,1 from agent_instance where agent_instance_id=$3")
        .bind(parent).bind(project.id).bind(analyst).execute(&f.pool).await.unwrap();

    // Listings: the project sees its own agents first, then its team's, never a sibling's.
    let (status, body) = f
        .get(
            &format!("/spaces/{}/agent-instances/callable", project.id),
            "alice",
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let listed = ids(&body);
    assert_eq!(listed.first(), Some(&json!(analyst)));
    assert!(listed.contains(&json!(f.callee)) && !listed.contains(&json!(other)));
    let legal = body
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["agent_instance_id"] == json!(f.callee))
        .unwrap();
    assert_eq!(
        (legal["space_id"].clone(), legal["space_kind"].as_str()),
        (json!(team), Some("team"))
    );
    let (_, body) = f
        .get(&format!("/spaces/{team}/agent-instances/callable"), "alice")
        .await;
    let listed = ids(&body);
    assert!(!listed.contains(&json!(analyst)) && !listed.contains(&json!(other)));
    let (status, body) = f
        .post(
            &format!("/spaces/{}/agent-instances/profiles", project.id),
            "alice",
            analyst,
            &json!({"agent_instance_ids": [f.callee, other]}),
        )
        .await;
    assert_eq!((status, ids(&body)), (200, vec![json!(f.callee)]), "{body}");

    // Upward call: the child stays in the project and records the team as the agent's space.
    let child = Uuid::new_v4();
    let call = |agent: Uuid, session: Uuid| {
        json!({"session_id": session, "parent_exchange_id": "exchange-1",
            "agent_instance_id": agent, "title": "Asked legal"})
    };
    let children = format!("/spaces/{}/sessions/{parent}/children", project.id);
    let (status, body) = f
        .post(&children, "alice", analyst, &call(f.callee, child))
        .await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(
        (body["space_id"].clone(), body["agent_space_id"].clone()),
        (json!(project.id), json!(team))
    );
    let (status, body) = f
        .get(&format!("/spaces/{}/sessions/{child}", project.id), "alice")
        .await;
    assert_eq!(
        (status, body["agent_display_name"].as_str()),
        (200, Some("legal")),
        "{body}"
    );

    // Sideways and downward calls are refused.
    let (status, _) = f
        .post(&children, "alice", analyst, &call(other, Uuid::new_v4()))
        .await;
    assert_eq!(status, 404);
    let downward = format!("/spaces/{team}/sessions/{}/children", f.parent);
    let (status, _) = f
        .post(&downward, "alice", f.caller, &call(analyst, Uuid::new_v4()))
        .await;
    assert_eq!(status, 404);

    // The team callee runs in the project, which holds its conversation: the project's
    // context chain and corpus; only its own resources use the team (`agent_space_id`).
    for (id, text) in [
        (project.organization, "Organization context"),
        (team, "Team context"),
        (project.id, "Project context"),
    ] {
        sqlx::query("insert into space_context(space_id,text,updated_by,updated_at) values($1,$2,'alice',now())")
            .bind(id).bind(text).execute(&f.pool).await.unwrap();
    }
    sqlx::query("insert into user_context(user_id,text,updated_at) values('alice','Alice profile',now()),('bob','Bob private profile',now())")
        .execute(&f.pool).await.unwrap();
    let (status, body) = f
        .get(
            &format!(
                "/spaces/{}/agent-instances/{}/runtime?conversation={child}",
                project.id, f.callee
            ),
            "alice",
        )
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        (body["space"]["id"].clone(), body["agent_space_id"].clone()),
        (json!(project.id), json!(team))
    );
    // The conversation's readable path, independently of the callee's home space.
    assert_eq!(
        body["authorized_space_ids"],
        json!([project.organization, team, project.id])
    );
    assert_eq!(body["user_context"], "Alice profile");
    let contexts = body["space_contexts"].as_array().unwrap();
    assert_eq!(
        contexts
            .iter()
            .map(|c| c["space_id"].clone())
            .collect::<Vec<_>>(),
        vec![json!(project.organization), json!(team), json!(project.id)]
    );
    assert_eq!(contexts[2]["text"], "Project context");
    // The conversation is the project's: it cannot be run from the team.
    let (status, _) = f
        .get(
            &format!(
                "/spaces/{team}/agent-instances/{}/runtime?conversation={child}",
                f.callee
            ),
            "alice",
        )
        .await;
    assert_eq!(status, 404);
}

// Deleting a conversation retires its hidden delegated children (#3799), and a late
// usage report of a purged child still lands in the conversation's (project) space,
// even though the callee is a team agent.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn deleting_a_parent_retires_its_children_and_keeps_late_usage_in_the_project() {
    let f = Fixture::new().await;
    let team = f.space;
    let project = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        team,
        "P".into(),
        "alice",
    )
    .await
    .unwrap();
    let analyst = f.agent(project.id, "analyst").await;
    sqlx::query("update agent_instance set tuning='{\"selected_capability_ids\":[]}' where agent_instance_id=$1")
        .bind(f.callee).execute(&f.pool).await.unwrap();
    add_to_project(&f.pool, project.id, f.callee).await;
    let parent = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select $1,'alice',$2,agent_instance_id,template_id,source_runtime_id,display_name,1 from agent_instance where agent_instance_id=$3")
        .bind(parent).bind(project.id).bind(analyst).execute(&f.pool).await.unwrap();
    let child = Uuid::new_v4();
    let (status, body) = f
        .post(
            &format!("/spaces/{}/sessions/{parent}/children", project.id),
            "alice",
            analyst,
            &json!({"session_id": child, "parent_exchange_id": "exchange-1",
                "agent_instance_id": f.callee, "title": "Asked legal"}),
        )
        .await;
    assert_eq!(status, 201, "{body}");

    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    let receipt = lifecycle
        .accept_session(&f.pool, "alice", project.id, parent, false)
        .await
        .unwrap();
    // The child is retired in the same transaction, under its own receipt and deadline.
    let (operation, due_at, target_parent): (Uuid, chrono::DateTime<chrono::Utc>, Uuid) =
        sqlx::query_as(
            "select d.id, d.due_at, d.target_parent_id from session_metadata s
             join deletion d on d.id = s.deletion_id and d.target_id = s.session_id
             where s.session_id = $1 and d.target_kind = 'session'",
        )
        .bind(child)
        .fetch_one(&f.pool)
        .await
        .unwrap();
    assert_ne!(operation, receipt.id);
    assert_eq!((due_at, target_parent), (receipt.due_at, project.id));
    // A replay neither duplicates the child receipt nor fails.
    lifecycle
        .accept_session(&f.pool, "alice", project.id, parent, false)
        .await
        .unwrap();
    let receipts: i64 = sqlx::query_scalar(
        "select count(*) from deletion where target_kind='session' and target_id=$1",
    )
    .bind(child)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(receipts, 1);

    // The same retirement pipeline purges both conversations.
    sqlx::query("update deletion set due_at=requested_at where id = any($1)")
        .bind([receipt.id, operation])
        .execute(&f.pool)
        .await
        .unwrap();
    for id in [receipt.id, operation] {
        control_plane::lifecycle::cleanup::batch(&f.pool, id, &Default::default(), None)
            .await
            .unwrap();
    }
    let (completed, remaining): (i64, i64) = sqlx::query_as(
        "select (select count(*) from deletion where id = any($1) and status='completed'),
                (select count(*) from session_metadata where session_id = any($2))",
    )
    .bind([receipt.id, operation])
    .bind([parent, child])
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!((completed, remaining), (2, 0));

    // The callee's runtime reports usage late, in the conversation's (project) space.
    let usage = |space: Uuid, key: Uuid| {
        Request::builder()
            .method("POST")
            .uri(format!(
                "/spaces/{space}/sessions/{child}/exchanges/late-turn/usage"
            ))
            .header("authorization", format!("Bearer {}", f.workload))
            .header("content-type", "application/json")
            .header("Idempotency-Key", key.to_string())
            .body(Body::from(
                json!({"occurred_at": "2026-01-01T12:00:00Z", "models": [{
                    "model_source_id": "test-source", "upstream_model_id": "test-model",
                    "input_tokens": 10, "output_tokens": 3, "cache_read_tokens": 0,
                    "cache_creation_tokens": 0}]})
                .to_string(),
            ))
            .unwrap()
    };
    let report = Uuid::new_v4();
    let response = f
        .app
        .clone()
        .oneshot(usage(project.id, report))
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 204);
    let response = f
        .app
        .clone()
        .oneshot(usage(team, Uuid::new_v4()))
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 404);
    let recorded: (Uuid, String, Uuid) = sqlx::query_as(
        "select space_id, user_id, agent_instance_id from model_usage where report_id=$1",
    )
    .bind(report)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(recorded, (project.id, "alice".into(), f.callee));
}

impl Fixture {
    async fn user_post(&self, path: &str, person: &str, body: &Value) -> (u16, Value) {
        let response = self
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header(
                        "authorization",
                        format!("Bearer {}", self._identity.token(person)),
                    )
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }
}

// A person opens a project conversation with a team agent: the conversation is the
// project's and the agent runs there, with the project's context and corpus. Someone
// without a role on the team cannot use its agent from the project (404, as unknown).
// Proves: I30
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn a_team_agent_opened_in_a_project_runs_in_the_project() {
    let f = Fixture::new().await;
    let team = f.space;
    let project = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        team,
        "P".into(),
        "alice",
    )
    .await
    .unwrap();
    let counsel = f.agent(team, "counsel").await;
    add_to_project(&f.pool, project.id, counsel).await;
    let session = Uuid::new_v4();
    let open = json!({"session_id": session, "agent_instance_id": counsel,
        "agent_configuration_revision": 1, "title": "Ask legal"});
    let (status, body) = f
        .user_post(&format!("/spaces/{}/sessions", project.id), "alice", &open)
        .await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(
        (body["space_id"].clone(), body["agent_space_id"].clone()),
        (json!(project.id), json!(team))
    );
    assert_eq!(body["agent_deleted"], false);
    let (status, body) = f
        .get(
            &format!(
                "/spaces/{}/agent-instances/{}/runtime?conversation={session}",
                project.id, counsel
            ),
            "alice",
        )
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        (body["space"]["id"].clone(), body["agent_space_id"].clone()),
        (json!(project.id), json!(team))
    );
    // Corpus follows the conversation and readable ancestors, independently of agent ownership.
    assert_eq!(
        body["authorized_space_ids"],
        json!([project.organization, team, project.id])
    );
    // Even without business context, the chain names every readable Wiki source.
    let levels = body["space_contexts"].as_array().unwrap();
    assert_eq!(
        levels
            .iter()
            .map(|level| (
                level["space_id"].clone(),
                level["kind"].clone(),
                level["text"].clone()
            ))
            .collect::<Vec<_>>(),
        vec![
            (
                json!(project.organization),
                json!("organization"),
                Value::Null
            ),
            (json!(team), json!("team"), Value::Null),
            (json!(project.id), json!("project"), Value::Null),
        ]
    );
    assert_eq!(levels[2]["name"], "P");
    // Local and inherited agents receive the same conversation-based corpus.
    let local = f.agent(project.id, "local").await;
    for (space, agent, corpus) in [
        (
            project.id,
            local,
            json!([project.organization, team, project.id]),
        ),
        (team, counsel, json!([project.organization, team])),
    ] {
        let (status, body) = f
            .get(
                &format!("/spaces/{space}/agent-instances/{agent}/runtime"),
                "alice",
            )
            .await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["authorized_space_ids"], corpus);
    }
    // A project-only member reads no team agent: the team's Read check refuses it.
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'bob','member')")
        .bind(project.id)
        .execute(&f.pool)
        .await
        .unwrap();
    let mut other = open.clone();
    other["session_id"] = json!(Uuid::new_v4());
    let (status, _) = f
        .user_post(&format!("/spaces/{}/sessions", project.id), "bob", &other)
        .await;
    // Refused as an unknown agent: its existence stays hidden too.
    assert_eq!(status, 404);
    let (status, _) = f
        .get(
            &format!("/spaces/{}/agent-instances/{counsel}/runtime", project.id),
            "bob",
        )
        .await;
    assert_eq!(status, 404);
    // A disabled team agent is refused in its projects with the reason, as in its team.
    sqlx::query("update agent_instance set enabled=false where agent_instance_id=$1")
        .bind(counsel)
        .execute(&f.pool)
        .await
        .unwrap();
    other["session_id"] = json!(Uuid::new_v4());
    let (status, body) = f
        .user_post(&format!("/spaces/{}/sessions", project.id), "alice", &other)
        .await;
    assert_eq!(status, 409);
    assert_eq!(body["code"], "agent_instance_disabled");
    // SQL keeps a sibling project's agent out of this project's conversations.
    let sibling = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        team,
        "Q".into(),
        "alice",
    )
    .await
    .unwrap();
    let stranger = f.agent(sibling.id, "stranger").await;
    let refused = sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select $1,'alice',$2,agent_instance_id,template_id,source_runtime_id,'stranger',1 from agent_instance where agent_instance_id=$3")
        .bind(Uuid::new_v4()).bind(project.id).bind(stranger)
        .execute(&f.pool).await.unwrap_err();
    assert!(
        refused.to_string().contains("association is inconsistent"),
        "{refused}"
    );
}

fn ids_of(body: &Value) -> Vec<String> {
    ids(body)
        .into_iter()
        .filter_map(|id| id.as_str().map(str::to_owned))
        .collect()
}

async fn check_navigation_permissions(f: &Fixture, subject: &str, space: &Value) {
    let id = Uuid::parse_str(space["id"].as_str().unwrap()).unwrap();
    for permission in control_plane::roles::SpacePermission::ALL {
        let allowed = control_plane::authorization::authorize(&f.pool, subject, id, permission)
            .await
            .is_ok();
        assert_eq!(
            space["permissions"]
                .as_array()
                .unwrap()
                .contains(&json!(permission)),
            allowed,
            "{subject} {id} {permission:?}"
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn navigation_permissions_match_each_space_and_exclude_retired_subtrees() {
    let f = Fixture::new().await;
    let team = spaces::load(&f.pool, f.space).await.unwrap();
    let project = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Project,
        f.space,
        "Project".into(),
        "alice",
    )
    .await
    .unwrap();
    let personal = spaces::create_personal_space(&f.pool, "alice", team.organization)
        .await
        .unwrap()
        .0;
    let (status, before) = f.get("/me/spaces", "alice").await;
    assert_eq!(status, 200);
    for id in [team.organization, team.id, project.id, personal.id] {
        let space = before
            .as_array()
            .unwrap()
            .iter()
            .find(|space| space["id"] == json!(id))
            .unwrap();
        check_navigation_permissions(&f, "alice", space).await;
    }
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle
        .accept(&f.pool, "fixture-root", team.id, false)
        .await
        .unwrap();
    let (status, after) = f.get("/me/spaces", "alice").await;
    assert_eq!(status, 200);
    let ids: Vec<_> = after
        .as_array()
        .unwrap()
        .iter()
        .map(|space| space["id"].as_str().unwrap())
        .collect();
    for id in [team.id, project.id] {
        assert!(!ids.contains(&id.to_string().as_str()));
        assert!(
            control_plane::authorization::authorize(&f.pool, "alice", id, Permission::Read)
                .await
                .is_err()
        );
    }
    for id in [team.organization, personal.id] {
        assert!(ids.contains(&id.to_string().as_str()));
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn access_events_follow_commits_and_never_grant_a_permission() {
    use control_plane::authorization::write_role;
    use futures::StreamExt;
    use tokio::time::{Duration, timeout};
    let f = Fixture::new().await;
    let org: Uuid = sqlx::query_scalar("select organization_id from space where id=$1")
        .bind(f.space)
        .fetch_one(&f.pool)
        .await
        .unwrap();
    let user = "access-test";
    write_role(
        &mut f.pool.acquire().await.unwrap(),
        None,
        user,
        Role::Member,
        org,
        true,
    )
    .await
    .unwrap();
    let response = f
        .app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/me/access-events")
                .header(
                    "authorization",
                    format!("Bearer {}", f._identity.token(user)),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let mut stream = response.into_body().into_data_stream();
    let mut tx = f.pool.begin().await.unwrap();
    write_role(&mut tx, None, user, Role::Editor, org, true)
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    write_role(
        &mut f.pool.acquire().await.unwrap(),
        None,
        "someone-else",
        Role::Editor,
        org,
        true,
    )
    .await
    .unwrap();
    assert!(
        timeout(Duration::from_millis(100), stream.next())
            .await
            .is_err()
    );
    for grant in [true, false] {
        let mut tx = f.pool.begin().await.unwrap();
        write_role(&mut tx, None, user, Role::Editor, org, grant)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let event = timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(event.as_ref(), b"data: true\n\n");
        let (status, spaces) = f.get("/me/spaces", user).await;
        assert_eq!(status, 200);
        assert_eq!(
            spaces[0]["permissions"]
                .as_array()
                .unwrap()
                .contains(&json!("write")),
            grant
        );
        assert_eq!(
            control_plane::authorization::authorize(&f.pool, user, org, Permission::Write)
                .await
                .is_ok(),
            grant
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn inherited_workspace_selection_preserves_readable_organization_sources() {
    let f = Fixture::new().await;
    let org: Uuid = sqlx::query_scalar("select organization_id from space where id=$1")
        .bind(f.space)
        .fetch_one(&f.pool)
        .await
        .unwrap();
    let agent = f.agent(org, "common").await;
    for (role, selectable) in [
        (Role::Member, false),
        (Role::OrganizationObserver, false),
        (Role::Editor, true),
        (Role::Analyst, true),
        (Role::Owner, true),
        (Role::OrganizationAdmin, true),
    ] {
        let subject = format!("selection-{}", role.as_str());
        control_plane::authorization::write_role(
            &mut f.pool.acquire().await.unwrap(),
            None,
            &subject,
            role,
            org,
            true,
        )
        .await
        .unwrap();
        let (status, spaces) = f.get("/me/spaces", &subject).await;
        assert_eq!(status, 200, "{spaces}");
        assert_eq!(spaces[0]["selectable"], selectable);
        check_navigation_permissions(&f, &subject, &spaces[0]).await;
        assert!(
            control_plane::authorization::authorize(&f.pool, &subject, org, Permission::Read)
                .await
                .is_ok()
        );
        let body = json!({"session_id":Uuid::new_v4(),"agent_instance_id":agent,"agent_configuration_revision":1});
        let created = f
            .user_post(&format!("/spaces/{org}/sessions"), &subject, &body)
            .await;
        assert_eq!(
            created.0,
            if selectable { 201 } else { 403 },
            "{role:?}: {created:?}"
        );
    }
    let (_, spaces) = f.get("/me/spaces", "alice").await;
    assert!(
        spaces
            .as_array()
            .unwrap()
            .iter()
            .all(|space| space["selectable"] == true)
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn inherited_wiki_reads_retain_admission_without_widening_proposals() {
    let f = Fixture::new().await;
    let current = spaces::load(&f.pool, f.space).await.unwrap();
    let org = current.organization;
    let other = support::member_organization(&f.pool, "Other Wiki", "bob")
        .await
        .unwrap();
    let sibling = spaces::create_space(
        &f.pool,
        "alice",
        SpaceKind::Team,
        org,
        "Sibling Wiki".into(),
        "alice",
    )
    .await
    .unwrap();
    let admitted =
        control_plane::authorization::readable_path(&f.pool, "alice", &current.path, None)
            .await
            .unwrap();
    assert_eq!(admitted, vec![org, f.space]);
    let page = Uuid::new_v4();
    let revision = Uuid::new_v4();
    sqlx::query("insert into wiki_page(page_id,space_id,slug,title,updated_by) values($1,$2,'published','Published','alice')")
        .bind(page).bind(org).execute(&f.pool).await.unwrap();
    sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id) values($1,$2,$3,'page','Common policy','published','alice')")
        .bind(revision).bind(org).bind(page).execute(&f.pool).await.unwrap();
    sqlx::query("update wiki_page set current_revision_id=$1 where page_id=$2")
        .bind(revision)
        .bind(page)
        .execute(&f.pool)
        .await
        .unwrap();
    let request = |space: Uuid, resource: String, corpus: String, method: &'static str| {
        let app = f.app.clone();
        let token = f.workload.clone();
        let (session, agent) = (f.parent, f.caller);
        async move {
            let response = app.oneshot(Request::builder().method(method)
                .uri(format!("/spaces/{space}/wiki/{resource}?person=alice&run=run-1&agent={agent}&session_id={session}&authorized_space_ids={corpus}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(Body::from(json!({"title":"Forbidden","content_md":"No"}).to_string())).unwrap()).await.unwrap();
            response.status().as_u16()
        }
    };
    let corpus = admitted
        .iter()
        .map(Uuid::to_string)
        .collect::<Vec<_>>()
        .join(",");
    assert_eq!(
        request(org, "pages/published".into(), corpus.clone(), "GET").await,
        200
    );
    assert_eq!(
        request(org, "pages".into(), f.space.to_string(), "GET").await,
        404
    );
    for denied in [sibling.id, other.id] {
        assert_eq!(
            request(denied, "pages".into(), denied.to_string(), "GET").await,
            404
        );
    }
    let forged = f
        .get(
            &format!("/spaces/{org}/wiki/pages?authorized_space_ids={org}"),
            "bob",
        )
        .await;
    assert_eq!(forged.0, 403, "{forged:?}");
    // Subsequent revocation changes the next admission, not this turn's resource reads.
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='alice'")
        .bind(org)
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(
        control_plane::authorization::readable_path(&f.pool, "alice", &current.path, None)
            .await
            .unwrap(),
        vec![f.space]
    );
    assert_eq!(
        request(org, "pages/published".into(), corpus.clone(), "GET").await,
        200
    );
    for (resource, expected) in [
        (format!("pages/{page}/revisions"), 404),
        ("proposals".into(), 403),
        (format!("proposals/{revision}"), 404),
        ("rules".into(), 404),
        (format!("revisions/{}/content", Uuid::new_v4()), 404),
    ] {
        assert_eq!(
            request(org, resource.clone(), corpus.clone(), "GET").await,
            expected,
            "{resource}"
        );
    }
    assert_eq!(
        request(org, "proposals/page".into(), corpus, "POST").await,
        404
    );
}
