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

/// Exercise the public routes, actual SQL constraints and the common identity
/// boundary. The database is disposable; never run its bootstrap against k3d.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn business_process_authority_snapshots_and_wiki_policy() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let org = Uuid::new_v4();
    let team = Uuid::new_v4();
    let project = Uuid::new_v4();
    for (id, kind, parent) in [
        (org, "organization", None),
        (team, "team", Some(org)),
        (project, "project", Some(team)),
    ] {
        sqlx::query(
            "insert into space(id,kind,name,organization_id,parent_id) values($1,$2::text::space_kind,$2,$3,$4)",
        )
        .bind(id)
        .bind(kind)
        .bind(org)
        .bind(parent)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor'),($1,'reviewer','member')")
            .bind(id).execute(&pool).await.unwrap();
    }
    sqlx::raw_sql("insert into runtime_catalog(runtime_id,reachable) values('fixture',true);
        insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('fixture','team_wiki','1','{}',true);")
        .execute(&pool).await.unwrap();
    sqlx::query("insert into organization_capability(organization_id,source_id,capability_id,enabled_by) values($1,'fixture','team_wiki','editor')")
        .bind(org).execute(&pool).await.unwrap();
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
    let base = format!("/spaces/{project}/business-process");
    // Exercise rmcp's actual wire envelope, including invalid model arguments.
    // HTTP 200 must not turn a recoverable tool rejection into an unknown error.
    for (arguments, rejected) in [
        (json!({}), false),
        (json!({"tool_ref":"list_methods"}), true),
    ] {
        let response = request_with_headers(
            &app, &identity, Some("editor"), "POST", &format!("{base}/mcp"),
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_methods","arguments":arguments}}),
            &[("host", "control-plane-backend:8222".into()), ("accept", "application/json, text/event-stream".into()), ("mcp-protocol-version", "2025-03-26".into())],
        ).await;
        assert_eq!(response.0, 200, "{response:?}");
        if rejected {
            assert_eq!(response.1["result"]["isError"], true, "{response:?}");
            let report: Value =
                serde_json::from_str(response.1["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(report, json!({"status":422}));
        } else {
            assert_eq!(
                response.1["result"]["structuredContent"],
                json!({"result":[]}),
                "{response:?}"
            );
        }
    }
    for actor in [None, Some("outsider")] {
        let response = request(
            &app,
            &identity,
            actor,
            "GET",
            &format!("{base}/cases"),
            Value::Null,
        )
        .await;
        assert_eq!(
            response.0,
            if actor.is_none() { 401 } else { 403 },
            "{response:?}"
        );
    }
    for method in fred_business_process::example_methods() {
        let method = serde_json::to_value(method).unwrap();
        let published = request(&app,&identity,Some("editor"),"POST",&format!("/spaces/{team}/wiki/pages"),
            json!({"title":method["name"],"content_md":format!("---\ntype: procedure\ndescription: Reception fixture\nx-fred-method: {method}\n---\nFixture")})).await;
        assert_eq!(published.0, 201, "{published:?}");
        let methods = request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &format!("{base}/methods"),
            Value::Null,
        )
        .await;
        assert_eq!(methods.0, 200, "{methods:?}");
        let source = methods
            .1
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["method"]["id"] == method["id"])
            .unwrap();
        let creation = json!({"request_id":Uuid::new_v4(),"name":method["name"],"subject":{"id":"fixture","version":"1"},
            "method_source":{"space_id":source["space_id"],"page_id":source["page_id"],"revision_id":source["revision_id"]}});
        assert_eq!(
            request(
                &app,
                &identity,
                Some("reviewer"),
                "POST",
                &format!("{base}/cases"),
                creation.clone()
            )
            .await
            .0,
            403
        );
        let created = request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{base}/cases"),
            creation.clone(),
        )
        .await;
        assert_eq!(created.0, 200, "{created:?}");
        let case = created.1;
        let path = format!("{base}/cases/{}", case["id"].as_str().unwrap());
        let review_path = format!(
            "{path}/reviews/{}",
            case["current_review_id"].as_str().unwrap()
        );
        assert_eq!(
            request(
                &app,
                &identity,
                Some("editor"),
                "POST",
                &format!("{base}/cases"),
                creation
            )
            .await
            .1["id"],
            case["id"]
        );
        assert_eq!(
            request(&app, &identity, Some("outsider"), "GET", &path, Value::Null)
                .await
                .0,
            403
        );
        let wrong_space = format!(
            "/spaces/{team}/business-process/cases/{}",
            case["id"].as_str().unwrap()
        );
        assert_eq!(
            request(
                &app,
                &identity,
                Some("editor"),
                "GET",
                &wrong_space,
                Value::Null
            )
            .await
            .0,
            404
        );
        let missing = request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{review_path}/submit"),
            json!({"expected_revision":1,"reviewer_user_id":"reviewer"}),
        )
        .await;
        assert_eq!(missing.0, 422, "{missing:?}");

        let mut evidence = Vec::new();
        for (index, category) in method["evidence"].as_array().unwrap().iter().enumerate() {
            let doc = super::document(
                if index == 0 { team } else { project },
                None,
                category["name"].as_str().unwrap(),
            );
            super::environment::insert_document(&pool, &doc)
                .await
                .unwrap();
            evidence.push(json!({"id":doc.id,"category":category["id"],"version":doc.sha256}));
        }
        let inventory = if method["criteria"]["kind"] == "from_evidence" {
            json!({"complete":true,"items":[{"id":"REQ-1","text":"Delivered feature is tested","source":{"evidence_id":evidence[0]["id"],"locator":"section 1"}}]})
        } else {
            Value::Null
        };
        let criteria = if inventory.is_null() {
            method["criteria"]["items"].as_array().unwrap()
        } else {
            inventory["items"].as_array().unwrap()
        };
        let findings:Vec<_> = criteria.iter().map(|criterion|json!({"criterion_id":criterion["id"],"result":"supported",
            "evidence_ids":evidence.iter().map(|e|e["id"].clone()).collect::<Vec<_>>(),"explanation":"Fixture evidence inspected"})).collect();
        let mut input = json!({"subject":{"id":"fixture","version":"1"},"evidence":evidence,"criteria_inventory":inventory,
            "analysis":{"based_on":{"method_id":method["id"],"method_version":method["version"],"subject":{"id":"fixture","version":"1"},"evidence":evidence,"criteria_inventory":inventory},"findings":findings}});
        let saved = request(
            &app,
            &identity,
            Some("editor"),
            "PUT",
            &review_path,
            json!({"expected_revision":1,"input":input}),
        )
        .await;
        assert_eq!(saved.0, 200, "{saved:?}");
        assert_eq!(
            saved.1["reviews"][0]["preview"]["approval_blockers"],
            json!([])
        );
        assert_eq!(
            request(
                &app,
                &identity,
                Some("editor"),
                "PUT",
                &review_path,
                json!({"expected_revision":1,"input":input})
            )
            .await
            .0,
            409
        );
        let submitted = request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{review_path}/submit"),
            json!({"expected_revision":2,"reviewer_user_id":"reviewer"}),
        )
        .await;
        assert_eq!(submitted.0, 200, "{submitted:?}");
        assert_eq!(
            request(
                &app,
                &identity,
                Some("editor"),
                "PUT",
                &review_path,
                json!({"expected_revision":3,"input":input})
            )
            .await
            .0,
            409
        );
        let decision =
            json!({"expected_revision":3,"outcome":"approved","comment":"Fixture review"});
        // An adopted reference is not a new grant to its source. Removing the
        // reviewer's ancestor membership hides current metadata and blocks approval.
        sqlx::query("delete from space_role_grant where space_id=$1 and subject='reviewer'")
            .bind(team)
            .execute(&pool)
            .await
            .unwrap();
        let restricted =
            request(&app, &identity, Some("reviewer"), "GET", &path, Value::Null).await;
        assert_eq!(restricted.0, 200, "{restricted:?}");
        assert!(
            !restricted.1["evidence_documents"]
                .as_array()
                .unwrap()
                .iter()
                .any(|doc| doc["id"] == evidence[0]["id"])
        );
        assert_eq!(
            request(
                &app,
                &identity,
                Some("reviewer"),
                "POST",
                &format!("{review_path}/decide"),
                decision.clone()
            )
            .await
            .0,
            422
        );
        sqlx::query(
            "insert into space_role_grant(space_id,subject,role) values($1,'reviewer','member')",
        )
        .bind(team)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            request(
                &app,
                &identity,
                Some("editor"),
                "POST",
                &format!("{review_path}/decide"),
                decision.clone()
            )
            .await
            .0,
            403
        );
        let now = chrono::Utc::now().timestamp();
        let token=identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
        let delegated = request_with_headers(
            &app,
            &identity,
            None,
            "POST",
            &format!(
                "{review_path}/decide?person=reviewer&agent={}&run=fixture",
                Uuid::new_v4()
            ),
            decision.clone(),
            &[("authorization", format!("Bearer {token}"))],
        )
        .await;
        assert_eq!(delegated.0, 403, "{delegated:?}");
        let decided = request(
            &app,
            &identity,
            Some("reviewer"),
            "POST",
            &format!("{review_path}/decide"),
            decision,
        )
        .await;
        assert_eq!(decided.0, 200, "{decided:?}");
        let restarted = request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{path}/reviews"),
            json!({"expected_review_id":case["current_review_id"],"expected_revision":4}),
        )
        .await;
        assert_eq!(restarted.0, 200, "{restarted:?}");
        assert!(restarted.1["reviews"][0]["input"]["analysis"].is_null());
        assert_eq!(restarted.1["reviews"][1]["decision"]["outcome"], "approved");
        input["subject"]["version"] = json!("2");
        let next = format!(
            "{path}/reviews/{}",
            restarted.1["current_review_id"].as_str().unwrap()
        );
        let changed = request(
            &app,
            &identity,
            Some("editor"),
            "PUT",
            &next,
            json!({"expected_revision":1,"input":input}),
        )
        .await;
        assert_eq!(changed.0, 200, "{changed:?}");
        assert!(
            changed.1["reviews"][0]["preview"]["approval_blockers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|issue| issue["code"] == "analysis_obsolete")
        );
        assert_eq!(changed.1["reviews"][1]["decision"]["outcome"], "approved");
    }
    sqlx::query("delete from organization_capability where organization_id=$1 and capability_id='team_wiki'").bind(org).execute(&pool).await.unwrap();
    let hidden = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("{base}/methods"),
        Value::Null,
    )
    .await;
    assert_eq!(hidden, (200, json!([])));
    let cases = request(
        &app,
        &identity,
        Some("reviewer"),
        "GET",
        &format!("{base}/cases"),
        Value::Null,
    )
    .await;
    assert_eq!(cases.0, 200);
    assert_eq!(cases.1.as_array().unwrap().len(), 2);
}
