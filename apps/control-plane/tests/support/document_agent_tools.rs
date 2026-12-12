// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! An agent organizes documents through the native documents MCP: it reads without a
//! card, and each write is the person's approval card calling the Documents routes with
//! their own token, keyed by the tool call; the agent's tool only reads the outcome.
use super::*;
use control_plane::domain::SpaceKind;

/// The key an approval card writes an agent's action with.
fn action_key(session: Uuid, call: &str) -> Uuid {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("fred:agent-action:{session}:{call}").as_bytes(),
    )
}

/// The Documents app, with the fixture pod as the conversation's runtime for drafts.
async fn with_pod(d: &mut Documents, processing: Arc<Processing>) {
    let mut platform = control_plane::agents::PlatformConfig::default();
    platform
        .runtime_catalog_sources
        .push(control_plane::agents::RuntimeCatalogSource {
            runtime_id: "fixture".into(),
            base_url: d._pod.base.clone(),
            public_base_url: None,
            enabled: true,
        });
    d.app = api::router(
        api::AppState {
            history: None,
            agent_catalog: platform,
            pool: d.e.pool.clone(),
            auth: Arc::new(d.identity.auth().await),
            content: Some(d.storage.clone()),
            processing: Some(processing),
            directory: None,
            onboarding: Default::default(),
            lifecycle: Default::default(),
        },
        "/v1",
        &[],
    );
}

/// A conversation of `owner` in `space`, with its agent.
async fn conversation(d: &Documents, owner: &str, space: Uuid) -> Uuid {
    let (session, agent) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'fixture','assistant',$1::text,'{}',$3,$1::text)")
        .bind(agent).bind(space).bind(owner).execute(&d.e.pool).await.unwrap();
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$4,'fixture','Archiviste',1)")
        .bind(session).bind(owner).bind(space).bind(agent).execute(&d.e.pool).await.unwrap();
    session
}

/// One tool call of the native MCP, as the runtime sends it, with its call id in `_meta`.
async fn tool(
    d: &Documents,
    user: &str,
    space: Uuid,
    session: Uuid,
    name: &str,
    arguments: Value,
    call: Option<&str>,
) -> Value {
    let mut params = json!({"name": name, "arguments": arguments});
    if let Some(call) = call {
        params["_meta"] = json!({"fred/tool_call_id": call});
    }
    let request = Request::builder()
        .method("POST")
        .uri(format!(
            "/v1/spaces/{space}/documents/mcp?session_id={session}"
        ))
        .header(
            "authorization",
            format!("Bearer {}", d.identity.token(user)),
        )
        .header("content-type", "application/json")
        .header("host", "control-plane-backend:8222")
        .header("accept", "application/json, text/event-stream")
        .header("mcp-protocol-version", "2025-03-26")
        .body(Body::from(
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":params}).to_string(),
        ))
        .unwrap();
    let (status, body) = json_response(d.app.clone().oneshot(request).await.unwrap()).await;
    assert_eq!(status, 200, "{body}");
    body["result"].clone()
}

/// What the person's approval card does: the folder copy, with their own token.
async fn card_copy(
    d: &Documents,
    user: &str,
    folder: Uuid,
    key: Uuid,
    request: Value,
) -> (u16, Value) {
    json_response(
        d.request(
            user,
            "POST",
            &format!("/folders/{folder}/documents/copies"),
            Body::from(request.to_string()),
            "application/json",
            Some(key),
        )
        .await,
    )
    .await
}

