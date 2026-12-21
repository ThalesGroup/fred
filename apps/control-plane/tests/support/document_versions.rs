// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A new version of a document: the document keeps its identity, the version replaced
//! stays retrievable for the space's retention, and a processed document keeps its
//! index until the version's processing publishes the next one.
use super::*;

/// Adds the file `name` as a new version of `document`.
pub(super) async fn add(
    d: &Documents,
    user: &str,
    document: Uuid,
    name: &str,
    bytes: &[u8],
) -> (u16, Value) {
    add_keyed(d, user, document, name, bytes, Uuid::new_v4()).await
}

async fn add_keyed(
    d: &Documents,
    user: &str,
    document: Uuid,
    name: &str,
    bytes: &[u8],
    key: Uuid,
) -> (u16, Value) {
    let mut body = format!("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: text/plain\r\n\r\n").into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n--fixture--\r\n");
    json_response(
        d.request(
            user,
            "POST",
            &format!("/documents/{document}/versions"),
            Body::from(body),
            "multipart/form-data; boundary=fixture",
            Some(key),
        )
        .await,
    )
    .await
}

async fn copy_version(d: &Documents, user: &str, document: Uuid, source: Value) -> (u16, Value) {
    json_response(
        d.request(
            user,
            "POST",
            &format!("/documents/{document}/versions/copies"),
            Body::from(source.to_string()),
            "application/json",
            Some(Uuid::new_v4()),
        )
        .await,
    )
    .await
}

async fn versions(d: &Documents, user: &str, document: Uuid) -> Vec<Value> {
    let (status, listed) = d
        .json(
            user,
            "GET",
            &format!("/documents/{document}/versions"),
            json!(null),
        )
        .await;
    assert_eq!(status, 200, "{listed}");
    listed.as_array().unwrap().clone()
}

async fn version_bytes(
    d: &Documents,
    user: &str,
    document: Uuid,
    version: &Value,
) -> (u16, Vec<u8>) {
    let response = d
        .request(
            user,
            "GET",
            &format!(
                "/documents/{document}/versions/{}/content",
                version.as_str().unwrap()
            ),
            Body::empty(),
            "",
            None,
        )
        .await;
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, bytes.to_vec())
}

