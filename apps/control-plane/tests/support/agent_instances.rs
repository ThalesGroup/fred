// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
    routing::{get, post},
};
use control_plane::{
    agent_instances as storage,
    agents::{PlatformConfig, RuntimeCatalogSource, template_id},
    api::{AppState, routes},
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::request;
use tokio::sync::Mutex;
use tower::ServiceExt;

struct CatalogState {
    templates: Value,
    inventory: Value,
    status: u16,
    calls: usize,
    control_requests: Vec<(Option<String>, Value)>,
    gate: Option<Arc<support::Gate>>,
}
struct Catalog {
    base: String,
    state: Arc<Mutex<CatalogState>>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Catalog {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Catalog {
    async fn start() -> Self {
        let state = Arc::new(Mutex::new(CatalogState {
            templates: json!([definition()]),
            inventory: json!({"complete": true, "capabilities": [], "template_capabilities": []}),
            status: 200,
            calls: 0,
            control_requests: Vec::new(),
            gate: None,
        }));
        let shared = state.clone();
        let controls = state.clone();
        let inventory = state.clone();
        let app = Router::new().route(
            "/agents/templates",
            get(move || {
                let shared = shared.clone();
                async move {
                    let (status, templates, gate) = {
                        let mut s = shared.lock().await;
                        s.calls += 1;
                        (s.status, s.templates.clone(), s.gate.take())
                    };
                    if let Some(gate) = gate {
                        gate.entered.notify_one();
                        gate.release.notified().await;
                    }
                    (
                        axum::http::StatusCode::from_u16(status).unwrap(),
                        Json(templates),
                    )
                }
            }),
        );
        let app = app.route(
            "/agents/capabilities",
            get(move || {
                let inventory = inventory.clone();
                async move {
                    let state = inventory.lock().await;
                    (
                        axum::http::StatusCode::from_u16(state.status).unwrap(),
                        Json(state.inventory.clone()),
                    )
                }
            }),
        );
        let app = app.route(
            "/agents/capabilities/chat-controls",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let controls = controls.clone();
                async move {
                    controls.lock().await.control_requests.push((
                        headers
                            .get("authorization")
                            .map(|v| v.to_str().unwrap().to_owned()),
                        body,
                    ));
                    Json(json!({"results": [{"capability_id": "tool", "controls": [
                        {"widget": "custom_picker", "params": {"opaque": [42]}}
                    ]}]}))
                }
            }),
        );
        let export_state = state.clone();
        let app=app.route("/agents/templates/custom/export-tuning", post(move |Json(body): Json<Value>| {
            let shared=export_state.clone();
            async move {
                let gate=shared.lock().await.gate.take();
                if let Some(gate)=gate {gate.entered.notify_one(); gate.release.notified().await;}
                Json(json!({"values":body["values"]}))
            }
        })).route("/agents/capabilities/tool/export-config", post(|Json(body): Json<Value>| async move {
            Json(json!({"schema_version":"1", "config":{"endpoint":body["config"]["config"]["endpoint"]}, "files":{}}))
        })).route("/agents/capabilities/tool/copy-config", post(|Json(body): Json<Value>| async move {
            assert!(body.get("source_space_id").is_none());
            assert_eq!(body["asset_files"],json!({}));
            Json(json!({"schema_version":"1","config":body["config"]["config"],"notices":[]}))
        })).route("/agents/capabilities/tool/validate-config", post(|axum::Form(form): axum::Form<std::collections::BTreeMap<String,String>>| async move {
            let config:Value=serde_json::from_str(&form["config"]).unwrap();
            Json(json!({"schema_version":"1","config":config}))
        }));
        let app = app.route("/agents/capabilities/mcp-knowledge-flow-mcp-tabular/validate-config", post(|axum::Form(form): axum::Form<std::collections::BTreeMap<String,String>>| async move {
            let config: Value = serde_json::from_str(&form["config"]).unwrap();
            Json(json!({"schema_version":"1","config":config}))
        }));
        let mut app = app;
        for capability in ["ppt_builder", "word_template"] {
            app =
                app.route(
                    &format!("/agents/capabilities/{capability}/validate-config"),
                    post(
                        |axum::Form(form): axum::Form<
                            std::collections::BTreeMap<String, String>,
                        >| async move {
                            let config: Value = serde_json::from_str(&form["config"]).unwrap();
                            Json(json!({"schema_version":"1","config":config}))
                        },
                    ),
                );
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { base, state, task }
    }
    fn config(&self) -> PlatformConfig {
        PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "fixture".into(),
                base_url: self.base.clone(),
                public_base_url: Some("/fixture-pod".into()),
                enabled: true,
            }],
            ..Default::default()
        }
    }
}
fn definition() -> Value {
    json!({"template_agent_id":"custom", "title":"Custom", "description":"Assistant", "kind":"react",
        "description_by_lang":{"fr":"Assistant français"}, "supports_capabilities":true, "default_capability_ids":[],
        "available_capabilities":[{"id":"tool", "kind":"tool", "config_fields":[{"key":"endpoint","type":"url"}]}],
        "default_tuning":{"recommended_chat_profile_id":null,"role":"Original", "description":"Original description", "usage_statement":"Original usage",
            "tags":["custom"], "unknown":{"nested":[null,{},[]]}, "values":{"prompts.system":"Default prompt"},
            "fields":[{"key":"prompts.system","type":"prompt","required":true,"default_by_lang":{"fr":"Défaut"}},
                {"key":"count","type":"integer","min":1,"max":4}, {"key":"ratio","type":"number","min":0,"max":1},
                {"key":"flag","type":"boolean"}, {"key":"choice","type":"select","enum":["a","b"]},
                {"key":"code","type":"string","pattern":"[A-Z]+"}, {"key":"items","type":"array","item_type":"integer"},
                {"key":"object","type":"object"}]}})
}
async fn app(e: &Env, identity: &support::IdentityServer, catalog: &Catalog) -> Router {
    routes(AppState {
        pool: e.pool.clone(),
        agent_catalog: catalog.config(),
        auth: Arc::new(identity.auth().await),
        directory: Some(identity.directory()),
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    })
}
async fn enable(e: &Env, org: Uuid, key: &str, on: bool) -> Uuid {
    let id = template_id(org, "fixture", key);
    super::agent_enablement::activate_template(
        &mut e.pool.acquire().await.unwrap(),
        org,
        "fixture",
        key,
        on,
    )
    .await
    .unwrap();
    id
}
/// Offers are denied by default; seed one observed offer enabled for `org`.
async fn enable_capability(e: &Env, org: Uuid, capability_id: &str) {
    for statement in [
        "insert into runtime_catalog (runtime_id, reachable) values ('fixture', true) on conflict do nothing",
        "insert into capability_offer (source_id, capability_id, version, descriptor, advertised)
         values ('fixture', $2, '1', '{}', true)",
        "insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by)
         values(gen_random_uuid(),true,'all',true,$1, 'fixture', $2, 'fixture')",
    ] {
        sqlx::query(statement)
            .bind(org)
            .bind(capability_id)
            .execute(&e.pool)
            .await
            .unwrap();
    }
}
fn collection(space: Uuid) -> String {
    format!("/spaces/{space}/agent-instances")
}
fn item(space: Uuid, instance: &Value) -> String {
    format!(
        "{}/{}",
        collection(space),
        instance["agent_instance_id"].as_str().unwrap()
    )
}
fn creation(template: Uuid, name: &str) -> Value {
    json!({"template_id":template,"logical_name":Uuid::new_v4().to_string(),"display_name":name,"usage_statement":"Use me","usage_validated":true})
}
async fn saved(e: &Env, space: Uuid, instance: &Value) -> storage::AgentInstance {
    storage::get_for_space(
        &e.pool,
        space,
        Uuid::parse_str(instance["agent_instance_id"].as_str().unwrap()).unwrap(),
    )
    .await
    .unwrap()
    .unwrap()
}
async fn create(
    app: &Router,
    identity: &support::IdentityServer,
    space: Uuid,
    body: Value,
) -> Value {
    let (status, result) = request(
        app,
        identity,
        Some("alice"),
        "POST",
        &collection(space),
        body,
    )
    .await;
    assert_eq!(status, 201, "{result}");
    result
}

