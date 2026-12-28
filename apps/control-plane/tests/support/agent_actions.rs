// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! An agent's write is a proposal (arc42 §3.7): the native tool validates it with the
//! person's rights and stores it, writing no space content; only the conversation's
//! owner accepts or refuses it, with their own token, and Control Plane executes the
//! stored request with that person's current rights. The tool reads the outcome by id.
use super::*;
use control_plane::domain::SpaceKind;

/// An agent's conversation, with the runtime that acts for its owner.
struct Agent {
    d: Documents,
    team: Uuid,
    session: Uuid,
    agent: Uuid,
    /// The runtime's workload token: it may delegate, never decide.
    workload: String,
}

/// The Documents app with the fixture pod as the runtime holding drafts, accepting
/// delegated calls, and a conversation of `writer` in the team.
async fn setup_agent() -> Agent {
    use control_plane::{auth::Authenticator, config::Configuration};
    let (mut d, processing) = Box::pin(setup()).await;
    let mut config: Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = d.identity.realm.clone();
    config.security.m2m = None;
    config.security.delegation.accept_delegated_calls = true;
    config.security.delegation.service_accounts_only = true;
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
            agent_catalog: platform,
            pool: d.e.pool.clone(),
            auth: Arc::new(
                Authenticator::start(config.security().unwrap())
                    .await
                    .unwrap(),
            ),
            content: Some(d.storage.clone()),
            processing: Some(processing),
            directory: None,
            onboarding: Default::default(),
            lifecycle: {
                // Deletions are accepted, as people's are; nothing here purges them.
                let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
                lifecycle.config.enabled = true;
                lifecycle
            },
        },
        "/v1",
        &[],
    );
    let team = d.folder.space_id;
    // Losing Editor can preserve Read; full revocation tests remove both grants.
    crate::grant(&d.e, team, Role::Member, "writer").await;
    let (session, agent) = conversation(&d, "writer", team).await;
    let now = chrono::Utc::now().timestamp();
    let workload = d.identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":d.identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
    Agent {
        d,
        team,
        session,
        agent,
        workload,
    }
}

/// A conversation of `owner` in `space`, run by its agent "Archiviste", which carries
/// `document_organization` and writes documents (`writable_document`), both enabled for
/// the organization.
async fn conversation(d: &Documents, owner: &str, space: Uuid) -> (Uuid, Uuid) {
    let session = Uuid::new_v4();
    for statement in [
        "insert into runtime_catalog (runtime_id, reachable) values ('fixture', true) on conflict do nothing",
        "insert into capability_offer (source_id, capability_id, version, descriptor, advertised)
         values ('fixture', 'document_organization', '1', '{}', true),
                ('fixture', 'writable_document', '1', '{}', true) on conflict do nothing",
    ] {
        sqlx::query(statement).execute(&d.e.pool).await.unwrap();
    }
    sqlx::query("insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,organization_id,capability_source_id,capability_id,updated_by)
         select gen_random_uuid(),true,'all',true,organization_id, 'fixture', capability, 'fixture' from space,
             unnest(array['document_organization', 'writable_document']) capability where id = $1
         on conflict do nothing")
        .bind(space).execute(&d.e.pool).await.unwrap();
    let tuning = json!({"selected_capability_ids": ["document_organization", "writable_document"]});
    let agent = crate::reviewed_agent(&d.e.pool, space, None, "fixture", owner, tuning).await;
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$4,'fixture','Archiviste',1)")
        .bind(session).bind(owner).bind(space).bind(agent).execute(&d.e.pool).await.unwrap();
    (session, agent)
}

/// One call of a native tool, as the runtime sends it for `person`.
struct ToolCall<'a> {
    /// `documents` or `project-process`.
    service: &'a str,
    person: &'a str,
    session: Uuid,
    agent: Uuid,
    space: Uuid,
    /// The runtime's `_meta`: graph task and tool call ids, and the answered proposal.
    meta: Value,
}

impl Agent {
    fn call(&self, task: &str, call: &str) -> ToolCall<'_> {
        ToolCall {
            service: "documents",
            person: "writer",
            session: self.session,
            agent: self.agent,
            space: self.team,
            meta: json!({"fred/graph_task": task, "fred/tool_call_id": call}),
        }
    }

    /// The tool's result: `structuredContent`, or the error text.
    async fn tool(&self, call: &ToolCall<'_>, name: &str, arguments: Value) -> Value {
        let params = json!({"name": name, "arguments": arguments, "_meta": call.meta});
        let request = Request::builder()
            .method("POST")
            .uri(format!(
                "/v1/spaces/{}/{}/mcp?person={}&run=test-run&agent={}&session_id={}",
                call.space, call.service, call.person, call.agent, call.session
            ))
            .header("authorization", format!("Bearer {}", self.workload))
            .header("content-type", "application/json")
            .header("host", "control-plane-backend:8222")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-03-26")
            .body(Body::from(
                json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":params}).to_string(),
            ))
            .unwrap();
        let (status, body) =
            json_response(self.d.app.clone().oneshot(request).await.unwrap()).await;
        assert_eq!(status, 200, "{body}");
        let result = &body["result"];
        if result["isError"] == true {
            json!({"error": result["content"][0]["text"]})
        } else {
            result["structuredContent"].clone()
        }
    }

    /// The same call, after the run resumed on the person's answer to proposal `id`.
    async fn answered(
        &self,
        call: &ToolCall<'_>,
        id: &Value,
        name: &str,
        arguments: Value,
    ) -> Value {
        let mut answered = call.clone();
        answered.meta["fred/agent_action_id"] = id.clone();
        self.tool(&answered, name, arguments).await
    }

    /// The person's card: `GET`, or `acceptance` / `refusal`, with `token`'s rights.
    async fn card(&self, token: &str, id: &Value, decision: Option<&str>) -> (u16, Value) {
        let id = id.as_str().unwrap();
        let (method, path) = match decision {
            Some(decision) => ("POST", format!("/v1/agent-actions/{id}/{decision}")),
            None => ("GET", format!("/v1/agent-actions/{id}")),
        };
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        json_response(self.d.app.clone().oneshot(request).await.unwrap()).await
    }

    fn person(&self, user: &str) -> String {
        self.d.identity.token(user)
    }

    /// A workload token naming `user` as its subject.
    fn acting(&self, user: &str) -> String {
        let now = chrono::Utc::now().timestamp();
        self.d.identity.sign(json!({"sub":user,"preferred_username":user,"iss":self.d.identity.realm,"aud":"app","iat":now,"exp":now+300,"resource_access":{"app":{"roles":["service_agent"]}}}))
    }

    async fn count(&self, sql: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .fetch_one(&self.d.e.pool)
            .await
            .unwrap()
    }
}

impl Clone for ToolCall<'_> {
    fn clone(&self) -> Self {
        Self {
            meta: self.meta.clone(),
            ..*self
        }
    }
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

/// The proposal a call is waiting on.
fn awaiting(outcome: &Value) -> Value {
    assert_eq!(
        outcome["agent_action"]["status"], "awaiting_approval",
        "{outcome}"
    );
    outcome["agent_action"]["id"].clone()
}

/// The upload key Control Plane gives an accepted copy's attempt.
fn upload_key(id: &Value, attempt: i16) -> Uuid {
    Uuid::new_v5(
        &Uuid::NAMESPACE_OID,
        format!("agent-action:{}:{attempt}", id.as_str().unwrap()).as_bytes(),
    )
}

/// What `call` answers, with the security audit events it logged whose name starts
/// with `event`.
async fn audited(
    event: &str,
    call: impl std::future::Future<Output = (u16, Value)>,
) -> (u16, Value, Vec<Value>) {
    use tracing_subscriber::prelude::*;
    let capture = crate::AuditCapture::default();
    // A second live dispatcher keeps a parallel test from disabling the audit callsite.
    let _other = tracing::Dispatch::new(tracing::subscriber::NoSubscriber::default());
    let _thread =
        tracing::subscriber::set_default(tracing_subscriber::registry().with(capture.clone()));
    let (status, body) = call.await;
    let events = capture.0.lock().unwrap();
    let audits = events
        .iter()
        .filter(|e| {
            e["target"] == "fred.security.audit"
                && e["audit_event"]
                    .as_str()
                    .is_some_and(|e| e.starts_with(event))
        })
        .cloned()
        .collect();
    (status, body, audits)
}

/// Moves a proposal's clock back, as days passing would.
async fn age(d: &Documents, id: &Value, days: i32) {
    let mut tx = d.e.pool.begin().await.unwrap();
    sqlx::query("alter table agent_action disable trigger agent_action_lifecycle")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("update agent_action set created_at = created_at - make_interval(days => $2), expires_at = expires_at - make_interval(days => $2), decided_at = decided_at - make_interval(days => $2) where id = $1")
        .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap()).bind(days)
        .execute(&mut *tx).await.unwrap();
    sqlx::query("alter table agent_action enable trigger agent_action_lifecycle")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

