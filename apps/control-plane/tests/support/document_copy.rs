// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Copying a document into a folder: a new document, numbered on a name clash,
//! processed like an upload, bounded by Read on the source and Write on the folder.
use super::*;
use control_plane::domain::SpaceKind;

async fn copy(d: &Documents, user: &str, folder: Uuid, key: Uuid, request: Value) -> (u16, Value) {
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

async fn folder(d: &Documents, editor: &str, space: Uuid, name: &str) -> Uuid {
    control_plane::spaces::create_folder(&d.e.pool, editor, space, None, name.into(), ())
        .await
        .unwrap()
        .id
}

fn id(value: &Value) -> Uuid {
    value.as_str().unwrap().parse().unwrap()
}

/// The stored placement, name and bytes of a document.
async fn stored(d: &Documents, document: Uuid) -> (Uuid, Option<Uuid>, String, String) {
    sqlx::query_as(
        "select d.space_id, d.folder_id, d.name, c.sha256 from document d
         join document_content c on c.id = d.current_content_id where d.id = $1",
    )
    .bind(document)
    .fetch_one(&d.e.pool)
    .await
    .unwrap()
}

/// The provenance recorded on the upload that created a document.
async fn provenance(d: &Documents, document: Uuid) -> (Option<Uuid>, Option<Uuid>, Option<String>) {
    sqlx::query_as(
        "select origin_session_id, agent_instance_id, agent_name from document_upload where id = $1",
    )
    .bind(document)
    .fetch_one(&d.e.pool)
    .await
    .unwrap()
}

async fn processing_profiles(d: &Documents, document: Uuid) -> Vec<String> {
    sqlx::query_scalar("select profile from document_processing where document_id = $1")
        .bind(document)
        .fetch_all(&d.e.pool)
        .await
        .unwrap()
}

// A failed copy is retried by replaying its key, the journal linking the attempts; copies
// racing for one name in one folder each get the next free number.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_copy_retries_its_key_and_numbers_concurrent_names() {
    let (d, _processing) = Box::pin(setup()).await;
    let (status, uploaded) = d
        .upload("writer", "plan.txt", b"plan", Uuid::new_v4(), None)
        .await;
    assert_eq!(status, 201, "{uploaded}");
    let source = json!({"source_document_id": uploaded["document_id"]});
    let archives = folder(&d, "writer", d.folder.space_id, "Archives").await;

    let key = Uuid::new_v4();
    d.proxy.fault.lock().await.deny_put = true;
    let (status, failed) = copy(&d, "writer", archives, key, source.clone()).await;
    assert_eq!(status, 503, "{failed}");
    d.proxy.fault.lock().await.deny_put = false;
    let (status, retried) = copy(&d, "writer", archives, key, source.clone()).await;
    assert_eq!(status, 201, "{retried}");
    assert_eq!(retried["name"], "plan.txt");
    assert_ne!(retried["request_key"], json!(key));
    let (status, replay) = copy(&d, "writer", archives, key, source.clone()).await;
    assert_eq!(
        (status, &replay["document_id"]),
        (200, &retried["document_id"])
    );
    let (first, successor): (String, Option<Uuid>) = sqlx::query_as(
        "select status, successor_key from document_upload where actor = 'writer' and request_key = $1",
    )
    .bind(key)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(
        (first.as_str(), successor),
        ("failed", Some(id(&retried["request_key"])))
    );

    let race = |key| copy(&d, "writer", archives, key, source.clone());
    let (a, b, c) = tokio::join!(
        race(Uuid::new_v4()),
        race(Uuid::new_v4()),
        race(Uuid::new_v4())
    );
    let mut names: Vec<String> = [a, b, c]
        .into_iter()
        .map(|(status, receipt)| {
            assert_eq!(status, 201, "{receipt}");
            receipt["name"].as_str().unwrap().to_owned()
        })
        .collect();
    names.sort();
    assert_eq!(names, ["plan (2).txt", "plan (3).txt", "plan (4).txt"]);
}