/// Only an agent whose Engagement a person reviewed can be enabled; the server
/// stamps the reviewer and its own time, and a changed text needs a new review.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn engagement_review_gates_enabling() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Editor, "bob").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let patch = |actor: &'static str, path: String, body: Value| {
        let (app, identity) = (&app, &identity);
        async move { request(app, identity, Some(actor), "PATCH", &path, body).await }
    };

    // Creation is never refused: an unreviewed agent waits disabled.
    let mut body = creation(template, "Unreviewed");
    body.as_object_mut().unwrap().remove("usage_validated");
    let agent = create(&app, &identity, team.id, body).await;
    assert_eq!(agent["status"], "disabled");
    assert_eq!(agent["usage_validated_at"], Value::Null);
    assert_eq!(agent["usage_validated_by"], Value::Null);
    let path = item(team.id, &agent);
    let refused = patch("alice", path.clone(), json!({"status":"enabled"})).await;
    assert_eq!(refused.0, 409, "{refused:?}");
    assert_eq!(refused.1["code"], "agent_engagement_not_validated");
    assert!(!saved(&e, team.id, &agent).await.enabled);
    // The stamp comes from the server, never from the client.
    let forged = patch(
        "alice",
        path.clone(),
        json!({"usage_validated_by":"mallory","usage_validated_at":"2020-01-01T00:00:00Z"}),
    )
    .await;
    assert!(matches!(forged.0, 400 | 422), "{forged:?}");

    // Bob reviews and enables in one save.
    let before = chrono::Utc::now();
    let reviewed = patch(
        "bob",
        path.clone(),
        json!({"usage_validated":true,"status":"enabled"}),
    )
    .await;
    assert_eq!(reviewed.0, 200, "{reviewed:?}");
    assert_eq!(reviewed.1["status"], "enabled");
    assert_eq!(reviewed.1["usage_validated_by"], "bob");
    let stamp = saved(&e, team.id, &agent).await;
    assert_eq!(stamp.usage_validated_by.as_deref(), Some("bob"));
    let stamped_at = stamp.usage_validated_at.unwrap();
    assert!(stamped_at >= before && stamped_at <= chrono::Utc::now());
    // Reviewing an unchanged text again keeps the first review.
    let again = patch("alice", path.clone(), json!({"usage_validated":true})).await;
    assert_eq!(again.0, 200, "{again:?}");
    let kept = saved(&e, team.id, &agent).await;
    assert_eq!(kept.usage_validated_by.as_deref(), Some("bob"));
    assert_eq!(kept.usage_validated_at, Some(stamped_at));

    // A changed text clears the review and disables the agent.
    let edited = patch("alice", path.clone(), json!({"usage_statement":"New use"})).await;
    assert_eq!(edited.0, 200, "{edited:?}");
    assert_eq!(edited.1["status"], "disabled");
    assert_eq!(edited.1["usage_validated_at"], Value::Null);
    assert_eq!(edited.1["usage_validated_by"], Value::Null);
    // Changing and reviewing the text in one save keeps the agent enabled.
    assert_eq!(
        patch(
            "bob",
            path.clone(),
            json!({"usage_validated":true,"status":"enabled"})
        )
        .await
        .0,
        200
    );
    let rewritten = patch(
        "alice",
        path.clone(),
        json!({"usage_statement":"Newer use","usage_validated":true}),
    )
    .await;
    assert_eq!(rewritten.0, 200, "{rewritten:?}");
    assert_eq!(rewritten.1["status"], "enabled");
    assert_eq!(rewritten.1["usage_validated_by"], "alice");
    // Withdrawing the review disables the agent.
    let withdrawn = patch("alice", path, json!({"usage_validated":false})).await;
    assert_eq!(withdrawn.0, 200, "{withdrawn:?}");
    assert_eq!(withdrawn.1["status"], "disabled");
    assert_eq!(withdrawn.1["usage_validated_at"], Value::Null);

    // Created reviewed: enabled, with its author as the reviewer.
    let reviewed = create(&app, &identity, team.id, creation(template, "Reviewed")).await;
    assert_eq!(reviewed["status"], "enabled");
    assert_eq!(reviewed["usage_validated_by"], "alice");
    assert!(reviewed["usage_validated_at"].is_string());
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_round_trip_validation_and_saved_snapshot() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "tool").await;
    let (status, templates) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("/spaces/{}/agent-templates", team.id),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{templates}");
    assert_eq!(templates.as_array().unwrap().len(), 1);
    assert_eq!(
        templates[0]["default_tuning_fields"],
        definition()["default_tuning"]["fields"]
    );
    assert_eq!(
        templates[0]["description_by_lang"]["fr"],
        "Assistant français"
    );
    assert_eq!(
        templates[0]["available_capabilities"],
        definition()["available_capabilities"]
    );
    let mut body = creation(template, "  My Agent  ");
    body["tuning_field_values"] = json!({"prompts.system":"Saved prompt", "count":2,"ratio":0.5,"flag":true,"choice":"a","code":"ABC","items":[1,2],"object":{"a":1,"b":false},"unknown":"ignored"});
    let first = create(&app, &identity, team.id, body.clone()).await;
    assert_eq!(first["display_name"], "My Agent");
    assert_eq!(first["role"], "My Agent");
    assert!(first["tuning_field_values"].get("unknown").is_none());
    assert_eq!(
        saved(&e, team.id, &first).await.tuning.0["unknown"],
        definition()["default_tuning"]["unknown"]
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &item(team.id, &first),
            Value::Null
        )
        .await,
        (200, first.clone())
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await,
        (200, json!({"items":[first],"next_cursor":null}))
    );
    body["display_name"] = json!("my AGENT");
    let conflict = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &collection(team.id),
        body,
    )
    .await;
    assert_eq!(conflict.0, 409);
    assert_eq!(conflict.1["code"], "agent_name_conflict");
    let second = create(&app, &identity, team.id, creation(template, "Second")).await;
    assert_eq!(
        second["tuning_field_values"]["prompts.system"],
        "Default prompt"
    );
    for value in [Value::Null, json!({})] {
        let mut body = creation(template, &format!("default-{value}"));
        body["tuning_field_values"] = value;
        let instance = create(&app, &identity, team.id, body).await;
        assert_eq!(
            instance["tuning_field_values"],
            second["tuning_field_values"]
        );
    }
    for values in [
        json!({"count":0}),
        json!({"count":5}),
        json!({"count":1.5}),
        json!({"ratio":2}),
        json!({"flag":1}),
        json!({"choice":"c"}),
        json!({"code":"abc"}),
        json!({"items":["1"]}),
        json!({"object":{"x":[]}}),
        json!({"unknown":null}),
        json!({"unknown":[null]}),
        json!({"unknown":{"x":{}}}),
        json!({"prompts.system":"<tools>bad</tools>"}),
    ] {
        let response = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &first),
            json!({"tuning_field_values":values}),
        )
        .await;
        assert_eq!(response.0, 422, "{values}: {response:?}");
    }
    // Display names are unique even when the caller supplies a different logical reference.
    let conflict = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &collection(team.id),
        creation(template, "My Agent"),
    )
    .await;
    assert_eq!(conflict.0, 409);
    assert_eq!(conflict.1["code"], "agent_name_conflict");
    let before = saved(&e, team.id, &first).await;
    for patch in [
        json!({}),
        json!({"display_name":null,"description":null,"status":null}),
        json!({"display_name":" My Agent "}),
    ] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &item(team.id, &first),
                patch
            )
            .await,
            (200, first.clone())
        );
    }
    let after = saved(&e, team.id, &first).await;
    assert_eq!(after.updated_at, before.updated_at);
    assert_eq!(after.configuration_revision, before.configuration_revision);
    assert_eq!(after.updated_by, before.updated_by);
    catalog.state.lock().await.status = 503;
    let calls = catalog.state.lock().await.calls;
    let renamed = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &first),
        json!({"display_name":"Renamed","status":"disabled"}),
    )
    .await;
    assert_eq!(renamed.0, 200);
    assert_eq!(renamed.1["role"], first["role"]);
    assert_eq!(
        renamed.1["tuning_field_values"],
        first["tuning_field_values"]
    );
    assert_eq!(renamed.1["status"], "disabled");
    assert_eq!(renamed.1["updated_by"], "alice");
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &item(team.id, &first),
            Value::Null
        )
        .await,
        renamed
    );
    let listed = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &collection(team.id),
        Value::Null,
    )
    .await;
    assert_eq!(listed.0, 200);
    assert!(listed.1["items"].as_array().unwrap().contains(&renamed.1));
    assert_eq!(catalog.state.lock().await.calls, calls);
    // Tuning alone falls back; capabilities always require the current catalog.
    let replaced = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &first),
        json!({"tuning_field_values":{"prompts.system":"Replacement"}}),
    )
    .await;
    assert_eq!(replaced.0, 200);
    assert_eq!(
        replaced.1["tuning_field_values"],
        json!({"prompts.system":"Replacement"})
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &first),
            json!({"capability_ids":[]})
        )
        .await
        .0,
        503
    );
    for status in [401, 403] {
        catalog.state.lock().await.status = status;
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &item(team.id, &first),
                json!({"tuning_field_values":null})
            )
            .await
            .0,
            403
        );
        assert_eq!(
            saved(&e, team.id, &first).await.tuning.0["values"],
            replaced.1["tuning_field_values"]
        );
    }
    catalog.state.lock().await.status = 200;
    catalog.state.lock().await.templates[0]["default_tuning"]["fields"][0]["default_by_lang"]["fr"] =
        json!("Nouveau");
    catalog.state.lock().await.templates[0]["default_tuning"]["unknown"] =
        json!("must not replace saved snapshot");
    for values in [Value::Null, json!({})] {
        let edited = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &first),
            json!({"tuning_field_values":values,"status":"enabled"}),
        )
        .await;
        assert_eq!(edited.0, 200);
        assert_eq!(edited.1["tuning_field_values"], json!({}));
        assert_eq!(edited.1["status"], "enabled");
    }
    let stored = saved(&e, team.id, &first).await;
    assert_eq!(
        stored.tuning.0["fields"][0]["default_by_lang"]["fr"],
        "Nouveau"
    );
    assert_eq!(
        stored.tuning.0["unknown"],
        definition()["default_tuning"]["unknown"]
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "DELETE",
            &item(team.id, &first),
            Value::Null
        )
        .await,
        (204, Value::Null)
    );
    for method in ["GET", "DELETE"] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                method,
                &item(team.id, &first),
                Value::Null
            )
            .await
            .0,
            404
        );
    }
    assert!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await
        .1["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["agent_instance_id"] != first["agent_instance_id"])
    );
    create(&app, &identity, team.id, creation(template, "Renamed")).await;
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_capabilities_fail_explicitly_and_metadata_preserves_config() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Existing")).await;
    // Metadata edits preserve opaque, not-yet-connected saved settings.
    sqlx::query("update agent_instance set tuning = tuning || $1 where space_id=$2")
        .bind(sqlx::types::Json(
            json!({"capability_config":{"tool":{"version":2,"config":{"nested":[1,null]}}}}),
        ))
        .bind(team.id)
        .execute(&e.pool)
        .await
        .unwrap();
    let before = saved(&e, team.id, &instance).await.tuning.0;
    catalog.state.lock().await.status = 503;
    let metadata = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &instance),
        json!({"description":"Metadata only"}),
    )
    .await;
    assert_eq!(metadata.0, 200);
    assert!(metadata.1.get("recommended_chat_profile_id").is_none());
    assert_eq!(
        saved(&e, team.id, &instance).await.tuning.0["capability_config"],
        before["capability_config"]
    );
    for value in [Value::Null, json!({})] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &item(team.id, &instance),
                json!({"capability_config_values":value})
            )
            .await
            .0,
            503
        );
    }
    catalog.state.lock().await.status = 200;
    for value in [Value::Null, json!({})] {
        let retained = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &instance),
            json!({"capability_config_values":value}),
        )
        .await;
        assert_eq!(retained.0, 200);
        assert_eq!(retained.1["capability_config"], before["capability_config"]);
    }
    for visibility in ["public", "team_instantiable"] {
        catalog.state.lock().await.templates[0][visibility] = json!(false);
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &item(team.id, &instance),
                json!({"tuning_field_values":{}})
            )
            .await
            .0,
            404
        );
        catalog.state.lock().await.templates[0][visibility] = json!(true);
    }
    for patch in [
        json!({"capability_ids":["tool"]}),
        json!({"recommended_chat_profile_id":"profile"}),
    ] {
        let code = if patch.get("capability_ids").is_some() {
            "agent_capability_unavailable"
        } else {
            "invalid_fields"
        };
        let mut body = creation(template, "Rejected");
        body.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        for (method, path, body) in [
            ("POST", collection(team.id), body),
            ("PATCH", item(team.id, &instance), patch),
        ] {
            let result = request(&app, &identity, Some("alice"), method, &path, body).await;
            assert_eq!(result.0, 422, "{result:?}");
            assert_eq!(result.1["code"], code);
        }
    }
    for (selectable, defaults) in [
        (true, json!(["tool"])),
        (false, json!(["tool"])),
        (false, json!(["app__hidden"])),
    ] {
        catalog.state.lock().await.templates[0]["supports_capabilities"] = json!(selectable);
        catalog.state.lock().await.templates[0]["default_capability_ids"] = defaults;
        for selection in [Value::Null, json!([])] {
            let expected = if selectable && selection == json!([]) {
                200
            } else {
                422
            };
            let result = request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &item(team.id, &instance),
                json!({"capability_ids":selection}),
            )
            .await;
            assert_eq!(result.0, expected, "{selectable} {selection}: {result:?}");
            let mut body = creation(template, &format!("Selection-{selectable}-{selection}"));
            body["capability_ids"] = selection;
            let result = request(
                &app,
                &identity,
                Some("alice"),
                "POST",
                &collection(team.id),
                body,
            )
            .await;
            assert_eq!(
                result.0,
                if expected == 200 { 201 } else { 422 },
                "{result:?}"
            );
        }
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn deselected_capabilities_retain_config_and_export_only_selection() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "tool").await;
    let mut body = creation(template, "Retained configuration");
    body["capability_ids"] = json!(["tool"]);
    body["capability_config_values"] = json!({"tool":{"endpoint":"https://example.test/retained"}});
    let instance = create(&app, &identity, team.id, body).await;
    let path = item(team.id, &instance);
    let before = instance["capability_config"].clone();
    for selection in [json!([]), json!(["tool"]), json!([])] {
        let updated = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &path,
            json!({"capability_ids":selection}),
        )
        .await;
        assert_eq!(updated.0, 200, "{updated:?}");
        assert_eq!(updated.1["capability_config"], before);
        let admitted = request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("{path}/runtime"),
            Value::Null,
        )
        .await;
        assert_eq!(admitted.0, 200, "{admitted:?}");
        assert_eq!(
            admitted.1["agent"]["configuration"]["capability_config"],
            if selection == json!([]) {
                json!({})
            } else {
                before.clone()
            }
        );
        let fetched = request(&app, &identity, Some("alice"), "GET", &path, Value::Null).await;
        assert_eq!(fetched.0, 200);
        assert_eq!(fetched.1["capability_config"], before);

        assert_eq!(
            saved(&e, team.id, &instance).await.tuning.0["selected_capability_ids"],
            selection
        );
    }
    // Dormant Word settings must not require storage or export their files.
    let dormant = json!({"word_template":{"schema_version":"1","config":{"template_library":[{"template_key":"unavailable.docx"}]}}});
    sqlx::query("update agent_instance set tuning=jsonb_set(tuning,'{capability_config}',(tuning->'capability_config') || $2) where agent_instance_id=$1")
        .bind(saved(&e, team.id, &instance).await.agent_instance_id).bind(dormant).execute(&e.pool).await.unwrap();
    let record = saved(&e, team.id, &instance).await;
    let submitted = support::request_with_headers(&app, &identity, Some("alice"), "POST",
        &format!("/spaces/{}/marketplace/proposals", org.id),
        json!({"source_space_id":team.id,"source_resource_id":record.agent_instance_id,"kind":"agent","expected_revision":record.configuration_revision.to_string()}),
        &[("Idempotency-Key", Uuid::new_v4().to_string())]).await;
    assert_eq!(submitted.0, 200, "{submitted:?}");
    assert_eq!(submitted.1["package"]["content"]["capabilities"], json!({}));
    assert_eq!(
        saved(&e, team.id, &instance).await.tuning.0,
        record.tuning.0
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn deselected_template_preparations_follow_revision_and_owner_lifecycle() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100000,0,0),($2,'local',100000,0,0)")
        .bind(org.id).bind(team.id).execute(&e.pool).await.unwrap();
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    catalog.state.lock().await.templates[0]["available_capabilities"] = json!([
        {"id":"ppt_builder","kind":"tool"}, {"id":"word_template","kind":"tool"}
    ]);
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    for capability in ["ppt_builder", "word_template"] {
        enable_capability(&e, org.id, capability).await;
        let mut body = creation(template, capability);
        body["capability_ids"] = json!([capability]);
        body["capability_config_values"] = json!({capability:{"setting":"retained"}});
        let instance = create(&app, &identity, team.id, body).await;
        let path = item(team.id, &instance);
        let record = saved(&e, team.id, &instance).await;
        let file = Uuid::new_v4();
        // Metadata fixture: ordinary immutable receipt and preparation ownership.
        sqlx::query("insert into powerpoint_file(id,request_key,actor,organization_id,space_id,agent_instance_id,live_space_id,live_agent_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,cleanup_due_at,runtime_id,capability_id) values($1,$1,'alice',$2,$3,$4,$3,$4,$3,'template','application/octet-stream',3,repeat('a',64),$1::text,'pending',now()+interval '1 hour',now(),'fixture',$5)")
            .bind(file).bind(org.id).bind(team.id).bind(record.agent_instance_id).bind(capability).execute(&e.pool).await.unwrap();
        sqlx::query("update powerpoint_file set status='stored',published_at=now() where id=$1")
            .bind(file)
            .execute(&e.pool)
            .await
            .unwrap();
        let prep = Uuid::new_v4();
        sqlx::query("insert into capability_preparation(id,file_id,runtime_id,capability_id,space_id,agent_instance_id,configuration_revision,config,state,reference,workflow_id,task_queue) values($1,$2,'fixture',$3,$4,$5,$6,'{}','ready',$1::text,$1::text,'fixture')")
            .bind(prep).bind(file).bind(capability).bind(team.id).bind(record.agent_instance_id).bind(record.configuration_revision).execute(&e.pool).await.unwrap();
        for selection in [json!([]), json!([capability]), json!([])] {
            let updated = request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &path,
                json!({"capability_ids":selection}),
            )
            .await;
            assert_eq!(updated.0, 200, "{updated:?}");
            let fetched = request(&app, &identity, Some("alice"), "GET", &path, Value::Null).await;
            assert_eq!(fetched.0, 200);
            assert_eq!(
                fetched.1["capability_config"],
                instance["capability_config"]
            );
            assert_eq!(fetched.1["preparation_state"], "ready");
            let kept: (String, i64) = sqlx::query_as(
                "select state,configuration_revision from capability_preparation where id=$1",
            )
            .bind(prep)
            .fetch_one(&e.pool)
            .await
            .unwrap();
            assert_eq!(kept.0, "ready");
            assert_eq!(
                kept.1,
                fetched.1["configuration_revision"].as_i64().unwrap()
            );
        }
        sqlx::query("update capability_preparation set state='failed',reference=null,error='fixture failure' where id=$1").bind(prep).execute(&e.pool).await.unwrap();
        let inactive = request(&app, &identity, Some("alice"), "PATCH", &path, json!({})).await;
        assert_eq!(inactive.0, 200, "{inactive:?}");
        assert_eq!(inactive.1["preparation_state"], "ready");
        assert!(inactive.1["preparation_error"].is_null());
        assert_eq!(
            sqlx::query_scalar::<_, String>("select state from capability_preparation where id=$1")
                .bind(prep)
                .fetch_one(&e.pool)
                .await
                .unwrap(),
            "failed"
        );
        // A dormant capability never starts work when no reusable result remains.
        sqlx::query("update capability_preparation set state='obsolete' where id=$1")
            .bind(prep)
            .execute(&e.pool)
            .await
            .unwrap();
        let inactive = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &path,
            json!({"description":"Inactive edit"}),
        )
        .await;
        assert_eq!(inactive.0, 200, "{inactive:?}");
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "select count(*) from capability_preparation where file_id=$1"
            )
            .bind(file)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
            1
        );
        // Deleting an inactive agent retires both the original and derived result.
        assert_eq!(
            request(&app, &identity, Some("alice"), "DELETE", &path, Value::Null)
                .await
                .0,
            202
        );
        let retired: (String, String) = sqlx::query_as("select f.status,p.state from powerpoint_file f join capability_preparation p on p.file_id=f.id where p.id=$1").bind(prep).fetch_one(&e.pool).await.unwrap();
        assert_eq!(retired, ("retired".into(), "obsolete".into()));
        assert!(
            storage::get_for_space(&e.pool, team.id, record.agent_instance_id)
                .await
                .unwrap()
                .is_none()
        );
    }
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_discovery_concurrency_rechecks_and_isolation() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    support::member_organization(&e.pool, "Outside", "outsider")
        .await
        .unwrap();
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = Arc::new(support::IdentityServer::start().await);
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Existing")).await;
    for (actor, expected) in [
        (None, 401),
        (Some("stranger"), 403),
        (Some("outsider"), 404),
    ] {
        for (method, path, body) in [
            ("GET", collection(team.id), Value::Null),
            ("GET", item(team.id, &instance), Value::Null),
            (
                "POST",
                collection(team.id),
                creation(template, "Unauthorized"),
            ),
            ("PATCH", item(team.id, &instance), json!({})),
            ("DELETE", item(team.id, &instance), Value::Null),
        ] {
            let (status, body) = request(&app, &identity, actor, method, &path, body).await;
            assert_eq!(status, expected, "{actor:?} {method}: {body}");
            if actor == Some("stranger") {
                assert_eq!(body["detail"], "user_not_admitted");
            }
        }
    }
    grant(&e, org.id, Role::Member, "viewer").await;
    grant(&e, team.id, Role::Member, "viewer").await;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("viewer"),
            "GET",
            &item(team.id, &instance),
            Value::Null
        )
        .await
        .0,
        200
    );
    for method in ["PATCH", "DELETE"] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("viewer"),
                method,
                &item(team.id, &instance),
                json!({})
            )
            .await
            .0,
            403
        );
    }
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let personal_instance =
        create(&app, &identity, personal.id, creation(template, "Existing")).await;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &item(personal.id, &instance),
            Value::Null
        )
        .await
        .0,
        404
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(personal.id),
            Value::Null
        )
        .await,
        (200, json!({"items":[personal_instance],"next_cursor":null}))
    );
    let other = support::member_organization(&e.pool, "Other", "bob")
        .await
        .unwrap();
    let other_team = spaces::create_space(
        &e.pool,
        "bob",
        SpaceKind::Team,
        other.id,
        "Other team".into(),
        "bob",
    )
    .await
    .unwrap();
    spaces::grant(
        &e.pool,
        &e.subjects(),
        "bob",
        other_team.id,
        Role::Editor,
        "bob",
    )
    .await
    .unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "GET",
            &item(other_team.id, &instance),
            Value::Null
        )
        .await
        .0,
        404
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &collection(other_team.id),
            creation(template, "Foreign template")
        )
        .await
        .0,
        404
    );
    // A delayed discovery must apply omissions to the current, locked row.
    let gate = Arc::new(support::Gate::default());
    catalog.state.lock().await.gate = Some(gate.clone());
    let pending = {
        let app = app.clone();
        let identity = identity.clone();
        let path = item(team.id, &instance);
        tokio::spawn(async move {
            request(
                &app,
                &identity,
                Some("alice"),
                "PATCH",
                &path,
                json!({"tuning_field_values":{"count":3}}),
            )
            .await
        })
    };
    tokio::time::timeout(Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &instance),
            json!({"display_name":"Concurrent","role":"Concurrent role"})
        )
        .await
        .0,
        200
    );
    gate.release.notify_one();
    let result = pending.await.unwrap();
    assert_eq!(result.0, 200);
    assert_eq!(result.1["display_name"], "Concurrent");
    assert_eq!(result.1["role"], "Concurrent role");
    // Revoke template use while POST and PATCH are discovering, never commit either.
    for method in ["POST", "PATCH"] {
        enable(&e, org.id, "custom", true).await;
        let gate = Arc::new(support::Gate::default());
        catalog.state.lock().await.gate = Some(gate.clone());
        let pending = {
            let app = app.clone();
            let identity = identity.clone();
            let path = if method == "POST" {
                collection(team.id)
            } else {
                item(team.id, &instance)
            };
            let body = if method == "POST" {
                creation(template, "Race")
            } else {
                json!({"tuning_field_values":{"count":4}})
            };
            tokio::spawn(async move {
                request(&app, &identity, Some("alice"), method, &path, body).await
            })
        };
        tokio::time::timeout(Duration::from_secs(5), gate.entered.notified())
            .await
            .unwrap();
        enable(&e, org.id, "custom", false).await;
        gate.release.notify_one();
        assert_eq!(pending.await.unwrap().0, 404);
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from agent_instance where space_id=$1")
            .bind(team.id)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        saved(&e, team.id, &instance).await.tuning.0["values"],
        json!({"count":3})
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await,
        (200, json!({"items":[],"next_cursor":null}))
    );
    for method in ["GET", "PATCH"] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                method,
                &item(team.id, &instance),
                json!({})
            )
            .await
            .0,
            404
        );
    }
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "DELETE",
            &item(team.id, &instance),
            Value::Null
        )
        .await
        .0,
        204
    );
}