/// The identity a version keeps, and the bytes it changes.
async fn identity(d: &Documents, document: Uuid) -> (Option<Uuid>, String, String, String) {
    sqlx::query_as(
        "select d.folder_id, d.name, d.created_at::text, c.sha256 from document d
         join document_content c on c.id = d.current_content_id where d.id = $1",
    )
    .bind(document)
    .fetch_one(&d.e.pool)
    .await
    .unwrap()
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

async fn used_bytes(d: &Documents) -> i64 {
    sqlx::query_scalar(
        "select used_bytes from storage_budget where space_id = $1 and scope = 'local'",
    )
    .bind(d.folder.space_id)
    .fetch_one(&d.e.pool)
    .await
    .unwrap()
}

// A document never processed takes a version at once, under the same identity; the
// version replaced is listed, downloadable and restorable until its retention ends, and
// counts in no quota meanwhile.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_keep_identity_and_previous_versions() {
    let (d, _processing) = Box::pin(setup()).await;
    let (status, uploaded) = d
        .upload("writer", "plan.txt", b"plan v1", Uuid::new_v4(), None)
        .await;
    assert_eq!(status, 201, "{uploaded}");
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    let before = identity(&d, document).await;

    let key = Uuid::new_v4();
    let (status, receipt) =
        add_keyed(&d, "writer", document, "plan-final.txt", b"plan v2!", key).await;
    assert_eq!(status, 201, "{receipt}");
    // Same id: links from processes, conversations and the Wiki still resolve.
    assert_eq!(receipt["document_id"], document.to_string());
    assert_eq!(
        receipt["name"], "plan-final.txt",
        "the receipt keeps the chosen filename"
    );
    let after = identity(&d, document).await;
    assert_eq!(
        (&after.0, &after.1, &after.2),
        (&before.0, &before.1, &before.2)
    );
    assert_eq!(after.3, sha(b"plan v2!"));
    let processed: bool = sqlx::query_scalar(
        "select exists(select 1 from document_processing where document_id = $1)",
    )
    .bind(document)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert!(
        !processed,
        "a document never processed takes stored-only versions"
    );
    // A replay answers the stored receipt; one version.
    let (status, replay) =
        add_keyed(&d, "writer", document, "plan-final.txt", b"plan v2!", key).await;
    assert_eq!(
        (status, &replay["document_id"]),
        (200, &receipt["document_id"])
    );

    let listed = versions(&d, "reader", document).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_eq!(
        (&listed[0]["current"], &listed[1]["current"]),
        (&json!(true), &json!(false))
    );
    assert!(listed[0]["kept_until"].is_null());
    assert!(listed[1]["kept_until"].is_string(), "{listed:?}");
    assert_eq!(listed[1]["added_by"], "writer");
    let previous = listed[1]["id"].clone();
    assert_eq!(
        version_bytes(&d, "reader", document, &previous).await,
        (200, b"plan v1".to_vec())
    );
    // Old versions count in no quota: only the current bytes do.
    assert_eq!(used_bytes(&d).await, b"plan v2!".len() as i64);

    // A version is restored from its own document only.
    let (_, elsewhere) = d
        .upload("writer", "elsewhere.txt", b"other", Uuid::new_v4(), None)
        .await;
    let (status, refused) = copy_version(
        &d,
        "writer",
        elsewhere["document_id"].as_str().unwrap().parse().unwrap(),
        json!({"source_document_id": document, "version_id": previous}),
    )
    .await;
    assert_eq!(status, 422, "{refused}");

    // Restoring adds the old bytes as a new version.
    let (status, restored) = copy_version(
        &d,
        "writer",
        document,
        json!({"source_document_id": document, "version_id": previous}),
    )
    .await;
    assert_eq!(status, 201, "{restored}");
    assert_eq!(identity(&d, document).await.3, sha(b"plan v1"));
    assert_eq!(versions(&d, "reader", document).await.len(), 3);

    // A version made from another document of the space.
    let (_, other) = d
        .upload("writer", "draft.txt", b"from a draft", Uuid::new_v4(), None)
        .await;
    let current = versions(&d, "reader", document).await[0]["id"].clone();
    let (status, copied) = copy_version(
        &d,
        "writer",
        document,
        json!({"source_document_id": other["document_id"], "replaces": current}),
    )
    .await;
    assert_eq!(status, 201, "{copied}");
    assert_eq!(identity(&d, document).await.3, sha(b"from a draft"));
    // Each receipt states where its bytes come from: the first and the second version
    // were sent from a device, the restored and the drafted ones copied.
    let kinds: Vec<String> = sqlx::query_scalar(
        "select kind from document_upload where target_document_id = $1 order by kind",
    )
    .bind(document)
    .fetch_all(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(kinds, ["copy", "copy", "upload", "upload"]);
    // A version proposed on a version no longer current is refused.
    let (status, stale) = copy_version(
        &d,
        "writer",
        document,
        json!({"source_document_id": other["document_id"], "replaces": current}),
    )
    .await;
    assert_eq!(
        (status, stale["code"].as_str()),
        (409, Some("content_changed"))
    );

    // The version keeps the document's extension.
    let (status, refused) = add(&d, "writer", document, "plan.pdf", b"%PDF").await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (422, Some("extension_changed"))
    );
    // Write on the space is needed, Read to list.
    let (status, _) = add(&d, "reader", document, "plan.txt", b"nope").await;
    assert_eq!(status, 403);
    let (status, _) = d
        .json(
            "mallory",
            "GET",
            &format!("/documents/{document}/versions"),
            json!(null),
        )
        .await;
    assert!(matches!(status, 403 | 404), "{status}");
    let receipts: i64 = sqlx::query_scalar(
        "select count(*) from document_upload where target_document_id = $1 and status <> 'stored'",
    )
    .bind(document)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(receipts, 0, "refusals reserve nothing");

    // Past its retention, a previous version is neither listed nor downloadable.
    sqlx::query("update document_content set cleanup_after = clock_timestamp() where id = $1")
        .bind(Uuid::parse_str(previous.as_str().unwrap()).unwrap())
        .execute(&d.e.pool)
        .await
        .unwrap();
    assert!(
        versions(&d, "reader", document)
            .await
            .iter()
            .all(|v| v["id"] != previous)
    );
    assert_eq!(
        version_bytes(&d, "reader", document, &previous).await.0,
        404
    );
}