// A copy: proposing writes nothing; the person's acceptance copies with their rights and
// records the agent; the tool then reads the outcome; replays are idempotent.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_copy_only_what_the_person_accepts() {
    let a = Box::pin(setup_agent()).await;
    let attachment = attach(&a.d, "writer", a.team, a.session, "cr.txt").await;
    let save = json!({"folder_id": a.d.folder.id, "document_id": attachment});
    let uploads = "select count(*) from document_upload where folder_id is not null";

    // Reads need no card.
    let listed = a.tool(&a.call("x1", "c0"), "list_folder", json!({})).await;
    assert_eq!(listed["can_write"], true, "{listed}");

    // Proposing stores a proposal and nothing else.
    let call = a.call("x1", "c1");
    let id = awaiting(&a.tool(&call, "save_to_folder", save.clone()).await);
    assert_eq!(a.count("select count(*) from agent_action").await, 1);
    assert_eq!(a.count(uploads).await, 0);
    // A replay finds it; other input, or another exchange, is another proposal.
    assert_eq!(
        awaiting(&a.tool(&call, "save_to_folder", save.clone()).await),
        id
    );
    let renamed = json!({"folder_id": a.d.folder.id, "document_id": attachment, "name": "b.txt"});
    let other = awaiting(&a.tool(&call, "save_to_folder", renamed).await);
    let later = awaiting(
        &a.tool(&a.call("x2", "c1"), "save_to_folder", save.clone())
            .await,
    );
    assert!(other != id && later != id && other != later);

    // The card names what it copies, where, and for whom.
    let (status, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(status, 200, "{view}");
    assert_eq!(
        (&view["kind"], &view["status"]),
        (&json!("document.copy"), &json!("proposed"))
    );
    assert_eq!(view["agent_name"], "Archiviste");
    assert_eq!(view["preview"]["source"]["kind"], "attachment");
    assert_eq!(view["preview"]["source"]["name"], "cr.txt");
    assert_eq!(view["preview"]["folder"]["path"], "Originals");
    assert_eq!(view["preview"]["space"]["id"], a.team.to_string());
    assert_eq!(view["preview"]["processed"], true);

    // Only the conversation's owner decides, with their own token: not a workload, even
    // one acting as them.
    let (status, refused) = a.card(&a.acting("writer"), &id, Some("acceptance")).await;
    assert_eq!(status, 403, "{refused}");
    let (status, _) = a.card(&a.person("owner"), &id, Some("acceptance")).await;
    assert_eq!(status, 404);
    let (status, _) = a.card(&a.person("owner"), &id, None).await;
    assert_eq!(status, 404);
    assert_eq!(a.count(uploads).await, 0);

    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(done["result"]["name"], "cr.txt");
    let document: Uuid = done["result"]["document_id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    // Provenance comes from the proposal, named as the agent was then.
    sqlx::query("update agent_instance set display_name = 'Renamed' where agent_instance_id = $1")
        .bind(a.agent)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    let recorded: (Option<Uuid>, Option<Uuid>, Option<String>, String) = sqlx::query_as(
        "select origin_session_id, agent_instance_id, agent_name, actor from document_upload where id = $1",
    )
    .bind(document)
    .fetch_one(&a.d.e.pool)
    .await
    .unwrap();
    assert_eq!(
        recorded,
        (
            Some(a.session),
            Some(a.agent),
            Some("Archiviste".into()),
            "writer".into()
        )
    );
    let profiles: Vec<String> =
        sqlx::query_scalar("select profile from document_processing where document_id = $1")
            .bind(document)
            .fetch_all(&a.d.e.pool)
            .await
            .unwrap();
    assert_eq!(profiles, ["fast"], "processed like an upload");
    let (status, listing) = json_response(
        a.d.request(
            "reader",
            "GET",
            &format!("/spaces/{}/entries?parent_id={}", a.team, a.d.folder.id),
            Body::empty(),
            "",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, 200, "{listing}");
    assert_eq!(listing["agents"][document.to_string()], "Archiviste");

    // Replaying the acceptance answers it again: one copy.
    let (status, again) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &again["result"]), (200, &done["result"]));
    assert_eq!(a.count(uploads).await, 1);

    // The resumed call reads the outcome by id.
    let outcome = a.answered(&call, &id, "save_to_folder", save.clone()).await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert_eq!(outcome["document"]["id"], document.to_string());
    assert_eq!(outcome["folder"]["path"], "Originals");
    assert!(outcome["note"].as_str().unwrap().contains("processed"));
    // Refusing after it was done changes nothing.
    let (status, refused) = a.card(&a.person("writer"), &id, Some("refusal")).await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("agent_action_done"))
    );

    // Refused: nothing is written, and it cannot be accepted any more.
    let (status, view) = a.card(&a.person("writer"), &later, Some("refusal")).await;
    assert_eq!((status, &view["status"]), (200, &json!("refused")));
    let (status, closed) = a
        .card(&a.person("writer"), &later, Some("acceptance"))
        .await;
    assert_eq!(
        (status, closed["code"].as_str()),
        (409, Some("agent_action_closed"))
    );
    let declined = a
        .answered(&a.call("x2", "c1"), &later, "save_to_folder", save.clone())
        .await;
    assert_eq!(declined["status"], "refused", "{declined}");
    assert_eq!(a.count(uploads).await, 1);

    // A name taken when proposed: the card shows the numbered name, and the tool says so.
    let numbered = json!({"folder_id": a.d.folder.id, "document_id": attachment, "name": "cr.txt"});
    let id = awaiting(
        &a.tool(&a.call("x3", "c1"), "save_to_folder", numbered.clone())
            .await,
    );
    let (_, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(view["preview"]["numbered_name"], "cr (2).txt", "{view}");
    let (_, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!(done["result"]["name"], "cr (2).txt", "{done}");
    let note = a
        .answered(&a.call("x3", "c1"), &id, "save_to_folder", numbered)
        .await["note"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        note.contains("cr (2).txt") && note.contains("add_version"),
        "{note}"
    );

    // A written draft is exported from its pod with the person's own bearer.
    let draft = json!({"folder_id": a.d.folder.id, "writable_document_id": "note-1", "name": "Compte rendu.md"});
    let id = awaiting(&a.tool(&a.call("x4", "c1"), "save_to_folder", draft).await);
    let (_, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(view["preview"]["source"]["kind"], "written");
    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    let sha: String = sqlx::query_scalar("select sha256 from document_upload where id = $1")
        .bind(Uuid::parse_str(done["result"]["document_id"].as_str().unwrap()).unwrap())
        .fetch_one(&a.d.e.pool)
        .await
        .unwrap();
    assert_eq!(sha, format!("{:x}", Sha256::digest(b"# Compte rendu\n")));

    // A Word document made from a template, which this agent cannot make: refused
    // before any card, with what to give instead.
    let proposals = a.count("select count(*) from agent_action").await;
    let template =
        json!({"folder_id": a.d.folder.id, "word_template_document": true, "name": "Mémoire.docx"});
    let refused = a
        .tool(&a.call("x5", "c1"), "save_to_folder", template)
        .await;
    let message = refused["error"].as_str().unwrap_or_default();
    assert!(message.contains("writable_document_id"), "{refused}");
    assert_eq!(
        a.count("select count(*) from agent_action").await,
        proposals
    );
}

// A folder is created in the transaction that marks its proposal done; one already
// there is returned without a card, or found by the acceptance.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_create_folders_on_acceptance() {
    let a = Box::pin(setup_agent()).await;
    let folders = "select count(*) from folder where deletion_id is null";
    let before = a.count(folders).await;
    let create = json!({"name": "Comptes rendus", "parent_id": a.d.folder.id});
    let call = a.call("x1", "c1");
    let id = awaiting(&a.tool(&call, "create_folder", create.clone()).await);
    assert_eq!(a.count(folders).await, before);
    let (_, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(
        (&view["preview"]["name"], &view["preview"]["folder"]["path"]),
        (&json!("Comptes rendus"), &json!("Originals"))
    );
    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    assert_eq!(done["result"]["path"], "Originals/Comptes rendus");
    let created: Uuid = done["result"]["folder_id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(
        db::folder(&a.d.e.pool, created).await.unwrap().space_id,
        a.team
    );
    let outcome = a.answered(&call, &id, "create_folder", create).await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert_eq!(outcome["folder"]["id"], created.to_string());

    // Already there when proposed: done, with no proposal and no card.
    let proposals = a.count("select count(*) from agent_action").await;
    let there = a
        .tool(
            &a.call("x1", "c2"),
            "create_folder",
            json!({"name": "Originals"}),
        )
        .await;
    assert_eq!(there["status"], "done", "{there}");
    assert_eq!(there["folder"]["id"], a.d.folder.id.to_string());
    assert_eq!(
        a.count("select count(*) from agent_action").await,
        proposals
    );

    // Created meanwhile by the person: the acceptance runs the person's own creation,
    // which refuses the name, and creates nothing more.
    let id = awaiting(
        &a.tool(
            &a.call("x1", "c3"),
            "create_folder",
            json!({"name": "Archives"}),
        )
        .await,
    );
    let meanwhile = control_plane::spaces::create_folder(
        &a.d.e.pool,
        "writer",
        a.team,
        None,
        "Archives".into(),
        (),
    )
    .await
    .unwrap()
    .id;
    let (_, failed, audits) = audited(
        "agent_action.",
        a.card(&a.person("writer"), &id, Some("acceptance")),
    )
    .await;
    assert_eq!(
        (
            failed["status"].as_str(),
            failed["failure"]["code"].as_str()
        ),
        (Some("failed"), Some("name_conflict")),
        "{failed}"
    );
    // The refused write's rolled-back attempt logs nothing: one attempt, once.
    let audits: Vec<_> = audits
        .iter()
        .map(|e| (e["audit_event"].as_str(), e["attempt"].as_str()))
        .collect();
    assert_eq!(
        audits,
        [
            (Some("agent_action.accepted"), Some("1")),
            (Some("agent_action.failed"), Some("1"))
        ]
    );
    assert_eq!(
        a.count("select count(*) from folder where name = 'Archives' and deletion_id is null")
            .await,
        1
    );
    assert!(!meanwhile.is_nil());
}

// Control Plane validates a call fully before proposing it: an invalid one reaches the
// model as a tool error, with no proposal and no card.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_refuse_invalid_calls_without_a_card() {
    let a = Box::pin(setup_agent()).await;
    let attachment = attach(&a.d, "writer", a.team, a.session, "cr.txt").await;
    let project = control_plane::spaces::create_space(
        &a.d.e.pool,
        "alice",
        SpaceKind::Project,
        a.team,
        "Offre".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    let elsewhere = control_plane::spaces::create_folder(
        &a.d.e.pool,
        "writer",
        project,
        None,
        "Livrables".into(),
        (),
    )
    .await
    .unwrap()
    .id;
    // The capability is checked in the conversation's space, as the runtime admits a turn
    // there: a project that restricts it refuses the team's agent its tools.
    let restricted = Uuid::new_v4();
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,'writer',$2,$3,$3,'fixture','Archiviste',1)")
        .bind(restricted).bind(project).bind(a.agent).execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into space_capability_policy(space_id,source_id,revision,restricted,updated_by) values($1,'fixture',1,true,'alice')")
        .bind(project).execute(&a.d.e.pool).await.unwrap();
    let call = ToolCall {
        session: restricted,
        space: project,
        ..a.call("x0", "c1")
    };
    let refused = a.tool(&call, "list_folder", json!({})).await;
    assert_eq!(refusal(&refused), 422);
    let (status, other) = json_response(
        a.d.request(
            "writer",
            "POST",
            &format!("/folders/{elsewhere}/documents"),
            Body::from("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"offre.txt\"\r\nContent-Type: text/plain\r\n\r\noffre\r\n--fixture--\r\n"),
            "multipart/form-data; boundary=fixture",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{other}");
    // A folder a knowledge base manages.
    let mirrored = control_plane::spaces::create_folder(
        &a.d.e.pool,
        "writer",
        a.team,
        None,
        "Miroir".into(),
        (),
    )
    .await
    .unwrap()
    .id;
    sqlx::query("insert into kb_service(runtime_id,organization_id,issuer,client_id,audience) select 'kb-fixture',organization_id,$2,'kb-worker','app' from space where id=$1").bind(a.team).bind(&a.d.identity.realm).execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into capability_source(source_id,origin,kb_service_id) values('kb-fixture','knowledge_base','kb-fixture')").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('kb-fixture','knowledge-base:test','1','{\"name\":\"Fixture\",\"description\":\"A mirror\"}',true)").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into kb_definition(id,runtime_id,config_schema,logical_name) values('test','kb-fixture','{\"fields\":[]}','test')").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into kb_instance(id,definition_id,space_id,folder_id,config,credential_refs,profile,created_by) values($1,'test',$2,$3,'{}','{}','fast','writer')")
        .bind(Uuid::new_v4()).bind(a.team).bind(mirrored).execute(&a.d.e.pool).await.unwrap();

    let folder = a.d.folder.id;
    for (n, (tool, arguments, expected)) in [
        (
            "save_to_folder",
            json!({"folder_id": Uuid::new_v4(), "document_id": attachment}),
            "No such document or folder",
        ),
        (
            "save_to_folder",
            json!({"folder_id": elsewhere, "document_id": attachment}),
            "No such document or folder",
        ),
        (
            "save_to_folder",
            json!({"folder_id": folder, "document_id": other["document_id"]}),
            "another space",
        ),
        (
            "save_to_folder",
            json!({"folder_id": folder, "document_id": attachment, "workspace_path": "a.txt"}),
            "exactly one source",
        ),
        (
            "save_to_folder",
            json!({"folder_id": folder, "document_id": attachment, "name": "cr.pdf"}),
            "extension",
        ),
        (
            "save_to_folder",
            json!({"folder_id": mirrored, "document_id": attachment}),
            "knowledge base",
        ),
        ("create_folder", json!({"name": "a/b"}), "slashes"),
        (
            "create_folder",
            json!({"name": "Sous", "parent_id": mirrored}),
            "knowledge base",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let refused = a
            .tool(&a.call("x1", &format!("c{n}")), tool, arguments)
            .await;
        assert!(
            refused["error"]
                .as_str()
                .unwrap_or_default()
                .contains(expected),
            "{n}: {refused}"
        );
    }

    // A call the runtime cannot pause on, and a conversation of another agent.
    let mut unpaused = a.call("x1", "c9");
    unpaused.meta = json!({});
    let refused = a
        .tool(&unpaused, "create_folder", json!({"name": "Archives"}))
        .await;
    assert!(
        refused["error"]
            .as_str()
            .unwrap()
            .contains("cannot ask the person"),
        "{refused}"
    );
    let mut impostor = a.call("x1", "c10");
    impostor.agent = Uuid::new_v4();
    let refused = a
        .tool(&impostor, "create_folder", json!({"name": "Archives"}))
        .await;
    assert!(refused["error"].as_str().is_some(), "{refused}");

    // A reader's agent is told it cannot write; no card asks them.
    let (reading, agent) = conversation(&a.d, "reader", a.team).await;
    let denied = a
        .tool(
            &ToolCall {
                service: "documents",
                person: "reader",
                session: reading,
                agent,
                space: a.team,
                meta: json!({"fred/graph_task": "x1", "fred/tool_call_id": "c1"}),
            },
            "create_folder",
            json!({"name": "Archives"}),
        )
        .await;
    // The runtime passes a 403's message on to the model: it is why nothing changed.
    let denied: Value = serde_json::from_str(denied["error"].as_str().unwrap()).unwrap();
    assert_eq!(denied["status"], 403, "{denied}");
    assert!(
        denied["message"].as_str().unwrap().contains("only read"),
        "{denied}"
    );
    assert_eq!(a.count("select count(*) from agent_action").await, 0);

    // The folder routes refuse a workload: an agent's write is only ever a proposal.
    let request = Request::builder()
        .method("POST")
        .uri(format!("/v1/folders/{folder}/documents"))
        .header("authorization", format!("Bearer {}", a.acting("writer")))
        .header("content-type", "multipart/form-data; boundary=fixture")
        .header("idempotency-key", Uuid::new_v4().to_string())
        .body(Body::from("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\nContent-Type: text/plain\r\n\r\na\r\n--fixture--\r\n"))
        .unwrap();
    let (status, refused) = json_response(a.d.app.clone().oneshot(request).await.unwrap()).await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (403, Some("delegated_write_refused")),
        "{refused}"
    );
    // Nor do the document routes: one rule, the `HumanActor` extractor, before any body.
    let document = attach(&a.d, "writer", a.team, a.session, "w.txt").await;
    for (method, uri) in [
        ("PATCH", format!("/v1/documents/{document}")),
        ("DELETE", format!("/v1/documents/{document}")),
        ("PUT", format!("/v1/documents/{document}/folder")),
        ("PUT", format!("/v1/folders/{folder}/parent")),
        ("POST", format!("/v1/documents/{document}/versions")),
        ("POST", format!("/v1/documents/{document}/versions/copies")),
        ("POST", format!("/v1/documents/{document}/processing")),
        ("PUT", format!("/v1/documents/{document}/retrievable")),
    ] {
        let request = Request::builder()
            .method(method)
            .uri(&uri)
            .header("authorization", format!("Bearer {}", a.acting("writer")))
            .header("content-type", "application/json")
            .header("idempotency-key", Uuid::new_v4().to_string())
            .body(Body::from("{}"))
            .unwrap();
        let (status, refused) =
            json_response(a.d.app.clone().oneshot(request).await.unwrap()).await;
        assert_eq!(
            (status, refused["code"].as_str()),
            (403, Some("delegated_write_refused")),
            "{method} {uri}: {refused}"
        );
    }
}

// What happens to a proposal over time: expiry, an undecided run that resumes, rights
// lost then restored, an interrupted copy, and a deleted conversation.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_survive_expiry_rights_and_interruptions() {
    let a = Box::pin(setup_agent()).await;
    let attachment = attach(&a.d, "writer", a.team, a.session, "cr.txt").await;
    let save = json!({"folder_id": a.d.folder.id, "document_id": attachment});
    let writer = a.person("writer");

    // Expired: the card can only close it, and the tool says so.
    let expired = awaiting(
        &a.tool(&a.call("x1", "c1"), "save_to_folder", save.clone())
            .await,
    );
    age(&a.d, &expired, 8).await;
    let (_, view) = a.card(&writer, &expired, None).await;
    assert_eq!(view["status"], "expired", "{view}");
    let (status, refused) = a.card(&writer, &expired, Some("acceptance")).await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("agent_action_expired"))
    );
    let outcome = a
        .tool(&a.call("x1", "c1"), "save_to_folder", save.clone())
        .await;
    assert_eq!(outcome["status"], "expired", "{outcome}");

    // The run resumed with no decision: the proposal closes, and a late accept fails.
    let call = a.call("x2", "c1");
    let id = awaiting(&a.tool(&call, "save_to_folder", save.clone()).await);
    let outcome = a.answered(&call, &id, "save_to_folder", save.clone()).await;
    assert_eq!(outcome["status"], "refused", "{outcome}");
    let (status, closed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(
        (status, closed["code"].as_str()),
        (409, Some("agent_action_closed"))
    );

    // Write lost: the execution fails for good, the card closes on it, and the resumed
    // call reads why.
    let call = a.call("x3", "c1");
    let id = awaiting(&a.tool(&call, "save_to_folder", save.clone()).await);
    sqlx::query(
        "delete from space_role_grant where space_id = $1 and subject = 'writer' and role = 'editor'",
    )
    .bind(a.team)
    .execute(&a.d.e.pool)
    .await
    .unwrap();
    let (status, failed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(status, 200, "{failed}");
    assert_eq!(
        (
            &failed["status"],
            &failed["failure"]["code"],
            &failed["can_retry"]
        ),
        (&json!("failed"), &json!("forbidden"), &json!(false)),
        "{failed}"
    );
    crate::grant(&a.d.e, a.team, Role::Editor, "writer").await;
    let (status, closed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(
        (status, closed["code"].as_str()),
        (409, Some("agent_action_closed"))
    );
    // Closing the card refuses nothing: the final failure stays, with why it failed.
    let (status, kept) = a.card(&writer, &id, Some("refusal")).await;
    assert_eq!(
        (status, &kept["status"], &kept["failure"]["code"]),
        (200, &json!("failed"), &json!("forbidden")),
        "{kept}"
    );
    let outcome = a.answered(&call, &id, "save_to_folder", save.clone()).await;
    assert_eq!(outcome["status"], "failed", "{outcome}");
    assert!(
        outcome["note"].as_str().unwrap().contains("forbidden"),
        "{outcome}"
    );

    // A transient failure keeps the card open: accepting again carries it out.
    let id = awaiting(
        &a.tool(&a.call("x7", "c1"), "save_to_folder", save.clone())
            .await,
    );
    for update in [
        "update agent_action set status = 'executing', attempt = 1, decided_at = clock_timestamp() where id = $1",
        "update agent_action set status = 'failed', error_code = 'processing_active', error_message = 'busy' where id = $1",
    ] {
        sqlx::query(update)
            .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap())
            .execute(&a.d.e.pool)
            .await
            .unwrap();
    }
    let (_, busy) = a.card(&writer, &id, None).await;
    assert_eq!(busy["can_retry"], true, "{busy}");
    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    let attempts: i16 = sqlx::query_scalar("select attempt from agent_action where id = $1")
        .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap())
        .fetch_one(&a.d.e.pool)
        .await
        .unwrap();
    assert_eq!(attempts, 2);
    assert_eq!(
        a.count(
            "select count(*) from document_upload where folder_id is not null and status = 'stored'"
        )
        .await,
        1
    );

    // Interrupted after the copy was stored: the journal settles it.
    let id = awaiting(
        &a.tool(&a.call("x4", "c1"), "save_to_folder", save.clone())
            .await,
    );
    let action = Uuid::parse_str(id.as_str().unwrap()).unwrap();
    sqlx::query("update agent_action set status = 'executing', attempt = 1, decided_at = clock_timestamp() where id = $1")
        .bind(action).execute(&a.d.e.pool).await.unwrap();
    let (_, busy) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(busy["code"], "agent_action_in_progress", "{busy}");
    let (status, receipt) = json_response(
        a.d.request(
            "writer",
            "POST",
            &format!("/folders/{}/documents/copies", a.d.folder.id),
            Body::from(json!({"source_document_id": attachment, "session_id": a.session, "name": "cr.txt", "profile": "fast"}).to_string()),
            "application/json",
            Some(upload_key(&id, 1)),
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{receipt}");
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(view["status"], "done", "{view}");
    assert_eq!(view["result"]["document_id"], receipt["document_id"]);
    // Interrupted before anything was reserved, past the upload lease: failed.
    let id = awaiting(
        &a.tool(&a.call("x5", "c1"), "save_to_folder", save.clone())
            .await,
    );
    sqlx::query("update agent_action set status = 'executing', attempt = 1, decided_at = clock_timestamp() where id = $1")
        .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap()).execute(&a.d.e.pool).await.unwrap();
    age(&a.d, &id, 1).await;
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (&view["status"], &view["failure"]["code"]),
        (&json!("failed"), &json!("interrupted")),
        "{view}"
    );

    // An outage after the copy was reserved fails its upload with the outage's code: the
    // attempt is interrupted, not refused, and accepting again carries it out.
    let id = awaiting(
        &a.tool(&a.call("x8", "c1"), "save_to_folder", save.clone())
            .await,
    );
    let action = Uuid::parse_str(id.as_str().unwrap()).unwrap();
    sqlx::query("update agent_action set status = 'executing', attempt = 1, decided_at = clock_timestamp() where id = $1")
        .bind(action).execute(&a.d.e.pool).await.unwrap();
    let upload = upload_key(&id, 1);
    sqlx::query("insert into document_upload(id,request_key,actor,organization_id,space_id,folder_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,reserved_bytes,kind) select $1,$1,'writer',organization_id,id,$3,id,'cr.txt','text/plain',1,repeat('a',64),$1::text,'pending',now()+interval '1 hour',1,'upload' from space where id = $2")
        .bind(upload).bind(a.team).bind(a.d.folder.id).execute(&a.d.e.pool).await.unwrap();
    sqlx::query("update document_upload set status='failed',completed_at=now(),error_code='storage_unavailable' where id=$1")
        .bind(upload).execute(&a.d.e.pool).await.unwrap();
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["status"],
            &view["failure"]["code"],
            &view["can_retry"]
        ),
        (&json!("failed"), &json!("interrupted"), &json!(true)),
        "{view}"
    );
    let (status, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");

    // Current conversation Read is required even for a historical, completed card.
    let completed = id.clone();
    let pending = awaiting(
        &a.tool(
            &a.call("read-revoked", "c1"),
            "create_folder",
            json!({"name": "Private preview"}),
        )
        .await,
    );
    sqlx::query("delete from space_role_grant where space_id = $1 and subject = 'writer'")
        .bind(a.team)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    for id in [&completed, &pending] {
        for decision in [None, Some("acceptance"), Some("refusal")] {
            let (status, denied) = a.card(&writer, id, decision).await;
            assert_eq!(status, 403, "{decision:?}: {denied}");
        }
    }
    let pending_status: String =
        sqlx::query_scalar("select status::text from agent_action where id = $1")
            .bind(Uuid::parse_str(pending.as_str().unwrap()).unwrap())
            .fetch_one(&a.d.e.pool)
            .await
            .unwrap();
    assert_eq!(
        pending_status, "proposed",
        "denied access changes no action"
    );
    crate::grant(&a.d.e, a.team, Role::Editor, "writer").await;
    crate::grant(&a.d.e, a.team, Role::Member, "writer").await;
    let (status, _) = a.card(&writer, &completed, None).await;
    assert_eq!(status, 200);
    let (_, refused) = a.card(&writer, &pending, Some("refusal")).await;
    assert_eq!(refused["status"], "refused");

    // A deleted conversation decides nothing more; its purge removes its proposals.
    let (session, agent) = conversation(&a.d, "writer", a.team).await;
    let call = ToolCall {
        session,
        agent,
        ..a.call("x6", "c1")
    };
    let id = awaiting(
        &a.tool(&call, "create_folder", json!({"name": "Archives"}))
            .await,
    );
    let completed = awaiting(
        &a.tool(
            &ToolCall {
                meta: json!({"fred/graph_task": "x6", "fred/tool_call_id": "completed"}),
                ..call
            },
            "create_folder",
            json!({"name": "Historical card"}),
        )
        .await,
    );
    let (_, done) = a.card(&writer, &completed, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    let deletion = Uuid::new_v4();
    sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at) select $1,$2,'session',$3,organization_id,'writer',now(),now() from space where id=$3")
        .bind(deletion).bind(session).bind(a.team).execute(&a.d.e.pool).await.unwrap();
    sqlx::query("update session_metadata set deletion_id = $1 where session_id = $2")
        .bind(deletion)
        .bind(session)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    for id in [&id, &completed] {
        for decision in [None, Some("acceptance"), Some("refusal")] {
            let (status, deleted) = a.card(&writer, id, decision).await;
            assert_eq!(status, 404, "{decision:?}: {deleted}");
        }
    }
    sqlx::query("delete from session_metadata where session_id = $1")
        .bind(session)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    let (status, _) = a.card(&writer, &id, None).await;
    assert_eq!(status, 404);
}

