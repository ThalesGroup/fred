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
async fn workspace_adoption_authority_atomicity_and_decisions() {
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
    let base = format!("/spaces/{project}/business-process/workspace");
    let doc = super::document(team, None, "Handbook.txt");
    super::environment::insert_document(&pool, &doc)
        .await
        .unwrap();
    let evidence = super::document(project, None, "Evidence.txt");
    super::environment::insert_document(&pool, &evidence)
        .await
        .unwrap();
    let mut definition = json!({
        "schema_version":1,"id":"fixture","version":1,"title":"Generic project framework",
        "sources":[{"id":"handbook","title":"Handbook","document_id":doc.id,"sha256":doc.sha256}],
        "contexts":[{"id":"analysis","title":"Analysis","purpose":"Examine facts","origin":"source","references":[{"source":"handbook","locator":"Section 1"}]}],
        "roles":[{"id":"analyst","title":"Analyst","description":"Review evidence","origin":"proposal","references":[]}],
        "case_fields":[{"id":"scope","title":"Scope","prompt":"What is in scope?","options":[],"origin":"proposal","references":[]}],
        "documents":[{"id":"evidence","title":"Evidence","folder":"received","uses":[{"context":"analysis","expectation":"expected"}],"guidance":"Check date","origin":"proposal","references":[]}],
        "workspace":{"origin":"proposal","references":[],"folders":[{"id":"received","title":"Received evidence","purpose":"Keep originals"}],
            "pages":[{"id":"case","title":"Project case","sections":[{"id":"notes","title":"Notes","text":"Human notes remain editable."},{"id":"facts","title":"Facts","view":"case"},{"id":"pieces","title":"Evidence","view":"evidence"},{"id":"decisions","title":"Decisions","view":"decisions"},{"id":"questions","title":"Questions","view":"questions"}]}]},
        "guidance":[],"questions":[{"id":"open","text":"Which limits apply?","contexts":["analysis"],"origin":"proposal","references":[]}]
    });
    let wiki_copy = fixture_wiki_source(&pool, team, "Handbook.pdf", None).await;
    definition["sources"][0]["document_id"] = json!(wiki_copy);
    let pending = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/preview"),
        json!({"definition":definition}),
    )
    .await;
    assert!(
        pending.1["validation"]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["code"] == "workspace_source_unavailable"),
        "{pending:?}"
    );
    let published_copy = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{team}/wiki/proposals/{wiki_copy}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(published_copy.0, 200, "{published_copy:?}");
    let verified = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/preview"),
        json!({"definition":definition}),
    )
    .await;
    assert_eq!(verified.0, 200, "{verified:?}");
    assert!(
        verified.1["validation"]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .all(|d| d["code"] != "source_not_verified"
                && d["code"] != "workspace_source_unavailable"),
        "{verified:?}"
    );
    assert!(
        verified.1["limitations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|limit| limit
                .as_str()
                .is_some_and(|text| text.contains("complete reading or business interpretation")))
    );
    assert!(
        pending.1["validation"]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .all(|d| d["code"] != "source_not_verified"),
        "Unavailable sources receive the actual owner diagnostic: {pending:?}"
    );

    let wiki_tree = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("/spaces/{team}/wiki/pages"),
        Value::Null,
    )
    .await;
    assert_eq!(wiki_tree.1["pages"][0]["document_id"], json!(wiki_copy));
    assert_eq!(wiki_tree.1["pages"][0]["sha256"], json!("a".repeat(64)));
    let handbook_page = wiki_tree.1["pages"][0]["page_id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    assert_eq!(
        request(&app, &identity, Some("editor"), "GET", &base, Value::Null).await,
        (200, Value::Null)
    );
    // Draft unbound sources remain inspectable, and unavailable exact versions are explicit.
    let mut draft = definition.clone();
    draft["sources"][0]["document_id"] = Value::Null;
    let preview = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/preview"),
        json!({"definition":draft}),
    )
    .await;
    assert_eq!(preview.0, 200, "{preview:?}");
    assert_eq!(preview.1["validation"]["valid"], true);
    assert!(
        preview.1["validation"]["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["code"] == "workspace_source_unavailable")
    );
    for bad_title in ["A/B".to_owned(), "x".repeat(256)] {
        let mut bad = definition.clone();
        bad["workspace"]["folders"][0]["title"] = json!(bad_title);
        let result = request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{base}/preview"),
            json!({"definition":bad}),
        )
        .await;
        assert_eq!(result.0, 200, "{result:?}");
        assert_eq!(result.1["validation"]["valid"], false);
    }
    let mut duplicate = definition.clone();
    let mut page = duplicate["workspace"]["pages"][0].clone();
    page["id"] = json!("duplicate");
    page["title"] = json!("  PROJECT   case  ");
    duplicate["workspace"]["pages"]
        .as_array_mut()
        .unwrap()
        .push(page);
    let result = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/preview"),
        json!({"definition":duplicate}),
    )
    .await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(result.1["validation"]["valid"], false);
    let mut unicode = definition.clone();
    unicode["workspace"]["pages"][0]["title"] = json!("Café");
    let mut page = unicode["workspace"]["pages"][0].clone();
    page["id"] = json!("unicode-duplicate");
    page["title"] = json!("Cafe\u{301}");
    unicode["workspace"]["pages"]
        .as_array_mut()
        .unwrap()
        .push(page);
    let result = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/preview"),
        json!({"definition":unicode}),
    )
    .await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(result.1["validation"]["valid"], false);
    // The conversation confirmation publishes and adopts one project organization.
    let conversation_project = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id,parent_id) values($1,'project','Conversation project',$2,$3)")
        .bind(conversation_project).bind(org).bind(team).execute(&pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor'),($1,'reviewer','member')")
        .bind(conversation_project).execute(&pool).await.unwrap();
    let conversation_base = format!("/spaces/{conversation_project}/business-process/workspace");
    let mut wrong_source = definition.clone();
    wrong_source["sources"][0]["sha256"] = json!("b".repeat(64));
    let invalid_proposal = fixture_workspace_proposal(
        &pool,
        conversation_project,
        &wrong_source,
        "Invalid organization",
        None,
    )
    .await;
    let rejected = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{invalid_proposal}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(rejected.0, 422, "{rejected:?}");
    let unchanged = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("/spaces/{conversation_project}/wiki/proposals/{invalid_proposal}"),
        Value::Null,
    )
    .await;
    assert_eq!(unchanged.1["status"], "draft");
    assert_eq!(unchanged.1["organizes_project"], true);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &conversation_base,
            Value::Null
        )
        .await,
        (200, Value::Null)
    );
    let proposal = fixture_workspace_proposal(
        &pool,
        conversation_project,
        &definition,
        "Agreed organization",
        None,
    )
    .await;
    assert_eq!(
        request(
            &app,
            &identity,
            Some("reviewer"),
            "POST",
            &format!("/spaces/{conversation_project}/wiki/proposals/{proposal}/submit"),
            Value::Null
        )
        .await
        .0,
        404
    );
    let adopted = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{proposal}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(adopted.0, 200, "{adopted:?}");
    assert_eq!(adopted.1["status"], "published");
    let saved = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &conversation_base,
        Value::Null,
    )
    .await;
    assert_eq!(saved.1["definition"], definition);
    assert_eq!(saved.1["folders"].as_array().unwrap().len(), 1);
    assert_eq!(saved.1["pages"].as_array().unwrap().len(), 1);
    let generated_page = saved.1["pages"][0]["page_id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let generated_text:String=sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id where p.page_id=$1").bind(generated_page).fetch_one(&pool).await.unwrap();
    assert!(generated_text.contains("```fred-workspace\ncase\n```"));
    assert!(generated_text.contains("Human notes remain editable."));
    // A competing confirmation cannot replace the organization or leave a published orphan.
    let competing = fixture_workspace_proposal(
        &pool,
        conversation_project,
        &definition,
        "Other organization",
        None,
    )
    .await;
    let rejected = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{competing}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(rejected.0, 409, "{rejected:?}");
    let unchanged = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("/spaces/{conversation_project}/wiki/proposals/{competing}"),
        Value::Null,
    )
    .await;
    assert_eq!(unchanged.1["status"], "draft");

    let saved_state = json!({"contexts":["analysis"],"fields":[{"field_id":"scope","value":"Keep me","status":"adopted"}],"roles":[],"evidence":[],"questions":[]});
    let tracked = request(&app,&identity,Some("editor"),"PUT",&conversation_base,
        json!({"expected_instance_id":saved.1["instance_id"],"expected_revision":1,"state":saved_state})).await;
    assert_eq!(tracked.0, 200, "{tracked:?}");
    let recorded = request(&app,&identity,Some("editor"),"POST",&format!("{conversation_base}/decisions"),
        json!({"request_id":Uuid::new_v4(),"expected_instance_id":saved.1["instance_id"],"expected_revision":2,"title":"Scope","outcome":"Keep","comment":"Agreed","contexts":["analysis"],"evidence":[]})).await;
    assert_eq!(recorded.0, 200, "{recorded:?}");
    let source_page = saved.1["framework_source"]["page_id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let source_revision = saved.1["framework_source"]["revision_id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let mut revised = definition.clone();
    revised["version"] = json!(2);
    revised["title"] = json!("Revised organization");
    revised["contexts"][0]["title"] = json!("Renamed analysis");
    let edit = fixture_workspace_proposal(
        &pool,
        conversation_project,
        &revised,
        "",
        Some((source_page, source_revision)),
    )
    .await;
    let accepted = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{edit}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let updated = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &conversation_base,
        Value::Null,
    )
    .await;
    assert_eq!(updated.1["definition"], revised);
    assert_eq!(updated.1["state"], saved_state);
    assert_eq!(updated.1["instance_id"], saved.1["instance_id"]);
    assert_eq!(updated.1["revision"], 4);
    assert_eq!(updated.1["folders"], saved.1["folders"]);
    assert_eq!(updated.1["pages"], saved.1["pages"]);
    assert_eq!(updated.1["decisions"], recorded.1["decisions"]);
    assert_eq!(
        updated.1["decisions"][0]["context_titles"],
        json!({"analysis":"Analysis"})
    );
    let snapshot: Value = sqlx::query_scalar(
        "select snapshot from business_process_workspace_decision where space_id=$1",
    )
    .bind(conversation_project)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(snapshot["definition"]["version"], 1);
    revised["version"] = json!(3);
    revised["case_fields"] = json!([]);
    let incompatible = fixture_workspace_proposal(
        &pool,
        conversation_project,
        &revised,
        "",
        Some((source_page, edit)),
    )
    .await;
    let rejected = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{incompatible}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(rejected.0, 409, "{rejected:?}");
    let after = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &conversation_base,
        Value::Null,
    )
    .await;
    assert_eq!(
        after, updated,
        "A rejected edit preserves both organization and Wiki publication"
    );
    let published_revision: Uuid =
        sqlx::query_scalar("select current_revision_id from wiki_page where page_id=$1")
            .bind(source_page)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(published_revision, edit);
    // Recreate through the same conversational confirmation, not a second UI adoption.
    let conversation_count: i64 =
        sqlx::query_scalar("select count(*) from session_metadata where space_id=$1")
            .bind(conversation_project)
            .fetch_one(&pool)
            .await
            .unwrap();
    let cleared = request(
        &app,
        &identity,
        Some("editor"),
        "DELETE",
        &conversation_base,
        json!({"expected_instance_id":updated.1["instance_id"],"expected_revision":4}),
    )
    .await;
    assert_eq!(cleared.0, 204, "{cleared:?}");
    let accepted = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{conversation_project}/wiki/proposals/{incompatible}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let restarted = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &conversation_base,
        Value::Null,
    )
    .await;
    assert_eq!(restarted.1["definition"], revised);
    assert_ne!(restarted.1["instance_id"], updated.1["instance_id"]);
    assert_eq!(restarted.1["folders"], updated.1["folders"]);
    assert_eq!(restarted.1["pages"], updated.1["pages"]);
    assert_eq!(restarted.1["state"], saved.1["state"]);
    assert_eq!(restarted.1["decisions"], json!([]));
    let after_count: i64 =
        sqlx::query_scalar("select count(*) from session_metadata where space_id=$1")
            .bind(conversation_project)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(after_count, conversation_count);

    let published=request(&app,&identity,Some("editor"),"POST",&format!("/spaces/{team}/wiki/pages"),json!({"title":"Framework","content_md":format!("---\ntype: procedure\ndescription: Generic fixture\nx-fred-workspace: {definition}\n---\nSource framework")})).await;
    assert_eq!(published.0, 201, "{published:?}");
    let discovered = request(
        &app,
        &identity,
        Some("editor"),
        "GET",
        &format!("{base}/definitions"),
        Value::Null,
    )
    .await;
    assert_eq!(discovered.0, 200, "{discovered:?}");
    assert_eq!(discovered.1.as_array().unwrap().len(), 1);
    let source = &discovered.1[0];
    let apply = json!({"request_id":Uuid::new_v4(),"framework_source":{"space_id":source["space_id"],"page_id":source["page_id"],"revision_id":source["revision_id"]}});
    // A published framework with an unbound or wrong-version source cannot be applied.
    for (title, document_id, sha) in [
        ("Unbound source", Value::Null, doc.sha256.clone()),
        ("Wrong version", json!(doc.id), "b".repeat(64)),
    ] {
        let mut unavailable = definition.clone();
        unavailable["sources"][0]["document_id"] = document_id;
        unavailable["sources"][0]["sha256"] = json!(sha);
        let page = request(&app, &identity, Some("editor"), "POST", &format!("/spaces/{team}/wiki/pages"),
            json!({"title":title,"content_md":format!("---\ntype: procedure\ndescription: Unavailable source fixture\nx-fred-workspace: {unavailable}\n---\nFixture")})).await;
        assert_eq!(page.0, 201, "{page:?}");
        let rejected = request(&app, &identity, Some("editor"), "POST", &base,
            json!({"request_id":Uuid::new_v4(),"framework_source":{"space_id":team,"page_id":page.1["page"]["page_id"],"revision_id":page.1["revision_id"]}})).await;
        assert_eq!(rejected.0, 422, "{rejected:?}");
    }
    // No implicit ancestor membership, no cross-space source forgery, no stale publication.
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='editor'")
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
            &base,
            apply.clone()
        )
        .await
        .0,
        404
    );
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor')")
        .bind(team)
        .execute(&pool)
        .await
        .unwrap();
    let mut forged = apply.clone();
    forged["framework_source"]["space_id"] = json!(project);
    assert_eq!(
        request(&app, &identity, Some("editor"), "POST", &base, forged)
            .await
            .0,
        409
    );
    let mut stale = apply.clone();
    stale["framework_source"]["revision_id"] = json!(Uuid::new_v4());
    assert_eq!(
        request(&app, &identity, Some("editor"), "POST", &base, stale)
            .await
            .0,
        409
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("reviewer"),
            "POST",
            &base,
            apply.clone()
        )
        .await
        .0,
        403
    );
    // Existing Wiki prose is reused without replacement, including after a reset.
    let conflict = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{project}/wiki/pages"),
        json!({"title":"Project case","content_md":"Existing human prose"}),
    )
    .await;
    assert_eq!(conflict.0, 201, "{conflict:?}");
    let applied = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &base,
        apply.clone(),
    )
    .await;
    assert_eq!(applied.0, 200, "{applied:?}");
    assert_eq!(
        applied.1["pages"][0]["page_id"],
        conflict.1["page"]["page_id"]
    );
    let same = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &base,
        apply.clone(),
    )
    .await;
    assert_eq!(same, applied);
    assert_eq!(applied.1["revision"], 1);
    assert_eq!(applied.1["state"]["contexts"], json!([]));
    let page_id = applied.1["pages"][0]["page_id"]
        .as_str()
        .unwrap()
        .parse::<Uuid>()
        .unwrap();
    let original:String=sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id where p.page_id=$1")
        .bind(page_id).fetch_one(&pool).await.unwrap();
    assert_eq!(original, "Existing human prose");
    let mut second = apply.clone();
    second["request_id"] = json!(Uuid::new_v4());
    assert_eq!(
        request(&app, &identity, Some("editor"), "POST", &base, second)
            .await
            .0,
        409
    );
    // Human actions store explicit facts; nominating a non-member is rejected.
    let mut state = json!({"contexts":["analysis"],"fields":[{"field_id":"scope","value":"One project","status":"adopted"}],"roles":[{"role_id":"analyst","user_id":"outsider"}],
        "evidence":[{"document_id":evidence.id,"sha256":evidence.sha256,"category_id":"evidence","context_id":"analysis","status":"present","note":""}],"questions":[]});
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "PUT",
            &base,
            json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1,"state":state})
        )
        .await
        .0,
        404
    );
    state["roles"][0]["user_id"] = json!("reviewer");
    let mut wiki_evidence = state.clone();
    wiki_evidence["evidence"][0]["document_id"] = json!(wiki_copy);
    let refused = request(
        &app,
        &identity,
        Some("editor"),
        "PUT",
        &base,
        json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1,"state":wiki_evidence}),
    )
    .await;
    assert_eq!(
        refused.0, 422,
        "Wiki copies are framework sources, never workspace evidence: {refused:?}"
    );

    let updated = request(
        &app,
        &identity,
        Some("editor"),
        "PUT",
        &base,
        json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1,"state":state}),
    )
    .await;
    assert_eq!(updated.0, 200, "{updated:?}");
    assert_eq!(updated.1["revision"], 2);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "PUT",
            &base,
            json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1,"state":state})
        )
        .await
        .0,
        409
    );
    // Real delegated identity is bound to this live conversation. It cannot manufacture human facts.
    let agent = Uuid::new_v4();
    let session = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'fixture','helper','Helper','{}','editor','helper')")
        .bind(agent).bind(project).execute(&pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'editor',$2,$3,$3,'fixture','Helper',1)")
        .bind(session).bind(project).bind(agent).execute(&pool).await.unwrap();
    let now = chrono::Utc::now().timestamp();
    let token=identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
    let headers = [("authorization", format!("Bearer {token}"))];
    let query = format!(
        "person=editor&agent={agent}&run=fixture&session_id={session}&can_update_workspace=true"
    );
    // Hash resolution excludes attachments and sibling spaces without inventing access.
    let private = Uuid::new_v4();
    sqlx::query(
        "select fixture_document($1,$2,'Private.txt','text/plain',1,$3,'editor',$4,$6,null,$5)",
    )
    .bind(private)
    .bind(project)
    .bind("c".repeat(64))
    .bind(format!("fixture/{private}"))
    .bind(session)
    .bind(team)
    .execute(&pool)
    .await
    .unwrap();
    let sibling = Uuid::new_v4();
    sqlx::query("insert into space(id,kind,name,organization_id,parent_id) values($1,'project','Other project',$2,$3)")
        .bind(sibling).bind(org).bind(team).execute(&pool).await.unwrap();
    let foreign = super::document(sibling, None, "Other.txt");
    super::environment::insert_document(&pool, &foreign)
        .await
        .unwrap();
    let mcp = format!("/spaces/{project}/business-process/mcp");
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let tools = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        json!({"jsonrpc":"2.0","id":100,"method":"tools/list","params":{}}),
        &transport,
    )
    .await;
    assert_eq!(tools.0, 200, "{tools:?}");
    let names: Vec<_> = tools.1["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        vec![
            "resolve_evidence",
            "validate_workspace",
            "preview_workspace",
            "list_workspace_definitions",
            "read_workspace",
            "update_workspace"
        ]
    );
    for suffix in ["examples", "methods", "cases"] {
        let removed = request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &format!("/spaces/{project}/business-process/{suffix}"),
            Value::Null,
        )
        .await;
        assert_eq!(removed.0, 404, "{removed:?}");
    }
    let resolve = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"resolve_evidence","arguments":{"document_ids":[doc.id,evidence.id,private,foreign.id]}}});
    let human = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        resolve.clone(),
        &transport,
    )
    .await;
    assert_eq!(human.0, 200, "{human:?}");
    let docs = human.1["result"]["structuredContent"]["result"]
        .as_array()
        .unwrap();
    assert_eq!(docs.len(), 2, "{human:?}");
    assert!(docs.iter().all(|d| d["version"] == json!("a".repeat(64))));
    let mut delegated_headers = transport.to_vec();
    delegated_headers.extend(headers.clone());
    let agent_docs = request_with_headers(
        &app,
        &identity,
        None,
        "POST",
        &format!("{mcp}?{query}"),
        resolve,
        &delegated_headers,
    )
    .await;
    let docs = agent_docs.1["result"]["structuredContent"]["result"]
        .as_array()
        .unwrap();
    assert_eq!(docs.len(), 1, "{agent_docs:?}");
    assert_eq!(docs[0]["id"], json!(evidence.id));
    let over_limit = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"resolve_evidence","arguments":{"document_ids":vec![evidence.id;101]}}});
    let refused = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        over_limit,
        &transport,
    )
    .await;
    assert_eq!(refused.1["result"]["isError"], true, "{refused:?}");
    let mut forged_state = state.clone();
    forged_state["fields"][0]["value"] = json!("Agent adopted this");
    assert_eq!(
        request_with_headers(
            &app,
            &identity,
            None,
            "PUT",
            &format!("{base}?{query}"),
            json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":2,"state":forged_state}),
            &headers
        )
        .await
        .0,
        403
    );
    // MCP always restricts contributions, including a person's bearer when delegation is off.
    let mut invalid_states = vec![forged_state];
    let mut changed = state.clone();
    changed["contexts"] = json!([]);
    invalid_states.push(changed);
    let mut changed = state.clone();
    changed["roles"] = json!([]);
    invalid_states.push(changed);
    let mut changed = state.clone();
    changed["questions"] = json!([{"question_id":"open","answer":"Confirmed","status":"resolved"}]);
    invalid_states.push(changed);
    let mut changed = state.clone();
    changed["evidence"][0]["status"] = json!("validated");
    invalid_states.push(changed);
    for invalid_state in invalid_states {
        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"update_workspace","arguments":{"expected_instance_id":applied.1["instance_id"],"expected_revision":2,"state":invalid_state}}});
        for (person, endpoint, request_headers) in [
            (Some("editor"), mcp.clone(), transport.to_vec()),
            (None, format!("{mcp}?{query}"), delegated_headers.clone()),
        ] {
            let refused = request_with_headers(
                &app,
                &identity,
                person,
                "POST",
                &endpoint,
                call.clone(),
                &request_headers,
            )
            .await;
            assert_eq!(refused.1["result"]["isError"], true, "{refused:?}");
            let error: Value =
                serde_json::from_str(refused.1["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(error["status"], 403, "{refused:?}");
        }
    }
    // A forged bearer query cannot upgrade a read-only member, including drafts.
    let read = json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_workspace","arguments":{}}});
    let read_result = request_with_headers(
        &app,
        &identity,
        Some("reviewer"),
        "POST",
        &mcp,
        read.clone(),
        &transport,
    )
    .await;
    assert_eq!(
        read_result.1["result"]["structuredContent"]["result"]["revision"], 2,
        "{read_result:?}"
    );
    let reader_session = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'reviewer',$2,$3,$3,'fixture','Helper',1)")
        .bind(reader_session).bind(project).bind(agent).execute(&pool).await.unwrap();
    let reader_query = format!(
        "person=reviewer&agent={agent}&run=reader&session_id={reader_session}&can_update_workspace=false"
    );
    let read_result = request_with_headers(
        &app,
        &identity,
        None,
        "POST",
        &format!("{mcp}?{reader_query}"),
        read,
        &delegated_headers,
    )
    .await;
    assert_eq!(
        read_result.1["result"]["structuredContent"]["result"]["revision"], 2,
        "{read_result:?}"
    );
    let call = json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"update_workspace","arguments":{"expected_instance_id":applied.1["instance_id"],"expected_revision":2,"state":state}}});
    for (person, endpoint, request_headers) in [
        (
            Some("reviewer"),
            format!("{mcp}?can_update_workspace=true"),
            transport.to_vec(),
        ),
        (
            None,
            format!("{mcp}?{reader_query}"),
            delegated_headers.clone(),
        ),
    ] {
        let refused = request_with_headers(
            &app,
            &identity,
            person,
            "POST",
            &endpoint,
            call.clone(),
            &request_headers,
        )
        .await;
        let error: Value =
            serde_json::from_str(refused.1["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(error["status"], 403, "{refused:?}");
    }
    // An admitted editor keeps the draft right after revocation during this turn.
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='editor'")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    let mut proposed = state.clone();
    proposed["questions"] =
        json!([{"question_id":"open","answer":"Proposed answer","status":"open"}]);
    let contribution = request_with_headers(
        &app,
        &identity,
        None,
        "PUT",
        &format!("{base}?{query}"),
        json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":2,"state":proposed}),
        &headers,
    )
    .await;
    assert_eq!(contribution.0, 200, "{contribution:?}");
    assert_eq!(contribution.1["revision"], 3);
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor')")
        .bind(project).execute(&pool).await.unwrap();
    assert_eq!(
        request_with_headers(
            &app,
            &identity,
            None,
            "POST",
            &format!("{base}?{query}"),
            apply.clone(),
            &headers
        )
        .await
        .0,
        403
    );
    let decision = json!({"request_id":Uuid::new_v4(),"expected_instance_id":applied.1["instance_id"],"expected_revision":3,"title":"Scope choice","outcome":"Proceed with limited scope","comment":"Human judgment on supplied facts","contexts":["analysis"],"evidence":[{"document_id":evidence.id,"sha256":evidence.sha256}]});
    assert_eq!(
        request_with_headers(
            &app,
            &identity,
            None,
            "POST",
            &format!("{base}/decisions?{query}"),
            decision.clone(),
            &headers
        )
        .await
        .0,
        403
    );
    let decided = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("{base}/decisions"),
        decision.clone(),
    )
    .await;
    assert_eq!(decided.0, 200, "{decided:?}");
    assert_eq!(decided.1["decisions"][0]["actor_user_id"], "editor");
    assert_eq!(decided.1["decisions"][0]["workspace_revision"], 3);
    assert_eq!(decided.1["revision"], 4);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{base}/decisions"),
            decision.clone()
        )
        .await,
        decided
    );
    let current:String=sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id where p.page_id=$1")
        .bind(page_id).fetch_one(&pool).await.unwrap();
    assert_eq!(
        current, original,
        "Structured updates never rewrite human Wiki prose or view directives"
    );
    assert!(sqlx::query("update business_process_workspace set instance_id=gen_random_uuid(),revision=revision+1 where space_id=$1").bind(project).execute(&pool).await.is_err());
    assert!(
        sqlx::query(
            "update business_process_workspace_decision set outcome='changed' where space_id=$1"
        )
        .bind(project)
        .execute(&pool)
        .await
        .is_err()
    );

    let reset = json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":4});
    assert_eq!(
        request(
            &app,
            &identity,
            Some("reviewer"),
            "DELETE",
            &base,
            reset.clone()
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request_with_headers(
            &app,
            &identity,
            None,
            "DELETE",
            &format!("{base}?{query}"),
            reset.clone(),
            &headers
        )
        .await
        .0,
        403
    );
    let stale = json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1});
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "DELETE",
            &base,
            stale.clone()
        )
        .await
        .0,
        409
    );
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "DELETE",
            &base,
            reset.clone()
        )
        .await
        .0,
        204
    );
    assert_eq!(
        request(&app, &identity, Some("editor"), "DELETE", &base, reset)
            .await
            .0,
        204
    );
    assert_eq!(
        request(&app, &identity, Some("editor"), "GET", &base, Value::Null).await,
        (200, Value::Null)
    );
    let decision_count: i64 = sqlx::query_scalar(
        "select count(*) from business_process_workspace_decision where space_id=$1",
    )
    .bind(project)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(decision_count, 0);
    let retained: bool = sqlx::query_scalar("select exists(select 1 from document where id=$1)")
        .bind(evidence.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(retained);
    let recreated = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &base,
        apply.clone(),
    )
    .await;
    assert_eq!(recreated.0, 200, "{recreated:?}");
    assert_ne!(recreated.1["instance_id"], applied.1["instance_id"]);
    assert_eq!(recreated.1["revision"], 1);
    assert_eq!(recreated.1["folders"], applied.1["folders"]);
    assert_eq!(recreated.1["pages"], applied.1["pages"]);
    assert_eq!(recreated.1["state"], applied.1["state"]);
    assert_eq!(recreated.1["decisions"], json!([]));
    assert_eq!(
        request(&app, &identity, Some("editor"), "DELETE", &base, stale)
            .await
            .0,
        409
    );
    assert_eq!(request(&app,&identity,Some("editor"),"PUT",&base,json!({"expected_instance_id":applied.1["instance_id"],"expected_revision":1,"state":state})).await.0,409);
    let mut old_decision = decision.clone();
    old_decision["expected_revision"] = json!(1);
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "POST",
            &format!("{base}/decisions"),
            old_decision
        )
        .await
        .0,
        409
    );
    let proposed = json!({"contexts":[],"fields":[{"field_id":"scope","value":"Draft only","status":"proposed"}],"roles":[],"evidence":[],"questions":[]});
    let contribution = request_with_headers(&app,&identity,Some("editor"),"POST",&mcp,
        json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"update_workspace","arguments":{"expected_instance_id":recreated.1["instance_id"],"expected_revision":1,"state":proposed}}}),&transport).await;
    assert_eq!(
        contribution.1["result"]["structuredContent"]["revision"], 2,
        "{contribution:?}"
    );
    let retained_text:String=sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id where p.page_id=$1").bind(page_id).fetch_one(&pool).await.unwrap();
    assert_eq!(retained_text, original);
    let count: i64 = sqlx::query_scalar("select count(*) from folder where space_id=$1")
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1, "Recreation does not duplicate retained folders");

    // New publication leaves the project's adopted definition/source snapshot unchanged.
    definition["version"] = json!(2);
    let wiki_page = source["page_id"].as_str().unwrap();
    let changed=request(&app,&identity,Some("editor"),"PUT",&format!("/spaces/{team}/wiki/pages/{wiki_page}/content"),json!({"base_revision_id":source["revision_id"],"content_md":format!("---\ntype: procedure\ndescription: Changed fixture\nx-fred-workspace: {definition}\n---\nChanged")})).await;
    assert_eq!(changed.0, 200, "{changed:?}");
    let reloaded = request(&app, &identity, Some("editor"), "GET", &base, Value::Null).await;
    assert_eq!(reloaded.1["definition"]["version"], 1);
    assert_eq!(
        reloaded.1["framework_source"]["revision_id"],
        source["revision_id"]
    );
    assert_eq!(
        request(&app, &identity, Some("outsider"), "GET", &base, Value::Null)
            .await
            .0,
        403
    );
    let replacement = fixture_wiki_source(
        &pool,
        team,
        "Handbook.pdf",
        Some((handbook_page, wiki_copy)),
    )
    .await;
    let accepted = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{team}/wiki/proposals/{replacement}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let resolve = json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"resolve_evidence","arguments":{"document_ids":[wiki_copy,replacement]}}});
    let current = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        resolve.clone(),
        &transport,
    )
    .await;
    let copies = current.1["result"]["structuredContent"]["result"]
        .as_array()
        .unwrap();
    assert_eq!(copies.len(), 1, "{current:?}");
    assert_eq!(copies[0]["id"], json!(replacement));
    let historical = request(&app, &identity, Some("editor"), "GET", &base, Value::Null).await;
    assert_eq!(
        historical.1["definition"]["sources"][0]["document_id"],
        json!(wiki_copy)
    );
    assert!(
        historical.1["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["code"] == "workspace_source_unavailable")
    );
    sqlx::query("delete from organization_capability where organization_id=$1 and capability_id='team_wiki'").bind(org).execute(&pool).await.unwrap();
    assert_eq!(
        request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &format!("{base}/definitions"),
            Value::Null
        )
        .await,
        (200, json!([]))
    );
    let disabled = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        resolve,
        &transport,
    )
    .await;
    assert_eq!(
        disabled.1["result"]["structuredContent"]["result"],
        json!([]),
        "{disabled:?}"
    );
}

