// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
//! Work nested in phases, end to end: its folders and Wiki pages, the element an
//! agent reads, a leaf divided into activities, and the storage of an earlier
//! format brought forward once.
use super::process::apply_body;
use super::support::{IdentityServer, request, request_with_headers};
use control_plane::{
    api::{AppState, routes},
    auth::Authenticator,
    config::Configuration,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use uuid::Uuid;

/// Phase 1 holds a review and a parent activity with two activities of its own; phase
/// 2 has no activity: it is worked on itself, after a checkpoint. The role `review`
/// shares its key with an activity: roles have their own keys.
const NESTED: &str = "schema: 2
key: nested
name: Nested
guidance: Respect the client's vocabulary.
roles:
  - key: lead
    name: Lead
    guidance: Owns the bid.
  - { key: review, name: Reviewer }
phases:
  - key: frame
    name: Frame
    guidance: Frame before writing.
    activities:
      - key: review
        name: Review meeting
        owner: lead
        contributors: [review]
        deliverables: [{ key: minutes, name: Minutes }]
      - key: solution
        name: Solution
        guidance: Start from the reference architecture.
        activities:
          - key: architecture
            name: Architecture
            deliverables: [{ key: archi, name: Architecture file }]
          - key: costing
            name: Costing
            required: false
  - key: submit
    name: Submit
    needs: [go]
    owner: lead
    deliverables: [{ key: receipt, name: Receipt }]
checkpoints:
  - { key: go, name: Go, needs: [frame], by: lead }
";

const MIGRATION_0019: &str = include_str!("../../migrations/0019_process_work.sql");

/// An organization, a team and a project where `editor` writes and `reader` reads.
async fn spaces(pool: &PgPool) -> (Uuid, Uuid, Uuid) {
    control_plane::bootstrap::grant_root(pool, "root")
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
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'editor','member'),($1,'editor','editor'),($1,'reader','member')")
            .bind(id).execute(pool).await.unwrap();
    }
    // The process is laid out in French: the language of who first applies it.
    sqlx::query(
        "insert into users_preferences(user_id, language) values('editor', 'fr')
         on conflict (user_id) do update set language = excluded.language",
    )
    .execute(pool)
    .await
    .unwrap();
    (org, team, project)
}

async fn app(pool: &PgPool, identity: &IdentityServer) -> axum::Router {
    let mut config: Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = identity.realm.clone();
    config.security.m2m = None;
    routes(AppState {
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
    })
}

fn uuid(value: &Value) -> Uuid {
    Uuid::parse_str(value.as_str().unwrap_or_else(|| panic!("no id: {value}"))).unwrap()
}