// A deliverable link: proposing changes no process; the person's acceptance is their
// process decision, journaled under the proposal's id and checked against the process
// as it is then.
#[tokio::test]
#[ignore = "requires PostgreSQL, Keycloak and MinIO"]
async fn agent_actions_link_deliverables_as_the_persons_decision() {
    let a = Box::pin(setup_agent()).await;
    let pool = &a.d.e.pool;
    let project = control_plane::spaces::create_space(
        pool,
        "alice",
        SpaceKind::Project,
        a.team,
        "Offre".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    crate::grant(&a.d.e, project, Role::Member, "reader").await;
    let (status, associated) = json_response(
        a.d.request(
            "writer",
            "POST",
            &format!("/spaces/{project}/process"),
            Body::from(
                json!({"source": {"yaml": include_str!(
                    "../../../../libs/fred-business-process/examples/reponse-appel-offres.yaml"
                )}, "role_assignments": {"chef_offre": ["writer"]}})
                .to_string(),
            ),
            "application/json",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{associated}");
    let livrables: Uuid = associated["folders"]["work"]["analyser_dce"]["deliverables_folder_id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    // The first is uploaded, so that it can be deleted as the person would.
    let first = put(&a.d, "writer", livrables, "synthese.txt").await;
    let second = Uuid::new_v4();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'synthese-2.pdf','writer',$4,'source')")
        .bind(second).bind(project).bind(livrables).bind(a.team).execute(pool).await.unwrap();
    let (session, agent) = conversation(&a.d, "writer", project).await;
    let call = |id: &'static str| ToolCall {
        service: "project-process",
        person: "writer",
        session,
        agent,
        space: project,
        meta: json!({"fred/graph_task": "x1", "fred/tool_call_id": id}),
    };
    let link = |document: Uuid| json!({"activity": "1.1", "deliverable": "synthese_dce", "document_id": document});
    let events = "select count(*) from process_event where kind = 'deliverable_linked'";

    let proposed = a
        .tool(&call("c1"), "propose_deliverable_link", link(first))
        .await;
    let id = awaiting(&proposed);
    assert_eq!(a.count(events).await, 0, "proposing links nothing");
    let (_, card) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(card["kind"], "process.link_deliverable", "{card}");
    assert_eq!(card["preview"]["name"], "synthese.txt");
    assert_eq!(card["preview"]["link"]["activity_number"], "1.1");
    assert_eq!(card["preview"]["link"]["deliverable_key"], "synthese_dce");
    assert_eq!(card["preview"]["folder"]["id"], livrables.to_string());
    assert_eq!(card["preview"]["link"]["replaces"], Value::Null, "{card}");

    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    // A replay is the same decision: journaled once, under the proposal's id.
    let (status, _) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!(status, 200);
    let journaled: i64 = sqlx::query_scalar(
        "select count(*) from process_event where request_id = $1 and kind = 'deliverable_linked'",
    )
    .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap())
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(journaled, 1);
    let outcome = a
        .answered(&call("c1"), &id, "propose_deliverable_link", link(first))
        .await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert_eq!(outcome["link"]["document"]["name"], "synthese.txt");
    // The model reads that nothing is left to accept, so it cannot report the link as pending.
    assert!(
        outcome["note"]
            .as_str()
            .is_some_and(|note| note.contains("linked to this deliverable now")),
        "{outcome}"
    );
    // A link already there is done, with no card.
    let actions = "select count(*) from agent_action";
    let before = a.count(actions).await;
    let again = a
        .tool(&call("c2"), "propose_deliverable_link", link(first))
        .await;
    assert_eq!(again["status"], "done", "{again}");
    assert_eq!(a.count(actions).await, before);
    // Another document replaces the one linked: its card names what it replaces, as a
    // person would unlink it first.
    let replacing = awaiting(
        &a.tool(&call("c9"), "propose_deliverable_link", link(second))
            .await,
    );
    let (_, card) = a.card(&a.person("writer"), &replacing, None).await;
    assert_eq!(card["preview"]["name"], "synthese-2.pdf");
    assert_eq!(
        card["preview"]["link"]["replaces"], "synthese.txt",
        "{card}"
    );

    // Another accepted card replaces X with Z while this card still offers Y.
    let third = Uuid::new_v4();
    sqlx::query("insert into document(id,space_id,folder_id,name,created_by,quota_owner,purpose) values($1,$2,$3,'third.pdf','writer',$4,'source')")
        .bind(third).bind(project).bind(livrables).bind(a.team).execute(pool).await.unwrap();
    let newer = awaiting(
        &a.tool(
            &call("replace-third"),
            "propose_deliverable_link",
            link(third),
        )
        .await,
    );
    let (_, done) = a
        .card(&a.person("writer"), &newer, Some("acceptance"))
        .await;
    assert_eq!(done["status"], "done", "{done}");
    let (_, stale) = a
        .card(&a.person("writer"), &replacing, Some("acceptance"))
        .await;
    assert_eq!(stale["failure"]["code"], "content_changed", "{stale}");
    let current: String = sqlx::query_scalar("select state->'deliverables'->'synthese_dce'->>'document_id' from process_instance where space_id = $1")
        .bind(project).fetch_one(pool).await.unwrap();
    assert_eq!(current, third.to_string());
    let restore = awaiting(
        &a.tool(
            &call("restore-first"),
            "propose_deliverable_link",
            link(first),
        )
        .await,
    );
    let (_, done) = a
        .card(&a.person("writer"), &restore, Some("acceptance"))
        .await;
    assert_eq!(done["status"], "done", "{done}");

    // What a linked document fills is said wherever it can be deleted: in the person's
    // listing, in the agent's, on the deletion card and in what the model reads after.
    let filled = |deliverables: &Value| {
        (
            deliverables[0]["activity_number"].clone(),
            deliverables[0]["deliverable_key"].clone(),
        )
    };
    let fills = (json!("1.1"), json!("synthese_dce"));
    let unlinked = put(&a.d, "writer", livrables, "notes.txt").await;
    let (status, listing) = json_response(
        a.d.request(
            "reader",
            "GET",
            &format!("/spaces/{project}/entries?parent_id={livrables}"),
            Body::empty(),
            "",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, 200, "{listing}");
    assert_eq!(filled(&listing["deliverables"][first.to_string()]), fills);
    let documents = |id: &'static str| ToolCall {
        service: "documents",
        ..call(id)
    };
    let listed = a
        .tool(
            &documents("c7"),
            "list_folder",
            json!({"folder_id": livrables}),
        )
        .await;
    let entry = |id: Uuid| {
        listed["documents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == id.to_string())
            .cloned()
            .unwrap_or_else(|| panic!("{id} is not listed: {listed}"))
    };
    assert_eq!(filled(&entry(first)["deliverables"]), fills, "{listed}");
    assert_eq!(entry(unlinked)["deliverables"], Value::Null, "{listed}");
    let delete = json!({"document_id": first});
    let deletion = awaiting(
        &a.tool(&documents("c8"), "delete_document", delete.clone())
            .await,
    );
    let (_, card) = a.card(&a.person("writer"), &deletion, None).await;
    assert_eq!(filled(&card["preview"]["deliverables"]), fills, "{card}");
    assert_eq!(
        card["preview"]["deliverables"][0]["deliverable_name"],
        "Synthèse du DCE"
    );
    let (_, done) = a
        .card(&a.person("writer"), &deletion, Some("acceptance"))
        .await;
    assert_eq!(done["status"], "done", "{done}");
    let outcome = a
        .answered(&documents("c8"), &deletion, "delete_document", delete)
        .await;
    assert!(
        outcome["note"]
            .as_str()
            .is_some_and(|note| note.contains("of activity 1.1 it filled is no longer linked")),
        "{outcome}"
    );

    // A deliverable the activity does not expect is named with those it does.
    let unknown = a
        .tool(
            &call("c6"),
            "propose_deliverable_link",
            json!({"activity": "1.1", "deliverable": "missing", "document_id": second}),
        )
        .await;
    assert!(
        unknown["error"].as_str().unwrap().contains("synthese_dce"),
        "{unknown}"
    );
    // A read-only member reads, but proposes no link.
    let (reading, reading_agent) = conversation(&a.d, "reader", project).await;
    let read_only = a
        .tool(
            &ToolCall {
                person: "reader",
                session: reading,
                agent: reading_agent,
                ..call("c3")
            },
            "propose_deliverable_link",
            link(second),
        )
        .await;
    assert!(
        read_only["error"].as_str().unwrap().contains("read-only"),
        "{read_only}"
    );

    // The process refuses the link once its document is deleted: at acceptance, the
    // card fails and says why; when proposed, the tool says why and asks nothing.
    let later = awaiting(
        &a.tool(&call("c4"), "propose_deliverable_link", link(second))
            .await,
    );
    let deletion = Uuid::new_v4();
    sqlx::query("insert into deletion(id,target_id,target_kind,target_parent_id,organization_id,actor_subject,requested_at,due_at) select $1,$2,'document',$3,organization_id,'writer',now(),now() from space where id=$3")
        .bind(deletion).bind(second).bind(project).execute(pool).await.unwrap();
    sqlx::query(
        "update document set deletion_id = $2, purge_after = clock_timestamp() where id = $1",
    )
    .bind(second)
    .bind(deletion)
    .execute(pool)
    .await
    .unwrap();
    let (status, failed) = a
        .card(&a.person("writer"), &later, Some("acceptance"))
        .await;
    assert_eq!(
        (status, &failed["status"]),
        (200, &json!("failed")),
        "{failed}"
    );
    assert_eq!(failed["failure"]["code"], "process_refused");
    assert!(
        failed["failure"]["message"]
            .as_str()
            .unwrap()
            .contains("not a document of this project"),
        "{failed}"
    );
    assert_eq!(a.count(events).await, 3);
    let outcome = a
        .answered(
            &call("c4"),
            &later,
            "propose_deliverable_link",
            link(second),
        )
        .await;
    assert_eq!(outcome["status"], "failed", "{outcome}");
    let before = a.count(actions).await;
    let gone = a
        .tool(&call("c5"), "propose_deliverable_link", link(second))
        .await;
    assert!(
        gone["error"]
            .as_str()
            .unwrap()
            .contains("not a document of the project"),
        "{gone}"
    );
    assert_eq!(a.count(actions).await, before);
}

// The resumed call reads its proposal by id, whatever ids the resumed run gives it; an
// acceptance is idempotent, bounded and concurrent-safe; a copy is never reported
// interrupted while its source is still being read.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_are_read_by_id_and_executed_once() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let actions = "select count(*) from agent_action";

    // Read by id: a resumed run with other ids reads the accepted proposal, proposes
    // nothing more, and another call's input is not read through it.
    let create = json!({"name": "Rapports"});
    let id = awaiting(
        &a.tool(&a.call("t1", "c1"), "create_folder", create.clone())
            .await,
    );
    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    let replayed = a
        .tool(&a.call("t1", "c1"), "create_folder", create.clone())
        .await;
    assert_eq!(replayed["status"], "done", "{replayed}");
    let outcome = a
        .answered(&a.call("t9", "c9"), &id, "create_folder", create.clone())
        .await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert_eq!(outcome["folder"]["id"], done["result"]["folder_id"]);
    let other = a
        .answered(
            &a.call("t1", "c1"),
            &id,
            "create_folder",
            json!({"name": "Autre"}),
        )
        .await;
    assert!(
        other["error"].as_str().unwrap().contains("no proposal"),
        "{other}"
    );
    assert_eq!(a.count(actions).await, 1);

    // Two acceptances at once: one folder, and both read done.
    let id = awaiting(
        &a.tool(
            &a.call("t2", "c1"),
            "create_folder",
            json!({"name": "Offres"}),
        )
        .await,
    );
    let (first, second) = tokio::join!(
        a.card(&writer, &id, Some("acceptance")),
        a.card(&writer, &id, Some("acceptance"))
    );
    assert_eq!(
        (first.0, &first.1["status"]),
        (200, &json!("done")),
        "{}",
        first.1
    );
    assert_eq!(
        (second.0, &second.1["result"]),
        (200, &first.1["result"]),
        "{}",
        second.1
    );
    assert_eq!(
        a.count("select count(*) from folder where name = 'Offres' and deletion_id is null")
            .await,
        1
    );

    // A proposal tried too many times is closed, even after a transient failure.
    let id = awaiting(
        &a.tool(&a.call("t3", "c1"), "create_folder", json!({"name": "Bis"}))
            .await,
    );
    let mut tx = a.d.e.pool.begin().await.unwrap();
    sqlx::query("alter table agent_action disable trigger agent_action_lifecycle")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("update agent_action set status = 'failed', attempt = 20, decided_at = clock_timestamp(), error_code = 'interrupted' where id = $1")
        .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap()).execute(&mut *tx).await.unwrap();
    sqlx::query("alter table agent_action enable trigger agent_action_lifecycle")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(view["can_retry"], false, "{view}");
    let (status, tried) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(
        (status, tried["code"].as_str()),
        (409, Some("agent_action_closed")),
        "{tried}"
    );

    // A folder too deep for a subfolder is refused when proposed: no card.
    let mut parent = None;
    for level in 0..15 {
        parent = Some(
            control_plane::spaces::create_folder(
                &a.d.e.pool,
                "writer",
                a.team,
                parent,
                format!("N{level}"),
                (),
            )
            .await
            .unwrap()
            .id,
        );
    }
    let before = a.count(actions).await;
    let deep = a
        .tool(
            &a.call("t4", "c1"),
            "create_folder",
            json!({"name": "Trop", "parent_id": parent}),
        )
        .await;
    assert!(
        deep["error"].as_str().unwrap().contains("15 folder levels"),
        "{deep}"
    );
    assert_eq!(a.count(actions).await, before);

    // Folder rename and deletion refuse a workload acting as the person.
    for method in ["PATCH", "DELETE"] {
        let request = Request::builder()
            .method(method)
            .uri(format!("/v1/folders/{}", a.d.folder.id))
            .header("authorization", format!("Bearer {}", a.acting("writer")))
            .header("content-type", "application/json")
            .body(Body::from(json!({"name": "Renamed"}).to_string()))
            .unwrap();
        let (status, refused) =
            json_response(a.d.app.clone().oneshot(request).await.unwrap()).await;
        assert_eq!(
            (status, refused["code"].as_str()),
            (403, Some("delegated_write_refused")),
            "{method}: {refused}"
        );
    }

    // A draft never written in the conversation: the acceptance fails for good, and the
    // resumed call reads that it must be written first.
    let missing = json!({"folder_id": a.d.folder.id, "writable_document_id": "missing"});
    let call = a.call("t7", "c1");
    let id = awaiting(&a.tool(&call, "save_to_folder", missing.clone()).await);
    let (_, failed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(
        (
            &failed["status"],
            &failed["failure"]["code"],
            &failed["can_retry"]
        ),
        (&json!("failed"), &json!("draft_not_found"), &json!(false)),
        "{failed}"
    );
    let outcome = a
        .answered(&call, &id, "save_to_folder", missing.clone())
        .await;
    assert_eq!(outcome["status"], "failed", "{outcome}");
    assert!(
        outcome["note"].as_str().unwrap().contains("write it first"),
        "{outcome}"
    );
    // A person who can no longer write reads that, not why the draft was not exported.
    let id = awaiting(&a.tool(&a.call("t8", "c1"), "save_to_folder", missing).await);
    sqlx::query(
        "delete from space_role_grant where space_id = $1 and subject = 'writer' and role = 'editor'",
    )
    .bind(a.team)
    .execute(&a.d.e.pool)
    .await
    .unwrap();
    let (_, failed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(failed["failure"]["code"], "forbidden", "{failed}");
    crate::grant(&a.d.e, a.team, Role::Editor, "writer").await;

    // A draft whose export is slow: executing while it runs, never interrupted, and the
    // transfer deadline ends it as a failure the person can retry.
    let slow = json!({"folder_id": a.d.folder.id, "writable_document_id": "slow"});
    let id = awaiting(&a.tool(&a.call("t5", "c1"), "save_to_folder", slow).await);
    let accepting = a.card(&writer, &id, Some("acceptance"));
    let reading = async {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        a.card(&writer, &id, None).await
    };
    let ((_, failed), (_, running)) = tokio::join!(accepting, reading);
    assert_eq!(running["status"], "executing", "{running}");
    assert_eq!(
        (
            &failed["status"],
            &failed["failure"]["code"],
            &failed["can_retry"]
        ),
        (&json!("failed"), &json!("upload_timeout"), &json!(true)),
        "{failed}"
    );

    // A reservation delayed past the upload lease: the read meanwhile fails the attempt,
    // and the late reservation, serialized with it on the proposal's row, stores nothing.
    let late = json!({"folder_id": a.d.folder.id, "writable_document_id": "late"});
    let id = awaiting(&a.tool(&a.call("t6", "c1"), "save_to_folder", late).await);
    let accepting = a.card(&writer, &id, Some("acceptance"));
    let reading = async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        age(&a.d, &id, 1).await;
        a.card(&writer, &id, None).await
    };
    let ((_, accepted), (_, read)) = tokio::join!(accepting, reading);
    for view in [&read, &accepted] {
        assert_eq!(
            (&view["status"], &view["failure"]["code"]),
            (&json!("failed"), &json!("interrupted")),
            "{view}"
        );
    }
    assert_eq!(
        a.count(&format!(
            "select count(*) from document_upload where request_key = '{}'",
            upload_key(&id, 1)
        ))
        .await,
        0,
        "the late reservation stores nothing"
    );
}

// A version: proposing writes nothing and freezes the version it replaces; the person's
// acceptance adds it with their rights under the document's identity and records the
// agent; a refusal, or a document changed since, writes nothing.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_add_a_version_only_when_the_person_accepts() {
    let a = Box::pin(setup_agent()).await;
    let attachment = attach(&a.d, "writer", a.team, a.session, "cr.txt").await;
    let (status, uploaded) =
        a.d.upload("writer", "cr.txt", b"premier jet", Uuid::new_v4(), None)
            .await;
    assert_eq!(status, 201, "{uploaded}");
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    let version = json!({"document_id": document, "source_document_id": attachment});
    let versions = format!(
        "select count(*) from document_upload where target_document_id = '{document}' and expected_content_id is not null"
    );

    let call = a.call("v1", "c1");
    let id = awaiting(&a.tool(&call, "add_version", version.clone()).await);
    assert_eq!(a.count(&versions).await, 0, "proposing writes nothing");
    let (status, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["kind"], "document.version");
    assert_eq!(view["preview"]["name"], "cr.txt");
    assert_eq!(view["preview"]["folder"]["path"], "Originals");
    assert_eq!(view["preview"]["source"]["kind"], "attachment");
    assert_eq!(view["preview"]["processed"], false);

    // Another version being stored holds this one: no card, the proposal runs the
    // reservation's checks, and the model reads to propose it again later.
    let pending = Uuid::new_v4();
    sqlx::query(
        "insert into document_upload(id,request_key,actor,organization_id,space_id,folder_id,
            quota_owner,name,mime,size,sha256,object_key,status,expires_at,target_document_id,
            expected_content_id,purpose,reserved_bytes,kind)
         select gen_random_uuid(),$2,u.actor,u.organization_id,u.space_id,
            u.folder_id,u.quota_owner,u.name,u.mime,u.size,u.sha256,u.object_key || '.next',
            'pending',now()+interval '1 hour',d.id,d.current_content_id,'source',0,'upload'
         from document d join document_upload u on u.content_id = d.current_content_id
         where d.id = $1",
    )
    .bind(document)
    .bind(pending)
    .execute(&a.d.e.pool)
    .await
    .unwrap();
    let busy = a
        .tool(&a.call("v9", "c1"), "add_version", version.clone())
        .await;
    assert_eq!(refusal(&busy), 409);
    assert!(
        busy["error"]
            .as_str()
            .is_some_and(|e| e.contains("propose this version again in a later message")),
        "{busy}"
    );
    assert_eq!(a.count("select count(*) from agent_action").await, 1);
    sqlx::query("delete from document_upload where request_key=$1")
        .bind(pending)
        .execute(&a.d.e.pool)
        .await
        .unwrap();

    // Refused: nothing is written.
    let refused = awaiting(
        &a.tool(&a.call("v2", "c1"), "add_version", version.clone())
            .await,
    );
    let (status, view) = a.card(&a.person("writer"), &refused, Some("refusal")).await;
    assert_eq!((status, &view["status"]), (200, &json!("refused")));
    assert_eq!(a.count(&versions).await, 0);

    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    assert_eq!(done["result"]["document_id"], document.to_string());
    let (current, agent, actor): (String, Option<String>, String) = sqlx::query_as(
        "select c.sha256, u.agent_name, u.actor from document d
         join document_content c on c.id = d.current_content_id
         join document_upload u on u.content_id = c.id where d.id = $1",
    )
    .bind(document)
    .fetch_one(&a.d.e.pool)
    .await
    .unwrap();
    assert_eq!(
        (current, agent, actor),
        (
            format!("{:x}", Sha256::digest(b"compte rendu")),
            Some("Archiviste".into()),
            "writer".into()
        )
    );
    let (status, listed) =
        a.d.json(
            "writer",
            "GET",
            &format!("/documents/{document}/versions"),
            Value::Null,
        )
        .await;
    assert_eq!(status, 200, "{listed}");
    assert_eq!(listed[0]["agent_name"], "Archiviste", "{listed}");
    assert_eq!(listed.as_array().unwrap().len(), 2);
    let outcome = a.answered(&call, &id, "add_version", version.clone()).await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert_eq!(outcome["document"]["id"], document.to_string());

    // Proposed on a version the person replaced since: the acceptance fails, writing nothing.
    let stale = awaiting(
        &a.tool(&a.call("v3", "c1"), "add_version", version.clone())
            .await,
    );
    let (status, _) =
        super::document_versions::add(&a.d, "writer", document, "cr.txt", b"v3").await;
    assert_eq!(status, 201);
    let before = a.count(&versions).await;
    let (status, failed) = a
        .card(&a.person("writer"), &stale, Some("acceptance"))
        .await;
    assert_eq!(
        (status, &failed["status"], &failed["failure"]["code"]),
        (200, &json!("failed"), &json!("content_changed")),
        "{failed}"
    );
    assert_eq!(
        failed["can_retry"], false,
        "it would fail the same way: ask the agent again"
    );
    assert_eq!(a.count(&versions).await, before);
}