async fn attach(d: &Documents, user: &str, space: Uuid, session: Uuid, name: &str) -> Uuid {
    let body = format!(
        "--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: text/plain\r\n\r\ncompte rendu\r\n--fixture--\r\n"
    );
    let (status, attached) = json_response(
        d.request(
            user,
            "POST",
            &format!("/spaces/{space}/sessions/{session}/attachments"),
            Body::from(body),
            "multipart/form-data; boundary=fixture",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{attached}");
    attached["document_id"].as_str().unwrap().parse().unwrap()
}

async fn provenance(d: &Documents, document: &Value) -> Option<String> {
    let id: Uuid = document.as_str().unwrap().parse().unwrap();
    sqlx::query_scalar("select agent_name from document_upload where id = $1")
        .bind(id)
        .fetch_one(&d.e.pool)
        .await
        .unwrap()
}

// Reads need no card; a write happens only through the person's card, keyed by the
// tool call, records the agent, is numbered on a clash and is processed like an upload.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agents_read_freely_and_write_only_through_the_persons_card() {
    let (mut d, processing) = Box::pin(setup()).await;
    with_pod(&mut d, processing).await;
    let team = d.folder.space_id;
    let session = conversation(&d, "writer", team).await;
    let attachment = attach(&d, "writer", team, session, "cr.txt").await;

    // A read: the top level, whether the person can write, and the conversation's files.
    let top = tool(&d, "writer", team, session, "list_folder", json!({}), None).await;
    let listing = &top["structuredContent"];
    assert_eq!(listing["can_write"], true, "{top}");
    assert_eq!(listing["folders"][0]["name"], "Originals");
    assert_eq!(
        listing["conversation_files"][0]["id"],
        attachment.to_string()
    );
    assert_eq!(listing["conversation_files"][0]["kind"], "attachment");

    // Without the person's card, the tool writes nothing.
    let save = json!({"folder_id": d.folder.id, "document_id": attachment});
    let before = tool(
        &d,
        "writer",
        team,
        session,
        "save_to_folder",
        save.clone(),
        Some("call_1"),
    )
    .await;
    assert_eq!(
        before["structuredContent"]["status"], "not_done",
        "{before}"
    );
    let none: i64 =
        sqlx::query_scalar("select count(*) from document_upload where request_key = $1")
            .bind(action_key(session, "call_1"))
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(none, 0);

    // The card's write must carry the call's own key.
    let card = json!({"source_document_id": attachment, "session_id": session, "tool_call_id": "call_1", "profile": "fast"});
    let (status, refused) =
        card_copy(&d, "writer", d.folder.id, Uuid::new_v4(), card.clone()).await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (422, Some("agent_action_key"))
    );
    let (status, receipt) = card_copy(
        &d,
        "writer",
        d.folder.id,
        action_key(session, "call_1"),
        card,
    )
    .await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(
        provenance(&d, &receipt["document_id"]).await.as_deref(),
        Some("Archiviste")
    );
    let profiles: Vec<String> =
        sqlx::query_scalar("select profile from document_processing where document_id = $1")
            .bind(Uuid::parse_str(receipt["document_id"].as_str().unwrap()).unwrap())
            .fetch_all(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(profiles, ["fast"], "processed like an upload");

    let saved = tool(
        &d,
        "writer",
        team,
        session,
        "save_to_folder",
        save.clone(),
        Some("call_1"),
    )
    .await;
    let outcome = &saved["structuredContent"];
    assert_eq!(outcome["status"], "saved", "{saved}");
    assert_eq!(outcome["document"]["id"], receipt["document_id"]);
    assert_eq!(outcome["folder"]["path"], "Originals");
    assert!(
        outcome["note"].as_str().unwrap().contains("processed"),
        "{saved}"
    );

    // A second save of the same name is numbered, and the agent is told so.
    let (status, second) = card_copy(
        &d,
        "writer",
        d.folder.id,
        action_key(session, "call_2"),
        json!({"source_document_id": attachment, "session_id": session, "tool_call_id": "call_2"}),
    )
    .await;
    assert_eq!((status, second["name"].as_str()), (201, Some("cr (2).txt")));
    let numbered = tool(
        &d,
        "writer",
        team,
        session,
        "save_to_folder",
        save,
        Some("call_2"),
    )
    .await;
    let note = numbered["structuredContent"]["note"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        note.contains("cr (2).txt") && note.contains("new version"),
        "{note}"
    );

    // A person filing their own attachment records no agent.
    let (status, own) = card_copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": attachment, "session_id": session}),
    )
    .await;
    assert_eq!(status, 201, "{own}");
    assert_eq!(provenance(&d, &own["document_id"]).await, None);

    // A draft written in the conversation is exported with the person's bearer.
    let (status, draft) = card_copy(
        &d,
        "writer",
        d.folder.id,
        action_key(session, "call_3"),
        json!({"draft": {"kind": "writable_document", "document_id": "note-1"}, "name": "Compte rendu.md", "session_id": session, "tool_call_id": "call_3"}),
    )
    .await;
    assert_eq!(status, 201, "{draft}");
    assert_eq!(draft["name"], "Compte rendu.md");
    assert_eq!(
        draft["sha256"],
        format!("{:x}", Sha256::digest(b"# Compte rendu\n"))
    );
    let drafted = tool(
        &d,
        "writer",
        team,
        session,
        "save_to_folder",
        json!({"folder_id": d.folder.id, "writable_document_id": "note-1", "name": "Compte rendu.md"}),
        Some("call_3"),
    )
    .await;
    assert_eq!(drafted["structuredContent"]["status"], "saved", "{drafted}");
    assert!(drafted["structuredContent"]["note"].is_null(), "{drafted}");

    // A folder: nothing before the card, then the one the card created.
    let create = json!({"name": "Comptes rendus"});
    let early = tool(
        &d,
        "writer",
        team,
        session,
        "create_folder",
        create.clone(),
        Some("call_4"),
    )
    .await;
    assert_eq!(early["structuredContent"]["status"], "not_done", "{early}");
    let (status, _) = json_response(
        d.request(
            "writer",
            "POST",
            "/folders",
            Body::from(
                json!({"space_id": team, "parent_id": null, "name": "Comptes rendus"}).to_string(),
            ),
            "application/json",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, 201);
    let created = tool(
        &d,
        "writer",
        team,
        session,
        "create_folder",
        create,
        Some("call_4"),
    )
    .await;
    assert_eq!(
        created["structuredContent"]["status"], "created",
        "{created}"
    );
    assert_eq!(
        created["structuredContent"]["folder"]["path"],
        "Comptes rendus"
    );
}

// An agent acts only in its conversation's space, even where the person could copy;
// a read-only person's agent writes nothing.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agents_stay_in_their_conversations_space() {
    let (mut d, processing) = Box::pin(setup()).await;
    with_pod(&mut d, processing).await;
    let team = d.folder.space_id;
    let session = conversation(&d, "writer", team).await;
    let attachment = attach(&d, "writer", team, session, "cr.txt").await;
    let project = control_plane::spaces::create_space(
        &d.e.pool,
        "alice",
        SpaceKind::Project,
        team,
        "Offre".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&d.e, project, Role::Editor, "writer").await;
    let elsewhere = control_plane::spaces::create_folder(
        &d.e.pool,
        "writer",
        project,
        None,
        "Livrables".into(),
    )
    .await
    .unwrap()
    .id;

    // The person may copy there; their agent's card may not.
    let (status, refused) = card_copy(
        &d,
        "writer",
        elsewhere,
        action_key(session, "call_1"),
        json!({"source_document_id": attachment, "session_id": session, "tool_call_id": "call_1"}),
    )
    .await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (422, Some("outside_conversation_space"))
    );
    let (status, _) = card_copy(
        &d,
        "writer",
        elsewhere,
        Uuid::new_v4(),
        json!({"source_document_id": attachment, "session_id": session}),
    )
    .await;
    assert_eq!(status, 201);
    let listed = tool(
        &d,
        "writer",
        team,
        session,
        "list_folder",
        json!({"folder_id": elsewhere}),
        None,
    )
    .await;
    assert_eq!(listed["isError"], true, "{listed}");
    // The conversation binds its space: another space's route refuses it.
    let crossed = tool(
        &d,
        "writer",
        project,
        session,
        "list_folder",
        json!({}),
        None,
    )
    .await;
    assert_eq!(crossed["isError"], true, "{crossed}");

    // A reader's agent lists, but is told it cannot write, and nothing happens.
    let reading = conversation(&d, "reader", team).await;
    let top = tool(&d, "reader", team, reading, "list_folder", json!({}), None).await;
    assert_eq!(top["structuredContent"]["can_write"], false, "{top}");
    let denied = tool(
        &d,
        "reader",
        team,
        reading,
        "create_folder",
        json!({"name": "Archives"}),
        Some("call_1"),
    )
    .await;
    assert_eq!(denied["isError"], true, "{denied}");
    assert!(
        denied["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("only read"),
        "{denied}"
    );
}