async fn folder(pool: &PgPool, project: Uuid, id: &Value) -> (String, Option<Uuid>) {
    sqlx::query_as(
        "select name, parent_id from folder where id = $1 and space_id = $2 and deletion_id is null",
    )
    .bind(uuid(id))
    .bind(project)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn page(pool: &PgPool, project: Uuid, id: &Value) -> (String, Option<Uuid>, String) {
    sqlx::query_as(
        "select p.title, p.parent_page_id, r.content_md from wiki_page p
            join wiki_revision r on r.revision_id = p.current_revision_id
         where p.page_id = $1 and p.space_id = $2",
    )
    .bind(uuid(id))
    .bind(project)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Folders numbered depth first, inputs and deliverables in leaves only, a leaf
/// phase's own page and folders, pages opened under their ancestors, the follow-up
/// of a nested leaf, what `read_process_element` gives an agent, and a leaf divided
/// into activities keeping its folders and their documents. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_nested_work_is_laid_out_and_read_by_agents() {
    let pool = super::environment::database::database().await;
    let (org, team, project) = spaces(&pool).await;
    let identity = IdentityServer::start().await;
    let app = app(&pool, &identity).await;
    let call = |actor: &'static str, method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some(actor), method, &path, body).await }
    };
    let instance = format!("/spaces/{project}/process");
    let associated = call(
        "editor",
        "POST",
        instance.clone(),
        json!({"source": {"yaml": NESTED}, "role_assignments": {"lead": ["editor"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");

    // 1, 1.2, 1.2.1: each folder under its parent's; a parent keeps its folder only.
    let work = associated.1["folders"]["work"].clone();
    let frame = &work["frame"];
    assert_eq!(
        folder(&pool, project, &frame["folder_id"]).await,
        ("1 Frame".into(), None)
    );
    let solution = &work["solution"];
    assert_eq!(
        folder(&pool, project, &solution["folder_id"]).await,
        ("1.2 Solution".into(), Some(uuid(&frame["folder_id"])))
    );
    let architecture = &work["architecture"];
    assert_eq!(
        folder(&pool, project, &architecture["folder_id"]).await,
        (
            "1.2.1 Architecture".into(),
            Some(uuid(&solution["folder_id"]))
        )
    );
    for parent in [frame, solution] {
        assert!(parent["inputs_folder_id"].is_null(), "{work}");
        assert!(parent["deliverables_folder_id"].is_null(), "{work}");
    }
    // A leaf phase files its inputs and deliverables like any leaf.
    for leaf in [
        architecture,
        &work["costing"],
        &work["review"],
        &work["submit"],
    ] {
        for (field, name) in [
            ("inputs_folder_id", "Entrants"),
            ("deliverables_folder_id", "Livrables"),
        ] {
            assert_eq!(
                folder(&pool, project, &leaf[field]).await,
                (name.into(), Some(uuid(&leaf["folder_id"])))
            );
        }
    }
    assert_eq!(
        folder(&pool, project, &work["submit"]["folder_id"]).await,
        ("2 Submit".into(), None)
    );

    // Phase pages only at first, the leaf phase's included.
    let pages = associated.1["wiki_pages"].clone();
    let root = uuid(&pages["root_page_id"]);
    assert_eq!(pages["work"].as_object().unwrap().len(), 2, "{pages}");
    let submit_page = page(&pool, project, &pages["work"]["submit"]).await;
    assert_eq!(
        (submit_page.0.as_str(), submit_page.1),
        ("2 Submit", Some(root))
    );
    // Opening a nested leaf's page opens the pages above it, each under its parent.
    let opened = call(
        "editor",
        "POST",
        format!("{instance}/activities/architecture/page"),
        Value::Null,
    )
    .await;
    assert_eq!(opened.0, 200, "{opened:?}");
    let pages = opened.1["wiki_pages"]["work"].clone();
    let solution_page = page(&pool, project, &pages["solution"]).await;
    assert_eq!(
        (solution_page.0.as_str(), solution_page.1),
        ("1.2 Solution", Some(uuid(&pages["frame"])))
    );
    let architecture_page = page(&pool, project, &pages["architecture"]).await;
    assert_eq!(
        (architecture_page.0.as_str(), architecture_page.1),
        ("1.2.1 Architecture", Some(uuid(&pages["solution"])))
    );
    assert!(pages.get("costing").is_none(), "{pages}");

    // Finishing a nested leaf writes its follow-up line on its own page only.
    let finished = call(
        "editor",
        "POST",
        format!("{instance}/actions"),
        json!({"request_id": Uuid::new_v4(), "action": "finish_activity", "target": "architecture",
            "expected_state_revision": opened.1["state_revision"]}),
    )
    .await;
    assert_eq!(finished.0, 200, "{finished:?}");
    let today: String = sqlx::query_scalar(
        "select to_char(clock_timestamp() at time zone 'Europe/Paris', 'DD/MM/YYYY')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        page(&pool, project, &pages["architecture"]).await.2,
        format!(
            "# 1.2.1 Architecture\n\n## Suivi automatique\n\n- Terminée le {today} par editor\n"
        )
    );
    assert!(
        !page(&pool, project, &pages["solution"])
            .await
            .2
            .contains("Terminée"),
    );

    // What an agent reads of one element, in a conversation of the person it acts for.
    let conversation = |owner: &'static str| {
        let pool = pool.clone();
        async move {
            let (session, template) = (Uuid::new_v4(), Uuid::new_v4());
            let agent =
                crate::reviewed_agent(&pool, project, Some(template), "native", owner, json!({}))
                    .await;
            sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$5,'native','Assistant',1)")
                .bind(session).bind(owner).bind(project).bind(agent).bind(template).execute(&pool).await.unwrap();
            session
        }
    };
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let element = |actor: &'static str, session: Uuid, key: &'static str| {
        let app = app.clone();
        let identity = &identity;
        let transport = transport.clone();
        async move {
            let response = request_with_headers(
                &app,
                identity,
                Some(actor),
                "POST",
                &format!("/spaces/{project}/project-process/mcp?session_id={session}"),
                json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                    "params":{"name":"read_process_element","arguments":{"key": key}}}),
                &transport,
            )
            .await;
            assert_eq!(response.0, 200, "{response:?}");
            response.1["result"].clone()
        }
    };
    let editing = conversation("editor").await;
    let reading = conversation("reader").await;
    // A nested activity carries the guidance above it: the process, its phase, then its
    // parent activity, each numbered.
    let read = element("editor", editing, "1.2.1").await;
    let architecture = &read["structuredContent"];
    assert_eq!(architecture["kind"], "activity", "{read:?}");
    assert_eq!(architecture["status"], "done", "{read:?}");
    assert_eq!(
        architecture["within"],
        json!([
            {"level": "process", "name": "Nested", "guidance": "Respect the client's vocabulary."},
            {"level": "phase", "number": "1", "name": "Frame", "guidance": "Frame before writing."},
            {"level": "activity", "number": "1.2", "name": "Solution",
                "guidance": "Start from the reference architecture."},
        ]),
        "{read:?}"
    );
    // Its deliverables folder reads with its full path, as its cards show it, and keeps
    // being found wherever a person moves it.
    assert_eq!(
        architecture["deliverables_folder"]["path"],
        "1 Frame/1.2 Solution/1.2.1 Architecture/Livrables",
        "{read:?}"
    );
    let livrables = uuid(&work["architecture"]["deliverables_folder_id"]);
    sqlx::query("update folder set parent_id = null, path = '/' || id::text || '/' where id = $1")
        .bind(livrables)
        .execute(&pool)
        .await
        .unwrap();
    let read = element("editor", editing, "1.2.1").await;
    assert_eq!(
        read["structuredContent"]["deliverables_folder"]["path"], "Livrables",
        "{read:?}"
    );
    // A parent lists its activities; a leaf phase reads as a phase with its own work.
    let read = element("editor", editing, "solution").await;
    let children: Vec<&str> = read["structuredContent"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .map(|child| child["number"].as_str().unwrap())
        .collect();
    assert_eq!(children, ["1.2.1", "1.2.2"], "{read:?}");
    let read = element("editor", editing, "submit").await;
    assert_eq!(read["structuredContent"]["kind"], "phase", "{read:?}");
    assert_eq!(
        read["structuredContent"]["deliverables"][0]["key"], "receipt",
        "{read:?}"
    );
    // A key is a phase, an activity or a checkpoint before a role; `role:` reads the role.
    let read = element("editor", editing, "review").await;
    assert_eq!(read["structuredContent"]["kind"], "activity", "{read:?}");
    assert_eq!(
        read["structuredContent"]["owner"]["key"], "lead",
        "{read:?}"
    );
    let read = element("editor", editing, "role:review").await;
    let role = &read["structuredContent"];
    assert_eq!(
        (&role["kind"], &role["key"]),
        (&json!("role"), &json!("review")),
        "{read:?}"
    );
    assert_eq!(role["contributes_to"][0]["number"], "1.1", "{read:?}");
    assert_eq!(role["members"], 0, "{read:?}");
    // Without a phase, activity or checkpoint of that key, a bare key reads the role.
    let read = element("editor", editing, "lead").await;
    let lead = &read["structuredContent"];
    assert_eq!(lead["kind"], "role", "{read:?}");
    let owns: Vec<&str> = lead["owns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|work| work["number"].as_str().unwrap())
        .collect();
    assert_eq!(owns, ["1.1", "2"], "{read:?}");
    assert_eq!(lead["decides_at"], json!(["go"]), "{read:?}");
    assert_eq!(
        (&lead["members"], &lead["yours"]),
        (&json!(1), &json!(true))
    );
    // The person a reader's agent acts for holds no role; the members are the same.
    let read = element("reader", reading, "role:lead").await;
    let lead = &read["structuredContent"];
    assert_eq!(
        (&lead["members"], &lead["yours"]),
        (&json!(1), &json!(false)),
        "{read:?}"
    );
    // An unknown element is refused with what exists.
    let read = element("editor", editing, "nothing").await;
    assert_eq!(read["isError"], true, "{read:?}");
    let message = read.to_string();
    for listed in [
        "No element `nothing` in this process.",
        "Phases and activities: 1 frame, 1.1 review, 1.2 solution, 1.2.1 architecture, 1.2.2 costing, 2 submit.",
        "Checkpoints: go.",
        "Roles: lead, review.",
    ] {
        assert!(message.contains(listed), "{listed} in {message}");
    }

    // A leaf finished, with a filed document, gets activities: the person
    // confirms its progress leaving, and its folders stay with their documents.
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0) on conflict do nothing")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    let review = work["review"].clone();
    let minutes = Uuid::new_v4();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'minutes.docx','editor',$4,'source')")
        .bind(minutes).bind(project).bind(uuid(&review["deliverables_folder_id"])).bind(team).execute(&pool).await.unwrap();
    let current = call("editor", "GET", instance.clone(), Value::Null).await;
    let finished = call(
        "editor",
        "POST",
        format!("{instance}/actions"),
        json!({"request_id": Uuid::new_v4(), "action": "finish_activity", "target": "review",
            "expected_state_revision": current.1["state_revision"]}),
    )
    .await;
    assert_eq!(finished.0, 200, "{finished:?}");
    let divided = NESTED.replace(
        "        deliverables: [{ key: minutes, name: Minutes }]\n",
        "        activities:\n          - { key: prepare, name: Prepare, deliverables: [{ key: minutes, name: Minutes }] }\n",
    );
    let saved = call(
        "editor",
        "PUT",
        format!("{instance}/draft"),
        json!({"yaml": divided, "base_revision": finished.1["draft_revision"]}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    let preview = call(
        "editor",
        "POST",
        format!("{instance}/apply/preview"),
        Value::Null,
    )
    .await;
    assert_eq!(preview.0, 200, "{preview:?}");
    let to_confirm: Vec<(&str, &str)> = preview.1["plan"]["to_confirm"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["rule"].as_str().unwrap(), c["target"].as_str().unwrap()))
        .collect();
    assert_eq!(
        to_confirm,
        [("activity_split_with_work", "review")],
        "{preview:?}"
    );
    let applied = call(
        "editor",
        "POST",
        format!("{instance}/apply"),
        apply_body(&preview.1),
    )
    .await;
    assert_eq!(applied.0, 200, "{applied:?}");
    // Shown as the parent it is now, with the new leaf filing on its own.
    let shown = &applied.1["folders"]["work"];
    assert_eq!(shown["review"]["folder_id"], review["folder_id"]);
    assert!(
        shown["review"]["deliverables_folder_id"].is_null(),
        "{shown}"
    );
    assert_eq!(
        folder(&pool, project, &shown["prepare"]["folder_id"]).await,
        ("1.1.1 Prepare".into(), Some(uuid(&review["folder_id"])))
    );
    // Kept, stored and live, with the document filed there.
    let stored: Value = sqlx::query_scalar(
        "select folders -> 'work' -> 'review' from process_instance where space_id = $1",
    )
    .bind(project)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, review, "{stored}");
    let kept: bool = sqlx::query_scalar(
        "select exists(select 1 from document d join folder f on f.id = d.folder_id
            where d.id = $1 and f.id = $2 and d.deletion_id is null and f.deletion_id is null)",
    )
    .bind(minutes)
    .bind(uuid(&review["deliverables_folder_id"]))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(kept);
}

