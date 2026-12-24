// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use control_plane::{
    agents::PlatformConfig,
    api::{AppState, routes},
};
use serde_json::{Value, json};
use std::sync::Arc;

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn knowledge_base_publication_requires_exact_worker_and_reuses_offer_policy() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    let identity = support::IdentityServer::start().await;
    let config = PlatformConfig::default();
    // A collector is not required to expose an HTTP agent catalog.
    config.validate().unwrap();
    let app = routes(AppState {
        pool: e.pool.clone(),
        agent_catalog: config,
        auth: Arc::new(identity.auth().await),
        directory: Some(identity.directory()),
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    let register = format!("/organizations/{}/knowledge-base-services", org.id);
    for (runtime, client) in [("webdav", "webdav-worker"), ("other", "other-worker")] {
        let (status, body) = support::request(&app,&identity,Some("alice"),"POST",&register,json!({"runtime_id":runtime,"issuer":identity.realm,"client_id":client,"audience":"app","credential_bindings":["team-source"]})).await;
        assert_eq!(status, 201, "{body}");
    }
    let other_org = support::member_organization(&e.pool, "Other KBs", "bob")
        .await
        .unwrap();
    let other_registry = format!("/organizations/{}/knowledge-base-services", other_org.id);
    let identity_body = json!({"runtime_id":"stolen","issuer":identity.realm,"client_id":"webdav-worker","audience":"app"});
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &other_registry,
            identity_body.clone()
        )
        .await
        .0,
        409
    );
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("fixture-root"),
            "POST",
            &register,
            identity_body.clone()
        )
        .await
        .0,
        404
    );
    assert_eq!(
        support::request(&app, &identity, Some("bob"), "GET", &register, json!(null))
            .await
            .0,
        404
    );
    let dedicated = json!({"runtime_id":"other-org","issuer":identity.realm,"client_id":"other-org-worker","audience":"app"});
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "POST",
            &other_registry,
            dedicated
        )
        .await
        .0,
        201
    );
    let token = |client: &str| {
        let now = chrono::Utc::now().timestamp();
        identity.sign(json!({"sub":format!("service-{client}"),"preferred_username":format!("service-account-{client}"),"azp":client,"client_id":client,"iss":identity.realm,"aud":"app","iat":now,"exp":now+300}))
    };
    let declaration = json!({"runtime_id":"webdav","definitions":[{"id":"fred.webdav.folder","version":"1","name":"WebDAV","description":"A folder mirror","icon":"folder","config_schema":{"fields":[]}}]});
    let path = "/knowledge-base-definitions/publish";
    let call = |client: &str, body: Value| {
        let auth = format!("Bearer {}", token(client));
        let app = app.clone();
        let identity = &identity;
        async move {
            support::request_with_headers(
                &app,
                identity,
                None,
                "POST",
                path,
                body,
                &[("authorization", auth)],
            )
            .await
        }
    };
    assert_eq!(call("other-worker", declaration.clone()).await.0, 403);
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("alice"),
            "POST",
            path,
            declaration.clone()
        )
        .await
        .0,
        403
    );
    assert_eq!(call("webdav-worker", declaration.clone()).await.0, 204);
    let (status, inventory) = support::request(
        &app,
        &identity,
        Some("alice"),
        "GET",
        &format!("/organizations/{}/capabilities", org.id),
        json!(null),
    )
    .await;
    assert_eq!(status, 200, "{inventory}");
    let source = inventory
        .as_array()
        .unwrap()
        .iter()
        .find(|source| source["source_id"] == "webdav")
        .unwrap();
    assert_eq!(
        source["capabilities"][0]["descriptor"]["kind"],
        "knowledge_base"
    );
    let mut stolen = declaration.clone();
    stolen["runtime_id"] = json!("other");
    assert_eq!(call("other-worker", stolen).await.0, 204);
    let definition: String =
        sqlx::query_scalar("select id from kb_definition where runtime_id='webdav'")
            .fetch_one(&e.pool)
            .await
            .unwrap();
    let mut separate = declaration.clone();
    separate["runtime_id"] = json!("other-org");
    assert_eq!(call("other-org-worker", separate).await.0, 204);
    let other_inventory = support::request(
        &app,
        &identity,
        Some("bob"),
        "GET",
        &format!("/organizations/{}/capabilities", other_org.id),
        json!(null),
    )
    .await;
    assert_eq!(other_inventory.0, 200, "{}", other_inventory.1);
    let source_ids: Vec<_> = other_inventory
        .1
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["source_id"].as_str().unwrap())
        .collect();
    assert!(source_ids.contains(&"other-org"));
    assert!(!source_ids.contains(&"webdav"));
    let permission_path = format!("/organizations/{}/resource-activation", other_org.id);
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("bob"),
            "PUT",
            &permission_path,
            json!({"target":{"kind":"capability","source_id":"webdav","resource_id":format!("knowledge-base:{definition}")},"expected_revision":0,"enabled":true,"team_scope":"all","personal_enabled":false,"team_ids":[]})
        )
        .await
        .0,
        404
    );
    assert!(sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by) values(gen_random_uuid(),true,'all',true,$1,'webdav',$2,'bob')").bind(other_org.id).bind(format!("knowledge-base:{definition}")).execute(&e.pool).await.is_err());
    let list = format!("/spaces/{}/knowledge-base-definitions", team.id);
    assert_eq!(
        support::request(&app, &identity, Some("alice"), "GET", &list, json!(null))
            .await
            .1,
        json!([])
    );
    sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by) values(gen_random_uuid(),true,'all',true,$1,'webdav',$2,'alice')").bind(org.id).bind(format!("knowledge-base:{definition}")).execute(&e.pool).await.unwrap();
    let (status, available) =
        support::request(&app, &identity, Some("alice"), "GET", &list, json!(null)).await;
    assert_eq!(status, 200, "{available}");
    assert_eq!(available[0]["credential_bindings"], json!(["team-source"]));
    let org_list = format!("/spaces/{}/knowledge-base-definitions", org.id);
    assert_eq!(
        support::request(
            &app,
            &identity,
            Some("alice"),
            "GET",
            &org_list,
            json!(null)
        )
        .await
        .1[0]["credential_bindings"],
        json!(["team-source"])
    );
    sqlx::query("insert into space_capability_policy(space_id,source_id,revision,restricted,updated_by) values($1,'webdav',1,true,'alice')").bind(team.id).execute(&e.pool).await.unwrap();
    assert_eq!(
        support::request(&app, &identity, Some("alice"), "GET", &list, json!(null))
            .await
            .1,
        json!([])
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn knowledge_base_run_scope_is_immutable_and_one_active_per_instance() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    sqlx::query("insert into kb_service(runtime_id,organization_id,issuer,client_id,audience) values('webdav',$1,'https://issuer','worker','app')").bind(org.id)
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query("insert into capability_source(source_id,origin,kb_service_id) values('webdav','knowledge_base','webdav')").execute(&e.pool).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('webdav','knowledge-base:fred.webdav.folder','1','{}',true)").execute(&e.pool).await.unwrap();
    sqlx::query("insert into kb_definition(id,runtime_id,config_schema,logical_name) values('fred.webdav.folder','webdav','{}','fred.webdav.folder')").execute(&e.pool).await.unwrap();
    let folder = Uuid::new_v4();
    let instance = Uuid::new_v4();
    let run = Uuid::new_v4();
    sqlx::query("insert into folder(id,space_id,name,path) values($1,$2,'Mirror',$3)")
        .bind(folder)
        .bind(team.id)
        .bind(format!("/{folder}/"))
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query("insert into kb_instance(id,definition_id,space_id,folder_id,config,credential_refs,profile,created_by) values($1,'fred.webdav.folder',$2,$3,'{}','{}','medium','alice')").bind(instance).bind(team.id).bind(folder).execute(&e.pool).await.unwrap();
    let insert = "insert into kb_run(id,instance_id,runtime_id,definition_id,space_id,folder_id,config,credential_refs,profile,request_key,requested_by,workflow_id,task_queue) values($1,$2,'webdav','fred.webdav.folder',$3,$4,'{}','{}','medium',$5,'alice',$6,'queue')";
    sqlx::query(insert)
        .bind(run)
        .bind(instance)
        .bind(team.id)
        .bind(folder)
        .bind("first")
        .bind(run.to_string())
        .execute(&e.pool)
        .await
        .unwrap();
    let second = Uuid::new_v4();
    assert!(
        sqlx::query(insert)
            .bind(second)
            .bind(instance)
            .bind(team.id)
            .bind(folder)
            .bind("second")
            .bind(second.to_string())
            .execute(&e.pool)
            .await
            .is_err()
    );
    assert!(
        sqlx::query("update kb_run set config='{\"url\":\"changed\"}' where id=$1")
            .bind(run)
            .execute(&e.pool)
            .await
            .is_err()
    );
    sqlx::query("update kb_instance set paused=true where id=$1")
        .bind(instance)
        .execute(&e.pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("select state from kb_run where id=$1")
            .bind(run)
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        "pending"
    );
    sqlx::query("update kb_run set state='succeeded',completed_at=clock_timestamp(),result='{}' where id=$1").bind(run).execute(&e.pool).await.unwrap();
    assert!(
        sqlx::query("update kb_run set state='pending',completed_at=null where id=$1")
            .bind(run)
            .execute(&e.pool)
            .await
            .is_err()
    );
    assert!(db::folder(&e.pool, folder).await.is_ok());
}