// Versions racing on one document: one at a time, and each success is listed.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_race_one_at_a_time() {
    let (d, _processing) = Box::pin(setup()).await;
    let (_, uploaded) = d
        .upload("writer", "note.txt", b"note", Uuid::new_v4(), None)
        .await;
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    let (a, b, c) = tokio::join!(
        add(&d, "writer", document, "note.txt", b"a"),
        add(&d, "writer", document, "note.txt", b"b"),
        add(&d, "writer", document, "note.txt", b"c"),
    );
    let mut stored = 0;
    for (status, receipt) in [a, b, c] {
        match status {
            201 => stored += 1,
            409 => assert!(
                matches!(
                    receipt["code"].as_str(),
                    Some("version_pending" | "upload_in_progress")
                ),
                "{receipt}"
            ),
            _ => panic!("{status} {receipt}"),
        }
    }
    assert!(stored >= 1);
    assert_eq!(versions(&d, "writer", document).await.len(), 1 + stored);
}

// A version on its way keeps the document busy: processing its old content is refused,
// like a rename or a deletion, by the one busy rule, and so is another version.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_in_transfer_refuse_processing() {
    let (d, _processing) = Box::pin(setup()).await;
    let (_, uploaded) = d
        .upload("writer", "note.txt", b"note", Uuid::new_v4(), None)
        .await;
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    // A stored-only version reserved, its bytes still on their way.
    let key = Uuid::new_v4();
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
    .bind(key)
    .execute(&d.e.pool)
    .await
    .unwrap();
    let (status, refused) = json_response(
        d.request(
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
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("processing_active")),
        "{refused}"
    );
    let (status, refused) = add(&d, "writer", document, "note.txt", b"other").await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("version_pending")),
        "{refused}"
    );
    // A failed version's receipt names its document, so a retry goes to it.
    sqlx::query("update document_upload set status='failed',completed_at=now(),error_code='upload_timeout' where request_key=$1")
        .bind(key).execute(&d.e.pool).await.unwrap();
    let (status, receipt) = d
        .json(
            "writer",
            "GET",
            &format!("/document-uploads/{key}"),
            Value::Null,
        )
        .await;
    assert_eq!(status, 200, "{receipt}");
    assert_eq!(
        (&receipt["status"], &receipt["document_id"]),
        (&json!("failed"), &json!(document.to_string()))
    );
}

// A receipt preserves the source filename used in the fingerprint, even though
// the existing document keeps its own name. Reselecting that file retries safely.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_retry_the_original_filename_after_a_failed_transfer() {
    let (d, _processing) = Box::pin(setup()).await;
    let (_, uploaded) = d
        .upload("writer", "report.txt", b"v1", Uuid::new_v4(), None)
        .await;
    let document: Uuid = uploaded["document_id"].as_str().unwrap().parse().unwrap();
    let before = identity(&d, document).await;
    let key = Uuid::new_v4();
    d.proxy.fault.lock().await.deny_put = true;
    let (status, failed) = add_keyed(&d, "writer", document, "report-final.txt", b"v2", key).await;
    assert_eq!(status, 503, "{failed}");
    d.proxy.fault.lock().await.deny_put = false;
    let (_, receipt) = d
        .json(
            "writer",
            "GET",
            &format!("/document-uploads/{key}"),
            Value::Null,
        )
        .await;
    assert_eq!(receipt["name"], "report-final.txt");
    assert_eq!(receipt["status"], "failed");
    assert_eq!(identity(&d, document).await, before);
    let (status, wrong_name) = add_keyed(&d, "writer", document, "report.txt", b"v2", key).await;
    assert_eq!(
        (status, wrong_name["code"].as_str()),
        (409, Some("idempotency_conflict"))
    );
    let (status, wrong_bytes) =
        add_keyed(&d, "writer", document, "report-final.txt", b"xx", key).await;
    assert_eq!(
        (status, wrong_bytes["code"].as_str()),
        (409, Some("idempotency_conflict"))
    );
    let (status, refused) = add_keyed(&d, "reader", document, "report-final.txt", b"v2", key).await;
    assert_eq!(status, 403, "{refused}");
    let (status, retried) = add_keyed(&d, "writer", document, "report-final.txt", b"v2", key).await;
    assert_eq!(status, 201, "{retried}");
    assert_eq!(retried["name"], "report-final.txt");
    assert_eq!(versions(&d, "writer", document).await.len(), 2);
    assert_eq!(used_bytes(&d).await, 2);
    assert_eq!(identity(&d, document).await.1, before.1);
    let (status, replayed) =
        add_keyed(&d, "writer", document, "report-final.txt", b"v2", key).await;
    assert_eq!(status, 200, "{replayed}");
    assert_eq!(versions(&d, "writer", document).await.len(), 2);
}

