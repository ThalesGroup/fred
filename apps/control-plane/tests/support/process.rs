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

/// A phase or an activity of a process view, by its number.
fn work_in<'v>(view: &'v Value, number: &str) -> &'v Value {
    view["work"]
        .as_array()
        .and_then(|work| work.iter().find(|w| w["number"] == number))
        .unwrap_or_else(|| panic!("no work {number} in {view}"))
}

/// Acceptance echoes the revision and consequences actually reviewed by the person.
pub(super) fn apply_body(preview: &Value) -> Value {
    json!({"base_revision": preview["draft_revision"],
        "expected_state_revision": preview["state_revision"],
        "expected_plan": preview["plan"], "expected_corpus": preview["corpus"],
        "create_agents": []})
}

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
    for space in [org, team, project] {
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'alice','member'),($1,'alice','editor'),($1,'bob','member'),($1,'bob','editor')")
            .bind(space).execute(&pool).await.unwrap();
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
        json!({"yaml": EXAMPLE.replace("by: [direction, chef_offre]", "by: [direction, chef]"), "scope": "team"}),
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
    // The person who first applies the process saved French: it is laid out in French.
    let set_language = |language: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "insert into users_preferences(user_id, language) values('editor', $1)
                 on conflict (user_id) do update set language = excluded.language",
            )
            .bind(language)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    set_language("fr").await;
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
    let page_text = |id: &Value| {
        let pool = pool.clone();
        let id = as_uuid(id);
        async move {
            sqlx::query_scalar::<_, String>(
                "select r.content_md from wiki_page p join wiki_revision r on r.revision_id = p.current_revision_id
                 where p.page_id = $1 and p.space_id = $2",
            )
            .bind(id)
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    // A person's edit, as the Wiki writes it: a new published revision.
    let write_page = |id: &Value, text: String| {
        let pool = pool.clone();
        let id = as_uuid(id);
        async move {
            let mut tx = pool.begin().await.unwrap();
            let revision = Uuid::new_v4();
            sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id) values($1,$2,$3,'page',$4,'published','editor')")
                .bind(revision).bind(project).bind(id).bind(text).execute(&mut *tx).await.unwrap();
            sqlx::query("update wiki_revision set status='superseded' where revision_id=(select current_revision_id from wiki_page where page_id=$1)")
                .bind(id).execute(&mut *tx).await.unwrap();
            sqlx::query("update wiki_page set current_revision_id=$2 where page_id=$1")
                .bind(id)
                .bind(revision)
                .execute(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
    };
    let folders = associated.1["folders"].clone();
    let qualification = &folders["work"]["qualification"]["folder_id"];
    // A phase with activities keeps its folder only; its activities file.
    assert!(folders["work"]["qualification"]["deliverables_folder_id"].is_null());
    assert_eq!(
        folder(qualification).await,
        ("1 Qualification Go - No-Go".into(), None)
    );
    let analyser = &folders["work"]["analyser_dce"];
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
        folder(&folders["work"]["deposer"]["folder_id"]).await.0,
        "4.3 Déposer sur la plateforme acheteur"
    );
    let pages = associated.1["wiki_pages"].clone();
    let root = &pages["root_page_id"];
    assert_eq!(wiki(root).await, ("Réponse à appel d'offres".into(), None));
    assert_eq!(
        wiki(&pages["work"]["qualification"]).await,
        ("1 Qualification Go / No-Go".into(), Some(as_uuid(root)))
    );
    // Phase pages only: an activity's comes once it starts or is opened.
    assert_eq!(pages["work"].as_object().unwrap().len(), 4);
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
    // The language was fixed by the first application: the same person now in
    // English renames nothing, and follow-up lines stay in French below.
    set_language("en").await;
    let unchanged = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(unchanged.1["corpus"], laid_out.1["corpus"], "{unchanged:?}");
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

    // A role can have several writers. Removing or adding one preserves the rest.
    for holders in [
        json!(["alice", "bob"]),
        json!(["bob"]),
        json!(["bob", "editor"]),
    ] {
        let changed = call(
            "editor",
            "PUT",
            format!("{instance}/roles"),
            json!({"role_assignments": {"chef_offre": holders}}),
        )
        .await;
        assert_eq!(changed.0, 200, "{changed:?}");
        assert_eq!(changed.1["role_assignments"]["chef_offre"], holders);
        assert_eq!(
            changed.1["role_assignments"]["direction"],
            json!(["editor"])
        );
    }
    // Both clients read the same old map; each sends only the role it changed.
    // The row lock must merge these overlapping requests in either order.
    let old = assigned.1["role_assignments"].clone();
    let mut alice_snapshot = old.clone();
    let mut bob_snapshot = old;
    alice_snapshot["direction"] = json!(["alice"]);
    bob_snapshot["chef_offre"] = json!(["alice", "bob"]);
    let (alice, bob) = tokio::join!(
        call(
            "alice",
            "PUT",
            format!("{instance}/roles"),
            json!({"role_assignments": {"direction": alice_snapshot["direction"]}})
        ),
        call(
            "bob",
            "PUT",
            format!("{instance}/roles"),
            json!({"role_assignments": {"chef_offre": bob_snapshot["chef_offre"]}})
        ),
    );
    assert_eq!(alice.0, 200, "{alice:?}");
    assert_eq!(bob.0, 200, "{bob:?}");
    let expected = json!({"direction": ["alice"], "chef_offre": ["alice", "bob"]});
    assert_eq!(
        call("editor", "GET", instance.clone(), Value::Null).await.1["role_assignments"],
        expected,
    );
    // Omission changes nothing; invalid assignments and non-writers fail atomically.
    let untouched = call(
        "editor",
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {}}),
    )
    .await;
    assert_eq!(untouched.0, 200, "{untouched:?}");
    assert_eq!(untouched.1["role_assignments"], expected);
    for (actor, patch, status) in [
        ("reader", json!({"chef_offre": []}), 403),
        (
            "editor",
            json!({"chef_offre": [], "direction": ["reader"]}),
            422,
        ),
        ("editor", json!({"chef_offre": [], "unknown": []}), 422),
    ] {
        let denied = call(
            actor,
            "PUT",
            format!("{instance}/roles"),
            json!({"role_assignments": patch}),
        )
        .await;
        assert_eq!(denied.0, status, "{denied:?}");
        assert_eq!(
            call("editor", "GET", instance.clone(), Value::Null).await.1["role_assignments"],
            expected,
        );
    }
    let cleared = call(
        "editor",
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {"chef_offre": []}}),
    )
    .await;
    assert_eq!(cleared.0, 200, "{cleared:?}");
    assert_eq!(
        cleared.1["role_assignments"],
        json!({"direction": ["alice"]})
    );
    assert_eq!(
        call(
            "editor",
            "PUT",
            format!("{instance}/roles"),
            json!({"role_assignments": assignments})
        )
        .await
        .0,
        200,
    );

    // Actions: idempotent per request id, revision-checked, role-checked.
    let revision = call("editor", "GET", instance.clone(), Value::Null).await.1["state_revision"]
        .as_i64()
        .unwrap();
    let act =
        |actor: &'static str, body: Value| call(actor, "POST", format!("{instance}/actions"), body);
    let start = json!({"request_id": Uuid::new_v4(), "action": "start_activity",
        "target": "analyser_dce", "expected_state_revision": revision});
    let started = act("editor", start.clone()).await;
    assert_eq!(started.0, 200, "{started:?}");
    assert_eq!(started.1["state_revision"], revision + 1);
    let retried = act("editor", start.clone()).await;
    assert_eq!(retried.0, 200, "{retried:?}");
    assert_eq!(retried.1["state_revision"], revision + 1);
    // Starting an activity creates its page under its phase page, once.
    let analyser_page = started.1["wiki_pages"]["work"]["analyser_dce"].clone();
    assert_eq!(
        wiki(&analyser_page).await,
        (
            "1.1 Analyser le DCE".into(),
            Some(as_uuid(&pages["work"]["qualification"]))
        )
    );
    assert_eq!(
        retried.1["wiki_pages"]["work"]["analyser_dce"],
        analyser_page
    );
    let page_route = |key: &str| format!("{instance}/activities/{key}/page");
    let opened = call("editor", "POST", page_route("analyser_dce"), Value::Null).await;
    assert_eq!(opened.0, 200, "{opened:?}");
    assert_eq!(
        opened.1["wiki_pages"]["work"]["analyser_dce"],
        analyser_page
    );
    let opened = call("editor", "POST", page_route("rediger"), Value::Null).await;
    assert_eq!(opened.0, 200, "{opened:?}");
    let rediger_page = opened.1["wiki_pages"]["work"]["rediger"].clone();
    assert_eq!(
        wiki(&rediger_page).await,
        (
            "2.1 Rédiger le mémoire".into(),
            Some(as_uuid(&pages["work"]["memoire"]))
        )
    );
    let again = call("editor", "POST", page_route("rediger"), Value::Null).await;
    assert_eq!(again.1["wiki_pages"]["work"]["rediger"], rediger_page);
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
        "target": "analyser_dce", "expected_state_revision": revision});
    assert_eq!(act("editor", stale).await.0, 409);
    assert_eq!(
        act(
            "reader",
            json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
            "target": "analyser_dce", "expected_state_revision": revision + 1})
        )
        .await
        .0,
        403
    );
    let finished = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
        "target": "analyser_dce", "expected_state_revision": revision + 1}),
    )
    .await;
    assert_eq!(finished.0, 200, "{finished:?}");
    assert_eq!(work_in(&finished.1["view"], "1.1")["status"], "done");
    // Finishing appends a dated line to the activity page, under the platform's heading.
    let today: String = sqlx::query_scalar(
        "select to_char(clock_timestamp() at time zone 'Europe/Paris', 'DD/MM/YYYY')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let finished_line = format!("- Terminée le {today} par editor");
    let reopened_line = format!("- Rouverte le {today} par editor");
    assert_eq!(
        page_text(&analyser_page).await,
        format!("# 1.1 Analyser le DCE\n\n## Suivi automatique\n\n{finished_line}\n")
    );
    // People write above the section; reopening then finishing again only appends.
    // A line written when activities were validated stays as it was.
    let notes = "# 1.1 Analyser le DCE\n\nNotre analyse, écrite à la main.\n";
    let validated_line = format!("- Validée le {today} par editor");
    write_page(
        &analyser_page,
        format!("{notes}\n## Suivi automatique\n\n{validated_line}\n"),
    )
    .await;
    let mut revision = finished.1["state_revision"].as_i64().unwrap();
    for action in ["reopen_activity", "finish_activity"] {
        let done = act(
            "editor",
            json!({"request_id": Uuid::new_v4(), "action": action,
            "target": "analyser_dce", "expected_state_revision": revision}),
        )
        .await;
        assert_eq!(done.0, 200, "{done:?}");
        revision += 1;
    }
    assert_eq!(
        page_text(&analyser_page).await,
        format!(
            "{notes}\n## Suivi automatique\n\n{validated_line}\n{reopened_line}\n{finished_line}\n"
        )
    );
    // A removed heading comes back at the end of the page, people's text untouched.
    write_page(&analyser_page, notes.to_owned()).await;
    for action in ["reopen_activity", "finish_activity"] {
        let done = act(
            "editor",
            json!({"request_id": Uuid::new_v4(), "action": action,
            "target": "analyser_dce", "expected_state_revision": revision}),
        )
        .await;
        assert_eq!(done.0, 200, "{done:?}");
        revision += 1;
    }
    assert_eq!(
        page_text(&analyser_page).await,
        format!("{notes}\n## Suivi automatique\n\n{reopened_line}\n{finished_line}\n")
    );
    // An action that would change nothing writes nothing.
    let refused = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "finish_activity",
        "target": "analyser_dce", "expected_state_revision": revision}),
    )
    .await;
    assert_eq!(refused.0, 409, "{refused:?}");
    assert!(
        page_text(&analyser_page)
            .await
            .ends_with(&format!("{reopened_line}\n{finished_line}\n"))
    );
    let no_go = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "decide_no_go",
        "target": "go_no_go", "expected_state_revision": revision}),
    )
    .await;
    assert_eq!(no_go.0, 422, "No-Go needs a comment: {no_go:?}");
    let unknown_document = act(
        "editor",
        json!({"request_id": Uuid::new_v4(), "action": "link_deliverable",
        "target": "synthese_dce", "document_id": Uuid::new_v4(), "expected_state_revision": revision}),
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
        json!({"role_assignments": {"chef_offre": [], "direction": []}}),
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
    let done = call(
        "editor",
        "POST",
        format!("{instance}/apply"),
        apply_body(&preview.1),
    )
    .await;
    assert_eq!(done.0, 200, "{done:?}");
    assert_eq!(done.1["applied_revision"], 2);
    assert_eq!(done.1["draft_differs"], false);
    assert_eq!(work_in(&done.1["view"], "1.1")["status"], "done");
    // A renamed activity keeps its folders and page, renamed in place.
    assert_eq!(done.1["folders"], folders);
    assert_eq!(
        folder(&analyser["folder_id"]).await.0,
        "1.1 Analyser le dossier"
    );
    assert_eq!(wiki(&analyser_page).await.0, "1.1 Analyser le dossier");
    assert_eq!(
        folder(&analyser["deliverables_folder_id"]).await.0,
        "Livrables"
    );
    let kept: bool = sqlx::query_scalar(
        "select exists(select 1 from document where id = $1 and folder_id = $2 and deletion_id is null)",
    )
    .bind(filed)
    .bind(as_uuid(&analyser["deliverables_folder_id"]))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(kept);
    assert_eq!(done.1["wiki_pages"]["work"]["analyser_dce"], analyser_page);

    // Roles reassigned while an application runs: the application is refused.
    // The test holds the instance row, lets the application read the process
    // and wait for that row, then changes the roles before releasing it.
    let preview = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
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
        apply_body(&preview.1),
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
    // A folder per phase and activity, two more in each leaf, and Decisions with one
    // folder per checkpoint that has deliverables.
    let tree = folders["work"]
        .as_object()
        .unwrap()
        .values()
        .map(|f| {
            if f["deliverables_folder_id"].is_null() {
                1
            } else {
                3
            }
        })
        .sum::<usize>()
        + 1
        + folders["checkpoints"].as_object().unwrap().len();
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
    // Deleting a team process: an editor's call. The projects that apply it keep
    // their copy, version and follow-up; the team no longer lists or offers it.
    assert_eq!(
        call("reader", "DELETE", base.clone(), Value::Null).await.0,
        403
    );
    let team_lists = || async {
        let listed = call(
            "editor",
            "GET",
            format!("/spaces/{team}/processes"),
            Value::Null,
        )
        .await;
        assert_eq!(listed.0, 200, "{listed:?}");
        listed
            .1
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == json!(id))
    };
    let project_offers = || async {
        let offered = call(
            "editor",
            "GET",
            format!("{instance}/available"),
            Value::Null,
        )
        .await;
        assert_eq!(offered.0, 200, "{offered:?}");
        offered
            .1
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["definition_id"] == json!(id))
    };
    let kept = call("editor", "GET", instance.clone(), Value::Null).await;
    assert_eq!(kept.0, 200, "{kept:?}");
    assert!(team_lists().await);
    assert!(project_offers().await);
    assert_eq!(
        call("editor", "DELETE", base.clone(), Value::Null).await.0,
        204
    );
    assert_eq!(
        call("editor", "GET", base.clone(), Value::Null).await.0,
        404
    );
    assert_eq!(call("editor", "DELETE", base, Value::Null).await.0, 404);
    let after = call("editor", "GET", instance.clone(), Value::Null).await;
    assert_eq!(after.0, 200, "{after:?}");
    assert_eq!(after.1, kept.1);
    assert!(!team_lists().await);
    assert!(!project_offers().await);
}