// A document still processing, a copy just saved included, takes a version: the card
// says the version will be processed, proposing leaves the run alone, and accepting
// supersedes it, the version being processed instead. A rename stays refused.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_add_a_version_while_the_document_processes() {
    let a = Box::pin(setup_agent()).await;
    let attachment = attach(&a.d, "writer", a.team, a.session, "cr.txt").await;
    let (status, uploaded) =
        a.d.upload("writer", "cr.txt", b"premier jet", Uuid::new_v4(), None)
            .await;
    assert_eq!(status, 201, "{uploaded}");
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    let (status, started) = json_response(
        a.d.request(
            "writer",
            "POST",
            &format!("/documents/{document}/processing"),
            Body::from(json!({"profile": "fast"}).to_string()),
            "application/json",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await;
    assert_eq!(status, 200, "{started}");
    let run: Uuid = started["id"].as_str().unwrap().parse().unwrap();
    let status_of = format!(
        "select count(*) from document_processing where id = '{run}' and status = 'pending'"
    );

    let renamed = a
        .tool(
            &a.call("r1", "c1"),
            "rename_document",
            json!({"document_id": document, "name": "compte-rendu.txt"}),
        )
        .await;
    assert_eq!(refusal(&renamed), 409);
    assert!(
        renamed["error"]
            .as_str()
            .is_some_and(|e| e.contains("add_version replaces the content being processed")),
        "{renamed}"
    );

    let version = json!({"document_id": document, "source_document_id": attachment});
    let call = a.call("v1", "c1");
    let id = awaiting(&a.tool(&call, "add_version", version.clone()).await);
    let (status, view) = a.card(&a.person("writer"), &id, None).await;
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["preview"]["processed"], true, "{view}");
    assert_eq!(
        a.count(&status_of).await,
        1,
        "proposing leaves the run alone"
    );

    let (status, done) = a.card(&a.person("writer"), &id, Some("acceptance")).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    let (outcome, code): (String, Option<String>) =
        sqlx::query_as("select status, error_code from document_processing where id = $1")
            .bind(run)
            .fetch_one(&a.d.e.pool)
            .await
            .unwrap();
    assert_eq!(
        (outcome.as_str(), code.as_deref()),
        ("failed", Some("superseded"))
    );
    let (processed, current): (String, String) = sqlx::query_as(
        "select c.sha256, current.sha256 from document_processing p
         join document_content c on c.id = p.content_id
         join document d on d.id = p.document_id
         join document_content current on current.id = d.current_content_id
         where p.document_id = $1 and p.status = 'pending'",
    )
    .bind(document)
    .fetch_one(&a.d.e.pool)
    .await
    .unwrap();
    assert_eq!(processed, format!("{:x}", Sha256::digest(b"compte rendu")));
    assert_eq!(
        current,
        format!("{:x}", Sha256::digest(b"premier jet")),
        "the version becomes current when its processing publishes"
    );
}