// A processed document keeps its version and index until the new version's processing
// publishes; the old index generation is then scheduled for cleanup.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_of_a_processed_document_swap_with_the_index() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "rapport.txt").await;
    finish_source(&p, first).await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let (old_generation, _) = published(&p.pool, document).await;
    let before = identity(&d, document).await;

    let (status, receipt) = add(&d, "writer", document, "rapport.txt", b"rapport v2").await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(receipt["processing"]["status"], "pending", "{receipt}");
    // Until then, the document, its listing and search keep the previous version.
    assert_eq!(identity(&d, document).await.3, before.3);
    assert_eq!(versions(&d, "writer", document).await.len(), 1);

    let candidate: Uuid = sqlx::query_scalar(
        "select id from document_processing where document_id = $1 and status = 'pending'",
    )
    .bind(document)
    .fetch_one(&p.pool)
    .await
    .unwrap();
    finish_source(&p, candidate).await;
    assert_eq!(identity(&d, document).await.3, sha(b"rapport v2"));
    let listed = versions(&d, "writer", document).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    let cleanup: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("select cleanup_after from generation where id = $1")
            .bind(old_generation.id)
            .fetch_one(&p.pool)
            .await
            .unwrap();
    assert!(cleanup.is_some(), "the previous index is cleaned up");
    // The growth reservation is released once the version is current.
    let reserved: i64 = sqlx::query_scalar(
        "select reserved_bytes from storage_budget where space_id = $1 and scope = 'local'",
    )
    .bind(d.folder.space_id)
    .fetch_one(&p.pool)
    .await
    .unwrap();
    assert_eq!(reserved, 0);
}