/// The process assistant: one platform agent per organization, provisioned on
/// first use, never listed or chosen, configured by the organization's settings
/// at each turn; its conversations edit the draft they are linked to, through
/// its MCP tools. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_assistant_conversations_edit_their_draft() {
    use axum::{Router as PodRouter, routing::get as pod_get};
    use control_plane::{
        agents::{PlatformConfig, RuntimeCatalogSource},
        model_catalog, organization_prompt_settings as settings,
    };

    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("insert into space(id,kind,name,organization_id,parent_id) values($1,'organization','Assistant org',$1,null),($2,'team','Assistant team',$1,$1)")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'owner','owner'),($1,'owner','member'),($2,'editor','editor'),($2,'editor','member'),($2,'reader','member')")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    super::agent_enablement::activate_template(
        &mut pool.acquire().await.unwrap(),
        org,
        "fixture",
        "fred.github.assistant",
        true,
    )
    .await
    .unwrap();
    sqlx::query("insert into runtime_catalog(runtime_id,reachable) values('fixture',true) on conflict do nothing")
        .execute(&pool)
        .await
        .unwrap();
    let source: model_catalog::config::ModelSource = serde_json::from_value(json!({"source_id":"assistant-source","revision":1,"enabled":true,"visibility_scope":"fixture-account", "inventory":{"kind":"declared","models":[{"id":"chat","reasoning":true},{"id":"dedicated","reasoning":true}]},"inference":{"credential_binding":"fixture","api_root":"https://inference.invalid/v1","wire":"openai_chat","route":"standard","dialect":"openai","auth":{"kind":"api_key"}}})).unwrap();
    model_catalog::configure_sources(&pool, std::slice::from_ref(&source))
        .await
        .unwrap();
    model_catalog::refresh(&pool, &source).await.unwrap();
    sqlx::query("insert into organization_model_source(organization_id,source_id) values($1,'assistant-source')").bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into organization_model_policy(organization_id,revision,created_by,updated_by) values($1,1,'owner','owner')").bind(org).execute(&pool).await.unwrap();
    sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,updated_by,organization_id,model_source_id,upstream_model_id) values(gen_random_uuid(),true,'all',true,'fixture',$1,'assistant-source','chat'),(gen_random_uuid(),true,'all',true,'fixture',$1,'assistant-source','dedicated')").bind(org).execute(&pool).await.unwrap();
    sqlx::query("update organization_model_policy set default_source_id='assistant-source',default_upstream_model_id='chat' where organization_id=$1").bind(org).execute(&pool).await.unwrap();
    let patch: settings::PatchAssistantSettings = serde_json::from_value(json!({"text":"Organization process rules","model":{"source_id":"assistant-source","upstream_model_id":"dedicated"}})).unwrap();
    settings::save_assistant(
        &mut pool.acquire().await.unwrap(),
        org,
        "owner",
        settings::Assistant::ProcessAssistant,
        &patch,
    )
    .await
    .unwrap();

    let pod = PodRouter::new().route(
        "/agents/templates",
        pod_get(|| async {
            axum::Json(json!([{
                "template_agent_id": "fred.github.assistant", "title": "Generalist",
                "description": "General", "kind": "react",
                "default_tuning": {"fields": [{"key":"prompts.system","type":"prompt"}]},
                "available_capabilities": [{"id":"process_authoring"}, {"id":"document_access"}],
                "supports_capabilities": true
            }]))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pod_base = format!("http://{}", listener.local_addr().unwrap());
    let pod_task = tokio::spawn(async move { axum::serve(listener, pod).await.unwrap() });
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
        agent_catalog: PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "fixture".into(),
                base_url: pod_base.clone(),
                public_base_url: Some(pod_base),
                enabled: true,
            }],
            ..Default::default()
        },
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

    let created = call(
        "editor",
        "POST",
        format!("/spaces/{team}/processes"),
        json!({"yaml": EXAMPLE}),
    )
    .await;
    assert_eq!(created.0, 201, "{created:?}");
    let process = created.1["id"].as_str().unwrap().to_owned();
    let assistant = format!("/spaces/{team}/process-assistant?process_id={process}");
    assert_eq!(
        call("reader", "GET", assistant.clone(), Value::Null)
            .await
            .0,
        403
    );
    // A process not created yet: the assistant, with no conversation; a team
    // conversation still needs its process.
    let unwritten = call(
        "editor",
        "GET",
        format!("/spaces/{team}/process-assistant"),
        Value::Null,
    )
    .await;
    assert_eq!(unwritten.0, 200, "{unwritten:?}");
    assert!(unwritten.1["session_id"].is_null());
    assert_eq!(
        call(
            "reader",
            "GET",
            format!("/spaces/{team}/process-assistant"),
            Value::Null
        )
        .await
        .0,
        403
    );
    assert_eq!(
        call(
            "editor",
            "POST",
            format!("/spaces/{team}/process-assistant/conversations"),
            json!({"session_id": Uuid::new_v4()}),
        )
        .await
        .0,
        400
    );
    let first = call("editor", "GET", assistant.clone(), Value::Null).await;
    assert_eq!(first.0, 200, "{first:?}");
    assert!(first.1["session_id"].is_null());
    assert!(
        first.1["agent"]["tuning_field_values"]
            .as_object()
            .unwrap()
            .is_empty()
    );
    let agent = first.1["agent"]["agent_instance_id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(first.1["agent"]["space_id"], json!(org));
    // Provisioned once, whoever comes first.
    let again = call("editor", "GET", assistant.clone(), Value::Null).await;
    assert_eq!(again.1["agent"]["agent_instance_id"], json!(agent));

    let chosen = Uuid::new_v4();
    let opened = call(
        "editor",
        "POST",
        format!("/spaces/{team}/process-assistant/conversations"),
        json!({"session_id": chosen, "process_id": process}),
    )
    .await;
    assert_eq!(opened.0, 201, "{opened:?}");
    let session = opened.1["session_id"].as_str().unwrap().to_owned();
    assert_eq!(session, chosen.to_string());
    // A retry returns the same conversation; another draft cannot take it.
    let retried = call(
        "editor",
        "POST",
        format!("/spaces/{team}/process-assistant/conversations"),
        json!({"session_id": chosen, "process_id": process}),
    )
    .await;
    assert_eq!(retried, (200, json!({"session_id": session})));
    let resumed = call("editor", "GET", assistant.clone(), Value::Null).await;
    assert_eq!(resumed.1["session_id"], json!(session));

    // Never listed, never a new ordinary conversation, never in the sidebar.
    let listed = call(
        "editor",
        "GET",
        format!("/spaces/{team}/agent-instances"),
        Value::Null,
    )
    .await;
    assert_eq!(listed.0, 200, "{listed:?}");
    assert!(!listed.1.to_string().contains(&agent), "{listed:?}");
    let inherited = call(
        "editor",
        "GET",
        format!("/spaces/{team}/agent-instances/inherited"),
        Value::Null,
    )
    .await;
    assert!(!inherited.1.to_string().contains(&agent), "{inherited:?}");
    let ordinary = call(
        "editor",
        "POST",
        format!("/spaces/{team}/sessions"),
        json!({"session_id": Uuid::new_v4(), "agent_instance_id": agent,
            "agent_configuration_revision": 1, "title": "x"}),
    )
    .await;
    assert_eq!(ordinary.0, 404, "{ordinary:?}");
    let sidebar = call(
        "editor",
        "GET",
        format!("/spaces/{team}/sessions"),
        Value::Null,
    )
    .await;
    assert_eq!(sidebar.0, 200, "{sidebar:?}");
    assert!(!sidebar.1.to_string().contains(&session), "{sidebar:?}");
    let own = call(
        "editor",
        "GET",
        format!("/spaces/{team}/sessions/{session}"),
        Value::Null,
    )
    .await;
    assert_eq!(own.0, 200, "{own:?}");

    // The turn takes the organization's instructions, both capabilities, its model.
    let binding = call(
        "editor",
        "GET",
        format!("/spaces/{team}/agent-instances/{agent}/runtime?conversation={session}"),
        Value::Null,
    )
    .await;
    assert_eq!(binding.0, 200, "{binding:?}");
    let configuration = &binding.1["agent"]["configuration"];
    assert_eq!(
        configuration["values"]["prompts.system"],
        "Organization process rules"
    );
    assert_eq!(
        configuration["selected_capability_ids"],
        json!(["process_authoring", "document_access"])
    );
    assert_eq!(binding.1["authorized_space_ids"], json!([team]));
    assert_eq!(
        call(
            "editor",
            "GET",
            format!("/spaces/{team}/agent-instances/{agent}/runtime"),
            Value::Null
        )
        .await
        .0,
        403
    );
    let prepared = call(
        "editor",
        "POST",
        format!("/spaces/{team}/agent-instances/{agent}/prepare-execution?session_id={session}&model_source_id=assistant-source&model_upstream_id=chat"),
        Value::Null,
    )
    .await;
    assert_eq!(prepared.0, 200, "{prepared:?}");
    assert_eq!(
        prepared.1["inference"]["key"]["upstream_model_id"],
        "dedicated"
    );

    // Its tools read and edit the linked draft only, at the expected revision.
    let mcp = format!("/spaces/{team}/process-assistant/mcp?session_id={session}");
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let inventory = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &mcp,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        &transport,
    )
    .await;
    let names: Vec<_> = inventory.1["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert!(
        names.contains(&"read_process") && names.contains(&"edit_process"),
        "{inventory:?}"
    );
    let tool = |actor: &'static str, name: &'static str, arguments: Value| {
        let app = app.clone();
        let identity = &identity;
        let mcp = mcp.clone();
        let transport = transport.clone();
        async move {
            request_with_headers(
                &app,
                identity,
                Some(actor),
                "POST",
                &mcp,
                json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                    "params":{"name":name,"arguments":arguments}}),
                &transport,
            )
            .await
        }
    };
    let read = tool("editor", "read_process", json!({})).await;
    assert_eq!(read.0, 200, "{read:?}");
    let content = &read.1["result"]["structuredContent"];
    assert_eq!(content["revision"], 1, "{read:?}");
    assert_eq!(content["scope"], "team");
    // People's numbers, with the path an edit names each element by.
    let first = &content["outline"][0];
    assert_eq!(
        (&first["kind"], &first["number"]),
        (&json!("phase"), &json!("1"))
    );
    let path = first["path"].as_str().unwrap();
    assert!(path.starts_with("phases.") && !path.contains('['), "{path}");
    assert!(
        content["format_reference"]
            .as_str()
            .unwrap()
            .contains("op: move")
    );
    let refused = tool(
        "editor",
        "edit_process",
        json!({"base_revision": 1, "operations": [{"op":"set","path":"phasess","value":[]}]}),
    )
    .await;
    assert_eq!(refused.1["result"]["isError"], true, "{refused:?}");
    assert!(refused.1.to_string().contains("phases"), "{refused:?}");
    let edited = tool(
        "editor",
        "edit_process",
        json!({"base_revision": 1, "operations": [{"op":"set","path":"description","value":"Edited by the assistant"}]}),
    )
    .await;
    assert_eq!(edited.0, 200, "{edited:?}");
    assert_eq!(
        edited.1["result"]["structuredContent"]["revision"], 2,
        "{edited:?}"
    );
    assert_eq!(
        edited.1["result"]["structuredContent"]["outline"][0]["number"], "1",
        "{edited:?}"
    );
    let stale = tool(
        "editor",
        "edit_process",
        json!({"base_revision": 1, "operations": [{"op":"remove","path":"description"}]}),
    )
    .await;
    assert_eq!(stale.1["result"]["isError"], true, "{stale:?}");
    assert!(stale.1.to_string().contains("409"), "{stale:?}");
    let detail = call(
        "editor",
        "GET",
        format!("/spaces/{team}/processes/{process}"),
        Value::Null,
    )
    .await;
    assert_eq!(detail.1["draft_revision"], 2);
    assert!(
        detail.1["draft_yaml"]
            .as_str()
            .unwrap()
            .contains("Edited by the assistant")
    );
    // Another person cannot use this conversation's tools.
    let foreign = tool("reader", "read_process", json!({})).await;
    assert!(
        foreign.0 != 200 || foreign.1["result"]["isError"] == true,
        "{foreign:?}"
    );
    pod_task.abort();
}