/// Phase 1 prepares a bid: a strategy decided at the kick-off (BKO, which files its
/// minutes), the offer written in two activities, decided at the board review (BBR),
/// then the filing.
const BID: &str = "schema: 2
key: bid
name: Bid
roles:
  - { key: lead, name: Lead }
  - { key: board, name: Board }
phases:
  - key: prepare_bid
    name: Prepare Bid
    guidance: Answer what the client asks.
    owner: lead
    activities:
      - key: response_strategy
        name: Strategy
        deliverables: [{ key: strategy, name: Strategy }]
      - key: write_offer
        name: Offer
        needs: [bko]
        activities:
          - { key: technical, name: Technical, deliverables: [{ key: offer, name: Offer }] }
          - { key: pricing, name: Pricing }
      - key: finalize
        name: Finalize
        needs: [bbr]
        deliverables: [{ key: receipt, name: Receipt }]
    checkpoints:
      - key: bko
        name: BKO
        guidance: Decide whether we bid.
        by: board
        needs: [response_strategy]
        deliverables: [{ key: bko_minutes, name: BKO minutes }]
      - { key: bbr, name: BBR, by: board, needs: [write_offer], requires: [offer] }
";

/// A conversation of `owner` in the project, with an agent bound to it.
async fn conversation(pool: &PgPool, project: Uuid, owner: &str) -> Uuid {
    let (session, template) = (Uuid::new_v4(), Uuid::new_v4());
    let agent =
        crate::reviewed_agent(pool, project, Some(template), "native", owner, json!({})).await;
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$5,'native','Assistant',1)")
        .bind(session).bind(owner).bind(project).bind(agent).bind(template).execute(pool).await.unwrap();
    session
}