/// A document `user` adds to `folder`.
async fn put(d: &Documents, user: &str, folder: Uuid, name: &str) -> Uuid {
    let body = format!(
        "--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: text/plain\r\n\r\nnotes\r\n--fixture--\r\n"
    );
    let (status, stored) = json_response(
        d.request(
            user,
            "POST",
            &format!("/folders/{folder}/documents"),
            Body::from(body),
            "multipart/form-data; boundary=fixture",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{stored}");
    stored["document_id"].as_str().unwrap().parse().unwrap()
}

/// A folder `writer` creates in the team.
async fn folder(a: &Agent, parent: Option<Uuid>, name: &str) -> Uuid {
    control_plane::spaces::create_folder(&a.d.e.pool, "writer", a.team, parent, name.into(), ())
        .await
        .unwrap()
        .id
}

/// The tool's error text, or the outcome when it is not one.
/// The HTTP status of a tool's refusal: what the model's tool envelope classifies it by.
fn refusal(outcome: &Value) -> u64 {
    outcome["error"]
        .as_str()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|error| error["status"].as_u64())
        .unwrap_or_else(|| panic!("not a refusal: {outcome}"))
}

// A rename: proposing and refusing write nothing; the person's acceptance renames with
// their rights, through the same rules as the Documents page, once.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_rename_only_what_the_person_accepts() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let originals = a.d.folder.id;
    let document = put(&a.d, "writer", originals, "cr.txt").await;
    let rename = json!({"document_id": document, "name": "Compte rendu.txt"});

    // Proposing takes the shared content guard, never the organization's exclusive
    // lock: a content write in flight neither stalls it nor is stalled by it.
    let (in_flight, _) = control_plane::spaces::authorized_mutation(
        &a.d.e.pool,
        "writer",
        a.team,
        control_plane::domain::Permission::Write,
    )
    .await
    .unwrap();
    let call = a.call("r1", "c1");
    let id = awaiting(&a.tool(&call, "rename_document", rename.clone()).await);
    drop(in_flight);
    assert_eq!(
        db::document(&a.d.e.pool, document).await.unwrap().name,
        "cr.txt",
        "proposing writes nothing"
    );
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(view["kind"], "document.rename");
    assert_eq!(
        (&view["preview"]["name"], &view["preview"]["new_name"]),
        (&json!("cr.txt"), &json!("Compte rendu.txt"))
    );
    assert_eq!(view["preview"]["folder"]["path"], "Originals");

    let refused = awaiting(
        &a.tool(&a.call("r2", "c1"), "rename_document", rename.clone())
            .await,
    );
    let (_, view) = a.card(&writer, &refused, Some("refusal")).await;
    assert_eq!(view["status"], "refused");
    assert_eq!(
        db::document(&a.d.e.pool, document).await.unwrap().name,
        "cr.txt"
    );

    // Only the person decides, with their own token.
    let (status, _) = a.card(&a.acting("writer"), &id, Some("acceptance")).await;
    assert_eq!(status, 403);
    let (status, done, audits) =
        audited("document.renamed", a.card(&writer, &id, Some("acceptance"))).await;
    assert_eq!((status, &done["status"]), (200, &json!("done")), "{done}");
    assert_eq!(
        db::document(&a.d.e.pool, document).await.unwrap().name,
        "Compte rendu.txt"
    );
    // Audited like the person's own rename, with the agent whose card they accepted.
    assert_eq!(audits.len(), 1, "{audits:?}");
    assert_eq!(audits[0]["document_id"], document.to_string());
    assert_eq!(audits[0]["actor_uid"], "writer");
    assert_eq!(audits[0]["agent_instance_id"], format!("Some({})", a.agent));
    let (_, again) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(again["status"], "done", "accepting again answers the same");
    let outcome = a
        .answered(&call, &id, "rename_document", rename.clone())
        .await;
    assert_eq!(
        (&outcome["status"], &outcome["document"]["name"]),
        (&json!("done"), &json!("Compte rendu.txt")),
        "{outcome}"
    );

    // Already named so: done, with no card.
    let proposals = a.count("select count(*) from agent_action").await;
    let there = a.tool(&a.call("r3", "c1"), "rename_document", rename).await;
    assert_eq!(there["status"], "done", "{there}");

    // Invalid when proposed: a taken name, another type, another space, processing.
    let other = put(&a.d, "writer", originals, "autre.txt").await;
    let project = control_plane::spaces::create_space(
        &a.d.e.pool,
        "alice",
        SpaceKind::Project,
        a.team,
        "Offre".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    let elsewhere =
        control_plane::spaces::create_folder(&a.d.e.pool, "writer", project, None, "L".into(), ())
            .await
            .unwrap()
            .id;
    let foreign = put(&a.d, "writer", elsewhere, "offre.txt").await;
    let processing = Uuid::new_v4();
    sqlx::query("insert into document_processing(id,document_id,actor,request_key,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id) select $1,$2,'writer',$1,'fast','fixture-agent-rename','{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=$2")
        .bind(processing).bind(other).execute(&a.d.e.pool).await.unwrap();
    for (n, (arguments, expected)) in [
        (json!({"document_id": document, "name": "autre.txt"}), 409),
        (json!({"document_id": document, "name": "cr.pdf"}), 422),
        (json!({"document_id": foreign, "name": "x.txt"}), 404),
        (json!({"document_id": other, "name": "y.txt"}), 409),
    ]
    .into_iter()
    .enumerate()
    {
        let outcome = a
            .tool(
                &a.call("r4", &format!("c{n}")),
                "rename_document",
                arguments,
            )
            .await;
        assert_eq!(refusal(&outcome), expected, "{n}: {outcome}");
    }
    assert_eq!(
        a.count("select count(*) from agent_action").await,
        proposals
    );

    // A folder: its path, then the same lifecycle.
    let drafts = folder(&a, None, "Brouillons").await;
    let call = a.call("r5", "c1");
    let rename = json!({"folder_id": drafts, "name": "Archives 2026"});
    let id = awaiting(&a.tool(&call, "rename_folder", rename.clone()).await);
    assert_eq!(
        db::folder(&a.d.e.pool, drafts).await.unwrap().name,
        "Brouillons"
    );
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["kind"],
            &view["preview"]["name"],
            &view["preview"]["new_name"],
            &view["preview"]["folder"]["path"]
        ),
        (
            &json!("folder.rename"),
            &json!("Brouillons"),
            &json!("Archives 2026"),
            &json!("")
        )
    );
    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["result"]["path"], "Archives 2026", "{done}");
    assert_eq!(
        db::folder(&a.d.e.pool, drafts).await.unwrap().name,
        "Archives 2026"
    );
    let outcome = a.answered(&call, &id, "rename_folder", rename).await;
    assert_eq!(outcome["folder"]["path"], "Archives 2026", "{outcome}");
    let taken = a
        .tool(
            &a.call("r6", "c1"),
            "rename_folder",
            json!({"folder_id": drafts, "name": "Originals"}),
        )
        .await;
    assert_eq!(refusal(&taken), 409);
    let foreign = a
        .tool(
            &a.call("r6", "c2"),
            "rename_folder",
            json!({"folder_id": elsewhere, "name": "Autre"}),
        )
        .await;
    assert_eq!(refusal(&foreign), 404);
}