/// Agents a process creates on association carry a generated Engagement nobody
/// has read yet: they are created disabled, waiting for a person's review.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_agents_wait_disabled_for_an_engagement_review() {
    use axum::{
        Router as PodRouter,
        routing::{get as pod_get, post as pod_post},
    };
    use control_plane::agents::{PlatformConfig, RuntimeCatalogSource, template_id};

    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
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
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor')")
            .bind(id).execute(&pool).await.unwrap();
    }
    super::agent_enablement::activate_template(
        &mut pool.acquire().await.unwrap(),
        org,
        "fixture",
        "fred.github.assistant",
        true,
    )
    .await
    .unwrap();
    sqlx::query("insert into runtime_catalog(runtime_id,reachable) values('fixture',true) on conflict do nothing")
        .execute(&pool)
        .await
        .unwrap();
    let pod = PodRouter::new()
        .route(
            "/agents/templates",
            pod_get(|| async {
                axum::Json(json!([{
                    "template_agent_id": "fred.github.assistant", "title": "Generalist",
                    "description": "General", "kind": "react",
                    "default_tuning": {"fields": [{"key":"prompts.system","type":"prompt"}]},
                    "available_capabilities": [],
                    "supports_capabilities": true
                }]))
            }),
        )
        // The organization's creation assistant writes the agent from its brief.
        .route(
            "/agents/creation-assistant/draft",
            pod_post(|axum::Json(body): axum::Json<Value>| async move {
                assert!(
                    body["description"]
                        .as_str()
                        .unwrap()
                        .contains("\"Réponse à appel d'offres\""),
                    "{body}"
                );
                axum::Json(json!({
                    "name": "Juriste", "role": "Juriste des marchés",
                    "description": "Relit le CCAP et signale les risques.",
                    "usage_statement": "Finalité : relire le CCAP des appels d'offres.",
                    "system_prompt": "Consignes rédigées par l'assistant.",
                    "capability_ids": []
                }))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pod_base = format!("http://{}", listener.local_addr().unwrap());
    let pod_task = tokio::spawn(async move { axum::serve(listener, pod).await.unwrap() });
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
        agent_catalog: PlatformConfig {
            runtime_catalog_sources: vec![RuntimeCatalogSource {
                runtime_id: "fixture".into(),
                base_url: pod_base.clone(),
                public_base_url: Some(pod_base),
                enabled: true,
            }],
            ..Default::default()
        },
        directory: None,
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });

    // A direct team reference survives association while its agent is disabled.
    let team_agent = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,logical_name,display_name,enabled,tuning,created_by)
        values($1,$2,$3,'fixture','fred.github.assistant','analyste-ao','Analyst',false,'{}','editor')")
        .bind(team_agent)
        .bind(team)
        .bind(template_id(org, "fixture", "fred.github.assistant"))
        .execute(&pool).await.unwrap();

    let associated = request(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{project}/process"),
        json!({"source": {"yaml": EXAMPLE}, "role_assignments": {}, "create_agents": ["juriste_ccap"]}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let agents: Vec<(bool, Option<chrono::DateTime<chrono::Utc>>, String)> = sqlx::query_as(
        "select enabled, usage_validated_at, tuning->>'usage_statement' from agent_instance where space_id = $1",
    )
    .bind(project)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(agents.len(), 1, "{agents:?}");
    let (enabled, validated_at, engagement) = &agents[0];
    assert!(!enabled);
    assert!(validated_at.is_none());
    assert!(!engagement.is_empty());
    // The draft gives the Engagement and the description; the spec's explicit
    // instructions win over the drafted ones.
    assert_eq!(engagement, "Finalité : relire le CCAP des appels d'offres.");
    let (description, instructions): (Option<String>, String) = sqlx::query_as(
        "select description, tuning->'values'->>'prompts.system' from agent_instance where space_id = $1",
    )
    .bind(project)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        description.as_deref(),
        Some("Relit le CCAP et signale les risques.")
    );
    assert!(
        instructions.starts_with("Tu relis le CCAP"),
        "{instructions}"
    );
    // The process shows the waiting agent as such, pointing to its page, and
    // says what it waits for; once validated and enabled it serves.
    let created: Uuid =
        sqlx::query_scalar("select agent_instance_id from agent_instance where space_id = $1")
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap();
    let read_agent = || async {
        let read = request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &format!("/spaces/{project}/process"),
            Value::Null,
        )
        .await;
        assert_eq!(read.0, 200, "{read:?}");
        let agent = read.1["agents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["reference"].as_str().unwrap().starts_with("project/"))
            .cloned()
            .unwrap_or_else(|| panic!("{read:?}"));
        (agent, read.1["draft_diagnostics"].clone())
    };
    let (waiting, diagnostics) = read_agent().await;
    assert_eq!(waiting["awaiting_validation"], true, "{waiting}");
    assert_eq!(waiting["missing"], true);
    assert_eq!(waiting["agent_instance_id"], json!(created));
    assert_eq!(waiting["space_id"], json!(project));
    assert_eq!(waiting["display_name"], "Juriste marchés publics");
    assert!(
        diagnostics
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["rule"] == "agent_unavailable"
                && d["message"]
                    .as_str()
                    .unwrap()
                    .contains("Engagement must be validated")),
        "{diagnostics}"
    );
    sqlx::query("update agent_instance set enabled = true, usage_validated_at = now(), usage_validated_by = 'editor' where agent_instance_id = $1")
        .bind(created)
        .execute(&pool)
        .await
        .unwrap();
    let (serving, _) = read_agent().await;
    assert_eq!(serving["awaiting_validation"], false, "{serving}");
    assert_eq!(serving["missing"], false);
    // Disabled after its validation, it is missing like any disabled agent.
    sqlx::query("update agent_instance set enabled = false where agent_instance_id = $1")
        .bind(created)
        .execute(&pool)
        .await
        .unwrap();
    let (disabled, _) = read_agent().await;
    assert_eq!(disabled["awaiting_validation"], false, "{disabled}");
    assert_eq!(disabled["missing"], true);
    assert!(disabled["agent_instance_id"].is_null());
    let read_team_agent = || async {
        let read = request(
            &app,
            &identity,
            Some("editor"),
            "GET",
            &format!("/spaces/{project}/process"),
            Value::Null,
        )
        .await;
        assert_eq!(read.0, 200, "{read:?}");
        let agent = read.1["agents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["reference"] == "team/analyste-ao")
            .unwrap()
            .clone();
        (agent, read.1["draft_diagnostics"].clone())
    };
    let (waiting, _) = read_team_agent().await;
    assert_eq!(waiting["awaiting_validation"], true);
    assert_eq!(waiting["missing"], true);
    sqlx::query("update agent_instance set enabled = true, usage_validated_at = now(), usage_validated_by = 'editor' where agent_instance_id = $1")
        .bind(team_agent).execute(&pool).await.unwrap();
    let (unlinked, diagnostics) = read_team_agent().await;
    assert_eq!(unlinked["agent_instance_id"], json!(team_agent));
    assert_eq!(unlinked["awaiting_validation"], false);
    assert_eq!(unlinked["missing"], true);
    assert!(diagnostics.as_array().unwrap().iter().any(|d| {
        d["message"]
            .as_str()
            .unwrap()
            .contains("not added to this project")
    }));
    let links: i64 =
        sqlx::query_scalar("select count(*) from project_team_agent where project_space_id = $1")
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(links, 0, "Reading must not add team agents to the project");
    let refused = request(&app, &identity, Some("editor"), "POST",
        &format!("/spaces/{project}/sessions"),
        json!({"session_id": Uuid::new_v4(), "agent_instance_id": team_agent, "agent_configuration_revision": 1})).await;
    assert_eq!(refused.0, 404, "{refused:?}");
    let added = request(
        &app,
        &identity,
        Some("editor"),
        "PUT",
        &format!("/spaces/{project}/agent-instances/inherited/{team_agent}"),
        Value::Null,
    )
    .await;
    assert_eq!(added.0, 204, "{added:?}");
    let (linked, _) = read_team_agent().await;
    assert_eq!(linked["missing"], false);
    pod_task.abort();
}