// Proves: I24
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_retention_and_exact_space_purge() {
    use control_plane::lifecycle::{Lifecycle, Status, cleanup, store};
    let e = env().await;
    bootstrap::grant_root(&e.pool, "root").await.unwrap();
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = Arc::new(support::IdentityServer::start().await);
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Retained")).await;
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let other = create(
        &app,
        &identity,
        personal.id,
        creation(template, "Unaffected"),
    )
    .await;
    let mut lifecycle = Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle.catalog.space_policies.purge.default.retention =
        serde_yaml_ng::from_str("P7D").unwrap();
    let gate = Arc::new(support::Gate::default());
    catalog.state.lock().await.gate = Some(gate.clone());
    let pending = {
        let app = app.clone();
        let identity = identity.clone();
        tokio::spawn(async move {
            request(
                &app,
                &identity,
                Some("alice"),
                "POST",
                &collection(team.id),
                creation(template, "During retirement"),
            )
            .await
        })
    };
    tokio::time::timeout(Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    let receipt = lifecycle
        .accept(&e.pool, "root", team.id, false)
        .await
        .unwrap();
    gate.release.notify_one();
    assert_eq!(pending.await.unwrap().0, 409);
    cleanup::batch(&e.pool, receipt.id, &Default::default(), None)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from agent_instance where space_id=$1")
            .bind(team.id)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        1
    );
    for method in ["GET", "PATCH", "DELETE"] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                method,
                &item(team.id, &instance),
                json!({})
            )
            .await
            .0,
            409
        );
    }
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await
        .0,
        409
    );
    sqlx::query("update deletion set requested_at=now(),due_at=now() where id=$1")
        .bind(receipt.id)
        .execute(&e.pool)
        .await
        .unwrap();
    for _ in 0..100 {
        cleanup::batch(&e.pool, receipt.id, &Default::default(), None)
            .await
            .unwrap();
        if store::status(&e.pool, "root", receipt.id)
            .await
            .unwrap()
            .status
            == Status::Completed
        {
            break;
        }
    }
    assert_eq!(
        store::status(&e.pool, "root", receipt.id)
            .await
            .unwrap()
            .status,
        Status::Completed
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from agent_instance where space_id=$1")
            .bind(team.id)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        saved(&e, personal.id, &other).await.display_name,
        "Unaffected"
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_store_tuning_opaquely() {
    let e = env().await;
    let (org, _) = org_and_team(&e).await;
    let org = org.id;
    let mut conn = e.pool.acquire().await.unwrap();
    for (n,tuning) in [Value::Null,json!({"unknown":{"nested":[null,{},[]]},"selected_capability_ids":null,"capability_config":{"tool":{"schema_version":2,"config":{"nested":{"list":[1,false]}}}}}),json!({"selected_capability_ids":[]})].into_iter().enumerate() {
        let record=storage::create(&mut *conn,&storage::NewAgentInstance{agent_instance_id:Uuid::new_v4(),space_id:org,template_id:Uuid::new_v4(),source_runtime_id:"fixture".into(),source_agent_id:"opaque".into(),logical_name:Some(format!("opaque-{n}")),display_name:format!("  Opaque {n}  "),description:None,enabled:false,created_by:"fixture-author".into(),tuning:tuning.clone()}).await.unwrap();
        assert_eq!(record.tuning.0,tuning);assert_eq!(record.display_name,format!("Opaque {n}"));
        assert_eq!(storage::get_for_space(&mut *conn,org,record.agent_instance_id).await.unwrap().unwrap().tuning.0,tuning);
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from agent_instance where space_id=$1")
            .bind(org)
            .fetch_one(&mut *conn)
            .await
            .unwrap(),
        3
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_space_revocation_during_discovery_preserves_configuration() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = Arc::new(support::IdentityServer::start().await);
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Existing")).await;
    for method in ["POST", "PATCH"] {
        grant(&e, team.id, Role::Editor, "alice").await;
        let gate = Arc::new(support::Gate::default());
        catalog.state.lock().await.gate = Some(gate.clone());
        let pending = {
            let app = app.clone();
            let identity = identity.clone();
            let path = if method == "POST" {
                collection(team.id)
            } else {
                item(team.id, &instance)
            };
            let body = if method == "POST" {
                creation(template, "Must not exist")
            } else {
                json!({"tuning_field_values":{"count":4}})
            };
            tokio::spawn(async move {
                request(&app, &identity, Some("alice"), method, &path, body).await
            })
        };
        tokio::time::timeout(Duration::from_secs(5), gate.entered.notified())
            .await
            .unwrap();
        spaces::revoke(&e.pool, "alice", team.id, Role::Editor, "alice")
            .await
            .unwrap();
        gate.release.notify_one();
        assert_eq!(pending.await.unwrap().0, 403);
    }
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from agent_instance where space_id=$1")
            .bind(team.id)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        saved(&e, team.id, &instance).await.tuning.0["values"],
        json!({"prompts.system":"Default prompt"})
    );
    // Same-organization admission does not confer Read on a team.
    grant(&e, org.id, Role::Member, "no-team").await;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("no-team"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("no-team"),
            "GET",
            &item(team.id, &instance),
            Value::Null
        )
        .await
        .0,
        403
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn preparation_uses_live_runtime_hitl_support_and_defaults_to_false() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "HITL")).await;
    let path = format!("{}/prepare-execution", item(team.id, &instance));
    for advertised in [None, Some(true), Some(false)] {
        let mut template = definition();
        if let Some(value) = advertised {
            template["supports_hitl"] = json!(value);
        }
        catalog.state.lock().await.templates = json!([template]);
        let (status, prepared) =
            request(&app, &identity, Some("alice"), "POST", &path, Value::Null).await;
        assert_eq!(status, 200, "{prepared}");
        assert_eq!(prepared["supports_hitl"], advertised.unwrap_or(false));
        // The ask_user toggle follows the HITL resume path, on by default.
        let ask_user = json!({"capability_id": "platform", "widget": "ask_user_toggle", "params": {"default": true}});
        let expected = if advertised == Some(true) {
            json!([ask_user])
        } else {
            json!([])
        };
        assert_eq!(prepared["chat_controls"], expected);
    }
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn wiki_submission_is_the_owners_and_an_editors_acceptance_happens_once() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "team_wiki").await;
    let instance = create(&app, &identity, team.id, creation(template, "Wiki")).await;
    let agent = Uuid::parse_str(instance["agent_instance_id"].as_str().unwrap()).unwrap();
    let session = Uuid::new_v4();
    let proposal = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'alice',$2,$3,$4,'fixture','Wiki',1)")
        .bind(session).bind(team.id).bind(agent).bind(template).execute(&e.pool).await.unwrap();
    sqlx::query("insert into wiki_revision(revision_id,space_id,entry_kind,content_md,status,author_user_id,agent_instance_id,agent_name,session_id,proposed_title) values($1,$2,'page',E'---\ntype: topic\n---\nApproved text','proposed','alice',$3,'Wiki',$4,'Isolated approval')")
        .bind(proposal).bind(team.id).bind(agent).bind(session).execute(&e.pool).await.unwrap();
    let path = format!("/spaces/{}/wiki/proposals/{proposal}/submit", team.id);
    for actor in [None, Some("bob")] {
        let (status, _) = request(&app, &identity, actor, "POST", &path, Value::Null).await;
        assert!(matches!(status, 401 | 403 | 404));
    }
    let count: i64 = sqlx::query_scalar("select count(*) from wiki_page where space_id=$1")
        .bind(team.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let (a, b) = tokio::join!(
        request(&app, &identity, Some("alice"), "POST", &path, Value::Null),
        request(&app, &identity, Some("alice"), "POST", &path, Value::Null),
    );
    let mut statuses = [a.0, b.0];
    statuses.sort();
    assert_eq!(statuses, [200, 404], "{a:?} {b:?}");
    assert_eq!(
        request(&app, &identity, Some("alice"), "POST", &path, Value::Null)
            .await
            .0,
        404
    );
    let count: i64 = sqlx::query_scalar(
        "select count(*) from wiki_page where space_id=$1 and current_revision_id=$2",
    )
    .bind(team.id)
    .bind(proposal)
    .fetch_one(&e.pool)
    .await
    .unwrap();
    assert_eq!(count, 1);
    let status: String =
        sqlx::query_scalar("select status from wiki_revision where revision_id=$1")
            .bind(proposal)
            .fetch_one(&e.pool)
            .await
            .unwrap();
    assert_eq!(status, "published");
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn preparation_combines_pod_controls_and_reasoning_after_capability_governance() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    sqlx::query(
        "insert into capability_offer (source_id, capability_id, version, descriptor, advertised)
        values ('fixture', 'tool', '1', '{}', true)",
    )
    .execute(&e.pool)
    .await
    .unwrap();
    sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by)
        values(gen_random_uuid(),true,'all',true,$1, 'fixture', 'tool', 'alice')")
        .bind(org.id).execute(&e.pool).await.unwrap();
    let instance = create(&app, &identity, team.id, creation(template, "Controls")).await;
    let envelope = json!({"schema_version": "old-version", "config": {"opaque": [42]}});
    sqlx::query("update agent_instance set tuning = tuning || $1 where agent_instance_id = $2")
        .bind(sqlx::types::Json(
            json!({"selected_capability_ids": ["tool"], "capability_config": {"tool": envelope}}),
        ))
        .bind(Uuid::parse_str(instance["agent_instance_id"].as_str().unwrap()).unwrap())
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query(
        "with source as (insert into model_source (source_id, configuration) values ('models', $1) returning source_id)
        insert into model_source_observation (source_id, state, snapshot_source_revision) select source_id, 'ok', 1 from source",
    )
    .bind(
        json!({"source_id":"models","revision":1,"enabled":true,"inference":{
            "api_root":"https://example.test/v1","credential_binding":"models",
            "auth":{"kind":"api_key"},"wire":"openai_chat","dialect":"openai","route":"standard"
        }}),
    )
    .execute(&e.pool)
    .await
    .unwrap();
    sqlx::query(r#"insert into model_offer (source_id, upstream_model_id, metadata, first_seen_at, last_seen_at, advertised)
        values ('models', 'reasoner', '{"chat":true,"reasoning":true,"provenance":{"reasoning":"provider"}}', now(), now(), true)"#)
        .execute(&e.pool).await.unwrap();
    sqlx::query(
        "insert into organization_model_policy (organization_id, revision, created_by, updated_by)
        values ($1, 1, 'alice', 'alice')",
    )
    .bind(org.id)
    .execute(&e.pool)
    .await
    .unwrap();
    sqlx::query(
        "insert into organization_model_source (organization_id, source_id) values ($1, 'models')",
    )
    .bind(org.id)
    .execute(&e.pool)
    .await
    .unwrap();
    sqlx::query(
        "insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,updated_by,organization_id,model_source_id,upstream_model_id)
        values (gen_random_uuid(),true,'all',true,'fixture',$1, 'models', 'reasoner')",
    )
    .bind(org.id)
    .execute(&e.pool)
    .await
    .unwrap();
    let path = format!("{}/prepare-execution", item(team.id, &instance));
    let authorization = format!("Bearer {}", identity.token("alice"));
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(&path)
                .header("authorization", &authorization)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status().as_u16();
    let prep: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    assert_eq!(status, 200, "{prep}");
    assert_eq!(
        prep["chat_controls"],
        json!([
            {"capability_id": "tool", "widget": "custom_picker", "params": {"opaque": [42]}},
            {"capability_id": "platform", "widget": "reasoning_toggle", "params": {"default": false}}
        ])
    );
    assert_eq!(prep["execute_url"], "/fixture-pod/agents/execute");
    {
        let state = catalog.state.lock().await;
        assert_eq!(state.control_requests.len(), 1);
        assert_eq!(state.control_requests[0].0, Some(authorization));
        assert_eq!(
            state.control_requests[0].1,
            json!({"items": [
                {"capability_id": "tool", "config_envelope": envelope}
            ]})
        );
    }
    // Revoke only the tool: the agent and model remain authorized for preparation.
    sqlx::query("delete from organization_resource_activation where organization_id = $1 and capability_source_id = 'fixture' and capability_id = 'tool'")
        .bind(org.id)
        .execute(&e.pool)
        .await
        .unwrap();
    let (status, _) = request(&app, &identity, Some("alice"), "POST", &path, Value::Null).await;
    assert_eq!(status, 422);
    assert_eq!(catalog.state.lock().await.control_requests.len(), 1);
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn session_creation_rechecks_agent_after_concurrent_deletion() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Concurrent")).await;
    let agent: Uuid = serde_json::from_value(instance["agent_instance_id"].clone()).unwrap();
    let mut deleting = e.pool.begin().await.unwrap();
    let pid: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *deleting)
        .await
        .unwrap();
    sqlx::query("delete from agent_instance where agent_instance_id=$1")
        .bind(agent)
        .execute(&mut *deleting)
        .await
        .unwrap();
    let sid = Uuid::new_v4();
    let path = format!("/spaces/{}/sessions", team.id);
    let creation = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &path,
        json!({"session_id":sid,"agent_instance_id":agent,"agent_configuration_revision":1}),
    );
    let release = async {
        // Wait for the application's explicit source lock, not the trigger's late lock.
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                let waiting: bool = sqlx::query_scalar(
                    "select exists(select 1 from pg_stat_activity where datname=current_database()
                     and $1=any(pg_blocking_pids(pid)) and query like 'select space_id, platform_role is not null from agent_instance%for share')")
                    .bind(pid).fetch_one(&e.pool).await.unwrap();
                if waiting { break; }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        deleting.commit().await.unwrap();
    };
    let ((status, body), ()) = tokio::join!(creation, release);
    assert_eq!(status, 404, "{body}");
    assert_eq!(body["code"], "not_found");
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from session_metadata where session_id=$1)"
        )
        .bind(sid)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn conversations_pin_configuration_and_keep_history_after_agent_edits() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Revision")).await;
    let base = item(team.id, &instance);
    let sessions = format!("/spaces/{}/sessions", team.id);
    let sid = Uuid::new_v4();
    let session = format!("{sessions}/{sid}");
    let creation = |id, revision| {
        json!({
            "session_id": id, "agent_instance_id": instance["agent_instance_id"],
            "agent_configuration_revision": revision
        })
    };
    let prepared = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &format!("{base}/prepare-execution"),
        Value::Null,
    )
    .await;
    assert_eq!(prepared.0, 200, "{prepared:?}");
    assert_eq!(prepared.1["agent_configuration_revision"], 1);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "POST",
            &sessions,
            creation(sid, 1)
        )
        .await
        .0,
        201
    );
    let resolve = format!("{base}/runtime?conversation={sid}");
    let admitted = request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null).await;
    assert_eq!(admitted.0, 200, "{admitted:?}");
    assert_eq!(admitted.1["agent"]["configuration_revision"], 1);
    assert_eq!(admitted.1["agent"]["display_name"], "Revision");

    // A no-op keeps the association valid, including normalized metadata.
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &base,
            json!({"display_name":" Revision "})
        )
        .await
        .0,
        200
    );
    assert_eq!(
        saved(&e, team.id, &instance).await.configuration_revision,
        1
    );
    assert_eq!(
        request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null)
            .await
            .0,
        200
    );

    // The preparation predates the persisted edit; admission must reread both rows.
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &base,
            json!({"display_name":"Renamed"})
        )
        .await
        .0,
        200
    );
    assert_eq!(
        saved(&e, team.id, &instance).await.configuration_revision,
        2
    );
    for (method, path, body) in [
        ("GET", resolve, Value::Null),
        (
            "POST",
            format!("{base}/prepare-execution?session_id={sid}"),
            Value::Null,
        ),
        ("POST", sessions.clone(), creation(Uuid::new_v4(), 1)),
        ("POST", sessions.clone(), creation(sid, 1)),
        ("POST", sessions.clone(), creation(sid, 2)),
    ] {
        let refused = request(&app, &identity, Some("alice"), method, &path, body).await;
        assert_eq!(refused.0, 409, "{refused:?}");
        assert_eq!(refused.1["code"], "agent_configuration_changed");
    }
    // Reading and renaming history do not perform execution admission.
    let history = request(&app, &identity, Some("alice"), "GET", &session, Value::Null).await;
    assert_eq!(history.0, 200);
    assert_eq!(history.1["agent_configuration_revision"], 1);
    assert_eq!(history.1["agent_configuration_changed"], true);
    assert!(history.1["messages_url"].is_string());
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &session,
            json!({"title":"Kept history"})
        )
        .await
        .0,
        200
    );
    assert_ne!(
        request(
            &app,
            &identity,
            Some("stranger"),
            "GET",
            &session,
            Value::Null
        )
        .await
        .0,
        200
    );
    let fresh = Uuid::new_v4();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "POST",
            &sessions,
            creation(fresh, 2)
        )
        .await
        .0,
        201
    );
    let accepted = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{base}/runtime?conversation={fresh}"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    assert_eq!(accepted.1["agent"]["configuration_revision"], 2);

    // Every editable persisted field uses the same monotone revision, even a revert.
    for (index, patch) in [
        json!({"description":"Changed"}),
        json!({"role":"Another role"}),
        json!({"usage_statement":"Another use","usage_validated":true}),
        json!({"tuning_field_values":{"count":2}}),
        json!({"status":"disabled"}),
        json!({"status":"enabled"}),
        json!({"display_name":"Revision"}),
    ]
    .into_iter()
    .enumerate()
    {
        let changed = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &base,
            patch.clone(),
        )
        .await;
        assert_eq!(changed.0, 200, "{changed:?}");
        let revision = 3 + index as i64;
        assert_eq!(
            saved(&e, team.id, &instance).await.configuration_revision,
            revision
        );
        assert_eq!(
            request(&app, &identity, Some("alice"), "PATCH", &base, patch)
                .await
                .0,
            200
        );
        assert_eq!(
            saved(&e, team.id, &instance).await.configuration_revision,
            revision
        );
    }
    // Starter prompts never reach a turn: open conversations keep their revision.
    let read = request(&app, &identity, Some("alice"), "GET", &base, Value::Null).await;
    assert_eq!(read.1["starter_prompts_auto"], true, "{read:?}");
    let revision = saved(&e, team.id, &instance).await.configuration_revision;
    let patch =
        json!({"starter_prompts":["  Quel temps fait-il ?  ", " "], "starter_prompts_auto": false});
    let changed = request(&app, &identity, Some("alice"), "PATCH", &base, patch).await;
    assert_eq!(changed.0, 200, "{changed:?}");
    assert_eq!(
        saved(&e, team.id, &instance).await.configuration_revision,
        revision
    );
    let read = request(&app, &identity, Some("alice"), "GET", &base, Value::Null).await;
    assert_eq!(read.0, 200, "{read:?}");
    assert_eq!(read.1["starter_prompts"], json!(["Quel temps fait-il ?"]));
    assert_eq!(read.1["starter_prompts_auto"], false);
    // Mixed with a turn-relevant field, the edit still moves the revision.
    let mixed = json!({"starter_prompts":[], "display_name":"Revision bis"});
    let changed = request(&app, &identity, Some("alice"), "PATCH", &base, mixed).await;
    assert_eq!(changed.0, 200, "{changed:?}");
    assert_eq!(
        saved(&e, team.id, &instance).await.configuration_revision,
        revision + 1
    );
    let too_many = json!({"starter_prompts":["a", "b", "c", "d"]});
    let refused = request(&app, &identity, Some("alice"), "PATCH", &base, too_many).await;
    assert_eq!(refused.0, 422, "{refused:?}");
    let too_long = json!({"starter_prompts":["x".repeat(201)]});
    let refused = request(&app, &identity, Some("alice"), "PATCH", &base, too_long).await;
    assert_eq!(refused.0, 422, "{refused:?}");
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn runtime_binding_lists_all_eligible_conversation_attachments() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Files")).await;
    let base = item(team.id, &instance);
    let session = Uuid::new_v4();
    let other = Uuid::new_v4();
    for id in [session, other] {
        let response = request(&app, &identity, Some("alice"), "POST",
            &format!("/spaces/{}/sessions", team.id),
            json!({"session_id":id,"agent_instance_id":instance["agent_instance_id"],"agent_configuration_revision":1})).await;
        assert_eq!(response.0, 201, "{response:?}");
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select fixture_document(p_id=>gen_random_uuid(),p_space_id=>$1,p_session_id=>case n when 5 then null::uuid when 6 then $3 else $2 end,p_name=>'file-' || n || case n % 3 when 0 then '.csv' when 1 then '.xlsx' else '.txt' end,p_mime=>case n % 3 when 0 then 'text/csv' when 1 then 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' else 'text/plain' end,p_size=>1,p_sha256=>repeat('a',64),p_created_by=>'alice',p_object_key=>gen_random_uuid()::text,p_quota_owner=>$1,p_retrievable=>true) from generate_series(1,110) n",
    ).bind(team.id).bind(session).bind(other).fetch_all(&e.pool).await.unwrap();
    sqlx::query(
        "insert into document_processing(id,request_key,actor,document_id,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id)
         select id,id,'alice',id,'fast',id::text,'{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=any($1)",
    ).bind(&ids).execute(&e.pool).await.unwrap();
    // Published CSV/Excel need no vectors, just like text documents in this fixture.
    sqlx::query(
        "insert into generation(id,processing_id,stage,execution_id,activity_id,attempt,expires_at,prefix,committed_at,vector_ordinals,cleanup_after,document_id)
         select id,id,'indexing',id,id,1,now()+interval '1 hour',id::text,now(),'{}',now()+interval '2 hours',id from document where id=any($1)",
    ).bind(&ids).execute(&e.pool).await.unwrap();
    sqlx::query("update document_processing set status='succeeded',stage='done',completed_at=now() where document_id=any($1)")
        .bind(&ids).execute(&e.pool).await.unwrap();
    sqlx::query("update document set published_generation=id where id=any($1)")
        .bind(&ids[1..])
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query("update document set retrievable=false where id=$1")
        .bind(ids[1])
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query("update document set retrieval_id=id,retrieval_actor='alice',retrieval_target=true,retrieval_phase='ready',retrieval_confirmed=false where id=$1")
        .bind(ids[2]).execute(&e.pool).await.unwrap();
    let deletion = Uuid::new_v4();
    sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at) values ($1,$2,'document',$3,$4,'alice',now(),now())")
        .bind(deletion).bind(ids[3]).bind(team.id).bind(org.id).execute(&e.pool).await.unwrap();
    sqlx::query("update document set deletion_id=$2,purge_after=now() where id=$1")
        .bind(ids[3])
        .bind(deletion)
        .execute(&e.pool)
        .await
        .unwrap();
    let resolve = format!("{base}/runtime?conversation={session}");
    let first = request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null).await;
    assert_eq!(first.0, 200, "{first:?}");
    let files = first.1["attachments"].as_array().unwrap();
    assert_eq!(files.len(), 104);
    let mut expected = ids[6..].to_vec();
    expected.sort();
    assert_eq!(
        files
            .iter()
            .map(|f| Uuid::parse_str(f["document_id"].as_str().unwrap()).unwrap())
            .collect::<Vec<_>>(),
        expected
    );
    assert!(files.iter().all(|f| {
        f["name"].is_string()
            && f["mime"].is_string()
            && f["content_id"]
                .as_str()
                .is_some_and(|id| Uuid::parse_str(id).is_ok())
    }));
    let repeated = request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null).await;
    assert_eq!(first.1["attachments"], repeated.1["attachments"]);
    let no_conversation = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{base}/runtime"),
        Value::Null,
    )
    .await;
    assert_eq!(no_conversation.0, 200, "{no_conversation:?}");
    assert_eq!(no_conversation.1["attachments"], json!([]));
    assert_eq!(
        request(&app, &identity, Some("bob"), "GET", &resolve, Value::Null)
            .await
            .0,
        404
    );
    sqlx::query("update document set published_generation=id where id=$1")
        .bind(ids[0])
        .execute(&e.pool)
        .await
        .unwrap();
    let next = request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null).await;
    assert_eq!(next.1["attachments"].as_array().unwrap().len(), 105);
    let error =
        sqlx::query("update session_metadata set runtime_id='wrong-runtime' where session_id=$1")
            .bind(session)
            .execute(&e.pool)
            .await
            .unwrap_err();
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some("23514")
    );
    assert_eq!(
        request(&app, &identity, Some("alice"), "GET", &resolve, Value::Null)
            .await
            .0,
        200
    );
}