/// The outcome of processing `id`: its status, failure code, and whether its workflow
/// still has to be cancelled.
async fn outcome(pool: &sqlx::PgPool, id: Uuid) -> (String, Option<String>, bool) {
    sqlx::query_as(
        "select status, error_code, cancel_due_at is not null from document_processing where id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// The processing in flight on `document`, and the content it processes.
async fn in_flight(pool: &sqlx::PgPool, document: Uuid) -> (Uuid, Uuid, String) {
    sqlx::query_as(
        "select id, content_id, profile from document_processing
         where document_id = $1 and status in ('pending', 'running')",
    )
    .bind(document)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Claims and commits the stages of `task` before indexing, then claims indexing: the
/// run is about to publish.
async fn about_to_publish(p: &Processing, task: Uuid) -> (Work, Descriptor) {
    sqlx::query("update document_processing set first_dispatch_at = now() where id = $1")
        .bind(task)
        .execute(&p.pool)
        .await
        .unwrap();
    let work = store::row(&p.pool, task)
        .await
        .unwrap()
        .work(p.installation);
    for stage in [Stage::Preparation, Stage::Extraction] {
        let descriptor = p
            .claim(claim(&work, stage, Uuid::new_v4(), 1))
            .await
            .unwrap();
        commit(p, &descriptor, &[("policy.json", b"{}")], 0).await;
    }
    let indexing = p
        .claim(claim(&work, Stage::Indexing, Uuid::new_v4(), 1))
        .await
        .unwrap();
    (work, indexing)
}

const INDEX: &[(&str, &[u8])] = &[("output.md", b"old content"), ("metadata.json", b"{}")];

// A document whose first processing is under way takes a version at once: the run is
// superseded, never publishes, and the version is processed instead, with its profile.
// Renames, moves and deletions still wait for the processing.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_supersede_a_first_processing() {
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    let (d, p) = Box::pin(setup_with_lifecycle(lifecycle)).await;
    let first = admit(&d, &p, "rapport.txt").await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let (work, late) = about_to_publish(&p, first).await;

    let archives = control_plane::spaces::create_folder(
        &d.e.pool,
        "writer",
        d.folder.space_id,
        None,
        "Archives".into(),
        (),
    )
    .await
    .unwrap();
    for (method, path, body) in [
        (
            "PATCH",
            format!("/documents/{document}"),
            json!({"name": "renamed.txt"}),
        ),
        (
            "PUT",
            format!("/documents/{document}/folder"),
            json!({"folder_id": archives.id}),
        ),
        ("DELETE", format!("/documents/{document}"), Value::Null),
    ] {
        let (status, refused) = d.json("writer", method, &path, body).await;
        assert_eq!(
            (status, refused["code"].as_str()),
            (409, Some("processing_active")),
            "{method} {path}: {refused}"
        );
    }

    let (status, receipt) = add(&d, "writer", document, "rapport.txt", b"rapport v2").await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(receipt["processing"]["status"], "pending", "{receipt}");
    assert_eq!(
        outcome(&p.pool, first).await,
        ("failed".into(), Some("superseded".into()), true),
        "a dispatched run is superseded and its workflow cancelled"
    );
    let (candidate, content, profile) = in_flight(&p.pool, document).await;
    assert_ne!(candidate, first);
    assert_eq!(
        profile, "fast",
        "the version is processed like the run it superseded"
    );
    // The superseded run publishes nothing, whatever its worker does next.
    assert_eq!(
        problem(try_commit(&p, &late, INDEX, 0, None).await.unwrap_err()),
        "stale_generation"
    );
    assert_eq!(
        problem(
            p.claim(claim(&work, Stage::Indexing, Uuid::new_v4(), 2))
                .await
                .unwrap_err()
        ),
        "processing_terminal"
    );
    let unpublished: Option<Uuid> =
        sqlx::query_scalar("select published_generation from document where id = $1")
            .bind(document)
            .fetch_one(&p.pool)
            .await
            .unwrap();
    assert_eq!(unpublished, None);

    finish_source(&p, candidate).await;
    assert_eq!(identity(&d, document).await.3, sha(b"rapport v2"));
    let (generation, _) = published(&p.pool, document).await;
    assert_eq!(generation.processing_id, candidate);
    let current: Uuid = sqlx::query_scalar("select current_content_id from document where id = $1")
        .bind(document)
        .fetch_one(&p.pool)
        .await
        .unwrap();
    assert_eq!(current, content);
}

// A version replacing a candidate still processing supersedes that run: its content
// never becomes current, is cleaned with its growth reservation released, and the index
// of the current version stays until the new version's processing publishes.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_supersede_a_candidate_in_flight() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "rapport.txt").await;
    finish_source(&p, first).await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let (indexed, _) = published(&p.pool, document).await;
    let (status, receipt) = add(&d, "writer", document, "rapport.txt", b"rapport v2, longer").await;
    assert_eq!(status, 201, "{receipt}");
    let (second, outdated, _) = in_flight(&p.pool, document).await;
    let (_, late) = about_to_publish(&p, second).await;

    let (status, receipt) = add(&d, "writer", document, "rapport.txt", b"rapport v3").await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(
        outcome(&p.pool, second).await,
        ("failed".into(), Some("superseded".into()), true)
    );
    assert_eq!(
        problem(try_commit(&p, &late, INDEX, 0, None).await.unwrap_err()),
        "stale_generation"
    );
    // Search keeps the current version's index meanwhile.
    assert_eq!(published(&p.pool, document).await.0.id, indexed.id);
    let (cleanup, reserved): (Option<chrono::DateTime<chrono::Utc>>, i64) = sqlx::query_as(
        "select c.cleanup_after, u.reserved_bytes from document_content c
         join document_upload u on u.content_id = c.id where c.id = $1",
    )
    .bind(outdated)
    .fetch_one(&p.pool)
    .await
    .unwrap();
    assert!(cleanup.is_some(), "the superseded candidate is cleaned");
    assert_eq!(reserved, 0, "its growth reservation is released");

    let (third, _, _) = in_flight(&p.pool, document).await;
    finish_source(&p, third).await;
    assert_eq!(identity(&d, document).await.3, sha(b"rapport v3"));
    // The superseded candidate was never a version of the document.
    assert_eq!(versions(&d, "writer", document).await.len(), 2);
}

// A run publishing while a version is reserved: whichever commits first, the document
// ends on the version, and never on the run's content after it.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_race_a_publishing_run() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "rapport.txt").await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let (_, late) = about_to_publish(&p, first).await;

    let (published_first, (status, receipt)) = tokio::join!(
        try_commit(&p, &late, INDEX, 0, None),
        add(&d, "writer", document, "rapport.txt", b"rapport v2"),
    );
    assert_eq!(status, 201, "{receipt}");
    let (candidate, _, _) = in_flight(&p.pool, document).await;
    let expected: Option<Uuid> =
        sqlx::query_scalar("select expected_generation_id from document_processing where id = $1")
            .bind(candidate)
            .fetch_one(&p.pool)
            .await
            .unwrap();
    match published_first {
        // The run published before the reservation: the version is a usual candidate.
        Ok(_) => {
            assert_eq!(outcome(&p.pool, first).await.0, "succeeded");
            assert_eq!(expected, Some(published(&p.pool, document).await.0.id));
        }
        Err(error) => {
            assert_eq!(problem(error), "stale_generation");
            assert_eq!(
                outcome(&p.pool, first).await.1.as_deref(),
                Some("superseded")
            );
            assert_eq!(expected, None);
        }
    }
    finish_source(&p, candidate).await;
    assert_eq!(identity(&d, document).await.3, sha(b"rapport v2"));
}