/// The project process tools answer for the conversation's project and the person
/// it belongs to: a read-only member reads, activities are designated by number, and a
/// link made by the person reads as linked.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_project_tools_follow_the_conversation_and_the_person() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team, project, empty_project) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    for (id, kind, name, parent) in [
        (org, "organization", "Organization", None),
        (team, "team", "Team", Some(org)),
        (project, "project", "Project", Some(team)),
        (empty_project, "project", "Empty project", Some(team)),
    ] {
        sqlx::query(
            "insert into space(id,kind,name,organization_id,parent_id) values($1,$2::text::space_kind,$3,$4,$5)",
        )
        .bind(id)
        .bind(kind)
        .bind(name)
        .bind(org)
        .bind(parent)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor'),($1,'reader','member')")
            .bind(id).execute(&pool).await.unwrap();
    }
    let (personal, _) = control_plane::spaces::create_personal_space(&pool, "editor", org)
        .await
        .unwrap();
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
    let associated = call(
        "editor",
        "POST",
        format!("/spaces/{project}/process"),
        json!({"source": {"yaml": EXAMPLE}, "role_assignments": {"chef_offre": ["editor"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let livrables = Uuid::parse_str(
        associated.1["folders"]["work"]["analyser_dce"]["deliverables_folder_id"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let document = Uuid::new_v4();
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0) on conflict do nothing")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'synthese.pdf','editor',$4,'source')")
        .bind(document).bind(project).bind(livrables).bind(team).execute(&pool).await.unwrap();
    // More than the MCP preview size; counts and first rows must agree without
    // materializing all documents in the application.
    sqlx::query(
        "insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose)
        select gen_random_uuid(),$1,$2,'z-' || lpad(i::text,2,'0') || '.pdf','editor',$3,'source'
        from generate_series(1,14) i",
    )
    .bind(project)
    .bind(livrables)
    .bind(team)
    .execute(&pool)
    .await
    .unwrap();
    // The same configured team agent is inherited into both projects.
    let template = Uuid::new_v4();
    let agent = crate::reviewed_agent(
        &pool,
        team,
        Some(template),
        "native",
        "editor",
        json!({"selected_capability_ids": ["project_process"]}),
    )
    .await;
    let conversation = |owner: &'static str, space: Uuid| {
        let pool = pool.clone();
        async move {
            // A team agent cannot run in its parent organization or a personal space.
            let agent = if space == org || space == personal.id {
                crate::reviewed_agent(
                    &pool,
                    space,
                    Some(template),
                    "native",
                    "editor",
                    json!({"selected_capability_ids": ["project_process"]}),
                )
                .await
            } else {
                agent
            };
            let session = Uuid::new_v4();
            sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$5,'native','Assistant',1)")
                .bind(session).bind(owner).bind(space).bind(agent).bind(template).execute(&pool).await.unwrap();
            session
        }
    };
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let tool =
        |actor: &'static str, space: Uuid, session: Uuid, name: &'static str, arguments: Value| {
            let app = app.clone();
            let identity = &identity;
            let transport = transport.clone();
            async move {
                let response = request_with_headers(
                    &app,
                    identity,
                    Some(actor),
                    "POST",
                    &format!("/spaces/{space}/project-process/mcp?session_id={session}"),
                    json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                    "params":{"name":name,"arguments":arguments}}),
                    &transport,
                )
                .await;
                assert_eq!(response.0, 200, "{response:?}");
                response.1["result"].clone()
            }
        };
    let inventory = |actor: &'static str, space: Uuid, session: Uuid| {
        let app = app.clone();
        let identity = &identity;
        let transport = transport.clone();
        async move {
            let response = request_with_headers(
                &app,
                identity,
                Some(actor),
                "POST",
                &format!("/spaces/{space}/project-process/mcp?session_id={session}"),
                json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
                &transport,
            )
            .await;
            assert_eq!(response.0, 200, "{response:?}");
            response.1
        }
    };
    for space in [org, team, personal.id, empty_project] {
        let session = conversation("editor", space).await;
        let listed = inventory("editor", space, session).await;
        assert_eq!(listed["result"]["tools"], json!([]), "{listed}");
        let direct = tool("editor", space, session, "read_process_state", json!({})).await;
        assert_eq!(direct["isError"], true, "{direct}");
        assert!(direct.to_string().contains("no business process here"));
    }
    // A later turn in the very same conversation sees a newly associated process.
    let waiting = conversation("editor", empty_project).await;
    assert_eq!(
        inventory("editor", empty_project, waiting).await["result"]["tools"],
        json!([])
    );
    let associated_later = call(
        "editor",
        "POST",
        format!("/spaces/{empty_project}/process"),
        json!({"source": {"yaml": EXAMPLE}}),
    )
    .await;
    assert_eq!(associated_later.0, 201, "{associated_later:?}");
    assert_eq!(
        inventory("editor", empty_project, waiting).await["result"]["tools"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let editing = conversation("editor", project).await;
    let reading = conversation("reader", project).await;

    let read = tool("editor", project, editing, "read_process_state", json!({})).await;
    let state = &read["structuredContent"];
    assert_eq!(state["numbers"]["1.1"], "analyser_dce", "{read:?}");
    assert_eq!(state["can_write"], true);
    let analyse = &state["phases"][0]["activities"][0];
    assert_eq!(analyse["number"], "1.1");
    // A document filed in its deliverables folder: its work started. The person's
    // buttons: finish or skip it, whatever its inputs.
    assert_eq!(analyse["status"], "in_progress", "{read:?}");
    assert_eq!(
        analyse["your_actions"],
        json!(["finish_activity", "skip_activity"]),
        "{read:?}"
    );
    assert_eq!(analyse["deliverables"][0]["key"], "synthese_dce");
    assert_eq!(analyse["deliverables"][0]["document"], Value::Null);
    // A phase after a checkpoint not decided Go is locked: the agent reads which
    // decision holds it, and its activities offer nothing.
    let later = &state["phases"][1];
    assert_eq!(later["locked_by"], json!(["go_no_go"]), "{read:?}");
    assert_eq!(
        later["activities"][0]["your_actions"],
        Value::Null,
        "{read:?}"
    );
    assert_eq!(
        state["phases"][3]["locked_by"],
        json!(["go_no_go", "revue_offre"]),
        "{read:?}"
    );
    // A checkpoint's own deliverables have their folder under Decisions.
    let review = &state["checkpoints"][1];
    assert_eq!(
        review["deliverables"][0]["key"], "cr_revue_offre",
        "{read:?}"
    );
    assert_eq!(
        review["deliverables_folder"]["path"],
        "Decisions/Revue de l'offre"
    );
    assert_eq!(
        analyse["deliverables_folder"]["documents"][0]["name"],
        "synthese.pdf"
    );
    assert!(
        state["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["key"] == "chef_offre"
                && r["decides"] == true
                && r["members"] == 1
                && r["yours"] == true),
        "{read:?}"
    );

    let held = &analyse["deliverables_folder"];
    assert_eq!(held["documents"].as_array().unwrap().len(), 10);
    assert_eq!(held["more"], 5);
    assert_eq!(held["documents"][9]["name"], "z-09.pdf");
    let targeted = tool(
        "editor",
        project,
        editing,
        "read_process_element",
        json!({"key":"1.1"}),
    )
    .await;
    assert_eq!(targeted["structuredContent"]["deliverables_folder"], *held);

    // Role guidance needs no folder rows: it must answer even while another
    // transaction holds that table. Ordinary state loading still derives statuses.
    let mut locked = pool.begin().await.unwrap();
    sqlx::query("lock table folder in access exclusive mode")
        .execute(&mut *locked)
        .await
        .unwrap();
    let role = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        tool(
            "editor",
            project,
            editing,
            "read_process_element",
            json!({"key":"role:chef_offre"}),
        ),
    )
    .await;
    locked.rollback().await.unwrap();
    let role = role.expect("role guidance must not load folders");
    assert_eq!(role["structuredContent"]["key"], "chef_offre", "{role}");

    // A read-only member reads, and holds no role.
    let read = tool("reader", project, reading, "read_process_state", json!({})).await;
    assert_eq!(read["structuredContent"]["can_write"], false, "{read:?}");
    assert!(
        read["structuredContent"]["roles"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["yours"] == false),
        "{read:?}"
    );
    // Every process action requires writing: a reader is offered none.
    assert_eq!(
        read["structuredContent"]["phases"][0]["activities"][0]["your_actions"],
        Value::Null,
        "{read:?}"
    );
    // Linking is an agent action only a runtime proposes, for its run (agent_actions).
    let direct = tool(
        "editor",
        project,
        editing,
        "propose_deliverable_link",
        json!({"activity": "1.1", "deliverable": "synthese_dce", "document_id": document}),
    )
    .await;
    assert_eq!(direct["isError"], true, "{direct:?}");
    // Filing is a documents copy the person accepts: this service writes nothing.
    let listed = request_with_headers(
        &app,
        &identity,
        Some("editor"),
        "POST",
        &format!("/spaces/{project}/project-process/mcp?session_id={editing}"),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        &transport,
    )
    .await;
    let names: Vec<&str> = listed.1["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(
        names,
        [
            "read_process_state",
            "read_process_element",
            "propose_deliverable_link",
            "propose_process_change"
        ],
        "{listed:?}"
    );
    // Another person's conversation is not reachable.
    let foreign = tool("reader", project, editing, "read_process_state", json!({})).await;
    assert_eq!(foreign["isError"], true, "{foreign:?}");

    let foreign_inventory = inventory("reader", project, editing).await;
    assert!(
        foreign_inventory["error"].is_object(),
        "{foreign_inventory}"
    );
    let mismatched = inventory("editor", team, editing).await;
    assert!(mismatched["error"].is_object(), "{mismatched}");
    // Read access is still required, even for an empty inventory.
    for space in [team, empty_project] {
        let denied = conversation("outsider", space).await;
        let denied_inventory = inventory("outsider", space, denied).await;
        assert!(denied_inventory["error"].is_object(), "{denied_inventory}");
        let denied_call = tool("outsider", space, denied, "read_process_state", json!({})).await;
        assert_eq!(denied_call["isError"], true, "{denied_call}");
    }
    assert_eq!(
        inventory("reader", project, reading).await["result"]["tools"]
            .as_array()
            .unwrap()
            .len(),
        4
    );

    let raw = tool(
        "reader",
        project,
        reading,
        "read_process_state",
        json!({"include_yaml":true}),
    )
    .await;
    assert_eq!(raw["isError"], true, "{raw}");

    // Linked by the person, the deliverable reads as linked.
    let unchanged = call(
        "editor",
        "GET",
        format!("/spaces/{project}/process"),
        Value::Null,
    )
    .await;
    let linked = call(
        "editor",
        "POST",
        format!("/spaces/{project}/process/actions"),
        json!({"request_id": Uuid::new_v4(), "action": "link_deliverable", "target": "synthese_dce",
            "document_id": document, "expected_state_revision": unchanged.1["state_revision"]}),
    )
    .await;
    assert_eq!(linked.0, 200, "{linked:?}");
    let read = tool("editor", project, editing, "read_process_state", json!({})).await;
    assert_eq!(
        read["structuredContent"]["phases"][0]["activities"][0]["deliverables"][0]["document"]["name"],
        "synthese.pdf"
    );
    // The checkpoint requiring it no longer lists it as missing.
    let go_no_go = &read["structuredContent"]["checkpoints"][0];
    assert_eq!(go_no_go["key"], "go_no_go", "{read:?}");
    assert_eq!(go_no_go["missing"], Value::Null, "{read:?}");
    // Removing the link is journaled as its own event.
    let current = call(
        "editor",
        "GET",
        format!("/spaces/{project}/process"),
        Value::Null,
    )
    .await;
    assert_eq!(current.1["journal"][0]["kind"], "deliverable_linked");
    let unlinked = call(
        "editor",
        "POST",
        format!("/spaces/{project}/process/actions"),
        json!({"request_id": Uuid::new_v4(), "action": "link_deliverable", "target": "synthese_dce",
            "expected_state_revision": current.1["state_revision"]}),
    )
    .await;
    assert_eq!(unlinked.0, 200, "{unlinked:?}");
    assert_eq!(unlinked.1["journal"][0]["kind"], "deliverable_unlinked");
    assert_eq!(unlinked.1["journal"][0]["target"], "synthese_dce");

    // Outside a project with a process, the tools say so.
    let elsewhere = conversation("editor", team).await;
    let none = tool("editor", team, elsewhere, "read_process_state", json!({})).await;
    assert_eq!(none["isError"], true, "{none:?}");
    assert!(
        none.to_string().contains("no business process here"),
        "{none:?}"
    );
}