#[path = "model_catalog.rs"]
mod model_catalog;

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_generate_references_for_creation_and_copies_but_keep_them_on_rename() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let template = enable(&e, org.id, "custom", true).await;
    let catalog = Catalog::start().await;
    let identity = support::IdentityServer::start().await;
    let app = app(&e, &identity, &catalog).await;
    enable_capability(&e, org.id, "tool").await;

    for label in [
        "Assistant commercial",
        "Équipe de rédaction",
        "東京 助手",
        "مساعد",
    ] {
        let mut body = creation(template, label);
        body.as_object_mut().unwrap().remove("logical_name");
        let source = create(&app, &identity, team.id, body.clone()).await;
        assert_eq!(source["display_name"], label);
        let source_id = Uuid::parse_str(source["agent_instance_id"].as_str().unwrap()).unwrap();
        assert_eq!(
            source["logical_name"],
            format!("agent-{}", source_id.simple())
        );
        assert_eq!(
            saved(&e, team.id, &source).await.logical_name,
            source["logical_name"]
        );

        // Duplication uses creation with copied editable fields, without the source identity.
        // Null has the same generation contract as omission; a copy needs its own display name.
        body["logical_name"] = Value::Null;
        body["display_name"] = json!(format!("{label} (copie)"));
        let copy = create(&app, &identity, team.id, body).await;
        assert_eq!(copy["display_name"], format!("{label} (copie)"));
        assert_ne!(copy["agent_instance_id"], source["agent_instance_id"]);
        assert_ne!(copy["logical_name"], source["logical_name"]);
        let (status, renamed) = request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &source),
            json!({"display_name":format!("Nouveau nom {label}")}),
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(renamed["logical_name"], source["logical_name"]);
        assert_eq!(renamed["agent_instance_id"], source["agent_instance_id"]);
        assert_eq!(
            saved(&e, team.id, &source).await.logical_name,
            source["logical_name"]
        );
    }
    let body = json!({"template_id":template,"display_name":"Concurrent label","usage_statement":"Use me"});
    let mut other = body.clone();
    other["display_name"] = json!("Another concurrent label");
    let path = collection(team.id);
    let (left, right) = tokio::join!(
        request(&app, &identity, Some("alice"), "POST", &path, body.clone()),
        request(&app, &identity, Some("alice"), "POST", &path, other),
    );
    assert_eq!((left.0, right.0), (201, 201));
    assert_ne!(left.1["logical_name"], right.1["logical_name"]);
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_display_names_are_unique_per_space_on_create_and_rename() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let template = enable(&e, org.id, "custom", true).await;
    let catalog = Catalog::start().await;
    let identity = support::IdentityServer::start().await;
    let app = app(&e, &identity, &catalog).await;
    enable_capability(&e, org.id, "tool").await;
    let body =
        |name: &str| json!({"template_id":template,"display_name":name,"usage_statement":"Use me"});
    let simon = create(&app, &identity, team.id, body(" Simon ")).await;
    assert_eq!(simon["display_name"], "Simon");
    for name in ["Simon", "sIMON", " Simon "] {
        let conflict = request(
            &app,
            &identity,
            Some("alice"),
            "POST",
            &collection(team.id),
            body(name),
        )
        .await;
        assert_eq!(conflict.0, 409);
        assert_eq!(conflict.1["code"], "agent_name_conflict");
        assert_eq!(
            conflict.1["detail"],
            "An agent with this display name already exists in this space."
        );
    }
    let eva = create(&app, &identity, team.id, body("Eva")).await;
    let before = saved(&e, team.id, &eva).await;
    let conflict = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &eva),
        json!({"display_name":" simon "}),
    )
    .await;
    assert_eq!(conflict.0, 409);
    assert_eq!(conflict.1["code"], "agent_name_conflict");
    let after = saved(&e, team.id, &eva).await;
    assert_eq!(after.display_name, "Eva");
    assert_eq!(after.logical_name, before.logical_name);
    assert_eq!(after.configuration_revision, before.configuration_revision);
    assert_eq!(after.updated_at, before.updated_at);
    let (status, renamed) = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &simon),
        json!({"display_name":"SIMON"}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(renamed["logical_name"], simon["logical_name"]);
    assert_eq!(renamed["agent_instance_id"], simon["agent_instance_id"]);

    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let other = create(&app, &identity, personal.id, body("Simon")).await;
    assert_ne!(other["agent_instance_id"], simon["agent_instance_id"]);
    let path = collection(team.id);
    let (left, right) = tokio::join!(
        request(&app, &identity, Some("alice"), "POST", &path, body("Nora")),
        request(&app, &identity, Some("alice"), "POST", &path, body("nora")),
    );
    let conflict = match (left, right) {
        ((201, _), (409, conflict)) | ((409, conflict), (201, _)) => conflict,
        results => panic!("expected one creation and one conflict: {results:?}"),
    };
    assert_eq!(conflict["code"], "agent_name_conflict");
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_logical_identity_and_authorized_catalog_pagination() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let template = enable(&e, org.id, "custom", true).await;
    let catalog = Catalog::start().await;
    let identity = support::IdentityServer::start().await;
    let app = app(&e, &identity, &catalog).await;
    enable_capability(&e, org.id, "tool").await;
    let mut body = creation(template, "Shared label");
    body["logical_name"] = json!("b-reference");
    let source = create(&app, &identity, team.id, body.clone()).await;
    assert_eq!(source["logical_name"], "b-reference");
    // Isolate the logical-reference conflict from the display-name constraint.
    body["display_name"] = json!("Another label");
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "POST",
            &collection(team.id),
            body.clone()
        )
        .await
        .0,
        409
    );
    for name in [
        "",
        "Upper",
        "white space",
        "/agent",
        "référence",
        &"a".repeat(65),
    ] {
        body["logical_name"] = json!(name);
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "POST",
                &collection(team.id),
                body.clone()
            )
            .await
            .0,
            422
        );
    }
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &item(team.id, &source),
            json!({"logical_name":"changed"})
        )
        .await
        .0,
        422
    );
    // Copy the validated saved tuning with independent identities and display names
    // to exercise a complete page plus continuation.
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,logical_name,display_name,tuning,created_by)
        select gen_random_uuid(),space_id,template_id,source_runtime_id,source_agent_id,'a-'||lpad(n::text,3,'0'),display_name||' '||n,tuning,'alice'
        from agent_instance cross join generate_series(1,101) n where agent_instance_id=$1")
        .bind(Uuid::parse_str(source["agent_instance_id"].as_str().unwrap()).unwrap()).execute(&e.pool).await.unwrap();
    // Activation is keyed by runtime and source agent, not an arbitrary template UUID.
    // A disabled template must not leak its rows or its names into page cursors.
    let disabled_template = enable(&e, org.id, "disabled-custom", false).await;
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,logical_name,display_name,tuning,created_by)
        select gen_random_uuid(),space_id,$2,source_runtime_id,'disabled-custom','a-hidden','Hidden label',tuning,'alice'
        from agent_instance where agent_instance_id=$1")
        .bind(Uuid::parse_str(source["agent_instance_id"].as_str().unwrap()).unwrap()).bind(disabled_template).execute(&e.pool).await.unwrap();
    let (status, first) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &collection(team.id),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(first["items"].as_array().unwrap().len(), 100);
    assert_eq!(first["next_cursor"], "a-100");
    let first_id = first["items"][0]["agent_instance_id"].as_str().unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &format!("{}/{first_id}", collection(team.id)),
            json!({"display_name":"New label"})
        )
        .await
        .0,
        200
    );
    let (_, last) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{}?after=a-100", collection(team.id)),
        Value::Null,
    )
    .await;
    assert_eq!(
        last["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["logical_name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["a-101", "b-reference"]
    );
    assert_eq!(last["next_cursor"], Value::Null);
    for (query, expected) in [("?after=Upper", 400), ("?unexpected=1", 422)] {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "GET",
                &format!("{}{query}", collection(team.id)),
                Value::Null
            )
            .await
            .0,
            expected
        );
    }
    enable(&e, org.id, "custom", false).await;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &collection(team.id),
            Value::Null
        )
        .await
        .1,
        json!({"items":[],"next_cursor":null})
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn inherited_listing_cascades_enabled_agents_of_readable_ancestors() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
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
    grant(&e, project.id, Role::Editor, "alice").await;
    let template = enable(&e, org.id, "custom", true).await;
    let catalog = Catalog::start().await;
    let identity = support::IdentityServer::start().await;
    let app = app(&e, &identity, &catalog).await;
    let shared = create(&app, &identity, team.id, creation(template, "Team agent")).await;
    let off = create(
        &app,
        &identity,
        team.id,
        creation(template, "Disabled agent"),
    )
    .await;
    create(&app, &identity, project.id, creation(template, "Own agent")).await;
    let patched = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &item(team.id, &off),
        json!({"status":"disabled"}),
    )
    .await;
    assert_eq!(patched.0, 200, "{}", patched.1);
    let inherited = |space: Uuid, user: &'static str| {
        let app = app.clone();
        let identity = &identity;
        async move {
            request(
                &app,
                identity,
                Some(user),
                "GET",
                &format!("{}/inherited", collection(space)),
                Value::Null,
            )
            .await
        }
    };
    // A project lists only the team agents it added.
    assert_eq!(inherited(project.id, "alice").await.1, json!({"items":[]}));
    for agent in [&shared, &off] {
        let path = format!(
            "{}/inherited/{}",
            collection(project.id),
            agent["agent_instance_id"].as_str().unwrap()
        );
        let added = request(&app, &identity, Some("alice"), "PUT", &path, Value::Null).await;
        // A disabled agent cannot be added.
        assert_eq!(
            added.0,
            if agent == &shared { 204 } else { 404 },
            "{}",
            added.1
        );
    }
    // Own agents stay on the regular listing; only enabled ancestor agents cascade.
    let (status, body) = inherited(project.id, "alice").await;
    assert_eq!(status, 200, "{body}");
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["agent_instance_id"], shared["agent_instance_id"]);
    assert_eq!(items[0]["space_id"], json!(team.id));
    // A team has no instance-owning ancestor today, and a personal space has none at all.
    assert_eq!(inherited(team.id, "alice").await.1, json!({"items":[]}));
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    assert_eq!(inherited(personal.id, "alice").await.1, json!({"items":[]}));
    // Without a direct role on the parent team, its agents do not cascade.
    grant(&e, org.id, Role::Member, "bob").await;
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'bob','member')")
        .bind(project.id)
        .execute(&e.pool)
        .await
        .unwrap();
    let (status, body) = inherited(project.id, "bob").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body, json!({"items":[]}));
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn manual_session_title_write_cancels_attempt_even_when_text_is_identical() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Title")).await;
    let sid = Uuid::new_v4();
    let path = format!("/spaces/{}/sessions", team.id);
    let (status, _) = request(&app, &identity, Some("alice"), "POST", &path,
        json!({"session_id":sid,"agent_instance_id":instance["agent_instance_id"],"agent_configuration_revision":1,"title":"Initial"})).await;
    assert_eq!(status, 201);
    sqlx::query(
        "update session_metadata set title_pending=false,title_attempt=$2 where session_id=$1",
    )
    .bind(sid)
    .bind(Uuid::new_v4())
    .execute(&e.pool)
    .await
    .unwrap();
    let path = format!("{path}/{sid}");
    let (status, _) = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &path,
        json!({"updated_at":chrono::Utc::now()}),
    )
    .await;
    assert_eq!(status, 200);
    assert!(
        sqlx::query_scalar::<_, bool>(
            "select title_attempt is not null from session_metadata where session_id=$1"
        )
        .bind(sid)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    );
    let (status, body) = request(
        &app,
        &identity,
        Some("alice"),
        "PATCH",
        &path,
        json!({"title":"Initial"}),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let row: (String, bool, Option<Uuid>) = sqlx::query_as(
        "select title,title_pending,title_attempt from session_metadata where session_id=$1",
    )
    .bind(sid)
    .fetch_one(&e.pool)
    .await
    .unwrap();
    assert_eq!(row, ("Initial".into(), false, None));
}