// What a version still waits for: an inclusion command not yet confirmed.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_wait_for_search_inclusion() {
    let (d, _p) = Box::pin(setup()).await;
    let (document, _) = reprojecting(&d, "inclus.txt").await;
    let (status, refused) = add(&d, "writer", document, "inclus.txt", b"v2").await;
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("retrieval_pending")),
        "{refused}"
    );
}

// A publication locks its document before it moves storage bytes (content lock order):
// while a version's reservation holds the document, the publication waits with the
// storage budgets still free, so neither waits for the other in a cycle.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_publication_locks_the_document_before_the_budgets() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "rapport.txt").await;
    finish_source(&p, first).await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let (status, receipt) = add(&d, "writer", document, "rapport.txt", &[b'v'; 256]).await;
    assert_eq!(status, 201, "{receipt}");
    let (candidate, _, _) = in_flight(&p.pool, document).await;
    let (_, indexing) = about_to_publish(&p, candidate).await;

    let mut reservation = p.pool.begin().await.unwrap();
    sqlx::query("select 1 from document where id = $1 for update")
        .bind(document)
        .execute(&mut *reservation)
        .await
        .unwrap();
    let observed = async {
        while !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock')",
        )
        .fetch_one(&p.pool)
        .await
        .unwrap()
        {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let mut budgets = p.pool.begin().await.unwrap();
        let free = sqlx::query(
            "select 1 from storage_budget where space_id = $1 or scope = 'organization_total'
             for update nowait",
        )
        .bind(d.folder.space_id)
        .execute(&mut *budgets)
        .await;
        budgets.rollback().await.unwrap();
        reservation.rollback().await.unwrap();
        free.map(|_| ())
    };
    let (published, free) = tokio::join!(try_commit(&p, &indexing, INDEX, 0, None), observed);
    free.expect("the waiting publication holds no storage budget");
    published.unwrap();
    assert_eq!(identity(&d, document).await.3, sha(&[b'v'; 256]));
}