/// Accepted copies use the real Wiki arbitration; only byte transfer is fixture data.
async fn fixture_wiki_source(
    pool: &sqlx::PgPool,
    space: Uuid,
    name: &str,
    replaces: Option<(Uuid, Uuid)>,
) -> Uuid {
    let id = Uuid::new_v4();
    let original = Uuid::new_v4();
    let agent = Uuid::new_v4();
    let session = Uuid::new_v4();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'fixture','helper','Source helper-'||$1::text,'{}','editor',$1::text)")
        .bind(agent).bind(space).execute(&mut *tx).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'editor',$2,$3,$3,'fixture','Source helper-'||$3::text,1)")
        .bind(session).bind(space).bind(agent).execute(&mut *tx).await.unwrap();
    for (document, purpose, conversation) in
        [(original, "output", Some(session)), (id, "wiki", None)]
    {
        sqlx::query("insert into document(id,space_id,name,created_by,quota_owner,purpose,session_id) values($1,$2,$3,'editor',$2,$4,$5)")
            .bind(document).bind(space).bind(name).bind(purpose).bind(conversation).execute(&mut *tx).await.unwrap();
        sqlx::query("insert into document_content(id,document_id,kind,object_key,mime,size,sha256,published_at) values($1,$1,'primary',$2,'application/pdf',1,repeat('a',64),now())")
            .bind(document).bind(format!("fixture/{document}")).execute(&mut *tx).await.unwrap();
        sqlx::query("update document set current_content_id=$1 where id=$1")
            .bind(document)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,document_id,base_revision_id,content_md,status,author_user_id,proposed_title,session_id,agent_instance_id,agent_name) values($1,$2,$3,'file',$1,$4,'','proposed','editor',$5,$6,$7,'Source helper-'||$7::text)")
        .bind(id).bind(space).bind(replaces.map(|r|r.0)).bind(replaces.map(|r|r.1))
        .bind(if replaces.is_some(){None}else{Some(name)}).bind(session).bind(agent).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    id
}