#[path = "pod_skills.rs"]
mod pod_skills;

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn marketplace_agents_install_frozen_configuration_with_current_offers() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, org.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Editor, "bob").await;
    let (personal, _) = spaces::create_personal_space(&e.pool, "bob", org.id)
        .await
        .unwrap();
    let identity = Arc::new(support::IdentityServer::start().await);
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "tool").await;
    let mut body = creation(template, "Agent snapshot");
    body["capability_ids"] = json!(["tool"]);
    body["capability_config_values"] =
        json!({"tool":{"endpoint":"https://example.test/initial","library_id":"private"}});
    body["tuning_field_values"] = json!({"prompts.system":"Original instruction"});
    let (status, source) = request(
        &app,
        &identity,
        Some("bob"),
        "POST",
        &collection(personal.id),
        body,
    )
    .await;
    assert_eq!(status, 201, "{source}");
    let source_path = item(personal.id, &source);
    let revision = saved(&e, personal.id, &source).await.configuration_revision;
    let proposals = format!("/spaces/{}/marketplace/proposals", org.id);
    let submission = json!({"source_space_id":personal.id,"source_resource_id":source["agent_instance_id"],"kind":"agent","expected_revision":revision.to_string()});
    let key = Uuid::new_v4().to_string();
    let (status, proposal) = support::request_with_headers(
        &app,
        &identity,
        Some("bob"),
        "POST",
        &proposals,
        submission.clone(),
        &[("Idempotency-Key", key.clone())],
    )
    .await;
    assert_eq!(status, 200, "{proposal}");
    assert_eq!(
        proposal["package"]["content"]["capabilities"]["tool"]["config"],
        json!({"endpoint":"https://example.test/initial"})
    );
    // A changed source during pod export is never committed under a stale revision.
    let gate = Arc::new(support::Gate::default());
    catalog.state.lock().await.gate = Some(gate.clone());
    let pending = {
        let app = app.clone();
        let identity = identity.clone();
        let proposals = proposals.clone();
        let submission = submission.clone();
        tokio::spawn(async move {
            support::request_with_headers(
                &app,
                &identity,
                Some("bob"),
                "POST",
                &proposals,
                submission,
                &[("Idempotency-Key", Uuid::new_v4().to_string())],
            )
            .await
        })
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    let changed = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        request(
            &app,
            &identity,
            Some("bob"),
            "PATCH",
            &source_path,
            json!({"description":"Changed during export"}),
        ),
    )
    .await
    .unwrap();
    assert_eq!(changed.0, 200, "{}", changed.1);
    gate.release.notify_one();
    let rejected = pending.await.unwrap();
    assert_eq!(rejected.0, 409, "{}", rejected.1);
    assert_eq!(rejected.1["code"], "source_changed");
    let proposal_path = format!("{proposals}/{}", proposal["proposal_id"].as_str().unwrap());
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &source_path,
            Value::Null
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &proposal_path,
            Value::Null
        )
        .await
        .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &format!("{proposal_path}/decision"),
            json!({"approve":true,"expected_publication_version":0})
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &format!("{proposal_path}/decision"),
            json!({"approve":true,"expected_publication_version":0})
        )
        .await
        .0,
        200
    );
    let entry = format!(
        "/spaces/{}/marketplace/entries/{}",
        org.id,
        proposal["entry_id"].as_str().unwrap()
    );
    let installation = format!("{entry}/installations");
    let install = json!({"proposal_id":proposal["proposal_id"],"destination_space_id":team.id,"options":{"kind":"agent","display_name":"Installed","logical_name":"installed"}});
    let install_key = Uuid::new_v4().to_string();
    let headers = [("Idempotency-Key", install_key.clone())];
    // An enabled publication grants neither its template nor its capabilities.
    enable(&e, org.id, "custom", false).await;
    assert_eq!(
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &installation,
            install.clone(),
            &headers
        )
        .await
        .0,
        404
    );
    enable(&e, org.id, "custom", true).await;
    sqlx::query("delete from organization_resource_activation where organization_id=$1 and capability_source_id='fixture' and capability_id='tool'").bind(org.id).execute(&e.pool).await.unwrap();
    assert_eq!(
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &installation,
            install.clone(),
            &headers
        )
        .await
        .0,
        422
    );
    sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by) values(gen_random_uuid(),true,'all',true,$1,'fixture','tool','fixture')").bind(org.id).execute(&e.pool).await.unwrap();
    // Policy revocation during external preflight is rechecked in the final transaction.
    let gate = Arc::new(support::Gate::default());
    catalog.state.lock().await.gate = Some(gate.clone());
    let pending = {
        let app = app.clone();
        let identity = identity.clone();
        let installation = installation.clone();
        let install = install.clone();
        let key = install_key.clone();
        tokio::spawn(async move {
            support::request_with_headers(
                &app,
                &identity,
                Some("bob"),
                "POST",
                &installation,
                install,
                &[("Idempotency-Key", key)],
            )
            .await
        })
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), gate.entered.notified())
        .await
        .unwrap();
    enable(&e, org.id, "custom", false).await;
    gate.release.notify_one();
    assert_eq!(pending.await.unwrap().0, 404);
    enable(&e, org.id, "custom", true).await;
    // Source edits and deletion are irrelevant to the published package and import.
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "PATCH",
            &source_path,
            json!({"tuning_field_values":{"prompts.system":"Changed"}})
        )
        .await
        .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "DELETE",
            &source_path,
            Value::Null
        )
        .await
        .0,
        204
    );
    assert_eq!(
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &proposals,
            submission,
            &[("Idempotency-Key", key)]
        )
        .await
        .1["package"],
        proposal["package"]
    );
    let (a, b) = tokio::join!(
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &installation,
            install.clone(),
            &headers
        ),
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &installation,
            install.clone(),
            &headers
        )
    );
    assert_eq!(a.0, 200, "{}", a.1);
    assert_eq!(a, b);
    let installed = format!(
        "{}/{}",
        collection(team.id),
        a.1["resource_id"].as_str().unwrap()
    );
    let (status, local) =
        request(&app, &identity, Some("bob"), "GET", &installed, Value::Null).await;
    assert_eq!(status, 200, "{local}");
    assert_eq!(
        local["tuning_field_values"]["prompts.system"],
        "Original instruction"
    );
    assert_eq!(local["selected_capability_ids"], json!(["tool"]));
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &format!("{entry}/withdrawal"),
            json!({"expected_publication_version":1})
        )
        .await
        .0,
        204
    );
    assert_eq!(
        support::request_with_headers(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &installation,
            install,
            &headers
        )
        .await,
        a
    );
    assert_eq!(
        request(&app, &identity, Some("bob"), "GET", &installed, Value::Null)
            .await
            .0,
        200
    );
    e.pool.close().await;
}