// A document whose processing failed takes a version processed with that run's profile:
// the version publishes and search finds it, as for a processed document.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_of_a_failed_document_are_processed() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "rapport.txt").await;
    sqlx::query(
        "update document_processing set status = 'failed', error_code = 'worker_failed',
            completed_at = clock_timestamp(), revision = revision + 1 where id = $1",
    )
    .bind(first)
    .execute(&p.pool)
    .await
    .unwrap();
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let before = identity(&d, document).await;

    let (status, receipt) = add(&d, "writer", document, "rapport.txt", b"rapport v2").await;
    assert_eq!(status, 201, "{receipt}");
    assert_eq!(receipt["processing"]["status"], "pending", "{receipt}");
    let (candidate, _, profile) = in_flight(&p.pool, document).await;
    assert_eq!(
        profile, "fast",
        "the version is processed like the run that failed"
    );
    assert_eq!(identity(&d, document).await.3, before.3);

    finish_source(&p, candidate).await;
    assert_eq!(identity(&d, document).await.3, sha(b"rapport v2"));
    assert_eq!(
        published(&p.pool, document).await.0.processing_id,
        candidate
    );
    assert_eq!(versions(&d, "writer", document).await.len(), 2);
}

// A failed candidate is discarded, not readmitted. A manual new version is a new
// upload; until its processing succeeds, the previous content and index stay active.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn document_versions_failed_candidate_requires_a_manual_new_version() {
    let (d, p) = Box::pin(setup()).await;
    let first = admit(&d, &p, "report.txt").await;
    finish_source(&p, first).await;
    let document = store::row(&p.pool, first)
        .await
        .unwrap()
        .summary
        .document_id;
    let before = identity(&d, document).await;
    let original_index = published(&p.pool, document).await.0.id;
    let (status, receipt) = add(
        &d,
        "writer",
        document,
        "report-final.txt",
        b"version two, longer",
    )
    .await;
    assert_eq!(status, 201, "{receipt}");
    let (failed, content, _) = in_flight(&p.pool, document).await;
    sqlx::query("update document_processing set status='failed',error_code='worker_failed',completed_at=now(),revision=revision+1 where id=$1")
        .bind(failed).execute(&p.pool).await.unwrap();
    assert_eq!(identity(&d, document).await, before);
    assert_eq!(published(&p.pool, document).await.0.id, original_index);
    let (cleanup, reserved): (bool, i64) = sqlx::query_as(
        "select c.cleanup_after is not null,u.reserved_bytes from document_content c join document_upload u on u.content_id=c.id where c.id=$1")
        .bind(content).fetch_one(&p.pool).await.unwrap();
    assert!(cleanup);
    assert_eq!(reserved, 0);
    let error = p
        .start(
            "writer",
            Uuid::new_v4(),
            document,
            Start {
                profile: Profile::Fast,
                retry_of: Some(failed),
            },
        )
        .await
        .unwrap_err();
    assert_eq!(problem(error), "invalid_retry");
    let (status, next) = add(
        &d,
        "writer",
        document,
        "report-final.txt",
        b"version two, longer",
    )
    .await;
    assert_eq!(status, 201, "{next}");
    assert_ne!(next["request_key"], receipt["request_key"]);
    let (second, _, _) = in_flight(&p.pool, document).await;
    assert_eq!(identity(&d, document).await, before);
    finish_source(&p, second).await;
    assert_eq!(identity(&d, document).await.3, sha(b"version two, longer"));
    assert_eq!(versions(&d, "writer", document).await.len(), 2);
    assert_eq!(used_bytes(&d).await, 19);
    // A published content cannot currently be reprocessed through the human API.
    // Receipts therefore cannot acquire a later failed run on this published version.
    let (status, refused) = json_response(
        d.request(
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
    assert_eq!(
        (status, refused["code"].as_str()),
        (409, Some("processing_exists"))
    );
}