/// Rules the process keeps: any writer finishes, skips and reopens an activity,
/// checkpoints are their deciders' and can be decided at any time, links never
/// freeze, a deleted document no longer counts as linked, a done process still
/// takes work and changes, the Wiki log never vetoes an action, and a process names
/// only team agents its person can add. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_decisions_belong_to_their_deciders_and_hold() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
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
        // `outsider` writes in the project without reading its team.
        let people: &[&str] = if id == team {
            &["boss", "lead", "editor"]
        } else {
            &["boss", "lead", "editor", "outsider"]
        };
        for person in people {
            sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,$2,'member'),($1,$2,'editor')")
                .bind(id).bind(person).execute(&pool).await.unwrap();
        }
    }
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'boss','owner')")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    let template = Uuid::new_v4();
    super::agent_enablement::activate_template(
        &mut pool.acquire().await.unwrap(),
        org,
        "native",
        "helper",
        true,
    )
    .await
    .unwrap();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,updated_by,logical_name) values($1,$2,$3,'native','helper','Helper','{}','boss','boss','team-helper')")
        .bind(Uuid::new_v4()).bind(team).bind(template).execute(&pool).await.unwrap();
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
    let instance = format!("/spaces/{project}/process");
    let yaml = "schema: 2
key: review
name: Review
roles:
  - { key: lead, name: Lead }
agents:
  - { key: helper, name: Helper, mission: Help, team_agent: team-helper }
phases:
  - key: one
    name: One
    activities:
      - key: draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
  - key: two
    name: Two
    needs: [review]
    optional: true
    activities:
      - key: use
        name: Use
        agent: process/helper
checkpoints:
  - key: review
    name: Revue
    needs: [one]
    by: lead
    requires: [note]
    deliverables: [{ key: minutes, name: Minutes }]
  - { key: go, name: Go, needs: [two], by: lead }