#[path = "managed_mcp.rs"]
mod managed_mcp;

// Proves: I30
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn runtime_corpus_uses_direct_read_roles_and_new_admissions_observe_revocation() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Corpus")).await;
    let path = format!("{}/runtime", item(team.id, &instance));
    let admitted = request(&app, &identity, Some("alice"), "GET", &path, Value::Null).await;
    assert_eq!(admitted.0, 200, "{admitted:?}");
    // A team agent reads its conversation space and readable ancestors.
    assert_eq!(admitted.1["authorized_space_ids"], json!([org.id, team.id]));
    // Alice leaves the team, which keeps another owner.
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Owner, "bob").await;
    spaces::remove_member(&e.pool, "alice", team.id, "alice")
        .await
        .unwrap();
    let next = request(&app, &identity, Some("alice"), "GET", &path, Value::Null).await;
    assert_eq!(next.0, 403, "{next:?}");
    // The previous response is a snapshot, not a route to refresh its permissions.
    assert_eq!(admitted.1["authorized_space_ids"], json!([org.id, team.id]));
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn instances_enrollment_excludes_shared_pod_model_profiles() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    for (index, profile) in [Value::Null, json!("swift-profile")]
        .into_iter()
        .enumerate()
    {
        catalog.state.lock().await.templates[0]["default_tuning"]["recommended_chat_profile_id"] =
            profile;
        let instance = create(
            &app,
            &identity,
            team.id,
            creation(template, &format!("Agent {index}")),
        )
        .await;
        assert!(instance.get("recommended_chat_profile_id").is_none());
        assert!(
            saved(&e, team.id, &instance)
                .await
                .tuning
                .0
                .get("recommended_chat_profile_id")
                .is_none()
        );
        let (status, runtime) = request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("{}/runtime", item(team.id, &instance)),
            Value::Null,
        )
        .await;
        assert_eq!(status, 200, "{runtime}");
        assert!(
            runtime["agent"]["configuration"]
                .get("recommended_chat_profile_id")
                .is_none()
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn runtime_common_prompt_uses_canonical_organization_without_resource_inheritance() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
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
    grant(&e, project.id, Role::Editor, "alice").await;
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let other = support::member_organization(&e.pool, "Other", "bob")
        .await
        .unwrap();
    // A person from another organization has local access only, as a guest would.
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'bob','member')")
        .bind(team.id)
        .execute(&e.pool)
        .await
        .unwrap();
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let mut paths = Vec::new();
    for space in [team.id, project.id, personal.id] {
        let instance = create(&app, &identity, space, creation(template, "Common prompt")).await;
        paths.push(format!("{}/runtime", item(space, &instance)));
    }
    let first = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &paths[0],
        Value::Null,
    )
    .await;
    assert_eq!(first.0, 200, "{first:?}");
    assert!(first.1.get("platform_prompt").unwrap().is_null());
    let mut conn = e.pool.acquire().await.unwrap();
    control_plane::organization_prompt_settings::save_common(
        &mut conn,
        other.id,
        "bob",
        "OTHER ORGANIZATION",
    )
    .await
    .unwrap();
    for text in ["ORGANIZATION RULES", "", "UPDATED RULES"] {
        control_plane::organization_prompt_settings::save_common(&mut conn, org.id, "alice", text)
            .await
            .unwrap();
        for path in &paths {
            let result = request(&app, &identity, Some("alice"), "GET", path, Value::Null).await;
            assert_eq!(result.0, 200, "{result:?}");
            assert_eq!(result.1["platform_prompt"], text);
            assert_eq!(result.1["space"]["organization_id"], json!(org.id));
        }
        let guest = request(&app, &identity, Some("bob"), "GET", &paths[0], Value::Null).await;
        assert_eq!(guest.0, 200, "{guest:?}");
        assert_eq!(guest.1["platform_prompt"], text);
        assert_eq!(guest.1["authorized_space_ids"], json!([team.id]));
    }
    // Already returned admission facts remain unchanged; no lookup is a resource grant.
    assert!(first.1["platform_prompt"].is_null());
    assert!(
        control_plane::authorization::authorize(&e.pool, "bob", org.id, Permission::Read)
            .await
            .is_err()
    );
}