// A deletion: always one card per target; proposing and refusing delete nothing; the
// acceptance deletes as the Documents page does, with the space's retention, and only a
// folder holding no document.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_delete_only_what_the_person_accepts() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let originals = a.d.folder.id;
    let document = put(&a.d, "writer", originals, "brouillon.txt").await;
    let deletions = "select count(*) from deletion";
    let delete = json!({"document_id": document});

    let call = a.call("d1", "c1");
    let id = awaiting(&a.tool(&call, "delete_document", delete.clone()).await);
    assert_eq!(a.count(deletions).await, 0, "proposing deletes nothing");
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["kind"],
            &view["preview"]["name"],
            &view["preview"]["folder"]["path"]
        ),
        (
            &json!("document.delete"),
            &json!("brouillon.txt"),
            &json!("Originals")
        )
    );
    let refused = awaiting(
        &a.tool(&a.call("d2", "c1"), "delete_document", delete.clone())
            .await,
    );
    let (_, view) = a.card(&writer, &refused, Some("refusal")).await;
    assert_eq!(view["status"], "refused");
    assert_eq!(a.count(deletions).await, 0);

    // Write lost: nothing is deleted, and that proposal fails for good.
    let lost = awaiting(
        &a.tool(&a.call("d9", "c1"), "delete_document", delete.clone())
            .await,
    );
    sqlx::query(
        "delete from space_role_grant where space_id = $1 and subject = 'writer' and role = 'editor'",
    )
    .bind(a.team)
    .execute(&a.d.e.pool)
    .await
    .unwrap();
    let (_, failed) = a.card(&writer, &lost, Some("acceptance")).await;
    assert_eq!(
        (&failed["failure"]["code"], &failed["can_retry"]),
        (&json!("forbidden"), &json!(false)),
        "{failed}"
    );
    assert_eq!(a.count(deletions).await, 0);
    crate::grant(&a.d.e, a.team, Role::Editor, "writer").await;
    let (_, done, audits) = audited(
        "deletion.accepted",
        a.card(&writer, &id, Some("acceptance")),
    )
    .await;
    assert_eq!(done["status"], "done", "{done}");
    // Audited like the person's own deletion, with the agent whose card they accepted.
    assert_eq!(audits.len(), 1, "{audits:?}");
    assert_eq!(
        (&audits[0]["target_kind"], &audits[0]["document_id"]),
        (&json!("document"), &json!(document.to_string()))
    );
    assert_eq!(audits[0]["agent_instance_id"], format!("Some({})", a.agent));
    let (actor, retained): (String, bool) = sqlx::query_as(
        "select actor_subject, due_at > requested_at from deletion
         where target_id = $1 and target_kind = 'document'",
    )
    .bind(document)
    .fetch_one(&a.d.e.pool)
    .await
    .unwrap();
    assert_eq!((actor.as_str(), retained), ("writer", true));
    assert!(db::document(&a.d.e.pool, document).await.is_err());
    let (_, again) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(again["status"], "done");
    assert_eq!(a.count(deletions).await, 1);
    let outcome = a.answered(&call, &id, "delete_document", delete).await;
    assert_eq!(outcome["status"], "done", "{outcome}");
    assert!(
        outcome["note"].as_str().unwrap().contains("is deleted"),
        "{outcome}"
    );

    // A folder: with its empty subfolders, never with a document in it.
    let old = folder(&a, None, "Ancien").await;
    let year = folder(&a, Some(old), "2025").await;
    let full = folder(&a, None, "Plein").await;
    let kept = folder(&a, Some(full), "Gardé").await;
    put(&a.d, "writer", kept, "garder.txt").await;
    let call = a.call("d3", "c1");
    let id = awaiting(
        &a.tool(&call, "delete_folder", json!({"folder_id": old}))
            .await,
    );
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["kind"],
            &view["preview"]["name"],
            &view["preview"]["subfolders"]
        ),
        (&json!("folder.delete"), &json!("Ancien"), &json!(1))
    );
    assert!(db::folder(&a.d.e.pool, year).await.is_ok());
    let unseen = folder(&a, Some(year), "Unseen").await;
    let (_, failed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(failed["failure"]["code"], "content_changed", "{failed}");
    assert!(db::folder(&a.d.e.pool, unseen).await.is_ok());
    assert!(db::folder(&a.d.e.pool, old).await.is_ok());
    let id = awaiting(
        &a.tool(
            &a.call("d3-refresh", "c1"),
            "delete_folder",
            json!({"folder_id": old}),
        )
        .await,
    );
    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    assert!(db::folder(&a.d.e.pool, old).await.is_err());
    assert!(db::folder(&a.d.e.pool, year).await.is_err());
    let (_, replay) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(replay["status"], "done", "{replay}");

    let proposals = a.count("select count(*) from agent_action").await;
    let holding = a
        .tool(
            &a.call("d4", "c1"),
            "delete_folder",
            json!({"folder_id": full}),
        )
        .await;
    assert_eq!(refusal(&holding), 409);
    // A folder a knowledge base manages.
    let mirrored = folder(&a, None, "Miroir").await;
    sqlx::query("insert into kb_service(runtime_id,organization_id,issuer,client_id,audience) select 'kb-fixture',organization_id,$2,'kb-worker','app' from space where id=$1").bind(a.team).bind(&a.d.identity.realm).execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into capability_source(source_id,origin,kb_service_id) values('kb-fixture','knowledge_base','kb-fixture')").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('kb-fixture','knowledge-base:test','1','{\"name\":\"Fixture\",\"description\":\"A mirror\"}',true)").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into kb_definition(id,runtime_id,config_schema,logical_name) values('test','kb-fixture','{\"fields\":[]}','test')").execute(&a.d.e.pool).await.unwrap();
    sqlx::query("insert into kb_instance(id,definition_id,space_id,folder_id,config,credential_refs,profile,created_by) values($1,'test',$2,$3,'{}','{}','fast','writer')")
        .bind(Uuid::new_v4()).bind(a.team).bind(mirrored).execute(&a.d.e.pool).await.unwrap();
    for (n, (tool, arguments)) in [
        ("delete_folder", json!({"folder_id": mirrored})),
        (
            "rename_folder",
            json!({"folder_id": mirrored, "name": "Autre"}),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let outcome = a
            .tool(&a.call("d5", &format!("c{n}")), tool, arguments)
            .await;
        assert_eq!(refusal(&outcome), 409, "{n}: {outcome}");
    }
    // A reader's agent proposes nothing.
    let (reading, agent) = conversation(&a.d, "reader", a.team).await;
    let denied = a
        .tool(
            &ToolCall {
                person: "reader",
                session: reading,
                agent,
                ..a.call("d6", "c1")
            },
            "delete_folder",
            json!({"folder_id": full}),
        )
        .await;
    assert_eq!(refusal(&denied), 403);
    assert_eq!(
        a.count("select count(*) from agent_action").await,
        proposals
    );

    // A document added meanwhile: the acceptance fails, deleting nothing.
    let emptied = folder(&a, None, "Vide").await;
    let id = awaiting(
        &a.tool(
            &a.call("d7", "c1"),
            "delete_folder",
            json!({"folder_id": emptied}),
        )
        .await,
    );
    put(&a.d, "writer", emptied, "tard.txt").await;
    let (_, failed) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(failed["failure"]["code"], "folder_not_empty", "{failed}");
    assert!(db::folder(&a.d.e.pool, emptied).await.is_ok());
}