";
    // A project writer who does not read the team links none of its agents.
    let associated = call(
        "outsider",
        "POST",
        instance.clone(),
        json!({"source": {"yaml": yaml}, "role_assignments": {"lead": ["lead"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let links: i64 =
        sqlx::query_scalar("select count(*) from project_team_agent where project_space_id = $1")
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(links, 0);
    let applied = associated.1["applied_yaml"].as_str().unwrap();
    assert!(!applied.contains("team_agent:") && !applied.contains("helper"));

    let revision = std::cell::Cell::new(1);
    let act = |actor: &'static str, action: &'static str, target: &'static str, extra: Value| {
        let mut body = json!({"request_id": Uuid::new_v4(), "action": action, "target": target,
            "expected_state_revision": revision.get()});
        for (key, value) in extra.as_object().cloned().unwrap_or_default() {
            body[key] = value;
        }
        let call = call(actor, "POST", format!("{instance}/actions"), body);
        let revision = &revision;
        async move {
            let response = call.await;
            if response.0 == 200 {
                revision.set(response.1["state_revision"].as_i64().unwrap());
            }
            response
        }
    };
    let reason = || json!({"comment": "Raison"});

    // 1. Any writer finishes, skips or reopens an activity: nobody reviews it.
    let skipped = act("editor", "skip_activity", "draft", json!({})).await;
    assert_eq!(skipped.0, 200, "{skipped:?}");
    assert_eq!(
        act("editor", "reopen_activity", "draft", json!({})).await.0,
        200
    );
    let finished = act("editor", "finish_activity", "draft", json!({})).await;
    assert_eq!(finished.0, 200, "{finished:?}");
    assert_eq!(work_in(&finished.1["view"], "1.1")["status"], "done");

    // 5. A page at its size limit: the oldest platform lines go, people's text stays,
    // lines written when activities were validated included.
    let page = finished.1["wiki_pages"]["work"]["draft"].clone();
    let page = Uuid::parse_str(page.as_str().unwrap()).unwrap();
    let page_text = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, String>(
                "select r.content_md from wiki_page p join wiki_revision r on r.revision_id = p.current_revision_id
                 where p.page_id = $1",
            )
            .bind(page)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let write_page = |text: String| {
        let pool = pool.clone();
        async move {
            let mut tx = pool.begin().await.unwrap();
            let revision = Uuid::new_v4();
            sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id) values($1,$2,$3,'page',$4,'published','editor')")
                .bind(revision).bind(project).bind(page).bind(text).execute(&mut *tx).await.unwrap();
            sqlx::query("update wiki_revision set status='superseded' where revision_id=(select current_revision_id from wiki_page where page_id=$1)")
                .bind(page).execute(&mut *tx).await.unwrap();
            sqlx::query("update wiki_page set current_revision_id=$2 where page_id=$1")
                .bind(page)
                .bind(revision)
                .execute(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
    };
    // Associated by a person without a saved language nor a browser asking for one:
    // the process writes in English, its folders included.
    let activity_folders = &associated.1["folders"]["work"]["draft"];
    for (field, name) in [
        ("inputs_folder_id", "Inputs"),
        ("deliverables_folder_id", "Deliverables"),
    ] {
        let id = Uuid::parse_str(activity_folders[field].as_str().unwrap()).unwrap();
        let (found, parent): (String, Uuid) =
            sqlx::query_as("select name, parent_id from folder where id = $1 and space_id = $2")
                .bind(id)
                .bind(project)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(found, name);
        assert_eq!(
            parent.to_string(),
            activity_folders["folder_id"].as_str().unwrap()
        );
    }
    let log = "\n## Automatic follow-up\n\n- Validated on 2026-01-01 by A\n- Reopened on 2026-01-02 by B\n";
    let head = "# 1.1 Draft\n\n";
    // Ten characters short of the limit: the new line needs the oldest one's room.
    let filler = 99_990 - head.chars().count() - log.chars().count();
    let notes = format!("{head}{}\n", "x".repeat(filler - 1));
    write_page(format!("{notes}{log}")).await;
    assert_eq!(page_text().await.chars().count(), 99_990);
    assert_eq!(
        act("lead", "reopen_activity", "draft", json!({})).await.0,
        200
    );
    let trimmed = page_text().await;
    assert!(trimmed.chars().count() <= 100_000);
    assert!(trimmed.starts_with(&notes), "people's text is untouched");
    assert!(!trimmed.contains("- Validated on 2026-01-01 by A"));
    assert!(trimmed.contains("- Reopened on 2026-01-02 by B"));
    assert!(trimmed.ends_with(" by lead\n"));
    // People's text alone fills the page: the line is skipped, the action passes.
    let full = format!("{head}{}", "y".repeat(100_000 - head.chars().count()));
    write_page(full.clone()).await;
    let finished = act("lead", "finish_activity", "draft", json!({})).await;
    assert_eq!(finished.0, 200, "{finished:?}");
    assert_eq!(page_text().await, full);

    // 2 and 3. A checkpoint is decided whenever its committee meets, its links never
    // freeze, and a deleted document no longer counts.
    let livrables = Uuid::parse_str(
        associated.1["folders"]["work"]["draft"]["deliverables_folder_id"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0) on conflict do nothing")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
    for (document, name) in [(first, "note.pdf"), (second, "note-2.pdf")] {
        sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,$4,'lead',$5,'source')")
            .bind(document).bind(project).bind(livrables).bind(name).bind(team).execute(&pool).await.unwrap();
    }
    let link = |document: Option<Uuid>| json!({"document_id": document});
    // The checkpoint's decision: one person records it with its day; its minutes are
    // one of its deliverables.
    let decision = || json!({"decision": {"decided_on": "2026-12-14"}});
    let read = call("editor", "GET", instance.clone(), Value::Null).await;
    assert_eq!(
        read.1["view"]["checkpoints"][0]["missing"],
        json!(["note"]),
        "{read:?}"
    );
    // Until the checkpoint before it is decided Go, a phase is locked: its activities
    // stay as they are, and the view says which decision it waits for.
    assert_eq!(
        work_in(&read.1["view"], "2")["locked_by"],
        json!(["review"]),
        "{read:?}"
    );
    assert_eq!(
        work_in(&read.1["view"], "2.1")["actions"],
        json!([]),
        "{read:?}"
    );
    let locked = act("editor", "start_activity", "use", json!({})).await;
    assert_eq!(locked.0, 409, "{locked:?}");
    assert!(
        locked.1["detail"]
            .as_str()
            .is_some_and(|text| text.contains("locked until checkpoint `review`")),
        "{locked:?}"
    );
    // The checkpoint's deliverables have their folder, named after it, under Decisions.
    let decisions = Uuid::parse_str(
        associated.1["folders"]["decisions_folder_id"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let minutes_folder = Uuid::parse_str(
        associated.1["folders"]["checkpoints"]["review"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    for (folder, name) in [(decisions, "Decisions"), (minutes_folder, "Revue")] {
        let found: String =
            sqlx::query_scalar("select name from folder where id = $1 and space_id = $2")
                .bind(folder)
                .bind(project)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(found, name);
    }
    let parent: Option<Uuid> = sqlx::query_scalar("select parent_id from folder where id = $1")
        .bind(minutes_folder)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(parent, Some(decisions));
    // A decision names no document: the minutes are linked as its deliverable.
    let with_document = act(
        "lead",
        "decide_go",
        "review",
        json!({"decision": {"decided_on": "2026-12-14"}, "document_id": second}),
    )
    .await;
    assert_eq!(with_document.0, 422, "{with_document:?}");
    let minutes = act("lead", "link_deliverable", "minutes", link(Some(second))).await;
    assert_eq!(minutes.0, 200, "{minutes:?}");
    // A decision lists no participants: it is not an attendance sheet.
    let attended = act(
        "lead",
        "decide_go",
        "review",
        json!({"decision": {"decided_on": "2026-12-14", "participants": ["lead"]}}),
    )
    .await;
    assert_eq!(attended.0, 422, "{attended:?}");
    let undated = act("lead", "decide_go", "review", json!({})).await;
    assert_eq!(undated.0, 422, "{undated:?}");
    let decided = act("lead", "decide_go", "review", decision()).await;
    assert_eq!(decided.0, 200, "{decided:?}");
    let record = &decided.1["view"]["checkpoints"][0]["record"];
    assert_eq!(record["recorded_by"], "lead", "{decided:?}");
    assert!(record.get("participants").is_none(), "{decided:?}");
    assert!(record.get("minutes_document_id").is_none(), "{decided:?}");
    assert_eq!(
        work_in(&decided.1["view"], "2")["locked_by"],
        json!([]),
        "{decided:?}"
    );
    // The decision is written on the page of the phase it decided on.
    let phase_page = decided.1["wiki_pages"]["work"]["one"].clone();
    let phase_page = Uuid::parse_str(phase_page.as_str().unwrap()).unwrap();
    let read_phase = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, String>(
                "select r.content_md from wiki_page p join wiki_revision r on r.revision_id = p.current_revision_id
                 where p.page_id = $1",
            )
            .bind(phase_page)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let phase_text = read_phase().await;
    assert!(
        phase_text.contains("(Revue)")
            && phase_text.contains("Go")
            && phase_text.contains(" — deliverables: Minutes"),
        "{phase_text}"
    );
    for document in [Some(second), None, Some(first)] {
        let linked = act("lead", "link_deliverable", "note", link(document)).await;
        assert_eq!(linked.0, 200, "{linked:?}");
    }
    let deletion = Uuid::new_v4();
    sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at) values ($1,$2,'document',$3,$4,'lead',now(),now())")
        .bind(deletion).bind(first).bind(project).bind(org).execute(&pool).await.unwrap();
    sqlx::query(
        "update document set deletion_id = $2, purge_after = clock_timestamp() where id = $1",
    )
    .bind(first)
    .bind(deletion)
    .execute(&pool)
    .await
    .unwrap();
    let read = call("editor", "GET", instance.clone(), Value::Null).await;
    let note = read.1["view"]["deliverables"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["key"] == "note")
        .unwrap()
        .clone();
    assert_eq!(note["document_id"], Value::Null, "{read:?}");
    // The past decision stays.
    assert_eq!(read.1["view"]["checkpoints"][0]["status"], "go");
    let record = &read.1["view"]["checkpoints"][0]["record"];
    assert_eq!(record["decided_on"], "2026-12-14");
    // 1. Reopening the decision is the lead's or the Owner's, with a reason, and the
    // phase's page says so.
    let refused = act("editor", "reopen_checkpoint", "review", reason()).await;
    assert_eq!(refused.0, 403, "{refused:?}");
    assert_eq!(refused.1["code"], "process_role_required", "{refused:?}");
    assert_eq!(
        act("boss", "reopen_checkpoint", "review", json!({}))
            .await
            .0,
        422
    );
    assert_eq!(
        act("boss", "reopen_checkpoint", "review", reason()).await.0,
        200
    );
    assert!(
        read_phase().await.contains("- Decision cancelled on "),
        "{}",
        read_phase().await
    );
    // A reopened decision locks the phase after it again.
    assert_eq!(
        act("editor", "start_activity", "use", json!({})).await.0,
        409
    );
    assert_eq!(act("lead", "decide_go", "review", decision()).await.0, 200);

    // 1 and 4. The optional phase nobody started is not owed; the last checkpoint is
    // the lead's. A done process still takes work and changes.
    assert_eq!(act("editor", "decide_go", "go", decision()).await.0, 403);
    let done = act("lead", "decide_go", "go", decision()).await;
    assert_eq!(done.0, 200, "{done:?}");
    assert_eq!(done.1["status"], "done");
    let started = act("editor", "start_activity", "use", json!({})).await;
    assert_eq!(started.0, 200, "{started:?}");
    assert_eq!(started.1["status"], "running");
    let draft = started.1["applied_yaml"].as_str().unwrap().replace(
        "      - key: use\n",
        "      - key: added\n        name: Added\n      - key: use\n",
    );
    let saved = call(
        "lead",
        "PUT",
        format!("{instance}/draft"),
        json!({"yaml": draft, "base_revision": started.1["draft_revision"]}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    let preview = call(
        "lead",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    let applied = call(
        "lead",
        "POST",
        format!("{instance}/apply"),
        apply_body(&preview.1),
    )
    .await;
    assert_eq!(applied.0, 200, "{applied:?}");

    // 6. A process stored before validations were retired is upgraded at start, once:
    // reviewers and the final validation leave its texts, work awaiting its validation
    // (done, `validated_by` empty) stays done, and
    // what a decided phase left undone is skipped so the phase still reads done.
    let legacy = |yaml: &str| {
        yaml.replace(
            "      - key: draft\n        name: Draft\n",
            "      - key: draft\n        name: Draft # kept comment\n        review_by: lead\n",
        ) + "completion:\n  by: lead\n"
    };
    let current = applied.1["applied_yaml"].as_str().unwrap().to_owned();
    assert!(!current.contains("completion:"));
    sqlx::query(
        "update process_instance set applied_yaml = $2, draft_yaml = $2,
            state = jsonb_build_object(
                'activities', jsonb_build_object(
                    'draft', jsonb_build_object('status', 'done', 'validated_by', null),
                    'added', jsonb_build_object('status', 'todo', 'validated_by', null)),
                'phases', jsonb_build_object(
                    'one', jsonb_build_object('decision', 'validated'),
                    'two', jsonb_build_object('decision', 'validated')),
                'completion', null,
                'checkpoints', state->'checkpoints',
                'deliverables', state->'deliverables')
         where space_id = $1",
    )
    .bind(project)
    .bind(legacy(&current))
    .execute(&pool)
    .await
    .unwrap();
    let revisions = || {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (i32, i32, i32, Value, String, String)>(
                "select applied_revision, state_revision, draft_revision, state, applied_yaml, draft_yaml
                 from process_instance where space_id = $1",
            )
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let before = revisions().await;
    control_plane::process::upgrade::upgrade(&pool)
        .await
        .unwrap();
    let after = revisions().await;
    assert_eq!(
        (after.0, after.1, after.2),
        (before.0 + 1, before.1 + 1, before.2 + 1)
    );
    for text in [&after.4, &after.5] {
        assert!(
            !text.contains("review_by") && !text.contains("completion"),
            "{text}"
        );
        assert!(text.contains("# kept comment"), "{text}");
    }
    assert_eq!(
        after.3["activities"],
        json!({"draft": {"status": "done"}, "added": {"status": "skipped"},
            "use": {"status": "skipped"}})
    );
    assert!(after.3.get("phases").is_none() && after.3.get("completion").is_none());
    control_plane::process::upgrade::upgrade(&pool)
        .await
        .unwrap();
    assert_eq!(revisions().await, after, "a second start changes nothing");
}

/// What a person may do is decided once, by the domain, and shown before they
/// try: team agents only for those who read the team and only when enabled, and
/// the view's and the agent's denied decisions. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_permissions_follow_the_person_before_they_act() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team, project) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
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
        // `outsider` writes in the project without reading its team.
        let people: &[&str] = if id == team {
            &["lead", "editor"]
        } else {
            &["lead", "editor", "outsider"]
        };
        for person in people {
            sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,$2,'member'),($1,$2,'editor')")
                .bind(id).bind(person).execute(&pool).await.unwrap();
        }
    }
    let template = Uuid::new_v4();
    for key in ["team-helper", "team-off"] {
        super::agent_enablement::activate_template(
            &mut pool.acquire().await.unwrap(),
            org,
            "native",
            key,
            true,
        )
        .await
        .unwrap();
    }
    // One enabled team agent, one switched off after its Engagement review.
    for (name, enabled) in [("team-helper", true), ("team-off", false)] {
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,updated_by,logical_name,enabled,usage_validated_at,usage_validated_by) values($1,$2,$3,'native',$4,$4,'{}','lead','lead',$4,$5,now(),'lead')")
            .bind(Uuid::new_v4()).bind(team).bind(template).bind(name).bind(enabled).execute(&pool).await.unwrap();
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
    let instance = format!("/spaces/{project}/process");
    let yaml = "schema: 2
key: review
name: Review
roles:
  - { key: lead, name: Lead }
phases:
  - key: one
    name: One
    activities:
      - key: draft
        name: Draft
        deliverables: [{ key: note, name: Note }]
  - key: two
    name: Two
    needs: [review]
    optional: true
    activities:
      - key: use
        name: Use
checkpoints:
  - { key: review, name: Revue, needs: [one], by: lead, requires: [note] }
  - { key: go, name: Go, needs: [two], by: lead }
";
    let associated = call(
        "editor",
        "POST",
        instance.clone(),
        json!({"source": {"yaml": yaml}, "role_assignments": {"lead": ["lead"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");

    // 1. Team agents: added only for a person who reads the team, and only when enabled.
    let with_agents = yaml
        .replace(
            "phases:\n",
            "agents:\n  - { key: helper, name: Helper, mission: Help, team_agent: team-helper }\n  - { key: off, name: Off, mission: Rest, team_agent: team-off }\nphases:\n",
        )
        .replace(
            "        name: Use\n",
            "        name: Use\n        agent: [process/helper, process/off]\n",
        );
    let saved = call(
        "editor",
        "PUT",
        format!("{instance}/draft"),
        json!({"yaml": with_agents, "base_revision": associated.1["draft_revision"]}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    let rules = |plan: &Value, list: &str, rule: &str| -> Vec<String> {
        plan[list]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["rule"] == rule)
            .map(|c| c["target"].as_str().unwrap().to_owned())
            .collect()
    };
    let outsider = call(
        "outsider",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(outsider.0, 200, "{outsider:?}");
    let plan = &outsider.1["plan"];
    assert_eq!(
        rules(plan, "to_confirm", "team_agent_unavailable"),
        ["helper", "off"],
        "{plan:?}"
    );
    assert!(
        rules(plan, "direct", "team_agent_added").is_empty(),
        "{plan:?}"
    );
    assert_eq!(plan["team_agents"], json!([]));
    let editor = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    let plan = &editor.1["plan"];
    assert_eq!(
        rules(plan, "direct", "team_agent_added"),
        ["helper"],
        "{plan:?}"
    );
    assert_eq!(rules(plan, "to_confirm", "team_agent_unavailable"), ["off"]);
    let applied = call(
        "editor",
        "POST",
        format!("{instance}/apply"),
        apply_body(&editor.1),
    )
    .await;
    assert_eq!(applied.0, 200, "{applied:?}");
    let linked: Vec<String> = sqlx::query_scalar(
        "select a.logical_name from project_team_agent l
         join agent_instance a on a.agent_instance_id = l.agent_instance_id
         where l.project_space_id = $1",
    )
    .bind(project)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(linked, ["team-helper"]);
    let applied_yaml = applied.1["applied_yaml"].as_str().unwrap();
    assert!(applied_yaml.contains("team/team-helper"), "{applied_yaml}");
    assert!(!applied_yaml.contains("team-off"), "{applied_yaml}");

    // 2. The process assistant lists team agents only to a person who reads the team.
    let (assistant, assistant_template) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name,platform_role) values($1,$2,$3,'native','assistant','Assistant','{}','lead','process-assistant','process_assistant')")
        .bind(assistant).bind(project).bind(assistant_template).execute(&pool).await.unwrap();
    let conversation = |owner: &'static str, agent: Uuid| {
        let pool = pool.clone();
        async move {
            let session = Uuid::new_v4();
            sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$5,'native','Assistant',1)")
                .bind(session).bind(owner).bind(project).bind(agent).bind(assistant_template).execute(&pool).await.unwrap();
            session
        }
    };
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let tool = |actor: &'static str,
                service: &'static str,
                session: Uuid,
                name: &'static str,
                arguments: Value| {
        let app = app.clone();
        let identity = &identity;
        let transport = transport.clone();
        async move {
            let response = request_with_headers(
                &app,
                identity,
                Some(actor),
                "POST",
                &format!("/spaces/{project}/{service}/mcp?session_id={session}"),
                json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                    "params":{"name":name,"arguments":arguments}}),
                &transport,
            )
            .await;
            assert_eq!(response.0, 200, "{response:?}");
            response.1["result"].clone()
        }
    };
    let listed = |read: &Value| -> Vec<String> {
        read["structuredContent"]["agents"]
            .as_array()
            .unwrap_or_else(|| panic!("{read:?}"))
            .iter()
            .map(|a| a["reference"].as_str().unwrap().to_owned())
            .collect()
    };
    for (person, expected) in [("outsider", vec![]), ("editor", vec!["team/team-helper"])] {
        let session = conversation(person, assistant).await;
        sqlx::query("insert into process_conversation(session_id, project_space_id) values($1,$2)")
            .bind(session)
            .bind(project)
            .execute(&pool)
            .await
            .unwrap();
        let read = tool(
            person,
            "process-assistant",
            session,
            "read_process",
            json!({}),
        )
        .await;
        assert_eq!(listed(&read), expected, "{person}: {read:?}");
    }

    // 3. The view says who may act: activities are every writer's, decisions the
    // deciding role's.
    let livrables = Uuid::parse_str(
        applied.1["folders"]["work"]["draft"]["deliverables_folder_id"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0) on conflict do nothing")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    let first = Uuid::new_v4();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'note.pdf','lead',$4,'source')")
        .bind(first).bind(project).bind(livrables).bind(team).execute(&pool).await.unwrap();
    let revision = std::cell::Cell::new(applied.1["state_revision"].as_i64().unwrap());
    let act = |actor: &'static str, action: &'static str, target: &'static str, extra: Value| {
        let mut body = json!({"request_id": Uuid::new_v4(), "action": action, "target": target,
            "expected_state_revision": revision.get()});
        for (key, value) in extra.as_object().cloned().unwrap_or_default() {
            body[key] = value;
        }
        let call = call(actor, "POST", format!("{instance}/actions"), body);
        let revision = &revision;
        async move {
            let response = call.await;
            assert_eq!(response.0, 200, "{action}: {response:?}");
            revision.set(response.1["state_revision"].as_i64().unwrap());
            response
        }
    };
    let view = call("editor", "GET", instance.clone(), Value::Null).await.1["view"].clone();
    // A document filed in its deliverables folder puts the activity in progress.
    let draft = work_in(&view, "1.1");
    assert_eq!(draft["status"], "in_progress", "{view:?}");
    assert_eq!(
        draft["actions"],
        json!(["finish_activity", "skip_activity"])
    );
    let lead_only = json!({"reason": "role_required", "roles": ["lead"]});
    assert_eq!(
        view["checkpoints"][0]["denied"],
        json!([
            {"action": "decide_go", "denial": lead_only},
            {"action": "decide_go_with_conditions", "denial": lead_only},
            {"action": "decide_no_go", "denial": lead_only},
        ]),
        "{view:?}"
    );
    assert_eq!(view["checkpoints"][0]["missing"], json!(["note"]));
    let lead_view = call("lead", "GET", instance.clone(), Value::Null).await.1["view"].clone();
    assert_eq!(
        lead_view["checkpoints"][0]["actions"],
        json!(["decide_go", "decide_go_with_conditions", "decide_no_go"])
    );
    act(
        "lead",
        "decide_go",
        "review",
        json!({"decision": {"decided_on": "2026-12-14"}}),
    )
    .await;
    // Links never freeze: the deliverable is linked after the decision.
    act(
        "editor",
        "link_deliverable",
        "note",
        json!({"document_id": first}),
    )
    .await;
    act("editor", "finish_activity", "draft", json!({})).await;
    let view = call("editor", "GET", instance.clone(), Value::Null).await.1["view"].clone();
    // Reopening the checkpoint cancels the lead's decision: theirs to do.
    let decider_only = json!({"reason": "decider_required", "roles": ["lead"]});
    assert_eq!(
        view["checkpoints"][0]["denied"],
        json!([{"action": "reopen_checkpoint", "denial": decider_only}]),
        "{view:?}"
    );
    assert_eq!(view["checkpoints"][0]["missing"], json!([]));

    // 4. The agent reads the checkpoints as their own list, decision included.
    let linking = conversation("lead", assistant).await;
    let read = tool(
        "lead",
        "project-process",
        linking,
        "read_process_state",
        json!({}),
    )
    .await;
    let checkpoint = &read["structuredContent"]["checkpoints"][0];
    assert_eq!(checkpoint["key"], "review", "{read:?}");
    assert_eq!(checkpoint["needs"], json!(["one"]));
    assert_eq!(checkpoint["decision"]["outcome"], "go");
    assert_eq!(
        read["structuredContent"]["phases"][1]["needs"],
        json!(["review"])
    );
    // The optional phase nobody started is not owed: the last decision ends it.
    let done = act(
        "lead",
        "decide_go",
        "go",
        json!({"decision": {"decided_on": "2026-12-14"}}),
    )
    .await;
    assert_eq!(done.1["status"], "done");
    // A finished process still takes role changes.
    let roles = call(
        "lead",
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {"lead": ["lead", "editor"]}}),
    )
    .await;
    assert_eq!(roles.0, 200, "{roles:?}");
}

/// Decisions in a row: Gate 0 needs the capture review and the bid needs Gate 0. The
/// gate is decided only once the review is Go; a No-Go on the review stops the process
/// before the gate. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_decisions_in_a_row_are_taken_in_order() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team) = (Uuid::new_v4(), Uuid::new_v4());
    let projects = [Uuid::new_v4(), Uuid::new_v4()];
    let spaces = [(org, "organization", None), (team, "team", Some(org))]
        .into_iter()
        .chain(projects.iter().map(|&p| (p, "project", Some(team))));
    for (id, kind, parent) in spaces {
        sqlx::query(
            "insert into space(id,kind,name,organization_id,parent_id) values($1,$2::text::space_kind,$3,$4,$5)",
        )
        .bind(id)
        .bind(kind)
        .bind(format!("{kind} {id}"))
        .bind(org)
        .bind(parent)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'lead','member'),($1,'lead','editor')")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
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
        directory: None,
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    let yaml = "schema: 2
key: bid
name: Bid
roles:
  - { key: lead, name: Lead }
phases:
  - { key: capture, name: Capture, owner: lead }
  - { key: bid, name: Bid, needs: [gate_0] }
checkpoints:
  - { key: capture_review, name: Capture review, needs: [capture], by: lead }
  - { key: gate_0, name: Gate 0, needs: [capture_review], by: lead }
";
    let checkpoint = |view: &Value, key: &str| {
        view["checkpoints"]
            .as_array()
            .and_then(|all| all.iter().find(|c| c["key"] == key))
            .cloned()
            .unwrap_or_else(|| panic!("no checkpoint {key} in {view}"))
    };
    for (index, project) in projects.into_iter().enumerate() {
        let instance = format!("/spaces/{project}/process");
        let associated = request(
            &app,
            &identity,
            Some("lead"),
            "POST",
            &instance,
            json!({"source": {"yaml": yaml}, "role_assignments": {"lead": ["lead"]}}),
        )
        .await;
        assert_eq!(associated.0, 201, "{associated:?}");
        let revision = std::cell::Cell::new(1);
        let act = |action: &'static str, target: &'static str, extra: Value| {
            let mut body = json!({"request_id": Uuid::new_v4(), "action": action,
                "target": target, "expected_state_revision": revision.get(),
                "decision": {"decided_on": "2026-12-16"}});
            for (key, value) in extra.as_object().cloned().unwrap_or_default() {
                body[key] = value;
            }
            let app = &app;
            let identity = &identity;
            let path = format!("{instance}/actions");
            let revision = &revision;
            async move {
                let response = request(app, identity, Some("lead"), "POST", &path, body).await;
                if response.0 == 200 {
                    revision.set(response.1["state_revision"].as_i64().unwrap());
                }
                response
            }
        };
        let read = request(&app, &identity, Some("lead"), "GET", &instance, Value::Null).await;
        let view = &read.1["view"];
        // The gate waits for the review, the bid for both; the view says so.
        assert_eq!(
            checkpoint(view, "gate_0")["locked_by"],
            json!(["capture_review"])
        );
        assert_eq!(checkpoint(view, "gate_0")["actions"], json!([]));
        assert_eq!(
            work_in(view, "2")["locked_by"],
            json!(["capture_review", "gate_0"])
        );
        let early = act("decide_go", "gate_0", json!({})).await;
        assert_eq!(early.0, 409, "{early:?}");
        if index == 0 {
            // In order: the review, then the gate, then the bid opens.
            let review = act("decide_go", "capture_review", json!({})).await;
            assert_eq!(review.0, 200, "{review:?}");
            let view = &review.1["view"];
            assert_eq!(checkpoint(view, "gate_0")["locked_by"], json!([]));
            assert_eq!(work_in(view, "2")["locked_by"], json!(["gate_0"]));
            let gate = act("decide_go", "gate_0", json!({})).await;
            assert_eq!(gate.0, 200, "{gate:?}");
            assert_eq!(work_in(&gate.1["view"], "2")["locked_by"], json!([]));
        } else {
            // A No-Go on the review stops the process: the gate is never reached.
            let stop = act(
                "decide_no_go",
                "capture_review",
                json!({"comment": "Out of scope."}),
            )
            .await;
            assert_eq!(stop.0, 200, "{stop:?}");
            assert_eq!(stop.1["view"]["status"], "no_go");
            let gate = act("decide_go", "gate_0", json!({})).await;
            assert_eq!(gate.0, 409, "{gate:?}");
        }
    }
}

/// The home lists the person's five projects whose process changed last, each at its
/// most upstream current work; other people's, other organizations' and projects
/// without a process stay out.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn home_projects_show_the_latest_changed_processes_at_their_current_work() {
    let pool = super::environment::database::database().await;
    control_plane::bootstrap::grant_root(&pool, "root")
        .await
        .unwrap();
    let (org, team, other_org, other_team) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    // Six followed projects, then the ones that must stay out of the list.
    let mine: Vec<Uuid> = (0..6).map(|_| Uuid::new_v4()).collect();
    let (no_process, not_member, elsewhere) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let spaces = [
        (org, "organization", org, None, "lead"),
        (team, "team", org, Some(org), "lead"),
        (other_org, "organization", other_org, None, "lead"),
        (other_team, "team", other_org, Some(other_org), "lead"),
        (no_process, "project", org, Some(team), "lead"),
        (not_member, "project", org, Some(team), "outsider"),
        (elsewhere, "project", other_org, Some(other_team), "lead"),
    ]
    .into_iter()
    .chain(
        mine.iter()
            .map(|&p| (p, "project", org, Some(team), "lead")),
    );
    for (id, kind, organization, parent, member) in spaces {
        sqlx::query(
            "insert into space(id,kind,name,organization_id,parent_id) values($1,$2::text::space_kind,$3,$4,$5)",
        )
        .bind(id)
        .bind(kind)
        .bind(format!("{kind} {id}"))
        .bind(organization)
        .bind(parent)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,$2,'member'),($1,$2,'editor')")
            .bind(id)
            .bind(member)
            .execute(&pool)
            .await
            .unwrap();
        if kind != "project" {
            sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'outsider','member')")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }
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
        directory: None,
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    let yaml = "schema: 2
key: bid
name: Bid
roles:
  - { key: lead, name: Lead }
phases:
  - key: capture
    name: Capture
    activities:
      - { key: brief, name: Brief }
      - { key: plan, name: Plan }
  - key: build
    name: Build
    needs: [gate]
    activities:
      - { key: draft, name: Draft }
      - { key: review, name: Review }
checkpoints:
  - { key: gate, name: Gate, needs: [capture], by: lead }
";
    let associate = |actor: &'static str, project: Uuid| {
        let (app, identity) = (&app, &identity);
        async move {
            let associated = request(
                app,
                identity,
                Some(actor),
                "POST",
                &format!("/spaces/{project}/process"),
                json!({"source": {"yaml": yaml}, "role_assignments": {"lead": [actor]}}),
            )
            .await;
            assert_eq!(associated.0, 201, "{associated:?}");
        }
    };
    // Each project's latest state revision, for the next action on it.
    let revisions = std::cell::RefCell::new(std::collections::HashMap::<Uuid, i64>::new());
    let act = |project: Uuid, action: &'static str, target: &'static str| {
        let (app, identity, revisions) = (&app, &identity, &revisions);
        async move {
            let revision = *revisions.borrow().get(&project).unwrap_or(&1);
            let mut body = json!({"request_id": Uuid::new_v4(), "action": action,
                "target": target, "expected_state_revision": revision});
            if action.starts_with("decide_") {
                body["decision"] = json!({"decided_on": "2026-12-16"});
            }
            let response = request(
                app,
                identity,
                Some("lead"),
                "POST",
                &format!("/spaces/{project}/process/actions"),
                body,
            )
            .await;
            assert_eq!(response.0, 200, "{response:?}");
            revisions
                .borrow_mut()
                .insert(project, response.1["state_revision"].as_i64().unwrap());
        }
    };
    for &project in &mine {
        associate("lead", project).await;
    }
    // Second: an activity in progress comes before an earlier one still to do.
    act(mine[1], "start_activity", "plan").await;
    // Third: the first phase done, the next one waits for its checkpoint.
    act(mine[2], "finish_activity", "brief").await;
    act(mine[2], "skip_activity", "plan").await;
    // Fourth: everything done.
    for (action, target) in [
        ("finish_activity", "brief"),
        ("finish_activity", "plan"),
        ("decide_go", "gate"),
        ("finish_activity", "draft"),
        ("finish_activity", "review"),
    ] {
        act(mine[3], action, target).await;
    }
    // Changed after all of them, yet never listed here.
    associate("outsider", not_member).await;
    associate("lead", elsewhere).await;

    let home = |organization: Uuid| {
        let (app, identity) = (&app, &identity);
        async move {
            let listed = request(
                app,
                identity,
                Some("lead"),
                "GET",
                &format!("/spaces/{organization}/home/projects"),
                Value::Null,
            )
            .await;
            assert_eq!(listed.0, 200, "{listed:?}");
            listed.1
        }
    };
    let ids = |listed: &Value| {
        listed
            .as_array()
            .unwrap()
            .iter()
            .map(|p| Uuid::parse_str(p["space_id"].as_str().unwrap()).unwrap())
            .collect::<Vec<_>>()
    };
    let listed = home(org).await;
    assert_eq!(
        ids(&listed),
        [mine[3], mine[2], mine[1], mine[5], mine[4]],
        "{listed}"
    );
    let by_id = |id: Uuid| {
        listed
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["space_id"] == id.to_string())
            .cloned()
            .unwrap()
    };
    let done = by_id(mine[3]);
    assert_eq!(done["status"], "done");
    assert_eq!(done["process_name"], "Bid");
    assert!(done["phase_name"].is_null() && done["phase_index"].is_null());
    assert!(done["activity_name"].is_null() && done["pending_checkpoint_name"].is_null());
    assert_eq!(done["progress"], 1.0);
    let waiting = by_id(mine[2]);
    assert_eq!(waiting["status"], "running");
    assert_eq!(waiting["phase_name"], "Build");
    assert_eq!(waiting["phase_index"], 2);
    assert_eq!(waiting["phase_count"], 2);
    assert_eq!(waiting["activity_name"], "Draft");
    assert_eq!(waiting["pending_checkpoint_name"], "Gate");
    assert_eq!(waiting["progress"], 0.5);
    let started = by_id(mine[1]);
    assert_eq!(started["phase_name"], "Capture");
    assert_eq!(started["phase_index"], 1);
    assert_eq!(started["activity_name"], "Plan");
    assert!(started["pending_checkpoint_name"].is_null());
    let fresh = by_id(mine[5]);
    assert_eq!(fresh["space_name"], format!("project {}", mine[5]));
    assert_eq!(fresh["activity_name"], "Brief");
    assert_eq!(fresh["progress"], 0.0);
    assert!(fresh["changed_at"].is_string());

    // The project changed last comes first; the sixth leaves the list.
    act(mine[0], "start_activity", "brief").await;
    assert_eq!(
        ids(&home(org).await),
        [mine[0], mine[3], mine[2], mine[1], mine[5]]
    );
    // Another organization lists its own projects only.
    assert_eq!(ids(&home(other_org).await), [elsewhere]);
    // A non-member of the organization finds nothing to list.
    let refused = request(
        &app,
        &identity,
        Some("stranger"),
        "GET",
        &format!("/spaces/{org}/home/projects"),
        Value::Null,
    )
    .await;
    assert!(matches!(refused.0, 403 | 404), "{refused:?}");
}