/// A project process tool called in a conversation, its structured content returned.
async fn tool(
    app: &axum::Router,
    identity: &IdentityServer,
    actor: &str,
    project: Uuid,
    session: Uuid,
    name: &str,
    arguments: Value,
) -> Value {
    let transport = [
        ("host", "control-plane-backend:8222".into()),
        ("accept", "application/json, text/event-stream".into()),
        ("mcp-protocol-version", "2025-03-26".into()),
    ];
    let response = request_with_headers(
        app,
        identity,
        Some(actor),
        "POST",
        &format!("/spaces/{project}/project-process/mcp?session_id={session}"),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name": name,"arguments": arguments}}),
        &transport,
    )
    .await;
    assert_eq!(response.0, 200, "{response:?}");
    response.1["result"]["structuredContent"].clone()
}

/// Checkpoints between activities, end to end: the work after one is locked until its
/// Go, its decision is recorded by its role like a checkpoint between phases, its
/// minutes are filed in its own folder, and an agent reads it with what holds it and
/// reads the decision before the work it unlocked. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_checkpoints_between_activities_lock_and_are_read_by_agents() {
    let pool = super::environment::database::database().await;
    let (_, _, project) = spaces(&pool).await;
    let identity = IdentityServer::start().await;
    let app = app(&pool, &identity).await;
    let call = |method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some("editor"), method, &path, body).await }
    };
    let instance = format!("/spaces/{project}/process");
    let associated = call(
        "POST",
        instance.clone(),
        json!({"source": {"yaml": BID}, "role_assignments": {"board": ["editor"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    // Its minutes are filed in its own folder, under the decisions.
    let minutes_folder = &associated.1["folders"]["checkpoints"]["bko"];
    assert_eq!(folder(&pool, project, minutes_folder).await.0, "BKO");
    let act = |action: &'static str, target: &'static str, extra: Value| {
        let call = &call;
        let instance = instance.clone();
        async move {
            let current = call("GET", instance.clone(), Value::Null).await;
            let mut body = json!({"request_id": Uuid::new_v4(), "action": action,
                "target": target, "expected_state_revision": current.1["state_revision"]});
            body.as_object_mut()
                .unwrap()
                .extend(extra.as_object().cloned().unwrap_or_default());
            call("POST", format!("{instance}/actions"), body).await
        }
    };
    // The offer waits for the kick-off: the work below it is locked.
    let locked = act("finish_activity", "technical", Value::Null).await;
    assert_eq!(locked.0, 409, "{locked:?}");
    assert!(
        locked
            .1
            .to_string()
            .contains("Activity `write_offer` is locked until checkpoint `bko`"),
        "{locked:?}"
    );
    let decided = act(
        "decide_go_with_conditions",
        "bko",
        json!({"decision": {"decided_on": "2026-12-15", "conditions": "Partner with a local firm."}}),
    )
    .await;
    assert_eq!(decided.0, 200, "{decided:?}");
    let work: Vec<(String, Value)> = decided.1["view"]["work"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| {
            (
                w["number"].as_str().unwrap().to_owned(),
                w["locked_by"].clone(),
            )
        })
        .collect();
    assert!(work.contains(&("1.2.1".into(), json!([]))), "{work:?}");
    assert!(work.contains(&("1.3".into(), json!(["bbr"]))), "{work:?}");
    let finished = act("finish_activity", "technical", Value::Null).await;
    assert_eq!(finished.0, 200, "{finished:?}");

    let session = conversation(&pool, project, "editor").await;
    let read = |name: &'static str, arguments: Value| {
        tool(&app, &identity, "editor", project, session, name, arguments)
    };
    // A checkpoint between activities, with what holds it and its decision.
    let bko = read("read_process_element", json!({"key": "bko"})).await;
    assert_eq!(bko["kind"], "checkpoint", "{bko}");
    assert_eq!(bko["inside"], "1", "{bko}");
    assert_eq!(bko["guidance"], "Decide whether we bid.", "{bko}");
    assert_eq!(bko["within"][0]["level"], "phase", "{bko}");
    assert_eq!(bko["within"][0]["number"], "1", "{bko}");
    assert_eq!(bko["decision"]["outcome"], "go_with_conditions", "{bko}");
    assert_eq!(
        bko["decision"]["conditions"], "Partner with a local firm.",
        "{bko}"
    );
    assert_eq!(bko["deciders"][0]["key"], "board", "{bko}");
    // Work after it reads the decision it comes after, through the work above it.
    let pricing = read("read_process_element", json!({"key": "1.2.2"})).await;
    let before: Vec<(&str, &str)> = pricing["checkpoints_before"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["key"].as_str().unwrap(), c["status"].as_str().unwrap()))
        .collect();
    assert_eq!(before, [("bko", "go_with_conditions")], "{pricing}");
    let finalize = read("read_process_element", json!({"key": "finalize"})).await;
    assert_eq!(finalize["locked_by"], json!(["bbr"]), "{finalize}");
    assert_eq!(finalize["needs"], json!(["bbr"]), "{finalize}");
    // The state lists them inside their phase; none stands between phases.
    let state = read("read_process_state", json!({})).await;
    let inside: Vec<&str> = state["phases"][0]["checkpoints"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["key"].as_str().unwrap())
        .collect();
    assert_eq!(inside, ["bko", "bbr"], "{state}");
    assert!(state.get("checkpoints").is_none(), "{state}");
    assert_eq!(state["roles"][1]["decides"], true, "{state}");
}

/// Instance maps written before nested work (`phases` and `activities`) merge into
/// `work` once, a key shared by both stops the migration instead of losing an entry,
/// and a `context` becomes `guidance` with a new revision for each text it changes,
/// once. Disposable database only.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_storage_from_before_nested_work_moves_forward_once() {
    let pool = super::environment::database::database().await;
    let (_, team, project) = spaces(&pool).await;
    let identity = IdentityServer::start().await;
    let app = app(&pool, &identity).await;
    let call = |method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some("editor"), method, &path, body).await }
    };
    let instance = format!("/spaces/{project}/process");
    let associated = call(
        "POST",
        instance.clone(),
        json!({"source": {"yaml": NESTED}, "role_assignments": {"lead": ["editor"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let work = associated.1["folders"]["work"].clone();
    let pages = associated.1["wiki_pages"].clone();

    // The earlier shape: a phase maps to its folder id, an activity to its folders.
    let old_folders = json!({
        "phases": {"frame": work["frame"]["folder_id"], "submit": work["submit"]["folder_id"]},
        "activities": {"review": work["review"], "solution": work["solution"],
            "architecture": work["architecture"], "costing": work["costing"]},
    });
    let old_pages = json!({
        "root_page_id": pages["root_page_id"],
        "phases": {"frame": pages["work"]["frame"], "submit": pages["work"]["submit"]},
        "activities": {},
    });
    sqlx::query("update process_instance set folders = $2, wiki_pages = $3 where space_id = $1")
        .bind(project)
        .bind(&old_folders)
        .bind(&old_pages)
        .execute(&pool)
        .await
        .unwrap();
    let maps = || {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Value, Value)>(
                "select folders, wiki_pages from process_instance where space_id = $1",
            )
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let migrate = || {
        let pool = pool.clone();
        async move {
            let mut tx = pool.begin().await.unwrap();
            sqlx::raw_sql(MIGRATION_0019).execute(&mut *tx).await?;
            tx.commit().await
        }
    };
    // A phase and an activity mapped under one key: refused, nothing written.
    let mut clashing = old_folders.clone();
    clashing["activities"]["frame"] = work["review"].clone();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("update process_instance set folders = $2 where space_id = $1")
        .bind(project)
        .bind(&clashing)
        .execute(&mut *tx)
        .await
        .unwrap();
    let refused = sqlx::raw_sql(MIGRATION_0019).execute(&mut *tx).await;
    assert!(refused.unwrap_err().to_string().contains("under one key"),);
    tx.rollback().await.unwrap();
    assert_eq!(maps().await, (old_folders, old_pages));

    migrate().await.unwrap();
    let merged = maps().await;
    let phase_only = |key: &str| json!({"folder_id": work[key]["folder_id"]});
    let expected_work = json!({
        "frame": phase_only("frame"),
        // An earlier phase had no inputs or deliverables folder: the next
        // application adds them to the leaf phase it now is.
        "submit": phase_only("submit"),
        "review": work["review"],
        "solution": work["solution"],
        "architecture": work["architecture"],
        "costing": work["costing"],
    });
    assert_eq!(merged.0["work"], expected_work, "{merged:?}");
    assert!(merged.0.get("phases").is_none() && merged.0.get("activities").is_none());
    assert_eq!(
        merged.1,
        json!({"root_page_id": pages["root_page_id"], "work": pages["work"]})
    );
    migrate().await.unwrap();
    assert_eq!(maps().await, merged, "a second run changes nothing");
    // The process still reads, and its next application completes the leaf phase.
    let read = call("GET", instance.clone(), Value::Null).await;
    assert_eq!(read.0, 200, "{read:?}");
    let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
    let applied = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
    assert_eq!(applied.0, 200, "{applied:?}");
    let submit = &applied.1["folders"]["work"]["submit"];
    assert_eq!(submit["folder_id"], work["submit"]["folder_id"], "{submit}");
    assert!(submit["deliverables_folder_id"].is_string(), "{submit}");

    // `context` in an applied text and a team draft becomes `guidance`, comments kept.
    let created = call(
        "POST",
        format!("/spaces/{team}/processes"),
        json!({"yaml": NESTED}),
    )
    .await;
    assert_eq!(created.0, 201, "{created:?}");
    let definition = uuid(&created.1["id"]);
    let older = NESTED.replace(
        "        guidance: Start from the reference architecture.\n",
        "        context: Start from the reference architecture. # kept comment\n",
    );
    sqlx::query("update process_definition set draft_yaml = $2 where id = $1")
        .bind(definition)
        .bind(&older)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("update process_instance set applied_yaml = $2 where space_id = $1")
        .bind(project)
        .bind(&older)
        .execute(&pool)
        .await
        .unwrap();
    let revisions = || {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (i32, i32, String, String, i32, String)>(
                "select i.applied_revision, i.draft_revision, i.applied_yaml, i.draft_yaml,
                        d.draft_revision, d.draft_yaml
                 from process_instance i, process_definition d
                 where i.space_id = $1 and d.id = $2",
            )
            .bind(project)
            .bind(definition)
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
    // The applied text and the team draft changed; the instance's draft did not.
    assert_eq!(
        (after.0, after.1, after.4),
        (before.0 + 1, before.1, before.4 + 1)
    );
    assert_eq!(after.3, before.3);
    for text in [&after.2, &after.5] {
        assert!(
            text.contains("guidance: Start from the reference architecture. # kept comment"),
            "{text}"
        );
        assert!(!text.contains("context:"), "{text}");
    }
    control_plane::process::upgrade::upgrade(&pool)
        .await
        .unwrap();
    assert_eq!(revisions().await, after, "a second start changes nothing");
}

/// Finishing one leaf must retain the page created in the same action for another
/// leaf started by a deposited document; replaying the action creates nothing twice.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_action_preserves_new_pages_with_follow_up() {
    let pool = super::environment::database::database().await;
    let (org, team, project) = spaces(&pool).await;
    let identity = IdentityServer::start().await;
    let app = app(&pool, &identity).await;
    let instance = format!("/spaces/{project}/process");
    let call = |method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some("editor"), method, &path, body).await }
    };
    let associated = call(
        "POST",
        instance.clone(),
        json!({"source": {"yaml": NESTED}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let started = call(
        "POST",
        format!("{instance}/actions"),
        json!({"request_id": Uuid::new_v4(), "action": "start_activity", "target": "review",
            "expected_state_revision": associated.1["state_revision"]}),
    )
    .await;
    assert_eq!(started.0, 200, "{started:?}");
    let review = started.1["wiki_pages"]["work"]["review"].clone();
    sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0)")
        .bind(org).bind(team).execute(&pool).await.unwrap();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'architecture.pdf','editor',$4,'source')")
        .bind(Uuid::new_v4()).bind(project)
        .bind(uuid(&associated.1["folders"]["work"]["architecture"]["deliverables_folder_id"]))
        .bind(team).execute(&pool).await.unwrap();
    let action = json!({"request_id": Uuid::new_v4(), "action": "finish_activity", "target": "review",
        "expected_state_revision": started.1["state_revision"]});
    let finished = call("POST", format!("{instance}/actions"), action.clone()).await;
    assert_eq!(finished.0, 200, "{finished:?}");
    let pages = &finished.1["wiki_pages"]["work"];
    assert_eq!(pages["review"], review);
    assert!(pages["architecture"].is_string(), "{pages}");
    assert_eq!(
        page(&pool, project, &pages["architecture"]).await.1,
        Some(uuid(&pages["solution"]))
    );
    let text = page(&pool, project, &review).await.2;
    assert_eq!(text.matches("Terminée le").count(), 1, "{text}");
    let counts = || async {
        sqlx::query_as::<_, (i64, i64)>(
            "select (select count(*) from wiki_page where space_id = $1),
                    (select count(*) from wiki_revision where space_id = $1)",
        )
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let before = counts().await;
    let replayed = call("POST", format!("{instance}/actions"), action).await;
    assert_eq!(replayed.0, 200, "{replayed:?}");
    assert_eq!(replayed.1["wiki_pages"], finished.1["wiki_pages"]);
    assert_eq!(counts().await, before);
    // Opening the newly mapped page must reuse it, not recover an orphan or add a revision.
    let opened = call(
        "POST",
        format!("{instance}/activities/architecture/page"),
        Value::Null,
    )
    .await;
    assert_eq!(opened.0, 200, "{opened:?}");
    assert_eq!(opened.1["wiki_pages"], finished.1["wiki_pages"]);
    assert_eq!(counts().await, before);
}

/// Distinct checkpoint keys retain distinct folders and documents despite equal
/// human names, including on preview, reapplication and agent reads.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_homonymous_checkpoints_keep_distinct_folders() {
    for reversed in [false, true] {
        let pool = super::environment::database::database().await;
        let (org, team, project) = spaces(&pool).await;
        let identity = IdentityServer::start().await;
        let app = app(&pool, &identity).await;
        let instance = format!("/spaces/{project}/process");
        let call = |method: &'static str, path: String, body: Value| {
            let app = app.clone();
            let identity = &identity;
            async move { request(&app, identity, Some("editor"), method, &path, body).await }
        };
        let yaml = NESTED.replace(
        "  - { key: go, name: Go, needs: [frame], by: lead }",
        "  - { key: go, name: Review, needs: [frame], deliverables: [{key: first_minutes, name: Minutes}] }\n  - { key: other, name: Review, needs: [frame], deliverables: [{key: other_minutes, name: Minutes}] }",
    );
        let associated = call("POST", instance.clone(), json!({"source": {"yaml": yaml}})).await;
        assert_eq!(associated.0, 201, "{associated:?}");
        let folders = associated.1["folders"]["checkpoints"].clone();
        assert_ne!(folders["go"], folders["other"], "{folders}");
        assert_eq!(folder(&pool, project, &folders["go"]).await.0, "Review");
        assert_eq!(
            folder(&pool, project, &folders["other"]).await.0,
            "Review (2)"
        );
        sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'organization_total',100,0,0),($2,'local',100,0,0)")
        .bind(org).bind(team).execute(&pool).await.unwrap();
        let documents = [("go", Uuid::new_v4()), ("other", Uuid::new_v4())];
        for (key, document) in documents {
            sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'minutes.pdf','editor',$4,'source')")
            .bind(document).bind(project).bind(uuid(&folders[key])).bind(team).execute(&pool).await.unwrap();
        }
        // Reordering homonyms must not let the first one claim the other's folder.
        let mut reordered: serde_yaml_ng::Value = serde_yaml_ng::from_str(&yaml).unwrap();
        if reversed {
            reordered["checkpoints"]
                .as_sequence_mut()
                .unwrap()
                .reverse();
        }
        let saved = call(
            "PUT",
            format!("{instance}/draft"),
            json!({"yaml": serde_yaml_ng::to_string(&reordered).unwrap(),
            "base_revision": associated.1["draft_revision"]}),
        )
        .await;
        assert_eq!(saved.0, 200, "{saved:?}");
        let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
        assert_eq!(preview.0, 200, "{preview:?}");
        assert_eq!(preview.1["corpus"]["folders_created"], 0);
        assert_eq!(preview.1["corpus"]["folders_renamed"], 0);
        let applied = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
        assert_eq!(applied.0, 200, "{applied:?}");
        assert_eq!(applied.1["folders"]["checkpoints"], folders);
        let session = conversation(&pool, project, "editor").await;
        let state = tool(
            &app,
            &identity,
            "editor",
            project,
            session,
            "read_process_state",
            json!({}),
        )
        .await;
        for (key, document) in documents {
            let checkpoint = state["checkpoints"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["key"] == key)
                .unwrap();
            let held = &checkpoint["deliverables_folder"];
            assert_eq!(held["id"], folders[key]);
            assert_eq!(
                held["documents"],
                json!([{"id": document, "name": "minutes.pdf"}])
            );
            let element = tool(
                &app,
                &identity,
                "editor",
                project,
                session,
                "read_process_element",
                json!({"key": key}),
            )
            .await;
            assert_eq!(element["deliverables_folder"], *held);
        }

        // Renaming one homonym does not renumber the other, in either YAML order.
        let renamed_checkpoint = reordered["checkpoints"]
            .as_sequence_mut()
            .unwrap()
            .iter_mut()
            .find(|checkpoint| checkpoint["key"].as_str() == Some("go"))
            .unwrap();
        renamed_checkpoint["name"] = serde_yaml_ng::Value::String("Approval".into());
        let saved = call(
            "PUT",
            format!("{instance}/draft"),
            json!({"yaml": serde_yaml_ng::to_string(&reordered).unwrap(),
            "base_revision": applied.1["draft_revision"]}),
        )
        .await;
        assert_eq!(saved.0, 200, "{saved:?}");
        for expected_renames in [1, 0] {
            let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
            assert_eq!(preview.0, 200, "{preview:?}");
            assert_eq!(preview.1["corpus"]["folders_created"], 0);
            assert_eq!(
                preview.1["corpus"]["folders_renamed"], expected_renames,
                "reverse={reversed}: {preview:?}"
            );
            let before = [
                folder(&pool, project, &folders["go"]).await,
                folder(&pool, project, &folders["other"]).await,
            ];
            let applied = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
            assert_eq!(applied.0, 200, "{applied:?}");
            assert_eq!(applied.1["folders"]["checkpoints"], folders);
            let after = [
                folder(&pool, project, &folders["go"]).await,
                folder(&pool, project, &folders["other"]).await,
            ];
            assert_eq!(
                before
                    .iter()
                    .zip(&after)
                    .filter(|(old, new)| old != new)
                    .count(),
                expected_renames,
                "reverse={reversed}"
            );
            assert_eq!(after[0].0, "Approval");
            assert_eq!(after[1].0, "Review (2)");
        }
    }
}