/// A live agent-authored draft; byte ingestion is outside this confirmation test.
async fn fixture_workspace_proposal(
    pool: &sqlx::PgPool,
    space: Uuid,
    definition: &Value,
    title: &str,
    replaces: Option<(Uuid, Uuid)>,
) -> Uuid {
    let agent = Uuid::new_v4();
    let session = Uuid::new_v4();
    let proposal = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'fixture','helper',$1::text,'{}','editor',$1::text)")
        .bind(agent).bind(space).execute(pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'editor',$2,$3,$3,'fixture',$3::text,1)")
        .bind(session).bind(space).bind(agent).execute(pool).await.unwrap();
    sqlx::query("insert into wiki_revision(revision_id,space_id,entry_kind,content_md,status,author_user_id,proposed_title,session_id,agent_instance_id,agent_name,page_id,base_revision_id) values($1,$2,'page',$3,'proposed','editor',$4,$5,$6,$6::text,$7,$8)")
        .bind(proposal).bind(space).bind(format!("---\ntype: procedure\ndescription: Generic fixture\nx-fred-workspace: {definition}\n---\nProposed organization"))
        .bind(if replaces.is_none() { Some(title) } else { None }).bind(session).bind(agent)
        .bind(replaces.map(|r| r.0)).bind(replaces.map(|r| r.1)).execute(pool).await.unwrap();
    proposal
}