// A move: proposing and refusing write nothing; the person's acceptance moves with their
// rights, through the same rules as the Documents page, keeping the document's identity.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_move_only_what_the_person_accepts() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let originals = a.d.folder.id;
    let document = put(&a.d, "writer", originals, "cr.txt").await;
    let archives = folder(&a, None, "Archives").await;
    let placed = || async { db::document(&a.d.e.pool, document).await.unwrap().folder_id };
    let request = json!({"document_id": document, "folder_id": archives});

    let call = a.call("m1", "c1");
    let id = awaiting(&a.tool(&call, "move_document", request.clone()).await);
    assert_eq!(placed().await, Some(originals), "proposing moves nothing");
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["kind"],
            &view["preview"]["name"],
            &view["preview"]["folder"]["path"],
            &view["preview"]["destination"]["path"]
        ),
        (
            &json!("document.move"),
            &json!("cr.txt"),
            &json!("Originals"),
            &json!("Archives")
        )
    );
    let refused = awaiting(
        &a.tool(&a.call("m2", "c1"), "move_document", request.clone())
            .await,
    );
    let (_, view) = a.card(&writer, &refused, Some("refusal")).await;
    assert_eq!(view["status"], "refused");
    assert_eq!(placed().await, Some(originals), "a refusal moves nothing");

    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    assert_eq!(placed().await, Some(archives));
    let outcome = a
        .answered(&call, &id, "move_document", request.clone())
        .await;
    assert_eq!(
        (&outcome["folder"]["path"], &outcome["document"]["id"]),
        (&json!("Archives"), &json!(document)),
        "{outcome}"
    );
    // Already there: done, with no card.
    let proposals = a.count("select count(*) from agent_action").await;
    let there = a.tool(&a.call("m3", "c1"), "move_document", request).await;
    assert_eq!(there["status"], "done", "{there}");

    // Invalid when proposed: a name taken there, a folder of another space, processing.
    put(&a.d, "writer", originals, "cr.txt").await;
    let busy = put(&a.d, "writer", originals, "busy.txt").await;
    sqlx::query("insert into document_processing(id,document_id,actor,request_key,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id) select $1,$2,'writer',$1,'fast','fixture-agent-move','{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=$2")
        .bind(Uuid::new_v4()).bind(busy).execute(&a.d.e.pool).await.unwrap();
    let project = control_plane::spaces::create_space(
        &a.d.e.pool,
        "alice",
        SpaceKind::Project,
        a.team,
        "Offre".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    let elsewhere =
        control_plane::spaces::create_folder(&a.d.e.pool, "writer", project, None, "L".into(), ())
            .await
            .unwrap()
            .id;
    let nested = folder(&a, Some(archives), "2026").await;
    for (n, (tool, arguments, expected)) in [
        (
            "move_document",
            json!({"document_id": document, "folder_id": originals}),
            409,
        ),
        (
            "move_document",
            json!({"document_id": document, "folder_id": elsewhere}),
            404,
        ),
        (
            "move_document",
            json!({"document_id": busy, "folder_id": archives}),
            409,
        ),
        (
            "move_folder",
            json!({"folder_id": archives, "parent_id": nested}),
            422,
        ),
        (
            "move_folder",
            json!({"folder_id": archives, "parent_id": elsewhere}),
            404,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let outcome = a
            .tool(&a.call("m4", &format!("c{n}")), tool, arguments)
            .await;
        assert_eq!(refusal(&outcome), expected, "{n}: {outcome}");
    }
    assert_eq!(
        a.count("select count(*) from agent_action").await,
        proposals
    );

    // A folder: under another, with its content, once accepted.
    let call = a.call("m5", "c1");
    let request = json!({"folder_id": nested, "parent_id": null});
    let id = awaiting(&a.tool(&call, "move_folder", request.clone()).await);
    let (_, view) = a.card(&writer, &id, None).await;
    assert_eq!(
        (
            &view["kind"],
            &view["preview"]["folder"]["path"],
            &view["preview"]["destination"]["path"]
        ),
        (&json!("folder.move"), &json!("Archives"), &json!(""))
    );
    let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
    assert_eq!(done["result"]["path"], "2026", "{done}");
    assert_eq!(
        db::folder(&a.d.e.pool, nested).await.unwrap().parent_id,
        None
    );
}

// What a card names is what the acceptance acts on: a person's change since the
// proposal fails it, writing nothing. A rename or a move names a place and a name; a
// deletion also the version it removes.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_fail_on_what_the_person_changed_since() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let pool = &a.d.e.pool;
    let originals = a.d.folder.id;
    let archives = folder(&a, None, "Archives").await;
    let changed = |n: &str, (status, view): (u16, Value)| {
        assert_eq!(
            (status, &view["status"], &view["failure"]["code"]),
            (200, &json!("failed"), &json!("content_changed")),
            "{n}: {view}"
        );
    };

    // A rename is not pinned to a version: a new one since does not stop it.
    let document = put(&a.d, "writer", originals, "cr.txt").await;
    let rename = awaiting(
        &a.tool(
            &a.call("s1", "c1"),
            "rename_document",
            json!({"document_id": document, "name": "Compte rendu.txt"}),
        )
        .await,
    );
    let (status, _) =
        super::document_versions::add(&a.d, "writer", document, "cr.txt", b"v2").await;
    assert_eq!(status, 201);
    let (_, done) = a.card(&writer, &rename, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");

    // A deletion is: the version it would remove was replaced.
    let delete = awaiting(
        &a.tool(
            &a.call("s2", "c1"),
            "delete_document",
            json!({"document_id": document}),
        )
        .await,
    );
    let (status, _) =
        super::document_versions::add(&a.d, "writer", document, "cr.txt", b"v3").await;
    assert_eq!(status, 201);
    changed("delete", a.card(&writer, &delete, Some("acceptance")).await);
    assert!(
        db::document(pool, document).await.is_ok(),
        "nothing deleted"
    );

    // A move names the document's name: renamed since, it fails.
    let moving = awaiting(
        &a.tool(
            &a.call("s3", "c1"),
            "move_document",
            json!({"document_id": document, "folder_id": archives}),
        )
        .await,
    );
    control_plane::documents::rename::rename(pool, "writer", document, "Bilan.txt", ())
        .await
        .unwrap();
    changed("move", a.card(&writer, &moving, Some("acceptance")).await);
    let placed = db::document(pool, document).await.unwrap().folder_id;
    assert_eq!(placed, Some(originals), "nothing moved");

    // A folder's rename names its parent: moved since, it fails.
    let drafts = folder(&a, None, "Brouillons").await;
    let renaming = awaiting(
        &a.tool(
            &a.call("s4", "c1"),
            "rename_folder",
            json!({"folder_id": drafts, "name": "Notes"}),
        )
        .await,
    );
    control_plane::documents::moves::move_folder(pool, "writer", drafts, Some(archives), ())
        .await
        .unwrap();
    changed(
        "folder rename",
        a.card(&writer, &renaming, Some("acceptance")).await,
    );
    assert_eq!(db::folder(pool, drafts).await.unwrap().name, "Brouillons");

    // A folder's move names its name: renamed since, it fails.
    let moving = awaiting(
        &a.tool(
            &a.call("s5", "c1"),
            "move_folder",
            json!({"folder_id": drafts, "parent_id": null}),
        )
        .await,
    );
    control_plane::spaces::rename_folder(pool, "writer", drafts, "Notes", ())
        .await
        .unwrap();
    changed(
        "folder move",
        a.card(&writer, &moving, Some("acceptance")).await,
    );
    let parent = db::folder(pool, drafts).await.unwrap().parent_id;
    assert_eq!(parent, Some(archives), "nothing moved");
}

// The runtime may name the conversation's drafts (`fred/drafts`): a draft of a kind it
// reports but does not list is refused before any card; a listed one is proposed; a kind
// it does not report is left to the acceptance. A replay reads its proposal unchecked.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_refuse_a_draft_the_runtime_reports_missing() {
    let a = Box::pin(setup_agent()).await;
    let reported = |task: &str, drafts: Value| {
        let mut call = a.call(task, "c1");
        call.meta["fred/drafts"] = drafts;
        call
    };
    let drafts = json!({"writable_document": ["note-1"], "word_template": []});
    let folder = a.d.folder.id;
    let document = put(&a.d, "writer", folder, "notes.md").await;
    for (name, arguments) in [
        (
            "save_to_folder",
            json!({"folder_id": folder, "writable_document_id": "missing"}),
        ),
        (
            "add_version",
            json!({"document_id": document, "writable_document_id": "missing"}),
        ),
    ] {
        let refused = a
            .tool(&reported("m1", drafts.clone()), name, arguments)
            .await;
        assert_eq!(refusal(&refused), 422, "{name}: {refused}");
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains("write it first"),
            "{name}: {refused}"
        );
    }
    assert_eq!(a.count("select count(*) from agent_action").await, 0);

    // A written document's id given as a document of the space's: the agent reads the
    // argument that takes it, not that nothing has this id.
    let written = Uuid::new_v4();
    let listing = json!({"writable_document": [written.to_string()]});
    for (name, arguments) in [
        (
            "save_to_folder",
            json!({"folder_id": folder, "document_id": written}),
        ),
        (
            "add_version",
            json!({"document_id": document, "source_document_id": written}),
        ),
        (
            "add_version",
            json!({"document_id": written, "workspace_path": "out/notes.md"}),
        ),
    ] {
        let refused = a
            .tool(&reported("w1", listing.clone()), name, arguments)
            .await;
        assert_eq!(refusal(&refused), 422, "{name}: {refused}");
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains("as writable_document_id"),
            "{name}: {refused}"
        );
    }
    assert_eq!(a.count("select count(*) from agent_action").await, 0);

    // A listed draft is proposed, and so is a file of the unreported workspace.
    let listed = json!({"folder_id": folder, "writable_document_id": "note-1"});
    let call = reported("p1", drafts.clone());
    let id = awaiting(&a.tool(&call, "save_to_folder", listed.clone()).await);
    let file = json!({"folder_id": folder, "workspace_path": "out/rapport.md"});
    awaiting(
        &a.tool(&reported("p2", drafts), "save_to_folder", file)
            .await,
    );

    // The replay after the pause finds its proposal, whatever the runtime now reports.
    let mut replay = call.clone();
    replay.meta["fred/drafts"] = json!({"writable_document": []});
    assert_eq!(
        awaiting(&a.tool(&replay, "save_to_folder", listed).await),
        id
    );
    assert_eq!(a.count("select count(*) from agent_action").await, 2);
}