// A team agent's conversations held in a project count for the home's recent agents:
// they record the agent's own space as `agent_space_id`.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn organization_home_recents_count_project_conversations_with_a_team_agent() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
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
    grant(&e, project.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let first = create(&app, &identity, team.id, creation(template, "Alpha")).await;
    let used = create(&app, &identity, team.id, creation(template, "Beta")).await;
    let used_id = Uuid::parse_str(used["agent_instance_id"].as_str().unwrap()).unwrap();
    let home = format!("/spaces/{}/home", org.id);
    let recent = |response: &Value| {
        response["recent_agents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|agent| agent["agent_instance_id"].clone())
            .collect::<Vec<_>>()
    };
    let (status, response) =
        request(&app, &identity, Some("alice"), "GET", &home, Value::Null).await;
    assert_eq!(status, 200, "{response}");
    let unused = recent(&response);
    assert_eq!(unused.len(), 2, "{response}");
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select $1,'alice',$2,agent_instance_id,template_id,source_runtime_id,display_name,1 from agent_instance where agent_instance_id=$3")
        .bind(Uuid::new_v4())
        .bind(project.id)
        .bind(used_id)
        .execute(&e.pool)
        .await
        .unwrap();
    let (_, response) = request(&app, &identity, Some("alice"), "GET", &home, Value::Null).await;
    assert_eq!(
        recent(&response),
        vec![
            used["agent_instance_id"].clone(),
            first["agent_instance_id"].clone()
        ]
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn organization_home_includes_ordinary_organization_agents_with_direct_access() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, org.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let ordinary = create(&app, &identity, org.id, creation(template, "Shared")).await;
    let internal = create(&app, &identity, org.id, creation(template, "Internal")).await;
    let id = Uuid::parse_str(ordinary["agent_instance_id"].as_str().unwrap()).unwrap();
    let internal_id = Uuid::parse_str(internal["agent_instance_id"].as_str().unwrap()).unwrap();
    sqlx::query(
        "update agent_instance set platform_role='process_assistant' where agent_instance_id=$1",
    )
    .bind(internal_id)
    .execute(&e.pool)
    .await
    .unwrap();
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let private = create(&app, &identity, personal.id, creation(template, "Private")).await;
    let private_id = Uuid::parse_str(private["agent_instance_id"].as_str().unwrap()).unwrap();
    let home = format!("/spaces/{}/home", org.id);
    let candidates = format!("/spaces/{}/home-candidates", org.id);
    let settings = format!("/spaces/{}/home-settings", org.id);
    let (status, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &candidates,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"].as_array().unwrap().len(), 1, "{page}");
    assert_eq!(page["items"][0]["agent_instance_id"], json!(id));
    let body = json!({"layout":"advanced", "featured":[{"agent_instance_id":id,"badge":null,"highlights":[]}], "ask_agent_instance_id":id});
    let saved = request(
        &app,
        &identity,
        Some("alice"),
        "PUT",
        &settings,
        body.clone(),
    )
    .await;
    assert_eq!(saved.0, 204, "{saved:?}");
    let (status, saved) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &settings,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{saved}");
    assert_eq!(
        saved["featured"][0]["agent"]["agent_instance_id"],
        json!(id)
    );
    assert_eq!(saved["ask_agent"]["agent"]["agent_instance_id"], json!(id));
    let (_, own) = request(&app, &identity, Some("alice"), "GET", &home, Value::Null).await;
    let recent: Vec<_> = own["recent_agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|agent| agent["agent_instance_id"].clone())
        .collect();
    assert_eq!(recent.len(), 2, "{own}");
    assert!(recent.contains(&json!(id)));
    assert!(recent.contains(&json!(private_id)));

    // Home membership through a team never grants access to organization content.
    authorization::write_role(
        &mut e.pool.acquire().await.unwrap(),
        None,
        "bob",
        Role::Member,
        team.id,
        true,
    )
    .await
    .unwrap();
    let (status, hidden) = request(&app, &identity, Some("bob"), "GET", &home, Value::Null).await;
    assert_eq!(status, 200, "{hidden}");
    assert_eq!(hidden["featured"], json!([]));
    assert_eq!(hidden["recent_agents"], json!([]));
    assert!(hidden["ask_agent"].is_null());
    grant(&e, org.id, Role::Member, "bob").await;
    let (_, visible) = request(&app, &identity, Some("bob"), "GET", &home, Value::Null).await;
    assert_eq!(
        visible["featured"][0]["agent"]["agent_instance_id"],
        json!(id)
    );
    assert_eq!(visible["ask_agent"]["agent_instance_id"], json!(id));
    assert_eq!(visible["recent_agents"].as_array().unwrap().len(), 1);
    assert_eq!(visible["recent_agents"][0]["agent_instance_id"], json!(id));

    // Both admission and storage reject personal, platform and foreign selections.
    for excluded in [private_id, internal_id] {
        let mut invalid = body.clone();
        invalid["featured"][0]["agent_instance_id"] = json!(excluded);
        assert_eq!(
            request(&app, &identity, Some("alice"), "PUT", &settings, invalid)
                .await
                .0,
            404
        );
    }
    let foreign = support::member_organization(&e.pool, "Other", "bob")
        .await
        .unwrap();
    sqlx::query("insert into organization_home_settings(organization_id,layout,updated_by) values($1,'advanced','bob')")
        .bind(foreign.id).execute(&e.pool).await.unwrap();
    for (organization, agent) in [
        (org.id, private_id),
        (org.id, internal_id),
        (foreign.id, id),
    ] {
        let error = sqlx::query("insert into organization_home_agent(organization_id,position,agent_instance_id) values($1,9,$2)")
            .bind(organization).bind(agent).execute(&e.pool).await.unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().constraint(),
            Some("organization_home_agent_placement")
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn organization_home_keeps_selection_and_viewer_permissions_separate() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "tool").await;
    let instance = create(&app, &identity, team.id, creation(template, "Featured")).await;
    let id = instance["agent_instance_id"].as_str().unwrap();
    let settings = format!("/spaces/{}/home-settings", org.id);
    let home = format!("/spaces/{}/home", org.id);
    let candidates = format!("/spaces/{}/home-candidates", org.id);
    let body = json!({"layout":"advanced", "featured":[{"agent_instance_id":id,"badge":"New","highlights":["Summary"]}], "ask_agent_instance_id":id});
    let (status, response) = request(
        &app,
        &identity,
        Some("alice"),
        "PUT",
        &settings,
        body.clone(),
    )
    .await;
    assert_eq!(status, 204, "{response}");
    grant(&e, org.id, Role::Member, "bob").await;
    let (status, response) = request(&app, &identity, Some("bob"), "GET", &home, Value::Null).await;
    assert_eq!(status, 200, "{response}");
    assert_eq!(response["layout"], "advanced");
    assert_eq!(response["featured"], json!([]));
    assert!(response["ask_agent"].is_null());
    for path in [&settings, &candidates] {
        assert_eq!(
            request(&app, &identity, Some("bob"), "GET", path, Value::Null)
                .await
                .0,
            403
        );
    }
    assert_eq!(
        request(&app, &identity, Some("bob"), "PUT", &settings, body.clone())
            .await
            .0,
        403
    );
    grant(&e, team.id, Role::Member, "bob").await;
    let (_, response) = request(&app, &identity, Some("bob"), "GET", &home, Value::Null).await;
    assert_eq!(response["featured"][0]["agent"]["agent_instance_id"], id);
    assert_eq!(response["ask_agent"]["agent_instance_id"], id);
    let (_, response) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &candidates,
        Value::Null,
    )
    .await;
    assert_eq!(response["items"][0]["agent_instance_id"], id);
    assert!(response["next_cursor"].is_null());

    let foreign = support::member_organization(&e.pool, "Other", "bob")
        .await
        .unwrap();
    let foreign_settings = format!("/spaces/{}/home-settings", foreign.id);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &foreign_settings,
            body.clone()
        )
        .await
        .0,
        404
    );
    let mut invalid = body.clone();
    invalid["featured"][0]["highlights"] = json!(["x".repeat(81)]);
    assert_eq!(
        request(&app, &identity, Some("alice"), "PUT", &settings, invalid)
            .await
            .0,
        400
    );
    // A withdrawn template hides every launch path, including candidates.
    enable(&e, org.id, "custom", false).await;
    let (_, response) = request(&app, &identity, Some("bob"), "GET", &home, Value::Null).await;
    assert_eq!(response["featured"], json!([]));
    assert!(response["ask_agent"].is_null());
    let (_, response) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &settings,
        Value::Null,
    )
    .await;
    assert!(response["featured"][0]["agent"].is_null());
    assert_eq!(response["featured"][0]["agent_instance_id"], id);
    // An Owner can keep/reorder a previously selected unavailable entry.
    assert_eq!(
        request(&app, &identity, Some("alice"), "PUT", &settings, body)
            .await
            .0,
        204
    );
    sqlx::query("delete from agent_instance where agent_instance_id=$1")
        .bind(Uuid::parse_str(id).unwrap())
        .execute(&e.pool)
        .await
        .unwrap();
    let (_, response) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &settings,
        Value::Null,
    )
    .await;
    assert_eq!(response["featured"], json!([]));
    assert!(response["ask_agent"].is_null());
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn required_tools_follow_policy_without_rewriting_manual_configuration() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Editor, "alice").await;
    authorization::write_role(
        &mut e.pool.acquire().await.unwrap(),
        None,
        "bob",
        Role::OrganizationAdmin,
        org.id,
        true,
    )
    .await
    .unwrap();
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    catalog.state.lock().await.templates[0]["available_capabilities"][0]["supports_default_activation"] =
        json!(true);
    catalog.state.lock().await.templates[0]["available_capabilities"][0]["version"] = json!("1");
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    enable_capability(&e, org.id, "tool").await;
    sqlx::query("update capability_offer set descriptor=$1 where source_id='fixture' and capability_id='tool'")
        .bind(json!({"id":"tool","name":"Tool","description":"Native tool","icon":"build","version":"1","supports_default_activation":true}))
        .execute(&e.pool).await.unwrap();
    sqlx::query("insert into runtime_template_capability(runtime_id,source_agent_id,capability_id) values('fixture','custom','tool')")
        .execute(&e.pool).await.unwrap();
    let instance = create(
        &app,
        &identity,
        team.id,
        creation(template, "Before policy"),
    )
    .await;
    let before = saved(&e, team.id, &instance).await;
    let path = item(team.id, &instance);
    let governance = format!(
        "/organizations/{}/capabilities/fixture/tool/auto-add",
        org.id
    );
    let activation = format!("/organizations/{}/resource-activation", org.id);
    let activation_body = |revision, enabled| json!({"target":{"kind":"capability","source_id":"fixture","resource_id":"tool"},"expected_revision":revision,"enabled":enabled,"team_scope":"all","personal_enabled":true,"team_ids":[]});
    let policy = json!({"auto_add":true});
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &governance,
            policy.clone()
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(&app, &identity, Some("alice"), "PUT", &governance, policy)
            .await
            .0,
        204
    );
    let templates = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("/spaces/{}/agent-templates", team.id),
        Value::Null,
    )
    .await;
    assert_eq!(templates.0, 200, "{templates:?}");
    assert_eq!(templates.1[0]["required_capability_ids"], json!(["tool"]));
    let admitted = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{path}/runtime"),
        Value::Null,
    )
    .await;
    assert_eq!(admitted.0, 200, "{admitted:?}");
    assert_eq!(
        admitted.1["agent"]["configuration"]["selected_capability_ids"],
        json!(["tool"])
    );
    let stored = saved(&e, team.id, &instance).await;
    assert_eq!(stored.tuning.0, before.tuning.0);
    assert_eq!(stored.configuration_revision, before.configuration_revision);
    let prepared = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &format!("{path}/prepare-execution"),
        Value::Null,
    )
    .await;
    assert_eq!(prepared.0, 200, "{prepared:?}");
    assert_eq!(
        catalog
            .state
            .lock()
            .await
            .control_requests
            .last()
            .unwrap()
            .1["items"][0]["capability_id"],
        "tool"
    );
    // A redeployed owner's fresh aptitude and a fixed template narrow the snapshot.
    for key in ["supports_default_activation", "supports_capabilities"] {
        if key == "supports_default_activation" {
            catalog.state.lock().await.templates[0]["available_capabilities"][0][key] =
                json!(false);
        } else {
            catalog.state.lock().await.templates[0][key] = json!(false);
        }
        let current = request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("{path}/runtime"),
            Value::Null,
        )
        .await;
        assert_eq!(current.0, 200, "{current:?}");
        assert_eq!(
            current.1["agent"]["configuration"]["selected_capability_ids"],
            json!([])
        );
        let templates = request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("/spaces/{}/agent-templates", team.id),
            Value::Null,
        )
        .await;
        assert_eq!(templates.1[0]["required_capability_ids"], json!([]));
        if key == "supports_default_activation" {
            catalog.state.lock().await.templates[0]["available_capabilities"][0][key] = json!(true);
        } else {
            catalog.state.lock().await.templates[0][key] = json!(true);
        }
    }
    let edited = request(&app,&identity,Some("alice"),"PATCH",&path,
        json!({"capability_ids":[],"capability_config_values":{"tool":{"endpoint":"https://example.test/required"}}})).await;
    assert_eq!(edited.0, 200, "{edited:?}");
    assert_eq!(edited.1["selected_capability_ids"], json!([]));
    assert_eq!(
        edited.1["capability_config"]["tool"]["config"]["endpoint"],
        "https://example.test/required"
    );
    let newer = create(&app, &identity, team.id, creation(template, "After policy")).await;
    assert_eq!(newer["selected_capability_ids"], json!([]));
    // Export has the exact existing manual-only contract, even while required.
    let record = saved(&e, team.id, &instance).await;
    let exported = support::request_with_headers(&app,&identity,Some("alice"),"POST",
        &format!("/spaces/{}/marketplace/proposals",org.id),
        json!({"source_space_id":team.id,"source_resource_id":record.agent_instance_id,"kind":"agent","expected_revision":record.configuration_revision.to_string()}),
        &[("Idempotency-Key",Uuid::new_v4().to_string())]).await;
    assert_eq!(exported.0, 200, "{exported:?}");
    assert_eq!(exported.1["package"]["content"]["capabilities"], json!({}));
    // The executing project narrows its inherited team agent; the team stays unchanged.
    let project = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Project,
        team.id,
        "Restricted".into(),
        "alice",
    )
    .await
    .unwrap();
    grant(&e, project.id, Role::Editor, "alice").await;
    sqlx::query("insert into space_capability_policy(space_id,source_id,revision,restricted,updated_by) values($1,'fixture',1,true,'alice')")
        .bind(project.id).execute(&e.pool).await.unwrap();
    // A project runs only the team agents it added.
    sqlx::query("insert into project_team_agent(project_space_id,team_space_id,agent_instance_id) values($1,$2,$3)")
        .bind(project.id).bind(team.id).bind(record.agent_instance_id).execute(&e.pool).await.unwrap();
    let inherited_path = format!(
        "/spaces/{}/agent-instances/{}/runtime",
        project.id, record.agent_instance_id
    );
    let inherited = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &inherited_path,
        Value::Null,
    )
    .await;
    assert_eq!(inherited.0, 200, "{inherited:?}");
    assert_eq!(
        inherited.1["agent"]["configuration"]["selected_capability_ids"],
        json!([])
    );
    // Turning off automatic activation retains manual choices and saved settings.
    let retained = saved(&e, team.id, &instance).await.tuning.0;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &governance,
            json!({"auto_add":false})
        )
        .await
        .0,
        204
    );
    let off = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{path}/runtime"),
        Value::Null,
    )
    .await;
    assert_eq!(
        off.1["agent"]["configuration"]["selected_capability_ids"],
        json!([])
    );
    assert_eq!(saved(&e, team.id, &instance).await.tuning.0, retained);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PATCH",
            &path,
            json!({"capability_ids":["tool"]})
        )
        .await
        .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &governance,
            json!({"auto_add":true})
        )
        .await
        .0,
        204
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &activation,
            activation_body(1, true)
        )
        .await
        .0,
        200
    );
    assert!(
        control_plane::agents::enablement::Policy::load(&e.pool, org.id)
            .await
            .unwrap()
            .auto_add("fixture", "tool")
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &activation,
            activation_body(2, false)
        )
        .await
        .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("{path}/runtime"),
            Value::Null
        )
        .await
        .0,
        422
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &activation,
            activation_body(3, true)
        )
        .await
        .0,
        200
    );
    assert!(
        !control_plane::agents::enablement::Policy::load(&e.pool, org.id)
            .await
            .unwrap()
            .auto_add("fixture", "tool")
    );
    let manual = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{path}/runtime"),
        Value::Null,
    )
    .await;
    assert_eq!(
        manual.1["agent"]["configuration"]["selected_capability_ids"],
        json!(["tool"])
    );
    // A previous admitted value is a snapshot, never re-evaluated in place.
    assert_eq!(
        admitted.1["agent"]["configuration"]["selected_capability_ids"],
        json!(["tool"])
    );
    sqlx::query("update capability_offer set advertised=false where source_id='fixture' and capability_id='tool'")
        .execute(&e.pool).await.unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &governance,
            json!({"auto_add":false})
        )
        .await
        .0,
        204
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &activation,
            activation_body(4, false)
        )
        .await
        .0,
        200
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &activation,
            activation_body(5, true)
        )
        .await
        .0,
        409
    );
    sqlx::query("update capability_offer set advertised=true where source_id='fixture' and capability_id='tool'")
        .execute(&e.pool).await.unwrap();
    sqlx::query("update capability_offer set descriptor='{}' where source_id='fixture' and capability_id='tool'")
        .execute(&e.pool).await.unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &governance,
            json!({"auto_add":true})
        )
        .await
        .0,
        422
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn organization_home_visibility_and_bounded_private_cleanup() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let catalog = Catalog::start().await;
    let app = app(&e, &identity, &catalog).await;
    let template = enable(&e, org.id, "custom", true).await;
    let instance = create(&app, &identity, team.id, creation(template, "Cleanup")).await;
    let settings = format!("/spaces/{}/home-settings", org.id);
    let home = format!("/spaces/{}/home", org.id);
    let (_, default) = request(&app, &identity, Some("alice"), "GET", &home, Value::Null).await;
    assert_eq!(default["show_trends"], true);
    assert_eq!(default["show_responsible_ai"], true);
    let body =
        json!({"layout":"classic","featured":[],"show_trends":false,"show_responsible_ai":false});
    assert_eq!(
        request(&app, &identity, Some("alice"), "PUT", &settings, body)
            .await
            .0,
        204
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "PUT",
            &settings,
            json!({"layout":"advanced","featured":[]})
        )
        .await
        .0,
        204
    );
    let (_, saved) = request(&app, &identity, Some("alice"), "GET", &home, Value::Null).await;
    assert_eq!(saved["show_trends"], false);
    assert_eq!(saved["show_responsible_ai"], false);
    let mut own = Vec::new();
    for (actor, days) in [("alice", 7), ("alice", 8), ("bob", 9), ("alice", 1)] {
        let session = Uuid::new_v4();
        if actor == "alice" && days > 5 {
            own.push(session.to_string());
        }
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,updated_at) select $1,$2,$3,agent_instance_id,template_id,source_runtime_id,display_name,1,now()-make_interval(days=>$5) from agent_instance where agent_instance_id=$4")
            .bind(session).bind(actor).bind(team.id).bind(Uuid::parse_str(instance["agent_instance_id"].as_str().unwrap()).unwrap()).bind(days).execute(&e.pool).await.unwrap();
    }
    let (status, prompt) = request(
        &app,
        &identity,
        Some("alice"),
        "POST",
        &format!("/spaces/{}/prompts", team.id),
        json!({"logical_name":"cleanup_prompt","display_name":"Prompt","text":"Instructions"}),
    )
    .await;
    assert_eq!(status, 201, "{prompt}");
    let occurrence =
        json!({"prompt_uses":[{"prompt_id":prompt["prompt_id"],"occurrence_id":Uuid::new_v4()}]});
    let report = format!("/spaces/{}/sessions/{}/prompt-uses", team.id, own[0]);
    for _ in 0..2 {
        assert_eq!(
            request(
                &app,
                &identity,
                Some("alice"),
                "POST",
                &report,
                occurrence.clone()
            )
            .await
            .0,
            204
        );
    }
    assert_eq!(
        request(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &report,
            occurrence.clone()
        )
        .await
        .0,
        403
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select usage_count from prompt_usage where prompt_id=$1")
            .bind(Uuid::parse_str(prompt["prompt_id"].as_str().unwrap()).unwrap())
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        1
    );
    let inactive = format!("/spaces/{}/inactive-sessions", org.id);
    let (status, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("{inactive}?limit=1"),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["session_id"], own[0]);
    // The total counts every page: another person's and recent conversations stay out.
    assert_eq!(page["total"], 2);
    let cursor = &page["next_cursor"];
    let next = format!(
        "{inactive}?limit=1&before_updated_at={}&before_session_id={}",
        cursor["updated_at"].as_str().unwrap().replace('+', "%2B"),
        cursor["session_id"].as_str().unwrap()
    );
    let (status, page) = request(&app, &identity, Some("alice"), "GET", &next, Value::Null).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"][0]["session_id"], own[1]);
    assert!(page["next_cursor"].is_null());
    assert_eq!(page["total"], 2);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &format!("{inactive}?before_session_id={}", own[0]),
            Value::Null
        )
        .await
        .0,
        422
    );
    sqlx::query("delete from space_role_grant where subject='alice' and space_id=$1")
        .bind(team.id)
        .execute(&e.pool)
        .await
        .unwrap();
    let (_, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &inactive,
        Value::Null,
    )
    .await;
    assert_eq!(page["items"], json!([]));
    assert_eq!(page["total"], 0);

    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let personal_instance =
        create(&app, &identity, personal.id, creation(template, "Personal")).await;
    let session = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,title,updated_at) select $1,'alice',$2,agent_instance_id,template_id,source_runtime_id,display_name,1,'Private title',now()-interval '7 days' from agent_instance where agent_instance_id=$3")
        .bind(session).bind(personal.id).bind(Uuid::parse_str(personal_instance["agent_instance_id"].as_str().unwrap()).unwrap()).execute(&e.pool).await.unwrap();
    // Admission elsewhere must not preserve access to this organization's personal content.
    let other = support::member_organization(&e.pool, "Other", "alice")
        .await
        .unwrap();
    let (status, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("/spaces/{}/inactive-sessions", other.id),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"], json!([]));
    let (status, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &inactive,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["session_id"], session.to_string());
    assert_eq!(page["total"], 1);
    sqlx::query("delete from space_role_grant where subject='alice' and space_id=$1")
        .bind(org.id)
        .execute(&e.pool)
        .await
        .unwrap();
    for (method, path) in [
        ("GET", format!("/spaces/{}/sessions", personal.id)),
        (
            "DELETE",
            format!("/spaces/{}/sessions/{session}", personal.id),
        ),
    ] {
        let response = request(&app, &identity, Some("alice"), method, &path, Value::Null).await;
        assert_eq!(response.0, 403, "{response:?}");
    }
    let (status, page) = request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &inactive,
        Value::Null,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert_eq!(page["items"], json!([]));
    assert!(page["next_cursor"].is_null());
}

