// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::Router;
use control_plane::{
    agents::{PlatformConfig, RuntimeCatalogSource, enablement},
    api::{AppState, routes},
};
use serde_json::{Value, json};
use std::sync::Arc;

struct Fixture {
    e: Env,
    app: Router,
    identity: support::IdentityServer,
    org: Space,
    bid: Space,
    finance: Space,
    project: Space,
    personal: Space,
    foreign_team: Space,
}

impl Fixture {
    async fn new() -> Self {
        let e = env().await;
        let (org, bid) = org_and_team(&e).await;
        let finance = spaces::create_space(
            &e.pool,
            "alice",
            SpaceKind::Team,
            org.id,
            "Finance".into(),
            "alice",
        )
        .await
        .unwrap();
        let project = spaces::create_space(
            &e.pool,
            "alice",
            SpaceKind::Project,
            bid.id,
            "Tender".into(),
            "alice",
        )
        .await
        .unwrap();
        for space in [&org, &bid, &finance] {
            grant(&e, space.id, Role::Member, "bob").await;
        }
        spaces::grant(
            &e.pool,
            &e.subjects(),
            "fixture-root",
            org.id,
            Role::OrganizationAdmin,
            "technical",
        )
        .await
        .unwrap();
        let (personal, _) = spaces::create_personal_space(&e.pool, "bob", org.id)
            .await
            .unwrap();
        let foreign = support::member_organization(&e.pool, "Other", "alice")
            .await
            .unwrap();
        let foreign_team = spaces::create_space(
            &e.pool,
            "alice",
            SpaceKind::Team,
            foreign.id,
            "Foreign".into(),
            "alice",
        )
        .await
        .unwrap();
        sqlx::raw_sql(
            "insert into runtime_catalog(runtime_id,reachable) values('fixture-pod',true);
            insert into capability_offer(source_id,capability_id,version,descriptor,advertised)
            values('fixture-pod','tool','1','{}',true),('fixture-pod','second','1','{}',true);",
        )
        .execute(&e.pool)
        .await
        .unwrap();
        let identity = support::IdentityServer::start().await;
        for uid in ["alice", "bob", "technical", "fixture-root"] {
            identity.users.lock().await.insert(uid.into(), uid.into());
        }
        let app = routes(AppState {
            pool: e.pool.clone(),
            agent_catalog: PlatformConfig {
                runtime_catalog_sources: vec![RuntimeCatalogSource {
                    runtime_id: "fixture-pod".into(),
                    // Activation reads retained observations; it must not call this endpoint.
                    base_url: "http://127.0.0.1:9".into(),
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
        Self {
            e,
            app,
            identity,
            org,
            bid,
            finance,
            project,
            personal,
            foreign_team,
        }
    }

    fn path(&self) -> String {
        format!("/organizations/{}/resource-activation", self.org.id)
    }

    async fn read(&self, actor: Option<&str>) -> (u16, Value) {
        support::request(
            &self.app,
            &self.identity,
            actor,
            "GET",
            &format!(
                "{}?kind=capability&source_id=fixture-pod&resource_id=tool",
                self.path()
            ),
            Value::Null,
        )
        .await
    }

    fn change(&self, revision: i64, scope: &str, personal: bool, teams: &[Uuid]) -> Value {
        json!({"target":{"kind":"capability","source_id":"fixture-pod","resource_id":"tool"},
            "expected_revision":revision,"enabled":true,"team_scope":scope,
            "personal_enabled":personal,"team_ids":teams})
    }

    async fn put(&self, actor: &str, input: Value) -> (u16, Value) {
        support::request(
            &self.app,
            &self.identity,
            Some(actor),
            "PUT",
            &self.path(),
            input,
        )
        .await
    }

    async fn usable(&self, space: &Space) -> bool {
        let policy = enablement::Policy::load_for_space(&self.e.pool, space)
            .await
            .unwrap();
        enablement::usable(&policy, space, "fixture-pod", "tool")
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_selected_teams_projects_and_explicit_personal_class() {
    let f = Fixture::new().await;
    let (status, initial) = f.read(Some("alice")).await;
    assert_eq!(status, 200, "{initial}");
    assert_eq!(initial["revision"], 0);
    assert_eq!(initial["enabled"], false);
    assert_eq!(initial["personal_enabled"], false);
    assert_eq!(initial["team_scope"], "selected");
    assert_eq!(initial["team_ids"], json!([]));
    assert!(!f.usable(&f.bid).await);
    let (status, selected) = f
        .put("alice", f.change(0, "selected", false, &[f.bid.id]))
        .await;
    assert_eq!(status, 200, "{selected}");
    assert!(f.usable(&f.bid).await);
    assert!(f.usable(&f.project).await);
    assert!(!f.usable(&f.finance).await);
    // Bob belongs to both teams: neither membership contributes to his personal policy.
    assert!(!f.usable(&f.personal).await);
    let future = spaces::create_space(
        &f.e.pool,
        "alice",
        SpaceKind::Team,
        f.org.id,
        "Future".into(),
        "alice",
    )
    .await
    .unwrap();
    assert!(!f.usable(&future).await);
    let (status, all) = f
        .put(
            "alice",
            f.change(selected["revision"].as_i64().unwrap(), "all", false, &[]),
        )
        .await;
    assert_eq!(status, 200, "{all}");
    assert!(f.usable(&future).await);
    assert!(f.usable(&f.finance).await);
    assert!(!f.usable(&f.personal).await);
    let (status, personal) = f
        .put(
            "alice",
            f.change(
                all["revision"].as_i64().unwrap(),
                "selected",
                true,
                &[f.bid.id],
            ),
        )
        .await;
    assert_eq!(status, 200, "{personal}");
    assert!(f.usable(&f.personal).await);
    assert!(!f.usable(&f.finance).await);
    // The explicit class applies to newly created personal spaces too.
    let (other_personal, _) = spaces::create_personal_space(&f.e.pool, "alice", f.org.id)
        .await
        .unwrap();
    assert!(f.usable(&other_personal).await);
    let mut disabled = f.change(
        personal["revision"].as_i64().unwrap(),
        "selected",
        true,
        &[f.bid.id],
    );
    disabled["enabled"] = json!(false);
    let (status, result) = f.put("alice", disabled).await;
    assert_eq!(status, 200, "{result}");
    for space in [&f.org, &f.bid, &f.project, &f.personal, &future] {
        assert!(!f.usable(space).await);
    }
    // Governing offers never changes Bob's existing membership/content rights.
    assert!(
        authorization::authorize(&f.e.pool, "bob", f.bid.id, Permission::Read)
            .await
            .is_ok()
    );
    assert!(
        authorization::authorize(&f.e.pool, "bob", f.finance.id, Permission::Read)
            .await
            .is_ok()
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_requires_business_owner_and_same_organization_team() {
    let f = Fixture::new().await;
    assert_eq!(f.read(None).await.0, 401);
    for (actor, expected) in [("bob", 403), ("technical", 403), ("fixture-root", 404)] {
        assert_eq!(f.read(Some(actor)).await.0, expected, "actor={actor}");
        assert_eq!(
            f.put(actor, f.change(0, "all", true, &[])).await.0,
            expected,
            "actor={actor}"
        );
    }
    for team in [
        f.foreign_team.id,
        f.org.id,
        f.project.id,
        f.personal.id,
        Uuid::new_v4(),
    ] {
        let (status, body) = f
            .put("alice", f.change(0, "selected", false, &[team]))
            .await;
        assert!(
            matches!(status, 404 | 422),
            "invalid team={team}, status={status}: {body}"
        );
    }
    assert_eq!(
        f.put(
            "alice",
            f.change(0, "selected", false, &[f.bid.id, f.bid.id])
        )
        .await
        .0,
        422
    );
    assert_eq!(
        f.put("alice", f.change(0, "all", false, &[f.bid.id]))
            .await
            .0,
        422
    );
    let (status, unchanged) = f.read(Some("alice")).await;
    assert_eq!(status, 200, "{unchanged}");
    assert_eq!(unchanged["revision"], 0);
    assert!(!f.usable(&f.bid).await);
    let (status, teams) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &format!("{}/teams", f.path()),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{teams}");
    let ids: std::collections::BTreeSet<_> = teams["teams"]
        .as_array()
        .unwrap()
        .iter()
        .map(|team| Uuid::parse_str(team["id"].as_str().unwrap()).unwrap())
        .collect();
    assert_eq!(
        ids,
        std::collections::BTreeSet::from([f.bid.id, f.finance.id])
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_serializes_conflicting_edits_and_revokes_offline() {
    let f = Fixture::new().await;
    let (left, right) = tokio::join!(
        f.put("alice", f.change(0, "selected", false, &[f.bid.id])),
        f.put("alice", f.change(0, "selected", false, &[f.finance.id]))
    );
    let mut statuses = [left.0, right.0];
    statuses.sort();
    assert_eq!(statuses, [200, 409], "{left:?} {right:?}");
    let (_, state) = f.read(Some("alice")).await;
    let allowed = state["team_ids"][0].as_str().unwrap();
    assert_eq!(f.usable(&f.bid).await, allowed == f.bid.id.to_string());
    assert_eq!(
        f.usable(&f.finance).await,
        allowed == f.finance.id.to_string()
    );
    sqlx::raw_sql(
        "update capability_offer set advertised=false where source_id='fixture-pod';
        update runtime_catalog set reachable=false where runtime_id='fixture-pod';",
    )
    .execute(&f.e.pool)
    .await
    .unwrap();
    let mut revoke = f.change(state["revision"].as_i64().unwrap(), "selected", false, &[]);
    revoke["enabled"] = json!(false);
    let (status, disabled) = f.put("alice", revoke).await;
    assert_eq!(status, 200, "{disabled}");
    assert!(!f.usable(&f.bid).await);
    assert!(!f.usable(&f.finance).await);
    let (status, body) = f
        .put(
            "alice",
            f.change(disabled["revision"].as_i64().unwrap(), "all", false, &[]),
        )
        .await;
    assert_eq!(status, 409, "{body}");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_does_not_override_local_allow_lists() {
    let f = Fixture::new().await;
    let (status, saved) = f.put("alice", f.change(0, "all", false, &[])).await;
    assert_eq!(status, 200, "{saved}");
    sqlx::query("insert into space_capability_policy(space_id,source_id,revision,restricted,updated_by) values($1,'fixture-pod',1,true,'alice')")
        .bind(f.bid.id).execute(&f.e.pool).await.unwrap();
    assert!(!f.usable(&f.bid).await);
    assert!(!f.usable(&f.project).await);
    assert!(f.usable(&f.finance).await);
    sqlx::query("insert into space_capability_permission(space_id,source_id,capability_id) values($1,'fixture-pod','tool')")
        .bind(f.bid.id).execute(&f.e.pool).await.unwrap();
    assert!(f.usable(&f.bid).await);
    assert!(f.usable(&f.project).await);
    let (status, selected) = f
        .put(
            "alice",
            f.change(
                saved["revision"].as_i64().unwrap(),
                "selected",
                false,
                &[f.finance.id],
            ),
        )
        .await;
    assert_eq!(status, 200, "{selected}");
    assert!(!f.usable(&f.bid).await);
    assert!(!f.usable(&f.project).await);
    assert!(f.usable(&f.finance).await);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_owned_targets_are_private_and_apps_keep_personal_unsupported() {
    let f = Fixture::new().await;
    let connection = Uuid::new_v4();
    sqlx::query("insert into mcp_connection(id,logical_name,display_name,description,configuration,updated_by,space_id) values($1,'foreign','Foreign','',$2,'alice',$3)")
        .bind(connection).bind(json!({"url":"https://tools.invalid/mcp","authentication":{"kind":"none"}}))
        .bind(f.foreign_team.organization).execute(&f.e.pool).await.unwrap();
    let capability = format!("managed-mcp:{connection}");
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised,connection_id) values('$mcp',$1,'1','{}',true,$2)")
        .bind(&capability).bind(connection).execute(&f.e.pool).await.unwrap();
    let (status, body) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &format!(
            "{}?kind=capability&source_id=%24mcp&resource_id={capability}",
            f.path()
        ),
        Value::Null,
    )
    .await;
    assert_eq!(status, 404, "{body}");
    let mut input = f.change(0, "all", false, &[]);
    input["target"] = json!({"kind":"capability","source_id":"$mcp","resource_id":capability});
    let (status, body) = f.put("alice", input).await;
    assert_eq!(status, 404, "{body}");

    let application = Uuid::new_v4();
    let capability = format!("application:{application}");
    let mut tx = f.e.pool.begin().await.unwrap();
    sqlx::query(
        "insert into application_service(origin,organization_id) values('https://app.invalid',$1)",
    )
    .bind(f.org.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("insert into application(id,logical_name,ui_base_url,metadata,updated_by,organization_id) values($1,'app','https://app.invalid/','{}','alice',$2)")
        .bind(application).bind(f.org.id).execute(&mut *tx).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised,application_id) values('$applications',$1,'1','{\"kind\":\"application\"}',true,$2)")
        .bind(&capability).bind(application).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    let (status, body) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &format!(
            "{}?kind=capability&source_id=%24applications&resource_id={capability}",
            f.path()
        ),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["personal_supported"], false);
    let mut input = f.change(0, "all", true, &[]);
    input["target"] =
        json!({"kind":"capability","source_id":"$applications","resource_id":capability});
    let (status, body) = f.put("alice", input.clone()).await;
    assert_eq!(status, 422, "{body}");
    input["personal_enabled"] = json!(false);
    let (status, body) = f.put("alice", input).await;
    assert_eq!(status, 200, "{body}");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_inventory_is_paginated_and_organization_scoped() {
    let f = Fixture::new().await;
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised) select 'fixture-pod','page-'||i,'1','{}',true from generate_series(1,101) i")
        .execute(&f.e.pool).await.unwrap();
    sqlx::query("insert into organization_resource_activation(id,organization_id,updated_by,capability_source_id,capability_id) select gen_random_uuid(),$1,'alice','fixture-pod','page-'||i from generate_series(1,101) i")
        .bind(f.org.id).execute(&f.e.pool).await.unwrap();
    sqlx::query("insert into organization_resource_activation(id,organization_id,updated_by,capability_source_id,capability_id) values(gen_random_uuid(),$1,'alice','fixture-pod','tool')")
        .bind(f.foreign_team.organization).execute(&f.e.pool).await.unwrap();
    let path = format!("/organizations/{}/resource-activations", f.org.id);
    assert_eq!(
        support::request(&f.app, &f.identity, Some("bob"), "GET", &path, Value::Null)
            .await
            .0,
        403
    );
    let (status, first) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &path,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["items"].as_array().unwrap().len(), 100);
    let cursor = first["next_cursor"].as_str().unwrap();
    let (status, last) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &format!("{path}?after={cursor}"),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{last}");
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
    assert_eq!(last["next_cursor"], Value::Null);
    let ids: std::collections::BTreeSet<_> = first["items"]
        .as_array()
        .unwrap()
        .iter()
        .chain(last["items"].as_array().unwrap())
        .map(|item| item["target"]["resource_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 101);
    assert!(ids.iter().all(|id| id.starts_with("page-")));
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_fixed_dependencies_must_cover_the_audience_without_inventing_grants() {
    let f = Fixture::new().await;
    sqlx::query("insert into agent_template_offer(runtime_id,source_agent_id,advertised,supports_capabilities,default_capability_ids) values('fixture-pod','fixed',true,false,array['unobserved']),('fixture-pod','configurable',true,true,array['tool'])")
        .execute(&f.e.pool).await.unwrap();
    let agent_input = |name: &str, scope: &str, personal: bool, teams: &[Uuid]| {
        json!({
        "target":{"kind":"agent","source_id":"fixture-pod","resource_id":name},
        "expected_revision":0,"enabled":true,"team_scope":scope,"personal_enabled":personal,"team_ids":teams})
    };
    // The dependency comes from template discovery, even before capability links exist.
    assert_eq!(
        f.put(
            "alice",
            agent_input("fixed", "selected", false, &[f.bid.id])
        )
        .await
        .0,
        409
    );
    sqlx::query("update agent_template_offer set default_capability_ids=array['tool'] where source_agent_id='fixed'")
        .execute(&f.e.pool).await.unwrap();
    assert_eq!(
        f.put(
            "alice",
            agent_input("fixed", "selected", false, &[f.bid.id])
        )
        .await
        .0,
        409
    );
    let (status, tool) = f
        .put("alice", f.change(0, "selected", false, &[f.bid.id]))
        .await;
    assert_eq!(status, 200, "{tool}");
    for (scope, personal, teams) in [
        ("all", false, vec![]),
        ("selected", false, vec![f.finance.id]),
        ("selected", true, vec![f.bid.id]),
    ] {
        let (status, body) = f
            .put("alice", agent_input("fixed", scope, personal, &teams))
            .await;
        assert_eq!(status, 409, "{body}");
    }
    let (status, fixed) = f
        .put(
            "alice",
            agent_input("fixed", "selected", false, &[f.bid.id]),
        )
        .await;
    assert_eq!(status, 200, "{fixed}");
    let fixed_id = control_plane::agents::template_id(f.org.id, "fixture-pod", "fixed");
    for (space, expected) in [
        (&f.bid, true),
        (&f.project, true),
        (&f.finance, false),
        (&f.personal, false),
    ] {
        assert_eq!(
            authorization::can_use_agent(&f.e.pool, fixed_id, space)
                .await
                .unwrap(),
            expected
        );
    }
    let (status, configurable) = f
        .put("alice", agent_input("configurable", "all", true, &[]))
        .await;
    assert_eq!(status, 200, "{configurable}");
    let configurable_id =
        control_plane::agents::template_id(f.org.id, "fixture-pod", "configurable");
    assert!(
        authorization::can_use_agent(&f.e.pool, configurable_id, &f.finance)
            .await
            .unwrap()
    );
    assert!(
        authorization::can_use_agent(&f.e.pool, configurable_id, &f.personal)
            .await
            .unwrap()
    );
    assert!(!f.usable(&f.finance).await);
    assert!(!f.usable(&f.personal).await);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_omits_retiring_teams_without_blocking_governance() {
    let f = Fixture::new().await;
    let (status, initial) = f
        .put(
            "alice",
            f.change(0, "selected", false, &[f.bid.id, f.finance.id]),
        )
        .await;
    assert_eq!(status, 200, "{initial}");
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle
        .accept(&f.e.pool, "fixture-root", f.finance.id, false)
        .await
        .unwrap();
    let (status, current) = f.read(Some("alice")).await;
    assert_eq!(status, 200, "{current}");
    assert_eq!(current["team_ids"], json!([f.bid.id]));
    let (status, page) = support::request(
        &f.app,
        &f.identity,
        Some("alice"),
        "GET",
        &format!("/organizations/{}/resource-activations", f.org.id),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"][0]["team_ids"], json!([f.bid.id]));
    let mut disable = f.change(
        current["revision"].as_i64().unwrap(),
        "selected",
        false,
        &[f.bid.id],
    );
    disable["enabled"] = json!(false);
    let (status, disabled) = f.put("alice", disable).await;
    assert_eq!(status, 200, "{disabled}");
    assert_eq!(disabled["enabled"], false);
    let remaining: i64 = sqlx::query_scalar(
        "select count(*) from organization_resource_activation_team where team_id=$1",
    )
    .bind(f.finance.id)
    .fetch_one(&f.e.pool)
    .await
    .unwrap();
    assert_eq!(remaining, 0);
    let (status, body) = f
        .put(
            "alice",
            f.change(
                disabled["revision"].as_i64().unwrap(),
                "selected",
                false,
                &[f.finance.id],
            ),
        )
        .await;
    assert_eq!(status, 422, "{body}");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn resource_activation_template_discovery_preserves_capability_observations() {
    let f = Fixture::new().await;
    // This scenario starts before any capability observation or permission exists.
    sqlx::query("delete from capability_offer where source_id='fixture-pod'")
        .execute(&f.e.pool)
        .await
        .unwrap();
    let templates = vec![control_plane::agents::RuntimeTemplate {
        template_agent_id: "empty".into(),
        title: "Empty".into(),
        description: "No tools".into(),
        kind: "react".into(),
        public_version: None,
        metadata: Default::default(),
    }];
    let inventory = async || {
        let (status, body) = support::request(
            &f.app,
            &f.identity,
            Some("alice"),
            "GET",
            &format!("/organizations/{}/capabilities", f.org.id),
            Value::Null,
        )
        .await;
        assert_eq!(status, 200, "{body}");
        body.as_array()
            .unwrap()
            .iter()
            .find(|row| row["source_id"] == "fixture-pod")
            .unwrap()
            .clone()
    };
    let mut tx = f.e.pool.begin().await.unwrap();
    control_plane::agents::catalog::replace_templates(&mut tx, "fixture-pod", &templates)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(inventory().await["observation"], "not_observed");
    control_plane::agents::catalog::mark_unreachable(
        &mut f.e.pool.acquire().await.unwrap(),
        "fixture-pod",
    )
    .await
    .unwrap();
    let failure = inventory().await;
    assert_eq!(failure["observation"], "unavailable");
    let mut tx = f.e.pool.begin().await.unwrap();
    control_plane::agents::catalog::replace_templates(&mut tx, "fixture-pod", &templates)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let retained = inventory().await;
    assert_eq!(retained["observation"], "unavailable");
    assert_eq!(retained["checked_at"], failure["checked_at"]);
    assert_eq!(retained["observed_at"], Value::Null);
    let mut tx = f.e.pool.begin().await.unwrap();
    control_plane::agents::catalog::replace(
        &mut tx,
        "fixture-pod",
        &control_plane::agents::catalog::CatalogSnapshot {
            capabilities: vec![],
            template_capabilities: vec![],
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let observed = inventory().await;
    assert_eq!(observed["observation"], "observed");
    let mut tx = f.e.pool.begin().await.unwrap();
    control_plane::agents::catalog::replace_templates(&mut tx, "fixture-pod", &templates)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let preserved = inventory().await;
    assert_eq!(preserved["observation"], "observed");
    assert_eq!(preserved["checked_at"], observed["checked_at"]);
    assert_eq!(preserved["observed_at"], observed["observed_at"]);
}
