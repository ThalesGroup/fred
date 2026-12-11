// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::support::{IdentityServer, request};
use control_plane::{
    api::{AppState, routes},
    auth::Authenticator,
    config::Configuration,
};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

const EXAMPLE: &str =
    include_str!("../../../../libs/fred-business-process/examples/reponse-appel-offres.yaml");

/// Team drafts and versions, project association, roles, idempotent actions,
/// adjustment and the SQL immutability of the journal. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_team_publication_project_instance_and_decisions() {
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
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor'),($1,'reader','member')")
            .bind(id).execute(&pool).await.unwrap();
    }
    let identity = IdentityServer::start().await;
    let mut config: Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = identity.realm.clone();
    config.security.m2m = None;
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
    let call = |actor: &'static str, method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some(actor), method, &path, body).await }
    };

    // Team: an invalid draft is saved, cannot be published, and is located.
    let created = call(
        "editor",
        "POST",
        format!("/spaces/{team}/processes"),
        json!({"yaml": "schema: 2\nkey: x\n"}),
    )
    .await;
    assert_eq!(created.0, 201, "{created:?}");
    assert_eq!(created.1["draft_valid"], false);
    let id = created.1["id"].as_str().unwrap().to_owned();
    let base = format!("/spaces/{team}/processes/{id}");
    assert_eq!(
        call(
            "reader",
            "PUT",
            format!("{base}/draft"),
            json!({"yaml": EXAMPLE, "base_revision": 1})
        )
        .await
        .0,
        403
    );
    let refused = call(
        "editor",
        "POST",
        format!("{base}/publish"),
        json!({"base_revision": 1}),
    )
    .await;
    assert_eq!(refused.0, 422, "{refused:?}");
    let saved = call(
        "editor",
        "PUT",
        format!("{base}/draft"),
        json!({"yaml": EXAMPLE, "base_revision": 1}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    assert_eq!(saved.1["draft_revision"], 2);
    assert_eq!(saved.1["draft_valid"], true);
    let stale = call(
        "editor",
        "PUT",
        format!("{base}/draft"),
        json!({"yaml": EXAMPLE, "base_revision": 1}),
    )
    .await;
    assert_eq!(stale.0, 409, "{stale:?}");
    let detail = call("reader", "GET", base.clone(), Value::Null).await;
    assert_eq!(detail.0, 200, "{detail:?}");
    // Team agents named by the example do not exist here: warnings, not errors.
    assert!(
        detail.1["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["rule"] == "agent_unavailable" && d["line"].is_number())
    );
    let published = call(
        "editor",
        "POST",
        format!("{base}/publish"),
        json!({"base_revision": 2}),
    )
    .await;
    assert_eq!(published.0, 200, "{published:?}");
    assert_eq!(published.1["versions"][0]["version"], 1);
    // Another process of the team cannot publish under the same key.
    let twin = call(
        "editor",
        "POST",
        format!("/spaces/{team}/processes"),
        json!({"yaml": EXAMPLE}),
    )
    .await;
    assert_eq!(twin.0, 201, "{twin:?}");
    let twin_id = twin.1["id"].as_str().unwrap().to_owned();
    let same_key = call(
        "editor",
        "POST",
        format!("/spaces/{team}/processes/{twin_id}/publish"),
        json!({"base_revision": twin.1["draft_revision"]}),
    )
    .await;
    assert_eq!(same_key.0, 422, "{same_key:?}");
    assert_eq!(
        call(
            "editor",
            "DELETE",
            format!("/spaces/{team}/processes/{twin_id}"),
            Value::Null
        )
        .await
        .0,
        204
    );
    let validation = call(
        "reader",
        "POST",
        format!("/spaces/{team}/processes/validate"),
        json!({"yaml": EXAMPLE.replace("review_by: chef_offre", "review_by: chef"), "scope": "team"}),
    )
    .await;
    assert_eq!(validation.1["valid"], false, "{validation:?}");
    assert_eq!(
        validation.1["diagnostics"][0]["suggestions"][0],
        "chef_offre"
    );
    let listed = call(
        "reader",
        "GET",
        format!("/spaces/{team}/processes"),
        Value::Null,
    )
    .await;
    assert_eq!(listed.1[0]["latest_version"], 1, "{listed:?}");
    assert_eq!(listed.1[0]["draft_changed_since_publish"], false);
    assert_eq!(listed.1[0]["phases_count"], 4);
    // A team offers its published processes before any project exists.
    let offered = call(
        "reader",
        "GET",
        format!("/spaces/{team}/process/available"),
        Value::Null,
    )
    .await;
    assert_eq!(offered.1[0]["version"], 1, "{offered:?}");

    // Project: association copies the version; refused agents leave the YAML.
    let instance = format!("/spaces/{project}/process");
    assert_eq!(
        call("editor", "GET", instance.clone(), Value::Null).await.0,
        404
    );
    let available = call(
        "editor",
        "GET",
        format!("{instance}/available"),
        Value::Null,
    )
    .await;
    assert_eq!(available.1[0]["version"], 1, "{available:?}");
    assert_eq!(available.1[0]["agents"][0]["key"], "juriste_ccap");
    let source = json!({"definition_id": id, "version": 1});
    // A deciding role may stay without a member: a warning, not a refusal.
    let assignments = json!({"direction": ["editor"], "chef_offre": ["editor"]});
    let associated = call(
        "editor",
        "POST",
        instance.clone(),
        json!({"source": source, "role_assignments": {"chef_offre": ["editor"]}, "create_agents": []}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    assert_eq!(
        associated.1["role_assignments"],
        json!({"chef_offre": ["editor"]})
    );
    let unassigned_warnings = |process: &Value| {
        process["draft_diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|d| d["rule"] == "role_without_member")
            .map(|d| d["severity"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(unassigned_warnings(&associated.1), ["warning"]);
    assert_eq!(associated.1["linked_documents"], json!([]));
    let applied = associated.1["applied_yaml"].as_str().unwrap();
    assert!(!applied.contains("process/") && !applied.contains("juriste_ccap"));
    assert_eq!(associated.1["status"], "running");
    assert_eq!(associated.1["view"]["current_phase"], "qualification");
    assert_eq!(associated.1["journal"][0]["kind"], "associated");
    // The process is laid out in the project's Resources and Wiki, numbered.
    let folder = |id: &Value| {
        let pool = pool.clone();
        let id = Uuid::parse_str(id.as_str().unwrap()).unwrap();
        async move {
            sqlx::query_as::<_, (String, Option<Uuid>)>(
                "select name, parent_id from folder where id = $1 and space_id = $2 and deletion_id is null",
            )
            .bind(id)
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let wiki = |id: &Value| {
        let pool = pool.clone();
        let id = Uuid::parse_str(id.as_str().unwrap()).unwrap();
        async move {
            sqlx::query_as::<_, (String, Option<Uuid>)>(
                "select title, parent_page_id from wiki_page where page_id = $1 and space_id = $2",
            )
            .bind(id)
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let as_uuid = |value: &Value| Uuid::parse_str(value.as_str().unwrap()).unwrap();
    let folders = associated.1["folders"].clone();
    let qualification = &folders["phases"]["qualification"];
    assert_eq!(
        folder(qualification).await,
        ("1 Qualification Go - No-Go".into(), None)
    );
    let analyser = &folders["activities"]["analyser_dce"];
    assert_eq!(
        folder(&analyser["folder_id"]).await,
        ("1.1 Analyser le DCE".into(), Some(as_uuid(qualification)))
    );
    for (field, name) in [
        ("inputs_folder_id", "Entrants"),
        ("deliverables_folder_id", "Livrables"),
    ] {
        assert_eq!(
            folder(&analyser[field]).await,
            (name.into(), Some(as_uuid(&analyser["folder_id"])))
        );
    }
    assert_eq!(
        folder(&folders["activities"]["deposer"]["folder_id"])
            .await
            .0,
        "4.3 Déposer sur la plateforme acheteur"
    );
    let pages = associated.1["wiki_pages"].clone();
    let root = &pages["root_page_id"];
    assert_eq!(wiki(root).await, ("Réponse à appel d'offres".into(), None));
    assert_eq!(
        wiki(&pages["phases"]["qualification"]).await,
        ("1 Qualification Go / No-Go".into(), Some(as_uuid(root)))
    );
    assert_eq!(pages["phases"].as_object().unwrap().len(), 4);
    assert_eq!(pages["activities"], json!({}));
    // Right after the association the preview has nothing left to lay out.
    let laid_out = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(laid_out.0, 200, "{laid_out:?}");
    assert_eq!(
        laid_out.1["corpus"],
        json!({"folders_created": 0, "folders_renamed": 0, "pages_created": 0, "pages_renamed": 0})
    );
    assert!(
        associated.1["agents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["missing"] == true)
    );
    assert_eq!(
        call(
            "editor",
            "POST",
            instance.clone(),
            json!({"source": source, "role_assignments": assignments})
        )
        .await
        .0,
        409
    );
    let reader_role = call(
        "editor",
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {"direction": ["reader"], "chef_offre": ["editor"]}}),
    )
    .await;
    assert_eq!(reader_role.0, 422, "{reader_role:?}");
    let assigned = call(
        "editor",
        "PUT",
        format!("{instance}/roles"),
        json!({ "role_assignments": assignments }),
    )
    .await;
    assert_eq!(assigned.0, 200, "{assigned:?}");
    assert!(unassigned_warnings(&assigned.1).is_empty());

    // Actions: idempotent per request id, revision-checked, role-checked.
    let act =
        |actor: &'static str, body: Value| call(actor, "POST", format!("{instance}/actions"), body);
    let start = json!({"request_id": Uuid::new_v4(), "action": "start_activity",
        "target": "analyser_dce", "expected_state_revision": 1});
    let started = act("editor", start.clone()).await;
    assert_eq!(started.0, 200, "{started:?}");
    assert_eq!(started.1["state_revision"], 2);
    let retried = act("editor", start.clone()).await;
    assert_eq!(retried.0, 200, "{retried:?}");
    assert_eq!(retried.1["state_revision"], 2);
    // Starting an activity creates its page under its phase page, once.
    let analyser_page = started.1["wiki_pages"]["activities"]["analyser_dce"].clone();
    assert_eq!(
        wiki(&analyser_page).await,
        (
            "1.1 Analyser le DCE".into(),
            Some(as_uuid(&pages["phases"]["qualification"]))
        )
    );
    assert_eq!(
        retried.1["wiki_pages"]["activities"]["analyser_dce"],
        analyser_page
    );
    let page_route = |key: &str| format!("{instance}/activities/{key}/page");
    let opened = call("editor", "POST", page_route("analyser_dce"), Value::Null).await;
    assert_eq!(opened.0, 200, "{opened:?}");
    assert_eq!(
        opened.1["wiki_pages"]["activities"]["analyser_dce"],
        analyser_page
    );
    let opened = call("editor", "POST", page_route("rediger"), Value::Null).await;
    assert_eq!(opened.0, 200, "{opened:?}");
    let rediger_page = opened.1["wiki_pages"]["activities"]["rediger"].clone();
    assert_eq!(
        wiki(&rediger_page).await,
        (
            "2.1 Rédiger le mémoire".into(),
            Some(as_uuid(&pages["phases"]["memoire"]))
        )
    );
    let again = call("editor", "POST", page_route("rediger"), Value::Null).await;
    assert_eq!(again.1["wiki_pages"]["activities"]["rediger"], rediger_page);
    assert_eq!(
        call("editor", "POST", page_route("unknown"), Value::Null)
            .await
            .0,
        404
    );
    assert_eq!(
        call("reader", "POST", page_route("rediger"), Value::Null)
            .await
            .0,
        403
    );
    let mut reused = start.clone();
    reused["action"] = json!("finish_activity");
    assert_eq!(act("editor", reused).await.0, 409);
    let stale = json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
        "target": "analyser_dce", "expected_state_revision": 1});
    assert_eq!(act("editor", stale).await.0, 409);
    assert_eq!(
        act(
            "reader",
            json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
            "target": "analyser_dce", "expected_state_revision": 2})
        )
        .await
        .0,
        403
    );
    let finished = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
        "target": "analyser_dce", "expected_state_revision": 2}),
    )
    .await;
    assert_eq!(
        finished.1["view"]["phases"][0]["activities"][0]["status"],
        "awaiting_validation"
    );
    let validated = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "validate_activity",
        "target": "analyser_dce", "expected_state_revision": 3}),
    )
    .await;
    assert_eq!(validated.0, 200, "{validated:?}");
    let no_go = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "decide_no_go",
        "target": "qualification", "expected_state_revision": 4}),
    )
    .await;
    assert_eq!(no_go.0, 422, "No-Go needs a comment: {no_go:?}");
    let unknown_document = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "link_deliverable",
        "target": "synthese_dce", "document_id": Uuid::new_v4(), "expected_state_revision": 4}),
    )
    .await;
    assert_eq!(unknown_document.0, 422, "{unknown_document:?}");

    // A document filed in an activity's deliverables stays there across renames.
    let filed = Uuid::new_v4();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0) on conflict do nothing")
        .bind(org).bind(team).execute(&mut *tx).await.unwrap();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'synthese.pdf','editor',$4,'source')")
        .bind(filed).bind(project).bind(as_uuid(&analyser["deliverables_folder_id"])).bind(team).execute(&mut *tx).await.unwrap();
    sqlx::query("insert into document_content(id,document_id,kind,object_key,mime,size,sha256,published_at) values($1,$1,'primary',$2,'application/pdf',1,repeat('a',64),now())")
        .bind(filed).bind(format!("fixture/{filed}")).execute(&mut *tx).await.unwrap();
    sqlx::query("update document set current_content_id=$1 where id=$1")
        .bind(filed)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // Adjustment: the project draft changes, the preview classifies, apply bumps revisions.
    let draft = applied
        .replace(
            "ton factuel, en citant nos références.",
            "ton factuel, en citant nos références récentes.",
        )
        .replace("name: Analyser le DCE", "name: Analyser le dossier");
    let saved = call(
        "editor",
        "PUT",
        format!("{instance}/draft"),
        json!({"yaml": draft, "base_revision": 1}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    // Roles emptied: still accepted, and the preview lists them for confirmation.
    let emptied = call(
        "editor",
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {}}),
    )
    .await;
    assert_eq!(emptied.0, 200, "{emptied:?}");
    let unassigned_preview = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(unassigned_preview.0, 200, "{unassigned_preview:?}");
    let confirm_rules: Vec<&str> = unassigned_preview.1["plan"]["to_confirm"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["rule"].as_str().unwrap())
        .collect();
    assert_eq!(
        confirm_rules,
        ["role_without_member", "role_without_member"]
    );
    assert_eq!(
        call(
            "editor",
            "PUT",
            format!("{instance}/roles"),
            json!({ "role_assignments": assignments }),
        )
        .await
        .0,
        200
    );
    let preview = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(preview.0, 200, "{preview:?}");
    assert_eq!(preview.1["plan"]["direct"][0]["rule"], "activity_changed");
    // The renamed activity's folder and started page are renamed in place.
    assert_eq!(
        preview.1["corpus"],
        json!({"folders_created": 0, "folders_renamed": 1, "pages_created": 0, "pages_renamed": 1})
    );
    assert!(preview.1["plan"]["refused"].as_array().unwrap().is_empty());
    let done = call(
        "editor",
        "POST",
        format!("{instance}/apply"),
        json!({"base_revision": 2, "create_agents": []}),
    )
    .await;
    assert_eq!(done.0, 200, "{done:?}");
    assert_eq!(done.1["applied_revision"], 2);
    assert_eq!(done.1["draft_differs"], false);
    assert_eq!(
        done.1["view"]["phases"][0]["activities"][0]["status"],
        "done"
    );
    // A renamed activity keeps its folders and page, renamed in place.
    assert_eq!(done.1["folders"], folders);
    assert_eq!(
        folder(&analyser["folder_id"]).await.0,
        "1.1 Analyser le dossier"
    );
    assert_eq!(wiki(&analyser_page).await.0, "1.1 Analyser le dossier");
    let kept: bool = sqlx::query_scalar(
        "select exists(select 1 from document where id = $1 and folder_id = $2 and deletion_id is null)",
    )
    .bind(filed)
    .bind(as_uuid(&analyser["deliverables_folder_id"]))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(kept);
    assert_eq!(
        done.1["wiki_pages"]["activities"]["analyser_dce"],
        analyser_page
    );

    // Roles reassigned while an application runs: the application is refused.
    // The test holds the instance row, lets the application read the process
    // and wait for that row, then changes the roles before releasing it.
    let mut holder = pool.begin().await.unwrap();
    sqlx::query("select 1 from process_instance where space_id = $1 for update")
        .bind(project)
        .execute(&mut *holder)
        .await
        .unwrap();
    let racing = call(
        "editor",
        "POST",
        format!("{instance}/apply"),
        json!({"base_revision": done.1["draft_revision"], "create_agents": []}),
    );
    let reassign = async {
        for _ in 0..500 {
            let waiting: bool = sqlx::query_scalar(
                "select exists(select 1 from pg_stat_activity
                    where wait_event_type = 'Lock' and datname = current_database())",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        sqlx::query("update process_instance set role_assignments = $2 where space_id = $1")
            .bind(project)
            .bind(json!({"direction": ["editor"], "chef_offre": ["editor"], "expert": ["editor"]}))
            .execute(&mut *holder)
            .await
            .unwrap();
        holder.commit().await.unwrap();
    };
    let (raced, ()) = tokio::join!(racing, reassign);
    assert_eq!(raced.0, 409, "{raced:?}");

    // A project associated before the layout existed: the preview counts the
    // whole tree to create, and writes nothing.
    sqlx::query(
        "update process_instance set folders = '{}', wiki_pages = '{}' where space_id = $1",
    )
    .bind(project)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "update folder set name = name || ' (ancien)' where space_id = $1 and parent_id is null",
    )
    .bind(project)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "update wiki_page set title = title || ' (ancien)' where space_id = $1 and parent_page_id is null",
    )
    .bind(project)
    .execute(&pool)
    .await
    .unwrap();
    let count = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "select (select count(*) from folder where space_id = $1)
                    + (select count(*) from wiki_page where space_id = $1)",
            )
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let before = count().await;
    let legacy = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(legacy.0, 200, "{legacy:?}");
    let tree = folders["phases"].as_object().unwrap().len()
        + 3 * folders["activities"].as_object().unwrap().len();
    assert_eq!(
        legacy.1["corpus"],
        json!({"folders_created": tree, "folders_renamed": 0, "pages_created": 5, "pages_renamed": 0})
    );
    assert_eq!(count().await, before);

    // The journal and published versions are immutable in SQL.
    for statement in [
        "update process_event set comment='x' where space_id=$1",
        "update process_version set name='x' where definition_id in (select source_definition_id from process_instance where space_id=$1)",
    ] {
        let error = sqlx::query(statement)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().code().as_deref(),
            Some("23514")
        );
    }
    assert_eq!(
        call("editor", "DELETE", base.clone(), Value::Null).await.0,
        204
    );
    assert_eq!(call("editor", "GET", base, Value::Null).await.0, 404);
}