/// A project uses only the team agents it added: adding needs the right to create
/// an agent in the project and names an enabled agent of its own team; listing,
/// conversation start and removal follow the link, and removal keeps the agent.
#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn projects_use_only_the_team_agents_they_added() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Editor, "alice").await;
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
    let other_team = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Team,
        org.id,
        "Other".into(),
        "alice",
    )
    .await
    .unwrap();
    grant(&e, other_team.id, Role::Member, "alice").await;
    grant(&e, other_team.id, Role::Editor, "alice").await;
    grant(&e, project.id, Role::Editor, "alice").await;
    let template = enable(&e, org.id, "custom", true).await;
    let catalog = Catalog::start().await;
    let identity = support::IdentityServer::start().await;
    let app = app(&e, &identity, &catalog).await;
    let shared = create(&app, &identity, team.id, creation(template, "Team agent")).await;
    let common = create(&app, &identity, org.id, creation(template, "Common agent")).await;
    let outside_org = support::member_organization(&e.pool, "Outside", "alice")
        .await
        .unwrap();
    grant(&e, outside_org.id, Role::Editor, "alice").await;
    let outside_template = enable(&e, outside_org.id, "custom", true).await;
    let outside = create(
        &app,
        &identity,
        outside_org.id,
        creation(outside_template, "Outside agent"),
    )
    .await;
    let foreign = create(
        &app,
        &identity,
        other_team.id,
        creation(template, "Foreign"),
    )
    .await;
    let own = create(&app, &identity, project.id, creation(template, "Own agent")).await;
    let id = |agent: &Value| Uuid::parse_str(agent["agent_instance_id"].as_str().unwrap()).unwrap();
    let link = |space: Uuid, agent: &Value| {
        format!(
            "{}/inherited/{}",
            collection(space),
            agent["agent_instance_id"].as_str().unwrap()
        )
    };
    let call = |user: &'static str, method: &'static str, path: String| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some(user), method, &path, Value::Null).await }
    };
    let ids = |body: &Value| -> Vec<Value> {
        body["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["agent_instance_id"].clone())
            .collect()
    };
    let start = |agent: &Value| {
        let app = app.clone();
        let identity = &identity;
        let body = json!({"session_id":Uuid::new_v4(),"agent_instance_id":agent["agent_instance_id"],"agent_configuration_revision":1});
        async move {
            request(
                &app,
                identity,
                Some("alice"),
                "POST",
                &format!("/spaces/{}/sessions", project.id),
                body,
            )
            .await
        }
    };
    let candidates = format!("{}/inherited/candidates", collection(project.id));
    let inherited = format!("{}/inherited", collection(project.id));

    // Not added: absent from the project and not startable there.
    let (status, body) = call("alice", "GET", candidates.clone()).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(ids(&body), [shared["agent_instance_id"].clone()]);
    assert_eq!(
        ids(&call("alice", "GET", inherited.clone()).await.1),
        [common["agent_instance_id"].clone()]
    );
    assert_eq!(start(&shared).await.0, 404);
    assert_eq!(start(&own).await.0, 201);
    assert_eq!(start(&common).await.0, 201);
    assert_eq!(start(&outside).await.0, 404);
    // Organization agents are automatic inheritance, never a project-team candidate/link.
    assert_eq!(call("alice", "PUT", link(project.id, &common)).await.0, 404);
    let profiles = call(
        "alice",
        "GET",
        format!("{}/callable", collection(project.id)),
    )
    .await;
    assert_eq!(profiles.0, 200, "{}", profiles.1);
    let profile_ids: Vec<_> = profiles
        .1
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["agent_instance_id"].clone())
        .collect();
    assert!(profile_ids.contains(&common["agent_instance_id"]));
    assert!(!profile_ids.contains(&shared["agent_instance_id"]));
    assert!(!profile_ids.contains(&outside["agent_instance_id"]));

    // A member without the right to create an agent in the project cannot add one.
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'bob','member'),($2,'bob','member'),($3,'bob','member')")
        .bind(org.id).bind(team.id).bind(project.id).execute(&e.pool).await.unwrap();
    let inherited_use = request(&app, &identity, Some("bob"), "POST",
        &format!("/spaces/{}/sessions", project.id),
        json!({"session_id":Uuid::new_v4(),"agent_instance_id":common["agent_instance_id"],"agent_configuration_revision":1})).await;
    assert_eq!(inherited_use.0, 201, "{inherited_use:?}");
    assert_eq!(call("bob", "PUT", link(project.id, &shared)).await.0, 403);
    assert_eq!(call("bob", "GET", candidates.clone()).await.0, 403);
    // Another team's agent, the project's own agent and a team space are refused.
    assert_eq!(
        call("alice", "PUT", link(project.id, &foreign)).await.0,
        404
    );
    assert_eq!(call("alice", "PUT", link(project.id, &own)).await.0, 404);
    assert_eq!(call("alice", "PUT", link(team.id, &shared)).await.0, 400);
    // The schema itself refuses an agent outside the project's parent team.
    let forged = sqlx::query("insert into project_team_agent(project_space_id,team_space_id,agent_instance_id) values($1,$2,$3)")
        .bind(project.id).bind(other_team.id).bind(id(&foreign)).execute(&e.pool).await;
    assert!(forged.is_err());

    // Added (idempotently): listed, startable, no longer a candidate.
    for _ in 0..2 {
        let (status, body) = call("alice", "PUT", link(project.id, &shared)).await;
        assert_eq!(status, 204, "{body}");
    }
    assert_eq!(
        ids(&call("bob", "GET", inherited.clone()).await.1),
        [
            shared["agent_instance_id"].clone(),
            common["agent_instance_id"].clone()
        ]
    );
    assert_eq!(
        call("alice", "GET", candidates.clone()).await.1,
        json!({"items":[]})
    );
    let (status, body) = start(&shared).await;
    assert_eq!(status, 201, "{body}");
    let callable = format!("{}/callable", collection(project.id));
    let delegable = |body: &Value| {
        body.as_array()
            .unwrap()
            .iter()
            .any(|p| p["agent_instance_id"] == shared["agent_instance_id"])
    };
    assert!(delegable(&call("alice", "GET", callable.clone()).await.1));

    // The project's process opens this agent: it cannot be removed meanwhile.
    let process = format!(
        "schema: 2\nkey: tender\nname: Tender\nroles:\n  - {{ key: lead, name: Lead }}\nphases:\n  - key: study\n    name: Study\n    activities:\n      - key: read\n        name: Read\n        agent: team/{}\n      - key: common\n        name: Common\n        agent: organization/{}\n",
        shared["logical_name"].as_str().unwrap(),
        common["logical_name"].as_str().unwrap()
    );
    sqlx::query("insert into process_instance(space_id, applied_yaml, draft_yaml, status, created_by, language) values($1,$2,$2,'running','alice','en')")
        .bind(project.id)
        .bind(&process)
        .execute(&e.pool)
        .await
        .unwrap();
    let process_view = call("alice", "GET", format!("/spaces/{}/process", project.id)).await;
    assert_eq!(process_view.0, 200, "{}", process_view.1);
    let resolved_common = process_view.1["agents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent_instance_id"] == common["agent_instance_id"])
        .unwrap();
    assert_eq!(resolved_common["origin"], "organization");
    assert_eq!(resolved_common["missing"], false);
    let refused = call("alice", "DELETE", link(project.id, &shared)).await;
    assert_eq!(refused.0, 409, "{}", refused.1);
    assert_eq!(refused.1["code"], "team_agent_used_by_process");
    sqlx::query("delete from process_instance where space_id=$1")
        .bind(project.id)
        .execute(&e.pool)
        .await
        .unwrap();

    // Removed: gone from the project, kept in the team.
    assert_eq!(
        call("bob", "DELETE", link(project.id, &shared)).await.0,
        403
    );
    assert_eq!(
        call("alice", "DELETE", link(project.id, &shared)).await.0,
        204
    );
    assert_eq!(
        call("alice", "DELETE", link(project.id, &shared)).await.0,
        404
    );
    assert_eq!(
        ids(&call("alice", "GET", inherited.clone()).await.1),
        [common["agent_instance_id"].clone()]
    );
    assert_eq!(start(&shared).await.0, 404);
    assert!(!delegable(&call("alice", "GET", callable.clone()).await.1));
    assert_eq!(call("alice", "GET", item(team.id, &shared)).await.0, 200);

    // Added again, then the agent is deleted: its links go with it.
    assert_eq!(call("alice", "PUT", link(project.id, &shared)).await.0, 204);
    assert_eq!(call("alice", "DELETE", item(team.id, &shared)).await.0, 204);
    let left: i64 = sqlx::query_scalar("select count(*) from project_team_agent")
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
}