/// Human waiting changes neither revision nor snapshot: roles, corpus and document
/// derived work must each be reviewed again before applying the same draft.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn process_apply_requires_the_reviewed_state_and_consequences() {
    let pool = super::environment::database::database().await;
    let (_, team, project) = spaces(&pool).await;
    let identity = IdentityServer::start().await;
    let app = app(&pool, &identity).await;
    let call = |method: &'static str, path: String, body: Value| {
        let app = app.clone();
        let identity = &identity;
        async move { request(&app, identity, Some("editor"), method, &path, body).await }
    };
    let instance = format!("/spaces/{project}/process");
    let associated = call(
        "POST",
        instance.clone(),
        json!({"source": {"yaml": NESTED}, "role_assignments": {"lead": ["editor"]}}),
    )
    .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let draft = NESTED.replace(
        "          - key: costing\n            name: Costing\n            required: false\n",
        "",
    );
    let saved = call(
        "PUT",
        format!("{instance}/draft"),
        json!({"yaml": draft, "base_revision": associated.1["draft_revision"]}),
    )
    .await;
    assert_eq!(saved.0, 200, "{saved:?}");
    let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
    assert_eq!(preview.0, 200, "{preview:?}");
    let roles = call(
        "PUT",
        format!("{instance}/roles"),
        json!({"role_assignments": {"lead": []}}),
    )
    .await;
    assert_eq!(roles.0, 200, "{roles:?}");
    let refused = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
    assert_eq!(refused.0, 409, "{refused:?}");

    let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
    let frame = uuid(&associated.1["folders"]["work"]["frame"]["folder_id"]);
    sqlx::query("update folder set name = 'Manual title' where id = $1")
        .bind(frame)
        .execute(&pool)
        .await
        .unwrap();
    let refused = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
    assert_eq!(refused.0, 409, "{refused:?}");
    let preview = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
    assert_eq!(preview.0, 200, "{preview:?}");

    // Filing starts work without a process action or a state_revision increment.
    let document = Uuid::new_v4();
    let folder = uuid(&associated.1["folders"]["work"]["costing"]["deliverables_folder_id"]);
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'Cost estimate','editor',$4,'source')")
        .bind(document).bind(project).bind(folder).bind(team).execute(&pool).await.unwrap();
    let refused = call("POST", format!("{instance}/apply"), apply_body(&preview.1)).await;
    assert_eq!(refused.0, 409, "{refused:?}");
    let refreshed = call("POST", format!("{instance}/apply/preview"), Value::Null).await;
    assert_eq!(refreshed.1["state_revision"], preview.1["state_revision"]);
    assert_ne!(refreshed.1["plan"], preview.1["plan"]);
    assert!(
        refreshed.1["plan"]["to_confirm"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["rule"] == "activity_removed_with_work" && c["target"] == "costing")
    );
    let applied = call(
        "POST",
        format!("{instance}/apply"),
        apply_body(&refreshed.1),
    )
    .await;
    assert_eq!(applied.0, 200, "{applied:?}");
    let replay = call(
        "POST",
        format!("{instance}/apply"),
        apply_body(&refreshed.1),
    )
    .await;
    assert_eq!(
        replay.0, 409,
        "a stale application cannot execute twice: {replay:?}"
    );
    let kept: bool = sqlx::query_scalar("select exists(select 1 from document where id = $1 and folder_id = $2 and deletion_id is null)")
        .bind(document).bind(folder).fetch_one(&pool).await.unwrap();
    assert!(kept);
}