// Pause after choosing the free name, then let another copy reserve AND publish it.
// A pending-only unique index cannot detect that already-stored winner.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_copy_rechecks_a_name_published_before_its_reservation() {
    let (d, _processing) = Box::pin(setup()).await;
    let (status, uploaded) = d
        .upload("writer", "plan.txt", b"plan", Uuid::new_v4(), None)
        .await;
    assert_eq!(status, 201);
    let source = json!({"source_document_id": uploaded["document_id"]});
    let archives = folder(&d, "writer", d.folder.space_id, "Archives").await;
    let delayed_key = Uuid::from_u128(1);
    sqlx::raw_sql(
        "create function pause_copy_reservation() returns trigger language plpgsql as $$
         begin
           if new.request_key = '00000000-0000-0000-0000-000000000001'::uuid and new.name = 'plan.txt' then
             perform pg_advisory_xact_lock(71931);
           end if;
           return new;
         end $$;
         create trigger aa_pause_copy_reservation before insert on document_upload
         for each row execute function pause_copy_reservation();"
    )
    .execute(&d.e.pool)
    .await
    .unwrap();
    let mut gate = d.e.pool.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(71931)")
        .execute(&mut *gate)
        .await
        .unwrap();
    let blocker: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    let (delayed, ()) = tokio::join!(
        copy(&d, "writer", archives, delayed_key, source.clone()),
        async {
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let waiting: bool = sqlx::query_scalar("select exists(select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid)))")
                        .bind(blocker).fetch_one(&d.e.pool).await.unwrap();
                    if waiting { break; }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.expect("copy did not reach its reservation");
            let (status, winner) = copy(&d, "writer", archives, Uuid::new_v4(), source).await;
            assert_eq!(status, 201, "{winner}");
            assert_eq!(winner["name"], "plan.txt");
            gate.commit().await.unwrap();
        }
    );
    assert_eq!(delayed.0, 201, "{}", delayed.1);
    assert_eq!(delayed.1["name"], "plan (2).txt");
    let rows: Vec<(String, String)> =
        sqlx::query_as("select name,status from document_upload where request_key=$1")
            .bind(delayed_key)
            .fetch_all(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(rows, vec![("plan (2).txt".into(), "stored".into())]);
}

// A copy is a new document with the same bytes, processed like an upload; the source stays.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_copy_is_a_new_processed_document_numbered_on_a_name_clash() {
    let (d, _processing) = Box::pin(setup()).await;
    let team = d.folder.space_id;
    let (status, uploaded) = d
        .upload("writer", "rapport.txt", b"rapport", Uuid::new_v4(), None)
        .await;
    assert_eq!(status, 201, "{uploaded}");
    let source = id(&uploaded["document_id"]);
    let meetings = folder(&d, "writer", team, "Réunions").await;

    let key = Uuid::new_v4();
    let request = json!({"source_document_id": source, "profile": "fast"});
    let (status, receipt) = copy(&d, "writer", meetings, key, request.clone()).await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(receipt["name"], "rapport.txt");
    assert_eq!(receipt["processing"]["status"], "pending", "{receipt}");
    let copied = id(&receipt["document_id"]);
    assert_ne!(copied, source);
    let (space, placed, name, sha) = stored(&d, copied).await;
    assert_eq!(
        (space, placed, name.as_str()),
        (team, Some(meetings), "rapport.txt")
    );
    assert_eq!(sha, format!("{:x}", Sha256::digest(b"rapport")));
    assert_eq!(processing_profiles(&d, copied).await, ["fast"]);
    // Placement and bytes of the source are untouched, and nothing points the copy at it.
    assert_eq!(stored(&d, source).await.1, Some(d.folder.id));
    assert_eq!(provenance(&d, copied).await, (None, None, None));

    // A replay answers the same receipt; the key cannot name another copy.
    let (status, replay) = copy(&d, "writer", meetings, key, request).await;
    assert_eq!((status, id(&replay["document_id"])), (200, copied));
    let (status, other) = copy(
        &d,
        "writer",
        d.folder.id,
        key,
        json!({"source_document_id": source}),
    )
    .await;
    assert_eq!(
        (status, other["code"].as_str()),
        (409, Some("idempotency_conflict"))
    );

    // A taken name gets the first free number, in the destination and in the source's folder.
    let (status, second) = copy(
        &d,
        "writer",
        meetings,
        Uuid::new_v4(),
        json!({"source_document_id": source}),
    )
    .await;
    assert_eq!(
        (status, second["name"].as_str()),
        (201, Some("rapport (2).txt"))
    );
    assert!(
        processing_profiles(&d, id(&second["document_id"]))
            .await
            .is_empty()
    );
    let (status, beside) = copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": source}),
    )
    .await;
    assert_eq!(
        (status, beside["name"].as_str()),
        (201, Some("rapport (2).txt"))
    );

    // A chosen name keeps the source's extension, and is numbered too when taken.
    let (status, named) = copy(
        &d,
        "writer",
        meetings,
        Uuid::new_v4(),
        json!({"source_document_id": source, "name": "rapport (2).txt"}),
    )
    .await;
    assert_eq!(
        (status, named["name"].as_str()),
        (201, Some("rapport (2) (2).txt"))
    );
    let (status, refused) = copy(
        &d,
        "writer",
        meetings,
        Uuid::new_v4(),
        json!({"source_document_id": source, "name": "rapport.pdf"}),
    )
    .await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (422, Some("extension_changed"))
    );

    // Each copy counts in the quota like an upload.
    let used: i64 = sqlx::query_scalar(
        "select used_bytes from storage_budget where space_id = $1 and scope = 'local'",
    )
    .bind(team)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(used, 5 * b"rapport".len() as i64);
}