/// Acceptance and refusal take the conversation before the proposal, so a person
/// deciding on another tab cannot create a session/action lock cycle.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_accept_and_refuse_lock_the_conversation_first() {
    let a = Box::pin(setup_agent()).await;
    let writer = a.person("writer");
    let pool = &a.d.e.pool;
    let id = awaiting(
        &a.tool(
            &a.call("decisions", "c1"),
            "create_folder",
            json!({"name": "One decision"}),
        )
        .await,
    );
    let mut holder = pool.begin().await.unwrap();
    sqlx::query("select session_id from session_metadata where session_id = $1 for update")
        .bind(a.session)
        .execute(&mut *holder)
        .await
        .unwrap();
    let wait_for = |pattern: &'static str| async move {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let waiting: bool = sqlx::query_scalar(
                    "select exists(select 1 from pg_stat_activity where datname = current_database()
                     and wait_event_type = 'Lock' and query like $1)",
                ).bind(pattern).fetch_one(pool).await.unwrap();
                if waiting {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the decision must reach its conversation lock");
    };
    let acceptance = a.card(&writer, &id, Some("acceptance"));
    let refusal = async {
        wait_for("select exists(select 1 from session_metadata%for share)%").await;
        // Before the fix, acceptance held this proposal while waiting for the
        // conversation. A refusal holding that conversation could then deadlock.
        sqlx::query("select id from agent_action where id = $1 for update nowait")
            .bind(Uuid::parse_str(id.as_str().unwrap()).unwrap())
            .execute(&mut *holder)
            .await
            .expect("acceptance waiting for a conversation must not hold its proposal");
        let release = async {
            wait_for("select session_id from session_metadata%for update%").await;
            holder.commit().await.unwrap();
        };
        let (refused, ()) = tokio::join!(a.card(&writer, &id, Some("refusal")), release);
        refused
    };
    let (accepted, refused) = tokio::join!(acceptance, refusal);
    let created = match (accepted.0, refused.0) {
        (200, 409) => {
            assert_eq!(accepted.1["status"], "done", "{accepted:?}");
            assert_eq!(refused.1["code"], "agent_action_done", "{refused:?}");
            1
        }
        (409, 200) => {
            assert_eq!(accepted.1["code"], "agent_action_closed", "{accepted:?}");
            assert_eq!(refused.1["status"], "refused", "{refused:?}");
            0
        }
        _ => panic!("one decision must finish without deadlock: {accepted:?}; {refused:?}"),
    };
    assert_eq!(
        a.count("select count(*) from folder where name = 'One decision' and deletion_id is null")
            .await,
        created
    );
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn agent_actions_process_change_is_one_reviewed_transaction() {
    let a = Box::pin(setup_agent()).await;
    let project = control_plane::spaces::create_space(
        &a.d.e.pool,
        "alice",
        SpaceKind::Project,
        a.team,
        "Plan".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    let yaml = r#"schema: 2
key: migration
name: Migration
roles:
  - {key: lead, name: Lead}
phases:
  - key: review
    name: Review
    activities:
      - {key: gc01, name: First}
      - {key: gc02, name: Second}
  - {key: launch, name: Launch, needs: [approval]}
checkpoints:
  - {key: approval, name: Approval, needs: [review], by: lead}
"#;
    let (status, associated) = json_response(
        a.d.request(
            "writer",
            "POST",
            &format!("/spaces/{project}/process"),
            Body::from(
                json!({"source":{"yaml":yaml},"role_assignments":{"lead":["writer"]}}).to_string(),
            ),
            "application/json",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{associated}");
    let (session, agent) = conversation(&a.d, "writer", project).await;
    let call = |id: &'static str| ToolCall {
        service: "project-process",
        person: "writer",
        session,
        agent,
        space: project,
        meta: json!({"fred/graph_task":"review","fred/tool_call_id":id}),
    };
    let writer = a.person("writer");
    let read = async || {
        a.tool(
            &call("read"),
            "read_process_state",
            json!({"include_yaml":true}),
        )
        .await
    };
    let before = read().await;
    let propose = "propose_process_change";
    let args = json!({"state_revision":before["state_revision"],
        "operations":[{"op":"add","path":"phases.review.activities","value":{"key":"gc03","name":"Third","needs":["gc02"]}}],
        "actions":[{"action":"finish_activity","target":"gc01"},{"action":"finish_activity","target":"gc02"}]});
    // The same agent may still read after its caller loses Write. Neither a
    // fresh request nor a previously issued card may change the project.
    crate::grant(&a.d.e, project, Role::Member, "writer").await;
    let pending = awaiting(&a.tool(&call("before-revoke"), propose, args.clone()).await);
    sqlx::query("delete from space_role_grant where space_id = $1 and subject = 'writer' and role = 'editor'")
        .bind(project)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    let member = a
        .tool(&call("member-read"), "read_process_state", json!({}))
        .await;
    assert_eq!(member["can_write"], false, "{member}");
    for (id, command) in [
        (
            "member-check",
            json!({"state_revision":before["state_revision"],"actions":[{"action":"finish_activity","target":"gc01"}]}),
        ),
        (
            "member-rename",
            json!({"state_revision":before["state_revision"],"operations":[{"op":"set","path":"phases.review.activities.gc01.name","value":"New title"}]}),
        ),
    ] {
        let denied = a.tool(&call(id), propose, command).await;
        assert!(
            denied["error"]
                .as_str()
                .is_some_and(|s| s.contains("read-only")),
            "{denied}"
        );
    }
    let (_, failed) = a.card(&writer, &pending, Some("acceptance")).await;
    assert_eq!(failed["failure"]["code"], "forbidden", "{failed}");
    crate::grant(&a.d.e, project, Role::Editor, "writer").await;
    assert_eq!(read().await, before);

    let declined = awaiting(&a.tool(&call("no"), propose, args.clone()).await);
    a.card(&writer, &declined, Some("refusal")).await;
    assert_eq!(read().await, before);
    let stale = awaiting(&a.tool(&call("stale"), propose, args.clone()).await);
    let id = awaiting(&a.tool(&call("accept"), propose, args.clone()).await);
    let (_, card) = a.card(&writer, &id, None).await;
    assert_eq!(card["kind"], "process.change", "{card}");
    assert_eq!(
        card["preview"]["process"]["actions"][1]["name"],
        "1.2 Second"
    );
    assert_eq!(read().await, before);
    for _ in 0..2 {
        let (_, done) = a.card(&writer, &id, Some("acceptance")).await;
        assert_eq!(done["status"], "done", "{done}");
    }
    let (_, failed) = a.card(&writer, &stale, Some("acceptance")).await;
    assert_eq!(failed["failure"]["code"], "process_refused", "{failed}");
    let after = read().await;
    assert_eq!(after["numbers"]["1.3"], "gc03", "{after}");
    assert_eq!(
        after["state_revision"].as_i64().unwrap(),
        before["state_revision"].as_i64().unwrap() + 3
    );
    assert_eq!(
        a.answered(&call("accept"), &id, propose, args).await["status"],
        "done"
    );
    let decision =
        json!({"action":"decide_go","target":"approval","decision":{"decided_on":"2025-01-15"}});
    let mixed = a.tool(
        &call("mixed"),
        propose,
        json!({"state_revision":after["state_revision"],"actions":[decision,{"action":"finish_activity","target":"launch"}]}),
    ).await;
    assert!(mixed["error"].is_string(), "{mixed}");
    let decision_id = awaiting(
        &a.tool(
            &call("go"),
            propose,
            json!({"state_revision":after["state_revision"],"actions":[decision]}),
        )
        .await,
    );
    sqlx::query("update process_instance set role_assignments='{}' where space_id=$1")
        .bind(project)
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    let (_, denied) = a.card(&writer, &decision_id, Some("acceptance")).await;
    assert_eq!(denied["status"], "failed", "{denied}");
    assert_eq!(read().await["state_revision"], after["state_revision"]);

    let edit = json!({
        "state_revision":after["state_revision"],
        "operations":[{"op":"remove","path":"phases.review.activities.gc03"}],
        "actions":[{"action":"reopen_activity","target":"gc01"}]
    });
    let reopen = awaiting(&a.tool(&call("reopen"), propose, edit).await);
    let (_, done) = a.card(&writer, &reopen, Some("acceptance")).await;
    assert_eq!(done["status"], "done", "{done}");
    let reopened = read().await;
    assert!(reopened["numbers"]["1.3"].is_null());
    assert_eq!(
        reopened["phases"][0]["activities"][0]["status"],
        "in_progress"
    );
    sqlx::query("update process_instance set role_assignments=$2 where space_id=$1")
        .bind(project)
        .bind(json!({"lead":["writer"]}))
        .execute(&a.d.e.pool)
        .await
        .unwrap();
    let approved = awaiting(
        &a.tool(
            &call("approve"),
            propose,
            json!({"state_revision":reopened["state_revision"],"actions":[decision]}),
        )
        .await,
    );
    let (_, accepted) = a.card(&writer, &approved, Some("acceptance")).await;
    assert_eq!(accepted["status"], "done", "{accepted}");
    assert_eq!(read().await["checkpoints"][0]["decision"]["outcome"], "go");
}