// Read on the source and Write on the destination, across spaces of one organization only.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_copy_needs_read_on_the_source_and_write_on_the_folder() {
    let (d, _processing) = Box::pin(setup()).await;
    let team = d.folder.space_id;
    let (_, uploaded) = d
        .upload("writer", "contrat.txt", b"contrat", Uuid::new_v4(), None)
        .await;
    let source = id(&uploaded["document_id"]);
    let request = json!({"source_document_id": source});

    // A team member reads but cannot write there.
    let (status, _) = copy(&d, "reader", d.folder.id, Uuid::new_v4(), request.clone()).await;
    assert_eq!(status, 403);

    // The same member edits a project of the team: the copy crosses spaces.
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
    crate::grant(&d.e, project, Role::Editor, "reader").await;
    let drafts = folder(&d, "reader", project, "Brouillons").await;
    let (status, receipt) = copy(&d, "reader", drafts, Uuid::new_v4(), request.clone()).await;
    assert_eq!(status, 201, "{receipt}");
    let copied = id(&receipt["document_id"]);
    assert_eq!(stored(&d, copied).await.0, project);
    let created_by: String = sqlx::query_scalar("select created_by from document where id = $1")
        .bind(copied)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(created_by, "reader");

    // An editor of another team, who cannot read the source, cannot copy it there.
    let org = sqlx::query_scalar::<_, Uuid>("select parent_id from space where id = $1")
        .bind(team)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    let sibling = control_plane::spaces::create_space(
        &d.e.pool,
        "alice",
        SpaceKind::Team,
        org,
        "Voisins".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&d.e, org, Role::Member, "mallory").await;
    crate::grant(&d.e, sibling, Role::Editor, "mallory").await;
    let theirs = folder(&d, "mallory", sibling, "Copies").await;
    let (status, _) = copy(&d, "mallory", theirs, Uuid::new_v4(), request.clone()).await;
    assert!(matches!(status, 403 | 404), "{status}");

    // Another organization never receives a copy, even from an editor of both.
    let other = crate::support::member_organization(&d.e.pool, "Elsewhere", "alice")
        .await
        .unwrap();
    let other_team = control_plane::spaces::create_space(
        &d.e.pool,
        "alice",
        SpaceKind::Team,
        other.id,
        "Ailleurs".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&d.e, other.id, Role::Member, "writer").await;
    crate::grant(&d.e, other_team, Role::Editor, "writer").await;
    let elsewhere = folder(&d, "writer", other_team, "Archives").await;
    let (status, _) = copy(&d, "writer", elsewhere, Uuid::new_v4(), request.clone()).await;
    assert_eq!(status, 404);

    // A retired source is gone.
    let (status, _) = copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": Uuid::new_v4()}),
    )
    .await;
    assert_eq!(status, 404);
    let receipts: i64 = sqlx::query_scalar(
        "select count(*) from document_upload where request_fingerprint is not null and status <> 'stored'",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(receipts, 0, "refusals reserve nothing");
}

// A person filing their own attachment records no agent, and no request can assert one.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_copy_from_a_conversation_records_no_agent() {
    let (d, _processing) = Box::pin(setup()).await;
    let team = d.folder.space_id;
    let session = Uuid::new_v4();
    let agent = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$1,'native','assistant','Assistant juridique','{}','writer',$1::text)")
        .bind(agent).bind(team).execute(&d.e.pool).await.unwrap();
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,'writer',$2,$3,$3,'native','Assistant juridique',1)")
        .bind(session).bind(team).bind(agent).execute(&d.e.pool).await.unwrap();
    let body = "--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"cr.txt\"\r\nContent-Type: text/plain\r\n\r\ncompte rendu\r\n--fixture--\r\n";
    let (status, attached) = json_response(
        d.request(
            "writer",
            "POST",
            &format!("/spaces/{team}/sessions/{session}/attachments"),
            Body::from(body),
            "multipart/form-data; boundary=fixture",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await;
    assert_eq!(status, 201, "{attached}");
    let attachment = id(&attached["document_id"]);

    // An attachment is reachable only through its conversation.
    let (status, _) = copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": attachment}),
    )
    .await;
    assert_eq!(status, 404);
    // Even an editor of the space cannot file someone else's attachment.
    let (status, _) = copy(
        &d,
        "owner",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": attachment, "session_id": session}),
    )
    .await;
    assert_eq!(status, 404);

    // Filing their own attachment, the person acts alone: no agent is recorded.
    let (status, own) = copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": attachment, "session_id": session}),
    )
    .await;
    assert_eq!(status, 201, "{own}");
    assert_eq!(
        provenance(&d, id(&own["document_id"])).await,
        (None, None, None)
    );

    // No request asserts an agent: only an agent action the person accepts records one.
    let (status, refused) = copy(
        &d,
        "writer",
        d.folder.id,
        Uuid::new_v4(),
        json!({"source_document_id": attachment, "session_id": session, "tool_call_id": "call_1"}),
    )
    .await;
    assert_eq!(status, 422, "{refused}");
    let recorded: i64 =
        sqlx::query_scalar("select count(*) from document_upload where agent_instance_id = $1")
            .bind(agent)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(recorded, 0);
}
