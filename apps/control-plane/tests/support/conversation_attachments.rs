// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;

/// Association integrity requires a real agent even when only attachments are exercised.
async fn conversation(d: &Documents, owner: &str, space: Uuid) -> Uuid {
    conversation_in_runtime(d, owner, space, "native").await
}

async fn conversation_in_runtime(d: &Documents, owner: &str, space: Uuid, runtime: &str) -> Uuid {
    let id = Uuid::new_v4();
    let agent = Uuid::new_v4();
    let template = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$3,$5,'assistant',$1::text,'{}',$4,$1::text)")
        .bind(agent).bind(space).bind(template).bind(owner).bind(runtime)
        .execute(&d.e.pool).await.unwrap();
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values ($1,$2,$3,$4,$5,$6,'Assistant',1)")
        .bind(id).bind(owner).bind(space).bind(agent).bind(template).bind(runtime)
        .execute(&d.e.pool).await.unwrap();
    id
}

fn attachments(space: Uuid, session: Uuid) -> String {
    format!("/spaces/{space}/sessions/{session}/attachments")
}

async fn attach(
    d: &Documents,
    user: &str,
    space: Uuid,
    session: Uuid,
    name: &str,
    bytes: &[u8],
) -> (u16, Value) {
    attach_request(
        d,
        user,
        &attachments(space, session),
        name,
        bytes,
        Uuid::new_v4(),
    )
    .await
}

async fn attach_request(
    d: &Documents,
    user: &str,
    path: &str,
    name: &str,
    bytes: &[u8],
    key: Uuid,
) -> (u16, Value) {
    let mut body=format!("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: text/plain\r\n\r\n").into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n--fixture--\r\n");
    json_response(
        d.request(
            user,
            "POST",
            path,
            Body::from(body),
            "multipart/form-data; boundary=fixture",
            Some(key),
        )
        .await,
    )
    .await
}

async fn status(d: &Documents, user: &str, method: &str, path: &str) -> u16 {
    d.request(user, method, path, Body::empty(), "", None)
        .await
        .status()
        .as_u16()
}

async fn finish_processing(d: &Documents, document: Uuid) {
    sqlx::query("update document_processing set status='failed',error_code='fixture',completed_at=clock_timestamp() where document_id=$1 and status in ('pending','running')")
        .bind(document).execute(&d.e.pool).await.unwrap();
}

/// Deletion enabled, so delete routes reach authorization; immediate retention.
fn deletion() -> control_plane::lifecycle::Lifecycle {
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle.catalog.space_policies.purge.default.retention =
        serde_yaml_ng::from_str("PT0S").unwrap();
    lifecycle
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn conversation_limits_include_concurrent_pending_reservations() {
    use control_plane::documents::config::Limits;
    for (files, bytes, code) in [
        (1, 100, "conversation_files_exceeded"),
        (100, 4, "conversation_bytes_exceeded"),
    ] {
        let limits = Limits {
            conversation_files: files,
            conversation_bytes: bytes,
            ..Default::default()
        };
        let (d, _p) = Box::pin(setup_with_content_limits(deletion(), limits)).await;
        let d = Arc::new(d);
        let space = d.folder.space_id;
        let session = conversation(&d, "reader", space).await;
        let gate = Arc::new(crate::support::Gate::default());
        d.proxy.fault.lock().await.hold_put = Some(gate.clone());
        let sending = d.clone();
        let first = tokio::spawn(async move {
            attach(&sending, "reader", space, session, "first.csv", b"1234").await
        });
        tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
            .await
            .unwrap();
        let second = attach(&d, "reader", space, session, "second.csv", b"5").await;
        gate.release.notify_one();
        let first = first.await.unwrap();
        assert_eq!(first.0, 201, "{first:?}");
        assert_eq!(second.0, 422, "{second:?}");
        assert_eq!(second.1["code"], code);
        let count: i64 =
            sqlx::query_scalar("select count(*) from document_upload where session_id=$1")
                .bind(session)
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(count, 1);
        // Limits are per conversation and do not apply to the drive.
        let other = conversation(&d, "reader", space).await;
        assert_eq!(
            attach(&d, "reader", space, other, "first.csv", b"1234")
                .await
                .0,
            201
        );
        assert_eq!(
            d.upload("writer", "drive.csv", b"12345", Uuid::new_v4(), None)
                .await
                .0,
            201
        );
    }
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn conversation_limit_counts_stored_once_replays_full_and_releases_retired() {
    let limits = control_plane::documents::config::Limits {
        conversation_files: 2,
        conversation_bytes: 6,
        ..Default::default()
    };
    let (d, _p) = Box::pin(setup_with_content_limits(deletion(), limits)).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let path = attachments(space, session);
    let key = Uuid::new_v4();
    let first = attach_request(&d, "reader", &path, "first.csv", b"123", key).await;
    assert_eq!(first.0, 201, "{first:?}");
    assert_eq!(
        attach(&d, "reader", space, session, "second.csv", b"456")
            .await
            .0,
        201
    );
    assert_eq!(
        attach(&d, "reader", space, session, "third.csv", b"7")
            .await
            .0,
        422
    );
    let replay = attach_request(&d, "reader", &path, "first.csv", b"123", key).await;
    assert_eq!(replay.0, 200, "{replay:?}");
    assert_eq!(replay.1["document_id"], first.1["document_id"]);
    let other = conversation(&d, "reader", space).await;
    let misplaced = attach_request(
        &d,
        "reader",
        &attachments(space, other),
        "first.csv",
        b"123",
        key,
    )
    .await;
    assert_eq!(misplaced.0, 409);
    assert_eq!(misplaced.1["code"], "idempotency_conflict");
    let document: Uuid = first.1["document_id"].as_str().unwrap().parse().unwrap();
    finish_processing(&d, document).await;
    assert_eq!(
        status(&d, "reader", "DELETE", &format!("{path}/{document}")).await,
        202
    );
    // Physical cleanup has not run, but logical capacity has already been released.
    assert_eq!(
        attach(&d, "reader", space, session, "replacement.csv", b"789")
            .await
            .0,
        201
    );
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn failed_attachment_retry_reserves_once_and_keeps_idempotency() {
    let limits = control_plane::documents::config::Limits {
        conversation_files: 1,
        conversation_bytes: 4,
        ..Default::default()
    };
    let (d, _p) = Box::pin(setup_with_content_limits(deletion(), limits)).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let path = attachments(space, session);
    let failed_key = Uuid::new_v4();
    d.proxy.fault.lock().await.deny_put = true;
    assert_eq!(
        attach_request(&d, "reader", &path, "retry.csv", b"1234", failed_key)
            .await
            .0,
        503
    );
    d.proxy.fault.lock().await.deny_put = false;
    let retry_path = format!("{path}?retry_of={failed_key}");
    let retry_key = Uuid::new_v4();
    let (first, replay) = tokio::join!(
        attach_request(&d, "reader", &retry_path, "retry.csv", b"1234", retry_key),
        attach_request(&d, "reader", &retry_path, "retry.csv", b"1234", retry_key)
    );
    assert!(first.0 == 201 || replay.0 == 201, "{first:?} {replay:?}");
    assert!([200, 201, 409].contains(&first.0) && [200, 201, 409].contains(&replay.0));
    let replay = attach_request(&d, "reader", &retry_path, "retry.csv", b"1234", retry_key).await;
    assert_eq!(replay.0, 200, "{replay:?}");
    let superseded = attach_request(
        &d,
        "reader",
        &retry_path,
        "retry.csv",
        b"1234",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(superseded.1["code"], "retry_superseded");
    let count: i64 = sqlx::query_scalar("select count(*) from document where session_id=$1")
        .bind(session)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn tabular_attachments_publish_without_vectors_and_purge_all_artifacts() {
    use control_plane::lifecycle::cleanup;
    let (d, p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    for name in ["sales.csv", "workbook.xlsx"] {
        let (code, receipt) = attach(&d, "reader", space, session, name, b"source").await;
        assert_eq!(code, 201, "{receipt}");
        let operation = receipt["processing"]["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        let work = store::row(&d.e.pool, operation)
            .await
            .unwrap()
            .work(p.installation);
        for stage in [Stage::Preparation, Stage::Extraction] {
            let descriptor = p
                .claim(claim(&work, stage, Uuid::new_v4(), 1))
                .await
                .unwrap();
            commit(&p, &descriptor, &[("policy.json", b"{}")], 0).await;
        }
        let descriptor = p
            .claim(claim(&work, Stage::Indexing, Uuid::new_v4(), 1))
            .await
            .unwrap();
        let table_count = if name.ends_with("xlsx") { 2 } else { 1 };
        let tables: Vec<Value> = (0..table_count).map(|i| json!({
            "dataset_uid": work.document_id, "object_key":format!("datasets/{i}.parquet"),
            "source_revision":work.original_sha256, "format":"parquet", "file_size_bytes":4,
            "row_count":2, "query_alias":format!("table_{i}"), "sheet":format!("Sheet{i}"), "table_id":format!("t{i}")
        })).collect();
        let extensions = if table_count == 1 {
            json!({"tabular_v1":tables[0]})
        } else {
            json!({"tabular_multi_v1":{"tables":tables}})
        };
        let rows = 2 * table_count;
        let metadata = json!({"identity":{"document_uid":work.document_id}, "source":{"retrievable":true},
            "file":{"sha256":work.original_sha256,"row_count":rows}, "processing":{"stages":{"sql":"done"}}, "extensions":extensions});
        let mut files = vec![
            ("output.md".to_owned(), b"catalog".to_vec()),
            (
                "metadata.json".to_owned(),
                serde_json::to_vec(&metadata).unwrap(),
            ),
            (
                "tables.json".to_owned(),
                serde_json::to_vec(&tables).unwrap(),
            ),
        ];
        for i in 0..table_count {
            files.push((format!("datasets/{i}.parquet"), b"PAR1".to_vec()));
        }
        let borrowed: Vec<(&str, &[u8])> = files
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect();
        let done = commit_rows(&p, &descriptor, &borrowed, 0, Some(rows)).await;
        assert_eq!(done.status, ProcessingStatus::Succeeded);
        let (generation, manifest) = published(&d.e.pool, work.document_id).await;
        assert_eq!(manifest.vectors, 0);
        assert_eq!(manifest.rows, Some(rows));
        let retrievable: bool = sqlx::query_scalar("select retrievable from document where id=$1")
            .bind(work.document_id)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
        assert!(retrievable);
        let (_, listed) = d
            .json("reader", "GET", &attachments(space, session), Value::Null)
            .await;
        let row = listed
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["document_id"] == work.document_id.to_string())
            .unwrap();
        assert_eq!(row["ready"], true);
        assert_eq!(row["processing"]["vectors"], 0);
        // A succeeded attempt alone does not confer binding eligibility.
        for (retrievable, pending) in [(false, false), (true, true)] {
            sqlx::query("update document set retrievable=$2, retrieval_id=$4, retrieval_actor='reader', retrieval_target=true, retrieval_phase='ready', retrieval_confirmed=not $3 where id=$1")
                .bind(work.document_id).bind(retrievable).bind(pending).bind(Uuid::new_v4())
                .execute(&d.e.pool).await.unwrap();
            let (_, listed) = d
                .json("reader", "GET", &attachments(space, session), Value::Null)
                .await;
            let row = listed
                .as_array()
                .unwrap()
                .iter()
                .find(|a| a["document_id"] == work.document_id.to_string())
                .unwrap();
            assert_eq!(row["processing"]["status"], "succeeded");
            assert_eq!(row["ready"], false);
        }
        // Only a retirement withdraws a source publication.
        let withdrawn = sqlx::query("update document set published_generation=null where id=$1")
            .bind(work.document_id)
            .execute(&d.e.pool)
            .await
            .unwrap_err();
        assert_eq!(
            withdrawn.as_database_error().unwrap().constraint(),
            Some("document_current_valid")
        );
        sqlx::query("update document set retrievable=true, retrieval_id=null, retrieval_actor=null, retrieval_target=null, retrieval_phase=null, retrieval_confirmed=null, published_generation=$2 where id=$1")
            .bind(work.document_id).bind(generation.id).execute(&d.e.pool).await.unwrap();
        let (code, retired) = json_response(
            d.request(
                "reader",
                "DELETE",
                &format!("{}/{}", attachments(space, session), work.document_id),
                Body::empty(),
                "",
                None,
            )
            .await,
        )
        .await;
        assert_eq!(code, 202, "{retired}");
        let deletion_id = retired["id"].as_str().unwrap().parse().unwrap();
        expire_generations(&d.e.pool, operation).await;
        let candidate = p
            .cleanup_candidates()
            .await
            .unwrap()
            .into_iter()
            .find(|c| c.work.document_id == work.document_id)
            .unwrap();
        assert!(candidate.purge_document);
        let objects = p
            .derived
            .list(&candidate.output_prefix, None, 1000)
            .await
            .unwrap();
        for table in &tables {
            let key = format!(
                "{}{}",
                generation.prefix,
                table["object_key"].as_str().unwrap()
            );
            assert!(objects.objects.iter().any(|(name, _, _)| name == &key));
        }
        for (key, _, _) in objects.objects {
            p.derived.delete(&key).await.unwrap();
        }
        p.cleaned(control_plane::processing::cleanup::Cleaned {
            corpus_generation: None,
            rebuilding_corpus_generation: None,
            work: candidate.work,
            generation: candidate.generation,
            cursor: 0,
            next_cursor: 0,
            objects_empty: true,
            purge_document: true,
        })
        .await
        .unwrap();
        cleanup::batch(
            &d.e.pool,
            deletion_id,
            &Default::default(),
            Some(&d.storage),
        )
        .await
        .unwrap();
        let remaining: i64 =
            sqlx::query_scalar("select count(*) from artifact where generation_id=$1")
                .bind(generation.id)
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(remaining, 0);
        assert!(
            p.derived
                .list(&candidate.output_prefix, None, 1000)
                .await
                .unwrap()
                .objects
                .is_empty()
        );
    }
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn reader_attachment_is_processed_and_published_in_its_conversation() {
    let (d, p) = Box::pin(setup()).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let (code, receipt) = attach(&d, "reader", space, session, "note.txt", b"private").await;
    assert_eq!(code, 201, "{receipt}");
    let operation = receipt["processing"]["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let work = store::row(&d.e.pool, operation)
        .await
        .unwrap()
        .work(p.installation);
    assert_eq!(work.profile, Profile::Fast);

    for stage in [Stage::Preparation, Stage::Extraction, Stage::Indexing] {
        let descriptor = p
            .claim(claim(&work, stage, Uuid::new_v4(), 1))
            .await
            .unwrap();
        assert_eq!(descriptor.space_id, space);
        assert_eq!(descriptor.session_id, Some(session));
        assert_eq!(descriptor.folder_id, None);
        assert_eq!(descriptor.folder_path, None);
        assert_eq!(descriptor.actor, "reader");
        let wire = serde_json::to_value(&descriptor).unwrap();
        assert_eq!(wire["session_id"], session.to_string());
        assert!(wire["folder_id"].is_null() && wire["folder_path"].is_null());
        match stage {
            Stage::Preparation => {
                commit(&p, &descriptor, &[("policy.json", b"{}")], 0).await;
            }
            Stage::Extraction => {
                commit(&p, &descriptor, &[("output.md", b"private")], 0).await;
            }
            Stage::Indexing => {
                p.plan_vectors(control_plane::processing::cleanup::VectorPlan {
                    work: work.clone(),
                    generation: descriptor.generation,
                    count: 1,
                })
                .await
                .unwrap();
                let done = commit(
                    &p,
                    &descriptor,
                    &[
                        ("output.md", b"private"),
                        ("metadata.json", b"{}"),
                        ("chunks.jsonl", b"{}\n"),
                    ],
                    1,
                )
                .await;
                assert_eq!(done.status, ProcessingStatus::Succeeded);
                assert_eq!(
                    published(&d.e.pool, work.document_id).await.0.id,
                    descriptor.generation
                );
            }
            _ => unreachable!(),
        }
    }
    let (retrievable, command): (bool, Option<Uuid>) =
        sqlx::query_as("select retrievable, retrieval_id from document where id=$1")
            .bind(work.document_id)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert!(retrievable);
    assert_eq!(command, None);
    assert!(matches!(
        p.set_retrievable(
            "writer",
            work.document_id,
            control_plane::processing::retrievable::SetRetrievable { retrievable: false },
        )
        .await,
        Err(control_plane::error::AppError::NotFound)
    ));
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn published_image_preview_is_private_and_generation_scoped() {
    let (d, p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let other = conversation(&d, "reader", space).await;
    let (code, receipt) = attach(&d, "reader", space, session, "photo.png", b"original").await;
    assert_eq!(code, 201, "{receipt}");
    let operation = receipt["processing"]["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let work = store::row(&d.e.pool, operation)
        .await
        .unwrap()
        .work(p.installation);
    let preview = b"\x89PNG\r\n\x1a\npreview";
    let path = format!(
        "/documents/{}/preview?artifact=image-preview.png&session_id={session}",
        work.document_id
    );
    for stage in [Stage::Preparation, Stage::Extraction, Stage::Indexing] {
        let (_, before) = d
            .json("reader", "GET", &attachments(space, session), Value::Null)
            .await;
        assert!(before[0]["preview_path"].is_null());
        assert_eq!(status(&d, "reader", "GET", &path).await, 404);
        let descriptor = p
            .claim(claim(&work, stage, Uuid::new_v4(), 1))
            .await
            .unwrap();
        match stage {
            Stage::Preparation => {
                commit(&p, &descriptor, &[("policy.json", b"{}")], 0).await;
            }
            Stage::Extraction => {
                commit(
                    &p,
                    &descriptor,
                    &[("output.md", b"photo"), ("image-preview.png", preview)],
                    0,
                )
                .await;
            }
            Stage::Indexing => {
                p.plan_vectors(control_plane::processing::cleanup::VectorPlan {
                    work: work.clone(),
                    generation: descriptor.generation,
                    count: 1,
                })
                .await
                .unwrap();
                commit(
                    &p,
                    &descriptor,
                    &[
                        ("output.md", b"photo"),
                        ("metadata.json", b"{}"),
                        ("chunks.jsonl", b"{}\n"),
                        ("image-preview.png", preview),
                    ],
                    1,
                )
                .await;
            }
            _ => unreachable!(),
        }
    }
    let (_, listed) = d
        .json("reader", "GET", &attachments(space, session), Value::Null)
        .await;
    assert_eq!(listed[0]["preview_path"], "image-preview.png");
    assert_eq!(listed[0]["ready"], true);
    assert_eq!(listed[0]["processing"]["status"], "succeeded");
    let response = d
        .request("reader", "GET", &path, Body::empty(), "", None)
        .await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "image/png");
    assert_eq!(
        to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
        preview
    );
    assert_eq!(status(&d, "writer", "GET", &path).await, 404);
    assert_eq!(
        status(
            &d,
            "reader",
            "GET",
            &path.replace(&session.to_string(), &other.to_string())
        )
        .await,
        404
    );
    assert_eq!(
        status(
            &d,
            "reader",
            "GET",
            &format!(
                "/documents/{}/preview?artifact=image-preview.png",
                work.document_id
            )
        )
        .await,
        404
    );
    // Deletion withdraws the existing preview and list entry immediately.
    let removed = format!("{}/{}", attachments(space, session), work.document_id);
    let (code, receipt) = d.json("reader", "DELETE", &removed, Value::Null).await;
    assert_eq!(code, 202);
    let deletion_id = receipt["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(status(&d, "reader", "GET", &path).await, 404);
    let (_, listed) = d
        .json("reader", "GET", &attachments(space, session), Value::Null)
        .await;
    assert_eq!(listed, json!([]));
    expire_generations(&d.e.pool, operation).await;
    let candidate = p
        .cleanup_candidates()
        .await
        .unwrap()
        .into_iter()
        .find(|candidate| candidate.work.document_id == work.document_id)
        .unwrap();
    assert!(candidate.purge_document);
    let objects = p
        .derived
        .list(&candidate.output_prefix, None, 1000)
        .await
        .unwrap();
    assert!(
        objects
            .objects
            .iter()
            .any(|(key, _, _)| key.ends_with("/image-preview.png"))
    );
    for (key, _, _) in objects.objects {
        p.derived.delete(&key).await.unwrap();
    }
    p.cleaned(control_plane::processing::cleanup::Cleaned {
        corpus_generation: None,
        rebuilding_corpus_generation: None,
        work: candidate.work,
        generation: candidate.generation,
        cursor: 0,
        next_cursor: 0,
        objects_empty: true,
        purge_document: true,
    })
    .await
    .unwrap();
    control_plane::lifecycle::cleanup::batch(
        &d.e.pool,
        deletion_id,
        &Default::default(),
        Some(&d.storage),
    )
    .await
    .unwrap();
    assert!(
        p.derived
            .list(&candidate.output_prefix, None, 1000)
            .await
            .unwrap()
            .objects
            .is_empty()
    );
    let remaining: i64 = sqlx::query_scalar("select count(*) from document where id=$1")
        .bind(work.document_id)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn deleted_conversation_refuses_attachment_claim() {
    let (d, p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let (code, receipt) = attach(&d, "reader", space, session, "note.txt", b"private").await;
    assert_eq!(code, 201, "{receipt}");
    let operation = receipt["processing"]["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let work = store::row(&d.e.pool, operation)
        .await
        .unwrap()
        .work(p.installation);
    assert_eq!(
        status(
            &d,
            "reader",
            "DELETE",
            &format!("/spaces/{space}/sessions/{session}")
        )
        .await,
        202
    );
    assert!(matches!(
        p.claim(claim(&work, Stage::Preparation, Uuid::new_v4(), 1))
            .await,
        Err(control_plane::error::AppError::NotFound)
    ));
    assert!(
        store::generations(&d.e.pool, operation)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn reader_attaches_privately_to_own_conversation() {
    let (d, _p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let team = d.folder.space_id;
    let bob = conversation(&d, "reader", team).await;
    let other = conversation(&d, "reader", team).await;

    // A team reader attaches to their own conversation; `fast` processing is requested with it.
    let response = d
        .request(
            "reader",
            "POST",
            &attachments(team, bob),
            Body::from("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"notes.txt\"\r\n\r\nprivate\r\n--fixture--\r\n"),
            "multipart/form-data; boundary=fixture",
            Some(Uuid::new_v4()),
        )
        .await;
    let location = response.headers()["location"].to_str().unwrap().to_owned();
    let (code, receipt) = json_response(response).await;
    assert_eq!(code, 201, "{receipt}");
    assert_eq!(receipt["session_id"], bob.to_string());
    assert!(receipt["folder_id"].is_null());
    assert_eq!(receipt["processing_profile"], "fast");
    let key = receipt["request_key"].as_str().unwrap();
    assert_eq!(location, format!("../../../../document-uploads/{key}"));
    let document: Uuid = receipt["document_id"].as_str().unwrap().parse().unwrap();
    let mut used = receipt["size"].as_i64().unwrap();
    let (code, tracked) = d
        .json(
            "reader",
            "GET",
            &format!("/document-uploads/{key}"),
            Value::Null,
        )
        .await;
    assert_eq!(code, 200, "{tracked}");
    assert_eq!(tracked["document_id"], document.to_string());

    let (code, listed) = d
        .json("reader", "GET", &attachments(team, bob), Value::Null)
        .await;
    assert_eq!(code, 200, "{listed}");
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["document_id"], document.to_string());
    assert_eq!(listed[0]["name"], "notes.txt");
    assert_eq!(listed[0]["ready"], false);

    // Originals stay downloadable independently of processing, in this conversation only.
    let download_path = format!("{}/{document}/content", attachments(team, bob));
    let response = d
        .request("reader", "GET", &download_path, Body::empty(), "", None)
        .await;
    assert_eq!(response.status(), 200);
    let bytes = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    assert_eq!(bytes.as_ref(), b"private");
    assert_eq!(
        status(
            &d,
            "reader",
            "GET",
            &format!("{}/{document}/content", attachments(team, other))
        )
        .await,
        404
    );

    // Names are unique per conversation, not per space.
    assert_eq!(
        attach(&d, "reader", team, bob, "notes.txt", b"again")
            .await
            .1["code"],
        "name_conflict"
    );
    let (code, sibling) = attach(&d, "reader", team, other, "notes.txt", b"again").await;
    assert_eq!(code, 201, "{sibling}");
    used += sibling["size"].as_i64().unwrap();

    // Other members of the space, its owner included (#3661), find no such conversation.
    for user in ["alice", "writer", "owner"] {
        let refused = 404;
        assert_eq!(
            status(&d, user, "GET", &download_path).await,
            refused,
            "{user}"
        );
        assert_eq!(
            status(&d, user, "GET", &attachments(team, bob)).await,
            refused,
            "{user}"
        );
        assert_eq!(
            attach(&d, user, team, bob, "intruder.txt", b"x").await.0,
            refused,
            "{user}"
        );
        assert_eq!(
            status(
                &d,
                user,
                "DELETE",
                &format!("{}/{document}", attachments(team, bob))
            )
            .await,
            refused,
            "{user}"
        );
    }
    // The document routes do not serve an attachment, to anyone.
    for user in ["alice", "writer", "reader"] {
        for (method, path) in [
            ("DELETE", format!("/documents/{document}")),
            ("GET", format!("/documents/{document}/content")),
            ("GET", format!("/documents/{document}/processing")),
            ("GET", format!("/documents/{document}/preview")),
        ] {
            assert_eq!(status(&d, user, method, &path).await, 404, "{user} {path}");
        }
    }

    // Absent from the drive, its counters and upload receipts; present in the quota.
    let (code, entries) = d
        .json(
            "writer",
            "GET",
            &format!("/spaces/{team}/entries"),
            Value::Null,
        )
        .await;
    assert_eq!(code, 200, "{entries}");
    assert!(
        entries["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["kind"] == "folder")
    );
    let (code, storage) = d
        .json(
            "reader",
            "GET",
            &format!("/spaces/{team}/storage"),
            Value::Null,
        )
        .await;
    assert_eq!(code, 200, "{storage}");
    assert_eq!(storage["documents"], 0);
    assert_eq!(storage["bytes"], 0);
    assert!(storage["types"].as_array().unwrap().is_empty());
    assert_eq!(storage["used_bytes"].as_i64().unwrap(), used);
    let (code, receipts) = d
        .json(
            "reader",
            "GET",
            &format!("/spaces/{team}/document-uploads"),
            Value::Null,
        )
        .await;
    assert_eq!(code, 200, "{receipts}");
    assert!(receipts.as_array().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn conversation_deletion_retires_and_purges_its_attachments() {
    use control_plane::lifecycle::{Receipt, Status, TargetKind, cleanup};
    let (d, _p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let team = d.folder.space_id;
    let bob = conversation(&d, "reader", team).await;
    let (code, kept) = attach(&d, "reader", team, bob, "kept.txt", b"kept").await;
    assert_eq!(code, 201, "{kept}");
    let kept: Uuid = kept["document_id"].as_str().unwrap().parse().unwrap();
    let (code, removed) = attach(&d, "reader", team, bob, "removed.txt", b"gone").await;
    assert_eq!(code, 201, "{removed}");
    let removed: Uuid = removed["document_id"].as_str().unwrap().parse().unwrap();

    // The owner deletes one attachment through the conversation route.
    let path = format!("{}/{removed}", attachments(team, bob));
    assert_eq!(status(&d, "reader", "DELETE", &path).await, 409);
    finish_processing(&d, removed).await;
    let (code, accepted) = json_response(
        d.request("reader", "DELETE", &path, Body::empty(), "", None)
            .await,
    )
    .await;
    assert_eq!(code, 202, "{accepted}");
    assert_eq!(accepted["target_kind"], "document");
    let (code, replay) = json_response(
        d.request("reader", "DELETE", &path, Body::empty(), "", None)
            .await,
    )
    .await;
    assert_eq!(code, 202);
    assert_eq!(replay, accepted);
    assert_eq!(status(&d, "alice", "DELETE", &path).await, 404);

    // Deleting the conversation retires its remaining attachment and frees the quota at once.
    let (code, receipt) = json_response(
        d.request(
            "reader",
            "DELETE",
            &format!("/spaces/{team}/sessions/{bob}"),
            Body::empty(),
            "",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(code, 202, "{receipt}");
    let operation: Uuid = receipt["id"].as_str().unwrap().parse().unwrap();
    let retired: Option<Uuid> = sqlx::query_scalar("select deletion_id from document where id=$1")
        .bind(kept)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(retired, Some(operation));
    assert_eq!(
        status(&d, "reader", "GET", &attachments(team, bob)).await,
        404
    );
    assert_eq!(
        attach(&d, "reader", team, bob, "late.txt", b"late").await.0,
        404
    );
    let (_, storage) = d
        .json(
            "reader",
            "GET",
            &format!("/spaces/{team}/storage"),
            Value::Null,
        )
        .await;
    assert_eq!(storage["used_bytes"], 0);

    // A separately retired attachment remains owned until its own receipt completes.
    let child: Uuid = accepted["id"].as_str().unwrap().parse().unwrap();
    cleanup::batch(&d.e.pool, child, &Default::default(), Some(&d.storage))
        .await
        .unwrap();
    // Cleanup purges the attachment as a document, then blocks only on runtime history.
    finish_processing(&d, kept).await;
    for _ in 0..2 {
        cleanup::batch(&d.e.pool, operation, &Default::default(), Some(&d.storage))
            .await
            .unwrap();
    }
    let present: bool = sqlx::query_scalar("select exists(select 1 from document where id=$1)")
        .bind(kept)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert!(!present);
    let receipt: Receipt = sqlx::query_as("select * from deletion where id=$1")
        .bind(operation)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(receipt.target_kind, TargetKind::Session);
    assert_eq!(receipt.documents_deleted, 1);
    assert_eq!(receipt.status, Status::Blocked);
    assert_eq!(
        receipt.error_code.as_deref(),
        Some("session_purge_unavailable")
    );
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn purged_attachment_receipt_answers_its_deleter_only() {
    use control_plane::lifecycle::cleanup;
    let (d, _p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let team = d.folder.space_id;
    let bob = conversation(&d, "reader", team).await;
    let (code, attached) = attach(&d, "reader", team, bob, "gone.txt", b"gone").await;
    assert_eq!(code, 201, "{attached}");
    let document: Uuid = attached["document_id"].as_str().unwrap().parse().unwrap();
    finish_processing(&d, document).await;
    let path = format!("{}/{document}", attachments(team, bob));
    let (code, accepted) = json_response(
        d.request("reader", "DELETE", &path, Body::empty(), "", None)
            .await,
    )
    .await;
    assert_eq!(code, 202, "{accepted}");
    let operation: Uuid = accepted["id"].as_str().unwrap().parse().unwrap();
    cleanup::batch(&d.e.pool, operation, &Default::default(), Some(&d.storage))
        .await
        .unwrap();
    let present: bool = sqlx::query_scalar("select exists(select 1 from document where id=$1)")
        .bind(document)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert!(!present);

    // Without the row, another writer of the space cannot read the receipt; its deleter can.
    assert_eq!(
        status(&d, "writer", "DELETE", &format!("/documents/{document}")).await,
        404
    );
    let (code, replay) = json_response(
        d.request("reader", "DELETE", &path, Body::empty(), "", None)
            .await,
    )
    .await;
    assert_eq!(code, 200, "{replay}");
    assert_eq!(replay["id"], accepted["id"]);
    assert_eq!(replay["status"], "completed");
}

#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn project_attachment_counts_against_its_team_quota() {
    let (d, _p) = Box::pin(setup()).await;
    let team = d.folder.space_id;
    let project = control_plane::spaces::create_space(
        &d.e.pool,
        "alice",
        control_plane::domain::SpaceKind::Project,
        team,
        "Project".into(),
        "alice",
    )
    .await
    .unwrap();
    // A team member stays local: reading the project needs its own role.
    crate::grant(&d.e, project.id, Role::Member, "reader").await;
    let session = conversation(&d, "reader", project.id).await;
    let (code, receipt) = attach(&d, "reader", project.id, session, "p.txt", b"12345").await;
    assert_eq!(code, 201, "{receipt}");
    let document: Uuid = receipt["document_id"].as_str().unwrap().parse().unwrap();
    let (space, owner): (Uuid, Uuid) =
        sqlx::query_as("select space_id, quota_owner from document where id=$1")
            .bind(document)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!((space, owner), (project.id, team));
    for space in [team, project.id] {
        let (code, storage) = d
            .json(
                "reader",
                "GET",
                &format!("/spaces/{space}/storage"),
                Value::Null,
            )
            .await;
        assert_eq!(code, 200, "{storage}");
        assert_eq!(storage["used_bytes"], 5);
        assert_eq!(storage["documents"], 0);
    }
    // A session placed in another space is not a destination of this one.
    assert_eq!(
        attach(&d, "reader", team, session, "p.txt", b"12345")
            .await
            .0,
        404
    );
}

/// Real processor and manager serialization, real publication and authorized reader.
/// Temporal scheduling, model calls and the worker HTTP transport are not exercised.
#[tokio::test]
#[ignore = "needs disposable PostgreSQL, SeaweedFS and the KF Python environment"]
async fn email_metadata_publication_and_conversation_reader() {
    // The real processor runs in the worker environment that only the processing opt-in prepares.
    if std::env::var_os("CONTROL_PLANE_IT_PROCESSING").is_none() {
        return;
    }
    let (d, p) = Box::pin(setup_with_lifecycle(deletion())).await;
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let other = conversation(&d, "reader", space).await;
    for (fixture, attachment, title) in [
        (
            "plain_with_attachments.eml",
            false,
            Some("Réunion budget 2027"),
        ),
        (
            "plain_with_attachments.msg",
            false,
            Some("Budget review 2027"),
        ),
        ("no_subject.eml", false, None),
        ("forwarded.eml", true, Some("Fwd: quarterly figures")),
        ("with_embedded.msg", true, Some("Fwd: supplier contract")),
    ] {
        let original = std::fs::canonicalize(format!(
            "../knowledge-flow-worker/tests/processors/input/email_processor/fixtures/{fixture}"
        ))
        .unwrap();
        let bytes = std::fs::read(&original).unwrap();
        let (code, receipt) = if attachment {
            attach(&d, "reader", space, session, fixture, &bytes).await
        } else {
            d.upload("writer", fixture, &bytes, Uuid::new_v4(), None)
                .await
        };
        assert_eq!(code, 201, "{receipt}");
        let operation = if attachment {
            receipt["processing"]["id"]
                .as_str()
                .unwrap()
                .parse()
                .unwrap()
        } else {
            p.start(
                "writer",
                Uuid::new_v4(),
                receipt["document_id"].as_str().unwrap().parse().unwrap(),
                Start {
                    profile: Profile::Fast,
                    retry_of: None,
                },
            )
            .await
            .unwrap()
            .id
        };
        let work = store::row(&d.e.pool, operation)
            .await
            .unwrap()
            .work(p.installation);
        let preparation = Box::pin(p.claim(claim(&work, Stage::Preparation, Uuid::new_v4(), 1)))
            .await
            .unwrap();
        Box::pin(commit(&p, &preparation, &[("policy.json", b"{}")], 0)).await;
        let extraction = Box::pin(p.claim(claim(&work, Stage::Extraction, Uuid::new_v4(), 1)))
            .await
            .unwrap();
        let temp = tempfile::tempdir().unwrap();
        let job = temp.path().join("job.json");
        let output = temp.path().join("output");
        std::fs::write(&job, serde_json::to_vec(&extraction).unwrap()).unwrap();
        let result = tokio::process::Command::new("../knowledge-flow-worker/.venv/bin/python")
            .arg(std::fs::canonicalize("tests/support/email_metadata_worker.py").unwrap())
            .args([job.as_os_str(), original.as_os_str(), output.as_os_str()])
            .current_dir("../knowledge-flow-worker")
            .output()
            .await
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let metadata = std::fs::read(output.join("metadata.json")).unwrap();
        let markdown = std::fs::read(output.join("output.md")).unwrap();
        let facts: Value = serde_json::from_slice(&metadata).unwrap();
        assert_eq!(facts["identity"]["title"].as_str(), title);
        assert_eq!(
            facts["identity"]["uploaded_by"],
            if attachment { "reader" } else { "writer" }
        );
        assert!(facts["extensions"]["email"].get("bcc").is_none());
        let files = [
            ("metadata.json", metadata.as_slice()),
            ("output.md", markdown.as_slice()),
        ];
        Box::pin(commit(&p, &extraction, &files, 0)).await;
        let index_activity = Uuid::new_v4();
        let mut indexed = Box::pin(p.claim(claim(&work, Stage::Indexing, index_activity, 1)))
            .await
            .unwrap();
        if fixture == "plain_with_attachments.eml" {
            let mut invalid = facts.clone();
            invalid["extensions"]["email"]["bcc"] = json!(["private@example.test"]);
            let invalid = serde_json::to_vec(&invalid).unwrap();
            let mut artifacts = Vec::new();
            for (name, bytes) in [
                ("metadata.json", invalid.as_slice()),
                ("output.md", markdown.as_slice()),
            ] {
                let file = tempfile::NamedTempFile::new().unwrap();
                std::fs::write(file.path(), bytes).unwrap();
                let hash: [u8; 32] = Sha256::digest(bytes).into();
                Box::pin(p.derived.put_verified(
                    &format!("{}{name}", indexed.output_prefix),
                    file.path(),
                    bytes.len() as i64,
                    &hash,
                ))
                .await
                .unwrap();
                artifacts.push(Artifact {
                    path: name.into(),
                    size: bytes.len() as i64,
                    sha256: format!("{:x}", Sha256::digest(bytes)),
                });
            }
            let bad = Commit {
                work: work.clone(),
                stage: Stage::Indexing,
                manifest: Manifest {
                    generation: indexed.generation,
                    artifacts,
                    chunks: 0,
                    vectors: 0,
                    vector_ordinals: vec![],
                    rows: None,
                },
            };
            assert!(Box::pin(p.commit(bad.clone())).await.is_err());
            // Invalid immutable bytes cannot be edited in place. A new fenced
            // attempt restores the extraction; the old generation stays unreadable.
            indexed = Box::pin(p.claim(claim(&work, Stage::Indexing, index_activity, 2)))
                .await
                .unwrap();
            assert!(Box::pin(p.commit(bad)).await.is_err());
        }
        let path = format!(
            "/documents/{}/preview?artifact=metadata{}",
            work.document_id,
            if attachment {
                format!("&session_id={session}")
            } else {
                String::new()
            }
        );
        let before = d
            .request("reader", "GET", &path, Body::empty(), "", None)
            .await;
        assert_eq!(before.status(), 404);
        let done = commit(&p, &indexed, &files, 0).await;
        let preview = d
            .request("reader", "GET", &path, Body::empty(), "", None)
            .await;
        assert_eq!(preview.status(), 200);
        assert_eq!(
            to_bytes(preview.into_body(), 2_097_152)
                .await
                .unwrap()
                .as_ref(),
            metadata
        );
        let raw_path = path.replace("artifact=metadata", "artifact=raw");
        let raw = d
            .request("reader", "GET", &raw_path, Body::empty(), "", None)
            .await;
        assert_eq!(raw.status(), 200);
        assert_eq!(
            to_bytes(raw.into_body(), 2_097_152).await.unwrap().as_ref(),
            markdown
        );
        // Recipient strings never authorize an account, and current space
        // revocation also applies to the structured preview.
        assert_eq!(
            d.request("bob@example.com", "GET", &path, Body::empty(), "", None)
                .await
                .status(),
            403
        );
        if fixture == "plain_with_attachments.eml" {
            crate::delete_tuple(&d.e, "reader", "member", &format!("space:{space}")).await;
            assert_eq!(
                d.request("reader", "GET", &path, Body::empty(), "", None)
                    .await
                    .status(),
                403
            );
            crate::grant(&d.e, space, Role::Member, "reader").await;
        }
        // Same committed manifest is idempotent; contradictory metadata cannot replace it.
        let (_, manifest) = published(&d.e.pool, work.document_id).await;
        let replay = Commit {
            work: work.clone(),
            stage: Stage::Indexing,
            manifest: manifest.clone(),
        };
        assert_eq!(
            Box::pin(p.commit(replay)).await.unwrap().status,
            done.status
        );
        let mut changed = manifest;
        changed
            .artifacts
            .iter_mut()
            .find(|a| a.path == "metadata.json")
            .unwrap()
            .sha256 = "0".repeat(64);
        assert!(
            Box::pin(p.commit(Commit {
                work: work.clone(),
                stage: Stage::Indexing,
                manifest: changed
            }))
            .await
            .is_err()
        );
        if attachment {
            for denied in [
                path.replace(&session.to_string(), &other.to_string()),
                format!("/documents/{}/preview?artifact=metadata", work.document_id),
            ] {
                assert_eq!(
                    d.request("reader", "GET", &denied, Body::empty(), "", None)
                        .await
                        .status(),
                    404
                );
            }
            assert_eq!(
                d.request("writer", "GET", &path, Body::empty(), "", None)
                    .await
                    .status(),
                404
            );
            let delete = format!("{}/{}", attachments(space, session), work.document_id);
            assert!(
                d.request("reader", "DELETE", &delete, Body::empty(), "", None)
                    .await
                    .status()
                    .is_success()
            );
            assert_eq!(
                d.request("reader", "GET", &path, Body::empty(), "", None)
                    .await
                    .status(),
                404
            );
        }
    }
}

#[tokio::test]
#[ignore = "needs disposable PostgreSQL and SeaweedFS"]
async fn session_purge_waits_for_admitted_original_and_derived_writers() {
    use control_plane::lifecycle::{Receipt, Status, cleanup};
    use control_plane::processing::cleanup::{Cleaned, WriteReceipt};
    let lifecycle = deletion();
    let (d, p) = Box::pin(setup_with_lifecycle(lifecycle.clone())).await;
    let d = Arc::new(d);
    let team = d.folder.space_id;
    let org: Uuid = sqlx::query_scalar("select organization_id from space where id=$1")
        .bind(team)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    let runtime = fred_rust_agent::DEFINITION.provider;
    let template = control_plane::agents::template_id(org, runtime, fred_rust_agent::AGENT_ID);
    let session = Uuid::new_v4();
    let agent = Uuid::new_v4();
    sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$2,$3,$4,$5,$1::text,'{}','reader',$1::text)")
        .bind(agent).bind(team).bind(template).bind(runtime).bind(fred_rust_agent::AGENT_ID).execute(&d.e.pool).await.unwrap();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'reader',$2,$3,$4,$5,'Ralph',1)")
        .bind(session).bind(team).bind(agent).bind(template).bind(runtime).execute(&d.e.pool).await.unwrap();
    let witness = conversation(&d, "reader", team).await;
    let (status, kept) = attach(&d, "reader", team, witness, "kept.txt", b"kept").await;
    assert_eq!(status, 201, "{kept}");
    let kept: Uuid = kept["document_id"].as_str().unwrap().parse().unwrap();
    let (status, original) = attach(&d, "reader", team, session, "ready.txt", b"ready").await;
    assert_eq!(status, 201, "{original}");
    let document: Uuid = original["document_id"].as_str().unwrap().parse().unwrap();
    let processing: Uuid =
        sqlx::query_scalar("select id from document_processing where document_id=$1")
            .bind(document)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    let work = store::row(&d.e.pool, processing)
        .await
        .unwrap()
        .work(p.installation);
    let generation = p
        .claim(claim(&work, Stage::Preparation, Uuid::new_v4(), 1))
        .await
        .unwrap();
    let nonce = Uuid::new_v4();
    let receipt = |completed| WriteReceipt {
        work: work.clone(),
        generation: generation.generation,
        write_id: nonce,
        completed,
        workspace: false,
    };
    p.record_write(receipt(false)).await.unwrap();
    let workspace_id = Uuid::new_v4();
    p.record_write(WriteReceipt {
        write_id: workspace_id,
        workspace: true,
        ..receipt(false)
    })
    .await
    .unwrap();
    assert!(
        p.record_write(receipt(false)).await.is_err(),
        "begin is never replayable"
    );
    let gate = Arc::new(crate::support::Gate::default());
    d.proxy.fault.lock().await.hold_put = Some(gate.clone());
    let sending = d.clone();
    let late = tokio::spawn(async move {
        attach(&sending, "reader", team, session, "late.txt", b"late").await
    });
    tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
        .await
        .unwrap();
    let deletion = lifecycle
        .accept_session(&d.e.pool, "reader", team, session, false)
        .await
        .unwrap();
    finish_processing(&d, document).await;
    expire_generations(&d.e.pool, processing).await;
    for _ in 0..2 {
        cleanup::batch(
            &d.e.pool,
            deletion.id,
            &Default::default(),
            Some(&d.storage),
        )
        .await
        .unwrap();
        let state: Receipt = sqlx::query_as("select * from deletion where id=$1")
            .bind(deletion.id)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
        assert_eq!(state.status, Status::Blocked);
        assert_eq!(state.error_code.as_deref(), Some("document_writes_pending"));
        assert!(p.cleanup_candidates().await.unwrap().is_empty());
    }
    gate.release.notify_one();
    let (status, _) = late.await.unwrap();
    assert_eq!(status, 404);
    // An admitted writer can still arrive after retirement. Its durable receipt
    // keeps the generation alive across lease expiry and independent DB connections.
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), b"late-derived").unwrap();
    let key = format!("{}late.txt", generation.output_prefix);
    let digest: [u8; 32] = Sha256::digest(b"late-derived").into();
    Box::pin(p.derived.put_verified(&key, file.path(), 12, &digest))
        .await
        .unwrap();
    assert!(p.cleanup_candidates().await.unwrap().is_empty());
    p.record_write(receipt(true)).await.unwrap();
    p.record_write(receipt(true)).await.unwrap();
    assert!(p.record_write(receipt(false)).await.is_err());
    assert!(
        p.record_write(WriteReceipt {
            write_id: Uuid::new_v4(),
            ..receipt(false)
        })
        .await
        .is_err()
    );
    assert!(
        p.cleanup_candidates().await.unwrap().is_empty(),
        "workspace cleanup has not acknowledged"
    );
    p.record_write(WriteReceipt {
        write_id: workspace_id,
        workspace: true,
        ..receipt(true)
    })
    .await
    .unwrap();
    let candidates = p.cleanup_candidates().await.unwrap();
    let candidate = candidates
        .iter()
        .find(|c| c.work.document_id == document)
        .unwrap();
    assert!(candidate.purge_document);
    p.derived.delete(&key).await.unwrap();
    assert!(p.derived.absent(&key).await.unwrap());
    p.cleaned(Cleaned {
        corpus_generation: None,
        rebuilding_corpus_generation: None,
        work: work.clone(),
        generation: candidate.generation,
        cursor: 0,
        next_cursor: 0,
        objects_empty: true,
        purge_document: true,
    })
    .await
    .unwrap();
    for _ in 0..3 {
        cleanup::batch(
            &d.e.pool,
            deletion.id,
            &Default::default(),
            Some(&d.storage),
        )
        .await
        .unwrap();
    }
    let state: Receipt = sqlx::query_as("select * from deletion where id=$1")
        .bind(deletion.id)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(state.status, Status::Completed);
    let retained: bool = sqlx::query_scalar("select exists(select 1 from session_metadata where session_id=$1) or exists(select 1 from document where session_id=$1) or exists(select 1 from document_upload where session_id=$1)")
        .bind(session).fetch_one(&d.e.pool).await.unwrap();
    assert!(!retained);
    let witness_key: String =
        sqlx::query_scalar("select object_key from document_current where id=$1")
            .bind(kept)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert!(d.storage.objects.get(&witness_key).await.is_ok());
}

/// A pod with trusted delegation writes bytes; the owner's catalogue outlives that pod.
/// Deliverable writes come from a trusted workload acting for the conversation owner.
async fn delegated_outputs(
    limits: control_plane::documents::config::Limits,
) -> (Documents, Uuid, Uuid, Uuid, String) {
    use control_plane::{auth::Authenticator, config::Configuration};
    let (mut d, p) = Box::pin(setup_with_content_limits(deletion(), limits)).await;
    let mut config: Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = d.identity.realm.clone();
    config.security.m2m = None;
    config.security.delegation.accept_delegated_calls = true;
    config.security.delegation.service_accounts_only = true;
    d.app = api::router(
        api::AppState {
            pool: d.e.pool.clone(),
            auth: Arc::new(
                Authenticator::start(config.security().unwrap())
                    .await
                    .unwrap(),
            ),
            content: Some(d.storage.clone()),
            processing: Some(p),
            directory: None,
            onboarding: Default::default(),
            lifecycle: deletion(),
            agent_catalog: Default::default(),
        },
        "/v1",
        &[],
    );
    let space = d.folder.space_id;
    let session = conversation(&d, "reader", space).await;
    let agent: Uuid =
        sqlx::query_scalar("select agent_instance_id from session_metadata where session_id=$1")
            .bind(session)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    let now = chrono::Utc::now().timestamp();
    let token = d.identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":d.identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
    (d, space, session, agent, token)
}

async fn write(d: &Documents, token: &str, path: &str, bytes: &[u8], key: Uuid) -> (u16, Value) {
    let url = reqwest::Url::parse(&format!("http://fixture{path}")).unwrap();
    let filename = url.query_pairs().find(|(key, _)| key == "path").unwrap().1;
    let filename = filename.rsplit('/').next().unwrap();
    // These output fixtures upload PDF previews; the source path stays unchanged.
    let mime = if url.query_pairs().any(|(key, _)| key == "source_content_id") {
        "application/pdf"
    } else {
        "application/octet-stream"
    };
    let mut body=format!("--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n--fixture--\r\n");
    json_response(
        d.app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/v1{path}"))
                    .header("authorization", format!("Bearer {token}"))
                    .header("idempotency-key", key.to_string())
                    .header("content-type", "multipart/form-data; boundary=fixture")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn conversation_outputs_are_private_conditional_and_retired_with_the_session() {
    let limits = control_plane::documents::config::Limits {
        conversation_files: 1,
        ..Default::default()
    };
    let (d, space, session, agent, token) = delegated_outputs(limits).await;
    let path = format!("/spaces/{space}/sessions/{session}/files");
    let write_path = format!("{path}?person=reader&run=test-run&agent={agent}&path=deck.pptx");
    let key = Uuid::new_v4();
    let first = write(&d, &token, &write_path, b"first", key).await;
    assert_eq!(first.0, 200, "{first:?}");
    assert_eq!(write(&d, &token, &write_path, b"first", key).await, first);
    let id = first.1["document_id"].as_str().unwrap();
    let content = first.1["content_id"].as_str().unwrap();
    assert_eq!(status(&d, "writer", "GET", &path).await, 404);
    let listed = json_response(
        d.request("reader", "GET", &path, Body::empty(), "", None)
            .await,
    )
    .await;
    assert_eq!(listed.1.as_array().unwrap().len(), 1);
    async fn delegated_read(d: &Documents, token: &str, path: &str) -> axum::response::Response {
        d.app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/v1{path}"))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    }
    let delegated = format!("person=reader&run=test-run&agent={agent}");
    let page =
        json_response(delegated_read(&d, &token, &format!("{path}?{delegated}&limit=1")).await)
            .await;
    assert_eq!(page.0, 200, "{page:?}");
    assert_eq!(page.1[0]["document_id"], id);
    assert_eq!(
        delegated_read(&d, &token, &format!("{path}?{delegated}&limit=10001"))
            .await
            .status(),
        422
    );
    assert_eq!(delegated_read(&d, &token, &path).await.status(), 403);
    for query in [
        format!("person=writer&run=test-run&agent={agent}"),
        format!("person=reader&run=test-run&agent={}", Uuid::new_v4()),
    ] {
        assert_eq!(
            delegated_read(&d, &token, &format!("{path}?{query}"))
                .await
                .status(),
            404
        );
        assert_eq!(
            delegated_read(&d, &token, &format!("{path}/{id}/content?{query}"))
                .await
                .status(),
            404
        );
    }
    // A resource read is not a new turn admission after a role revocation.
    control_plane::spaces::revoke(&d.e.pool, "owner", space, Role::Member, "reader")
        .await
        .unwrap();
    assert_eq!(
        delegated_read(&d, &token, &format!("{path}?{delegated}"))
            .await
            .status(),
        200
    );
    assert_eq!(
        delegated_read(&d, &token, &format!("{path}/{id}/content?{delegated}"))
            .await
            .status(),
        200
    );
    crate::grant(&d.e, space, Role::Member, "reader").await;
    // Hold an actual old response across the replacement. Its immutable bytes
    // and content identity must remain paired, even when the catalogue changes.
    let old_read = delegated_read(&d, &token, &format!("{path}/{id}/content?{delegated}")).await;
    assert_eq!(old_read.status(), 200);
    assert_eq!(old_read.headers()["x-content-id"], content);
    assert_eq!(
        write(&d, &token, &write_path, b"silent overwrite", Uuid::new_v4())
            .await
            .0,
        409
    );
    let update = format!("{write_path}&expected_content_id={content}");
    let (left, right) = tokio::join!(
        write(&d, &token, &update, b"new", Uuid::new_v4()),
        write(&d, &token, &update, b"new", Uuid::new_v4())
    );
    assert!(
        (left.0 == 200 && right.0 == 409) || (left.0 == 409 && right.0 == 200),
        "{left:?} {right:?}"
    );
    let new = if left.0 == 200 { left.1 } else { right.1 };
    assert_eq!(
        axum::body::to_bytes(old_read.into_body(), 1000)
            .await
            .unwrap()
            .as_ref(),
        b"first"
    );
    assert_eq!(
        write(&d, &token, &update, b"stale read", Uuid::new_v4())
            .await
            .0,
        409
    );

    assert_eq!(new["document_id"], id);
    assert_eq!(
        write(
            &d,
            &token,
            &format!("{write_path}&source_content_id={content}"),
            b"stale preview",
            Uuid::new_v4()
        )
        .await
        .0,
        409
    );
    let current = new["content_id"].as_str().unwrap();
    let preview = write(
        &d,
        &token,
        &format!("{write_path}&source_content_id={current}"),
        b"pdf",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(preview.0, 200, "{preview:?}");
    let response = d
        .request(
            "reader",
            "GET",
            &format!("{path}/{id}/content"),
            Body::empty(),
            "",
            None,
        )
        .await;
    assert_eq!(response.status(), 200);
    assert_eq!(
        axum::body::to_bytes(response.into_body(), 1000)
            .await
            .unwrap()
            .as_ref(),
        b"new"
    );
    let counters: Vec<(i64, i64)> =
        sqlx::query_as("select used_bytes,reserved_bytes from storage_budget order by scope")
            .fetch_all(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(counters, vec![(3, 0), (3, 0)]);
    let no_ingestion: i64 = sqlx::query_scalar("select count(*) from document_processing")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(no_ingestion, 0);
    d.proxy.fault.lock().await.deny_put = true;
    let failed = write(
        &d,
        &token,
        &format!("{write_path}&expected_content_id={current}"),
        b"interrupted",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(failed.0, 503, "{failed:?}");
    d.proxy.fault.lock().await.deny_put = false;
    let reserved: i64 =
        sqlx::query_scalar("select sum(reserved_bytes)::bigint from storage_budget")
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(reserved, 0);
    // A source with the same name remains admissible while its output is being
    // replaced, even with one file allowed in each inventory.
    let gate = Arc::new(crate::support::Gate::default());
    d.proxy.fault.lock().await.hold_put = Some(gate.clone());
    let replacing = format!("{write_path}&expected_content_id={current}");
    let (output, source) = tokio::join!(
        write(&d, &token, &replacing, b"next", Uuid::new_v4()),
        async {
            tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
                .await
                .unwrap();
            let source = attach(&d, "reader", space, session, "deck.pptx", b"source").await;
            gate.release.notify_one();
            source
        }
    );
    assert_eq!(output.0, 200, "{output:?}");
    assert_eq!(source.0, 201, "{source:?}");
    let attachments = json_response(
        d.request(
            "reader",
            "GET",
            &format!("/spaces/{space}/sessions/{session}/attachments"),
            Body::empty(),
            "",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(attachments.0, 200);
    assert_eq!(attachments.1.as_array().unwrap().len(), 1);
    assert_eq!(attachments.1[0]["document_id"], source.1["document_id"]);
    finish_processing(
        &d,
        source.1["document_id"].as_str().unwrap().parse().unwrap(),
    )
    .await;
    let erased = json_response(
        d.request(
            "reader",
            "DELETE",
            &format!("/spaces/{space}/sessions/{session}"),
            Body::empty(),
            "",
            None,
        )
        .await,
    )
    .await;
    assert_eq!(erased.0, 202, "{erased:?}");
    let deletion: Uuid =
        sqlx::query_scalar("select deletion_id from session_metadata where session_id=$1")
            .bind(session)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    sqlx::query("update deletion set due_at=clock_timestamp() where id=$1")
        .bind(deletion)
        .execute(&d.e.pool)
        .await
        .unwrap();
    d.storage.purge_retired_originals(deletion).await.unwrap();
    assert_eq!(
        status(&d, "reader", "GET", &format!("{path}/{id}/content")).await,
        404
    );
    let remaining: i64 =
        sqlx::query_scalar("select count(*) from document_content where cleaned_at is null")
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(remaining, 0);
    let used: i64 = sqlx::query_scalar("select sum(used_bytes)::bigint from storage_budget")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(used, 0);
}

async fn delegated_json(
    d: &Documents,
    token: &str,
    method: &str,
    path: &str,
    body: Value,
    key: Uuid,
) -> (u16, Value) {
    json_response(
        d.app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/v1{path}"))
                    .header("authorization", format!("Bearer {token}"))
                    .header("idempotency-key", key.to_string())
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
}

async fn person_json(
    d: &Documents,
    user: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (u16, Value) {
    let key = Some(Uuid::new_v4());
    json_response(
        d.request(
            user,
            method,
            path,
            Body::from(body.to_string()),
            "application/json",
            key,
        )
        .await,
    )
    .await
}

async fn used_bytes(d: &Documents) -> i64 {
    sqlx::query_scalar("select used_bytes from storage_budget where scope='local'")
        .fetch_one(&d.e.pool)
        .await
        .unwrap()
}

/// PostgreSQL's wait graph is the signal: never release a gate on elapsed time alone.
async fn wiki_waiter(pool: &sqlx::PgPool, blocker: i32, query: &str) -> i32 {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let pid: Option<i32> = sqlx::query_scalar(
                "select pid from pg_stat_activity where datname=current_database()
                and $1=any(pg_blocking_pids(pid)) and query like $2",
            )
            .bind(blocker)
            .bind(query)
            .fetch_optional(pool)
            .await
            .unwrap();
            if let Some(pid) = pid {
                return pid;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("expected {query} to be blocked by {blocker}"))
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_mutation_and_conversation_file_creation_do_not_deadlock() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    // Existing budget rows are the normal path; their initial FK checks would
    // otherwise acquire KEY SHARE before the file reaches its document insert.
    let seed = write(&d, &token,
        &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=seed/deck.pptx"),
        b"seed", Uuid::new_v4()).await;
    assert_eq!(seed.0, 200, "{seed:?}");
    let d = Arc::new(d);
    let mut gate = d.e.pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    // Stop the real reservation after it owns the conversation, before its FK check.
    sqlx::query("lock table document in share mode")
        .execute(&mut *gate)
        .await
        .unwrap();
    let writer = d.clone();
    let writer_token = token.clone();
    let file = tokio::spawn(async move {
        write(&writer, &writer_token,
            &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=deck.pptx"),
            b"file", Uuid::new_v4()).await
    });
    let writer_pid = wiki_waiter(&d.e.pool, blocker, "insert into document(%").await;
    let proposer = d.clone();
    let wiki = tokio::spawn(async move {
        delegated_json(&proposer, &token, "POST",
            &format!("/spaces/{space}/wiki/proposals/page?person=reader&run=test-run&agent={agent}&session_id={session}"),
            json!({"title":"Concurrent draft","content_md":"---\ntype: topic\n---\ntext"}), Uuid::new_v4()).await
    });
    // Wiki now owns space and waits for this writer's conversation row.
    wiki_waiter(&d.e.pool, writer_pid, "select agent_instance_id,%").await;
    gate.rollback().await.unwrap();
    let (file, wiki) = tokio::time::timeout(Duration::from_secs(10), async {
        (file.await.unwrap(), wiki.await.unwrap())
    })
    .await
    .unwrap();
    assert_eq!((file.0, wiki.0), (200, 201), "file={file:?}, wiki={wiki:?}");
    assert_eq!(wiki.1["status"], "draft");
    let stored: (String, i64) = sqlx::query_as("select u.status,c.size from document_upload u
        join document d on d.id=u.target_document_id join document_content c on c.id=d.current_content_id
        where u.session_id=$1 and u.purpose='output' and u.parent_path=''")
        .bind(session).fetch_one(&d.e.pool).await.unwrap();
    assert_eq!(stored, ("stored".into(), 4));
}

async fn enable_wiki(d: &Documents, space: Uuid) {
    for statement in [
        "insert into runtime_catalog (runtime_id, reachable) values ('fixture', true) on conflict do nothing",
        "insert into capability_offer (source_id, capability_id, version, descriptor, advertised) values ('fixture', 'team_wiki', '1', '{}', true)",
        "insert into organization_capability (organization_id, source_id, capability_id, enabled_by) select organization_id, 'fixture', 'team_wiki', 'fixture' from space where id=$1",
    ] {
        sqlx::query(statement)
            .bind(space)
            .execute(&d.e.pool)
            .await
            .unwrap();
    }
}

/// D4-D7, D14-D19: a conversation output becomes a frozen Wiki copy through one
/// arbitration; refusal deletes it and the content sweep retires its bytes.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_file_copies_conversation_output_and_is_arbitrated_by_people() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let d = Arc::new(d);
    enable_wiki(&d, space).await;
    let files = format!("/spaces/{space}/sessions/{session}/files");
    let written = format!("{files}?person=reader&run=test-run&agent={agent}&path=deck.pptx");
    let first = write(&d, &token, &written, b"first", Uuid::new_v4()).await;
    assert_eq!(first.0, 200, "{first:?}");
    let document = first.1["document_id"].as_str().unwrap().to_owned();
    let content = first.1["content_id"].as_str().unwrap().to_owned();
    let preview = write(
        &d,
        &token,
        &format!("{written}&source_content_id={content}"),
        b"pdf",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(preview.0, 200, "{preview:?}");
    let delegation = format!("person=reader&run=test-run&agent={agent}&session_id={session}");
    let wiki = format!("/spaces/{space}/wiki");
    // The agent drafts from its bound conversation; the current content is frozen.
    let key = Uuid::new_v4();
    let propose = format!("{wiki}/proposals/file?{delegation}");
    let draft = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        json!({"document_id": document}),
        key,
    )
    .await;
    assert_eq!(draft.0, 201, "{draft:?}");
    assert_eq!(draft.1["status"], "draft");
    assert_eq!(draft.1["kind"], "file");
    assert_eq!(draft.1["title"], "deck.pptx");
    assert_eq!(draft.1["agent_name"], "Assistant");
    assert_eq!(
        (draft.1["size"].clone(), draft.1["has_preview"].clone()),
        (json!(5), json!(true))
    );
    let id = draft.1["proposal_id"].as_str().unwrap().to_owned();
    assert_eq!(
        used_bytes(&d).await,
        10,
        "the draft copy counts in the space quota (D15)"
    );
    let replay = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        json!({"document_id": document}),
        key,
    )
    .await;
    assert_eq!(
        (replay.0, replay.1["proposal_id"].clone()),
        (200, json!(id))
    );
    // The same key with another target is a different request (B1).
    let other = json!({"document_id": document, "title": "other.pptx"});
    let conflict = delegated_json(&d, &token, "POST", &propose, other, key).await;
    assert_eq!(
        (conflict.0, conflict.1["code"].clone()),
        (409, json!("idempotency_conflict")),
        "{conflict:?}"
    );
    // Concurrent requests with one new key store one copy; the other waits or replays.
    let twin = Uuid::new_v4();
    let body = json!({"document_id": document, "title": "twin.pptx"});
    let (a, b) = tokio::join!(
        delegated_json(&d, &token, "POST", &propose, body.clone(), twin),
        delegated_json(&d, &token, "POST", &propose, body.clone(), twin)
    );
    let mut outcomes = [(a.0, a.1["code"].clone()), (b.0, b.1["code"].clone())];
    outcomes.sort_by_key(|o| o.0);
    let statuses = [outcomes[0].0, outcomes[1].0];
    assert!(
        statuses == [200, 201]
            || outcomes[1] == (409, json!("upload_in_progress")) && statuses[0] == 201,
        "{a:?} {b:?}"
    );
    let declined = format!(
        "{wiki}/proposals/{}",
        a.1["proposal_id"]
            .as_str()
            .or(b.1["proposal_id"].as_str())
            .unwrap()
    );
    assert_eq!(
        status(&d, "reader", "DELETE", &declined).await,
        204,
        "the author declines"
    );
    // Only its author sees a draft; confirmation and arbitration are a person's.
    let proposal = format!("{wiki}/proposals/{id}");
    assert_eq!(status(&d, "writer", "GET", &proposal).await, 404);
    assert_eq!(status(&d, "reader", "GET", &proposal).await, 200);
    let as_agent = format!("{proposal}/submit?{delegation}");
    assert_eq!(
        delegated_json(&d, &token, "POST", &as_agent, Value::Null, Uuid::new_v4())
            .await
            .0,
        403
    );
    let submitted = person_json(
        &d,
        "reader",
        "POST",
        &format!("{proposal}/submit"),
        Value::Null,
    )
    .await;
    assert_eq!(
        (submitted.0, submitted.1["status"].clone()),
        (200, json!("pending")),
        "{submitted:?}"
    );
    assert_eq!(
        status(&d, "reader", "POST", &format!("{proposal}/accept")).await,
        403
    );
    let queue = person_json(
        &d,
        "writer",
        "GET",
        &format!("{wiki}/proposals"),
        Value::Null,
    )
    .await;
    assert_eq!(
        queue.1["proposals"][0]["proposal_id"],
        json!(id),
        "{queue:?}"
    );
    assert_eq!(queue.1["proposals"][0]["outdated"], false);
    let bytes = d
        .request(
            "writer",
            "GET",
            &format!("{wiki}/revisions/{id}/content"),
            Body::empty(),
            "",
            None,
        )
        .await;
    assert_eq!(bytes.status(), 200);
    assert_eq!(
        to_bytes(bytes.into_body(), 100).await.unwrap().as_ref(),
        b"first"
    );
    // Hold the first acceptance at page insertion, then observe the second
    // waiting on its space lock before either can commit.
    let mut gate = d.e.pool.begin().await.unwrap();
    let blocker: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *gate)
        .await
        .unwrap();
    sqlx::query("lock table wiki_page in share mode")
        .execute(&mut *gate)
        .await
        .unwrap();
    let accept = |d: Arc<Documents>| {
        let path = format!("{proposal}/accept");
        tokio::spawn(async move { person_json(&d, "writer", "POST", &path, Value::Null).await })
    };
    let first = accept(d.clone());
    let first_pid = wiki_waiter(&d.e.pool, blocker, "insert into wiki_page(%").await;
    let second = accept(d.clone());
    wiki_waiter(
        &d.e.pool,
        first_pid,
        "select id from space%for no key update",
    )
    .await;
    gate.rollback().await.unwrap();
    let accepted = first.await.unwrap();
    let duplicate = second.await.unwrap();
    assert_eq!(duplicate.0, 404, "{duplicate:?}");
    assert_eq!(
        (accepted.0, accepted.1["status"].clone()),
        (200, json!("published")),
        "{accepted:?}"
    );
    let slug = accepted.1["slug"].as_str().unwrap().to_owned();
    let tree = person_json(&d, "reader", "GET", &format!("{wiki}/pages"), Value::Null).await;
    assert_eq!(tree.1["pages"].as_array().unwrap().len(), 1);
    assert_eq!(tree.1["pages"][0]["kind"], "file", "{tree:?}");
    assert_eq!(tree.1["pages"][0]["size"], 5);
    assert_eq!(tree.1["pages"][0]["document_id"], json!(id));
    assert_eq!(
        tree.1["pages"][0]["sha256"],
        json!(format!("{:x}", Sha256::digest(b"first")))
    );

    let published: i64 = sqlx::query_scalar(
        "select count(*) from wiki_page p join wiki_revision r
        on r.revision_id=p.current_revision_id and r.page_id=p.page_id
        where r.revision_id=$1 and r.status='published' and r.session_id is null",
    )
    .bind(Uuid::parse_str(&id).unwrap())
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(published, 1);
    let read = d
        .app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/v1{wiki}/revisions/{id}/preview?{delegation}"))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read.status(), 200);
    assert_eq!(
        to_bytes(read.into_body(), 100).await.unwrap().as_ref(),
        b"pdf"
    );
    // A person's own proposal from their conversation keeps its agent provenance (Q2).
    let next = write(
        &d,
        &token,
        &format!("{written}&expected_content_id={content}"),
        b"second!",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(next.0, 200, "{next:?}");
    let manual = format!("{wiki}/proposals/file?session_id={session}");
    let version = json!({"document_id": document, "expected_content_id": content, "slug": slug, "base_revision_id": id});
    assert_eq!(
        person_json(&d, "reader", "POST", &manual, version.clone())
            .await
            .0,
        409,
        "content_changed"
    );
    let mut version = version;
    version["expected_content_id"] = next.1["content_id"].clone();
    let pending = person_json(&d, "reader", "POST", &manual, version).await;
    assert_eq!(
        (pending.0, pending.1["status"].clone()),
        (201, json!("pending")),
        "{pending:?}"
    );
    assert_eq!(pending.1["agent_name"], "Assistant");
    assert_eq!(used_bytes(&d).await, 7 + 5 + 7);
    // A refusal deletes the proposal; the sweep then retires its copy and its document.
    let refused = format!(
        "{wiki}/proposals/{}",
        pending.1["proposal_id"].as_str().unwrap()
    );
    assert_eq!(status(&d, "writer", "DELETE", &refused).await, 204);
    assert_eq!(status(&d, "writer", "GET", &refused).await, 404);
    assert_eq!(used_bytes(&d).await, 7 + 5);
    d.storage.cleanup_tick().await.unwrap();
    let cleaned: bool = sqlx::query_scalar("select bool_and(c.cleaned_at is not null) from document_content c join document d on d.id=c.document_id where d.purpose='wiki' and d.current_content_id is null")
        .fetch_one(&d.e.pool).await.unwrap();
    assert!(cleaned);
    // Deleting the file entry retires the accepted copy too (D21).
    let entry = person_json(
        &d,
        "reader",
        "GET",
        &format!("{wiki}/pages/{slug}"),
        Value::Null,
    )
    .await;
    let page = entry.1["page"]["page_id"].as_str().unwrap();
    assert_eq!(
        status(&d, "writer", "DELETE", &format!("{wiki}/pages/{page}")).await,
        204
    );
    assert_eq!(used_bytes(&d).await, 7);
    let gone = delegated_json(
        &d,
        &token,
        "GET",
        &format!("{proposal}?{delegation}"),
        Value::Null,
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(gone.0, 404, "a deleted entry's revision no longer exists");
    // Pages: a member's manual proposals wait; accepting one outdates its twin (D17, D18).
    let page = json!({"title": "Guide", "content_md": "text"});
    let proposals = format!("{wiki}/proposals/page");
    let one = person_json(&d, "reader", "POST", &proposals, page.clone()).await;
    let two = person_json(&d, "reader", "POST", &proposals, page).await;
    assert_eq!(
        (one.0, one.1["status"].clone(), one.1["agent_name"].clone()),
        (201, json!("pending"), Value::Null),
        "{one:?}"
    );
    let accept = |p: &Value| {
        format!(
            "{wiki}/proposals/{}/accept",
            p["proposal_id"].as_str().unwrap()
        )
    };
    assert_eq!(status(&d, "writer", "POST", &accept(&one.1)).await, 200);
    let twin = format!(
        "{wiki}/proposals/{}",
        two.1["proposal_id"].as_str().unwrap()
    );
    let outdated = person_json(&d, "reader", "GET", &twin, Value::Null).await;
    assert_eq!(outdated.1["outdated"], true, "{outdated:?}");
    assert_eq!(status(&d, "writer", "POST", &accept(&two.1)).await, 409);
    assert_eq!(
        status(&d, "reader", "DELETE", &twin).await,
        204,
        "the author withdraws"
    );
    // An agent's page draft is invisible to editors until its author submits it.
    let drafted = delegated_json(
        &d,
        &token,
        "POST",
        &format!("{proposals}?{delegation}"),
        json!({"title": "Notes", "content_md": "---\ntype: topic\n---\nx"}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(drafted.1["status"], "draft", "{drafted:?}");
    let queue = person_json(
        &d,
        "writer",
        "GET",
        &format!("{wiki}/proposals"),
        Value::Null,
    )
    .await;
    assert_eq!(queue.1["proposals"], json!([]), "{queue:?}");
    // Deleting the conversation takes its drafts at once and releases their copies.
    let used = used_bytes(&d).await;
    let copy = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        json!({"document_id": document}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(copy.0, 201, "{copy:?}");
    assert_eq!(used_bytes(&d).await, used + 7);
    let erased = d
        .request(
            "reader",
            "DELETE",
            &format!("/spaces/{space}/sessions/{session}"),
            Body::empty(),
            "",
            None,
        )
        .await;
    assert_eq!(erased.status(), 202);
    let drafts: i64 =
        sqlx::query_scalar("select count(*) from wiki_revision where status='proposed'")
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    // The conversation's own output retires with it too.
    assert_eq!((drafts, used_bytes(&d).await), (0, used - 7));
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_file_replay_binds_the_request_not_the_current_source() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let files = format!(
        "/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}"
    );
    let mut documents = Vec::new();
    for path in ["analyse/budget.xlsx", "consolidation/budget.xlsx"] {
        let written = write(
            &d,
            &token,
            &format!("{files}&path={path}"),
            b"first",
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(written.0, 200, "{written:?}");
        documents.push(written.1);
    }
    assert_ne!(documents[0]["document_id"], documents[1]["document_id"]);
    let propose = format!(
        "/spaces/{space}/wiki/proposals/file?person=reader&run=test-run&agent={agent}&session_id={session}"
    );
    let key = Uuid::new_v4();
    let body = json!({"document_id": documents[0]["document_id"]});
    let first = delegated_json(&d, &token, "POST", &propose, body.clone(), key).await;
    assert_eq!(first.0, 201, "{first:?}");
    let other = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        json!({"document_id": documents[1]["document_id"]}),
        key,
    )
    .await;
    assert_eq!(
        (other.0, other.1["code"].clone()),
        (409, json!("idempotency_conflict")),
        "{other:?}"
    );
    // Options are request values: specifying even the effective default differs
    // from omitting it. Neither a nonexistent target nor an unknown content bypasses it.
    for patch in [
        json!({"title": "budget.xlsx"}),
        json!({"parent_slug": "another-parent"}),
        json!({"expected_content_id": documents[0]["content_id"]}),
        json!({"expected_content_id": Uuid::new_v4()}),
        json!({"slug": "another-file", "base_revision_id": Uuid::new_v4()}),
    ] {
        let mut changed = body.clone();
        changed
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let rejected = delegated_json(&d, &token, "POST", &propose, changed, key).await;
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict")),
            "{rejected:?}"
        );
    }
    // A live second conversation is still a different request, before source lookup.
    let other_session = conversation(&d, "reader", space).await;
    let other_agent: Uuid =
        sqlx::query_scalar("select agent_instance_id from session_metadata where session_id=$1")
            .bind(other_session)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    let other_path = format!(
        "/spaces/{space}/wiki/proposals/file?person=reader&run=test-run&agent={other_agent}&session_id={other_session}"
    );
    let rejected = delegated_json(&d, &token, "POST", &other_path, body.clone(), key).await;
    assert_eq!(
        (rejected.0, rejected.1["code"].clone()),
        (409, json!("idempotency_conflict"))
    );

    let organization: Uuid = sqlx::query_scalar("select organization_id from space where id=$1")
        .bind(space)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    let organization_session = conversation(&d, "reader", organization).await;
    let organization_agent: Uuid =
        sqlx::query_scalar("select agent_instance_id from session_metadata where session_id=$1")
            .bind(organization_session)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    let other_space = format!(
        "/spaces/{organization}/wiki/proposals/file?person=reader&run=test-run&agent={organization_agent}&session_id={organization_session}"
    );
    let rejected = delegated_json(&d, &token, "POST", &other_space, body.clone(), key).await;
    assert_eq!(
        (rejected.0, rejected.1["code"].clone()),
        (409, json!("idempotency_conflict"))
    );
    let output_key: Uuid =
        sqlx::query_scalar("select request_key from document_upload where content_id=$1")
            .bind(Uuid::parse_str(documents[0]["content_id"].as_str().unwrap()).unwrap())
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    let other_operation =
        delegated_json(&d, &token, "POST", &propose, body.clone(), output_key).await;
    assert_eq!(
        (other_operation.0, other_operation.1["code"].clone()),
        (409, json!("idempotency_conflict"))
    );

    let explicit_key = Uuid::new_v4();
    let explicit = json!({"document_id": documents[0]["document_id"],
        "expected_content_id": documents[0]["content_id"], "title": "  cafe\u{301}.xlsx  "});
    let named = delegated_json(&d, &token, "POST", &propose, explicit.clone(), explicit_key).await;
    assert_eq!(named.0, 201, "{named:?}");
    let mut normalized = explicit.clone();
    normalized["title"] = json!("café.xlsx");
    let replay = delegated_json(&d, &token, "POST", &propose, normalized, explicit_key).await;
    assert_eq!((replay.0, replay.1), (200, named.1.clone()));
    for field in ["title", "expected_content_id"] {
        let mut omitted = explicit.clone();
        omitted.as_object_mut().unwrap().remove(field);
        let rejected = delegated_json(&d, &token, "POST", &propose, omitted, explicit_key).await;
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict"))
        );
    }
    // Updating the source must not invalidate either original request, even one
    // explicitly naming its old content. No replay may publish new bytes.
    let updated = write(
        &d,
        &token,
        &format!(
            "{files}&path=analyse/budget.xlsx&expected_content_id={}",
            documents[0]["content_id"].as_str().unwrap()
        ),
        b"second version",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(updated.0, 200, "{updated:?}");
    let used = used_bytes(&d).await;
    d.proxy.fault.lock().await.deny_put = true;
    for (request, request_key, proposal) in [
        (body.clone(), key, first.1.clone()),
        (explicit.clone(), explicit_key, named.1.clone()),
    ] {
        let replay = delegated_json(&d, &token, "POST", &propose, request, request_key).await;
        assert_eq!((replay.0, replay.1), (200, proposal.clone()));
        let response = d.app.clone().oneshot(Request::builder()
            .uri(format!("/v1/spaces/{space}/wiki/revisions/{}/content?person=reader&run=test-run&agent={agent}&session_id={session}", proposal["proposal_id"].as_str().unwrap()))
            .header("authorization", format!("Bearer {token}"))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(
            to_bytes(response.into_body(), 100).await.unwrap().as_ref(),
            b"first"
        );
    }
    let mut nulls = body.clone();
    for field in [
        "title",
        "parent_slug",
        "expected_content_id",
        "slug",
        "base_revision_id",
    ] {
        nulls[field] = Value::Null;
    }
    assert_eq!(
        delegated_json(&d, &token, "POST", &propose, nulls, key)
            .await
            .0,
        200
    );
    assert_eq!(used_bytes(&d).await, used);
    let receipts: i64 =
        sqlx::query_scalar("select count(*) from document_upload where purpose='wiki'")
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(receipts, 2);
    // A deleted proposal leaves its receipt. Same request: 404; changed request: 409.
    sqlx::query("delete from wiki_revision where revision_id=$1")
        .bind(Uuid::parse_str(first.1["proposal_id"].as_str().unwrap()).unwrap())
        .execute(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(
        delegated_json(&d, &token, "POST", &propose, body.clone(), key)
            .await
            .0,
        404
    );
    let gone_conflict = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        json!({"document_id": documents[1]["document_id"]}),
        key,
    )
    .await;
    assert_eq!(
        (gone_conflict.0, gone_conflict.1["code"].clone()),
        (409, json!("idempotency_conflict"))
    );
    let remaining: (i64, i64) = sqlx::query_as("select (select count(*) from wiki_revision), (select count(*) from document_upload where purpose='wiki')")
        .fetch_one(&d.e.pool).await.unwrap();
    assert_eq!(remaining, (1, 2));
    deletion()
        .accept_session(&d.e.pool, "reader", space, session, false)
        .await
        .unwrap();
    assert_eq!(
        delegated_json(&d, &token, "POST", &propose, body, key)
            .await
            .0,
        404
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_file_replay_checks_identity_during_copy_and_after_failure() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let d = Arc::new(d);
    let files = format!(
        "/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=deck.pptx"
    );
    let source = write(&d, &token, &files, b"first", Uuid::new_v4()).await;
    assert_eq!(source.0, 200, "{source:?}");
    let propose = format!(
        "/spaces/{space}/wiki/proposals/file?person=reader&run=test-run&agent={agent}&session_id={session}"
    );
    for fail in [false, true] {
        let key = Uuid::new_v4();
        let body = json!({"document_id": source.1["document_id"]});
        let gate = Arc::new(crate::support::Gate::default());
        d.proxy.fault.lock().await.hold_put = Some(gate.clone());
        d.proxy.fault.lock().await.deny_put = fail;
        let (sender, sender_token, path, request) =
            (d.clone(), token.clone(), propose.clone(), body.clone());
        let copying = tokio::spawn(async move {
            delegated_json(&sender, &sender_token, "POST", &path, request, key).await
        });
        tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
            .await
            .unwrap();
        let snapshot: (Uuid, i64) =
            sqlx::query_as("select id,reserved_bytes from document_upload where request_key=$1")
                .bind(key)
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(snapshot.1, 5);
        let pending = delegated_json(&d, &token, "POST", &propose, body.clone(), key).await;
        let changed = json!({"document_id": source.1["document_id"], "title": "changed.pptx"});
        let rejected = delegated_json(&d, &token, "POST", &propose, changed.clone(), key).await;
        gate.release.notify_one();
        let first = tokio::time::timeout(Duration::from_secs(10), copying)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (pending.0, pending.1["code"].clone()),
            (409, json!("upload_in_progress"))
        );
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict"))
        );
        let replay = delegated_json(&d, &token, "POST", &propose, body, key).await;
        if fail {
            assert_ne!(first.0, 201, "{first:?}");
            assert_eq!(
                (replay.0, replay.1["code"].clone()),
                (409, json!("upload_failed"))
            );
        } else {
            assert_eq!(
                (first.0, first.1["proposal_id"].clone()),
                (201, json!(snapshot.0))
            );
            assert_eq!((replay.0, replay.1), (200, first.1));
        }
        let rejected = delegated_json(&d, &token, "POST", &propose, changed, key).await;
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict"))
        );
    }
    let counts: (i64, i64, i64) = sqlx::query_as(
        "select
        (select count(*) from document_upload where purpose='wiki'),
        (select count(*) from document where purpose='wiki'),
        (select sum(reserved_bytes)::bigint from storage_budget)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(counts, (2, 1, 0));
    assert_eq!(used_bytes(&d).await, 10);
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_file_replay_preserves_parent_and_replacement_identity() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    enable_wiki(&d, space).await;
    let source = write(&d, &token,
        &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=deck.pptx"),
        b"first", Uuid::new_v4()).await;
    assert_eq!(source.0, 200, "{source:?}");
    let wiki = format!("/spaces/{space}/wiki");
    let parent = person_json(
        &d,
        "writer",
        "POST",
        &format!("{wiki}/proposals/page"),
        json!({"title": "Reports", "content_md": "Reports"}),
    )
    .await;
    assert_eq!(parent.0, 201, "{parent:?}");
    let propose = format!(
        "{wiki}/proposals/file?person=reader&run=test-run&agent={agent}&session_id={session}"
    );
    let key = Uuid::new_v4();
    let body = json!({"document_id": source.1["document_id"], "parent_slug": parent.1["slug"]});
    let first = delegated_json(&d, &token, "POST", &propose, body.clone(), key).await;
    assert_eq!(first.0, 201, "{first:?}");
    for parent in [Value::Null, json!("another-parent")] {
        let mut changed = body.clone();
        changed["parent_slug"] = parent;
        let rejected = delegated_json(&d, &token, "POST", &propose, changed, key).await;
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict"))
        );
    }
    let proposal = format!(
        "{wiki}/proposals/{}",
        first.1["proposal_id"].as_str().unwrap()
    );
    assert_eq!(
        status(&d, "reader", "POST", &format!("{proposal}/submit")).await,
        200
    );
    let accepted = person_json(
        &d,
        "writer",
        "POST",
        &format!("{proposal}/accept"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let updated = write(&d, &token,
        &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=deck.pptx&expected_content_id={}", source.1["content_id"].as_str().unwrap()),
        b"second version", Uuid::new_v4()).await;
    assert_eq!(updated.0, 200, "{updated:?}");
    let replay = delegated_json(&d, &token, "POST", &propose, body, key).await;
    assert_eq!((replay.0, replay.1), (200, accepted.1.clone()));
    let replacement_key = Uuid::new_v4();
    let replacement = json!({"document_id": source.1["document_id"],
        "slug": accepted.1["slug"], "base_revision_id": accepted.1["proposal_id"]});
    let draft = delegated_json(
        &d,
        &token,
        "POST",
        &propose,
        replacement.clone(),
        replacement_key,
    )
    .await;
    assert_eq!(draft.0, 201, "{draft:?}");
    for patch in [
        json!({"slug": "different-file"}),
        json!({"base_revision_id": Uuid::new_v4()}),
        json!({"slug": null}),
        json!({"base_revision_id": null}),
        json!({"slug": null, "base_revision_id": null}),
    ] {
        let mut changed = replacement.clone();
        changed
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let rejected = delegated_json(&d, &token, "POST", &propose, changed, replacement_key).await;
        assert_eq!(
            (rejected.0, rejected.1["code"].clone()),
            (409, json!("idempotency_conflict"))
        );
    }
    let replay = delegated_json(&d, &token, "POST", &propose, replacement, replacement_key).await;
    assert_eq!((replay.0, replay.1), (200, draft.1));
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_copy_cannot_publish_after_concurrent_destination_deletion() {
    for delete_space in [false, true] {
        let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
        let d = Arc::new(d);
        let written = write(&d, &token,
            &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=deck.pptx"),
            b"source", Uuid::new_v4()).await;
        assert_eq!(written.0, 200, "{written:?}");
        let gate = Arc::new(crate::support::Gate::default());
        d.proxy.fault.lock().await.hold_put = Some(gate.clone());
        let proposer = d.clone();
        let key = Uuid::new_v4();
        let copying = tokio::spawn(async move {
            delegated_json(&proposer, &token, "POST",
                &format!("/spaces/{space}/wiki/proposals/file?person=reader&run=test-run&agent={agent}&session_id={session}"),
                json!({"document_id":written.1["document_id"]}), key).await
        });
        tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
            .await
            .unwrap();
        // The reservation committed, but the actual publication has not started.
        // Retirement must finish while remote IO is held, then fence that publication.
        let retired = tokio::time::timeout(Duration::from_secs(1), async {
            if delete_space {
                deletion()
                    .accept(&d.e.pool, "fixture-root", space, false)
                    .await
            } else {
                deletion()
                    .accept_session(&d.e.pool, "reader", space, session, false)
                    .await
            }
        })
        .await
        .unwrap()
        .unwrap();
        gate.release.notify_one();
        let copied = copying.await.unwrap();
        assert_eq!(copied.0, if delete_space { 409 } else { 404 }, "{copied:?}");
        let counts: (i64, i64, i64) = sqlx::query_as(
            "select
            (select count(*) from wiki_revision), (select count(*) from wiki_page),
            (select count(*) from document where purpose='wiki')",
        )
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
        assert_eq!(counts, (0, 0, 0));
        let attempt: String =
            sqlx::query_scalar("select status from document_upload where request_key=$1")
                .bind(key)
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(attempt, "failed");
        let reserved: i64 =
            sqlx::query_scalar("select sum(reserved_bytes)::bigint from storage_budget")
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(reserved, 0);
        assert_eq!(used_bytes(&d).await, 0);
        let retired_source: Option<Uuid> = sqlx::query_scalar(
            "select deletion_id from document where session_id=$1 and purpose='output'",
        )
        .bind(session)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
        assert_eq!(retired_source, Some(retired.id));
    }
}

async fn wiki_parent(d: &Documents, wiki: &str, title: &str) -> Value {
    let parent = person_json(
        d,
        "writer",
        "POST",
        &format!("{wiki}/proposals/page"),
        json!({"title": title, "content_md": title}),
    )
    .await;
    assert_eq!(parent.0, 201, "{parent:?}");
    let page = person_json(
        d,
        "writer",
        "GET",
        &format!("{wiki}/pages/{}", parent.1["slug"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(page.0, 200, "{page:?}");
    page.1["page"].clone()
}

async fn wiki_page_move_keeps_accepted_content(with_history: bool) {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    enable_wiki(&d, space).await;
    let wiki = format!("/spaces/{space}/wiki");
    let old = wiki_parent(&d, &wiki, "Old").await;
    let new = wiki_parent(&d, &wiki, "New").await;
    let draft = delegated_json(
        &d,
        &token,
        "POST",
        &format!(
            "{wiki}/proposals/page?person=reader&run=test-run&agent={agent}&session_id={session}"
        ),
        json!({"title": "Child", "content_md": "---\ntype: topic\n---\noriginal text", "parent_slug": old["slug"]}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(draft.0, 201, "{draft:?}");
    let revision: Uuid = draft.1["proposal_id"].as_str().unwrap().parse().unwrap();
    let proposal = format!("{wiki}/proposals/{revision}");
    assert_eq!(
        status(&d, "reader", "POST", &format!("{proposal}/submit")).await,
        200
    );
    let accepted = person_json(
        &d,
        "writer",
        "POST",
        &format!("{proposal}/accept"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    assert_eq!(accepted.1["parent_slug"], old["slug"]);
    let child = person_json(
        &d,
        "writer",
        "GET",
        &format!("{wiki}/pages/{}", accepted.1["slug"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(child.0, 200, "{child:?}");
    let page: Uuid = child.1["page"]["page_id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let path = format!("{wiki}/pages/{page}");
    if with_history {
        let edited = person_json(
            &d,
            "writer",
            "PUT",
            &format!("{path}/content"),
            json!({"content_md": "new text", "base_revision_id": revision}),
        )
        .await;
        assert_eq!(edited.0, 200, "{edited:?}");
    }
    let history = person_json(
        &d,
        "writer",
        "GET",
        &format!("{path}/revisions"),
        Value::Null,
    )
    .await;
    assert_eq!(history.0, 200, "{history:?}");
    assert_eq!(
        history.1["revisions"].as_array().unwrap().len(),
        if with_history { 2 } else { 1 }
    );
    let provenance: Value = sqlx::query_scalar(
        "select to_jsonb(r) - 'proposed_parent_page_id' from wiki_revision r where revision_id=$1",
    )
    .bind(revision)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(provenance["author_user_id"], "reader");
    assert_eq!(provenance["agent_instance_id"], json!(agent));
    assert_eq!(provenance["agent_name"], "Assistant");
    assert_eq!(provenance["reviewed_by"], "writer");
    assert!(provenance["reviewed_at"].is_string());
    let moved = person_json(
        &d,
        "writer",
        "PATCH",
        &path,
        json!({"parent_page_id": new["page_id"]}),
    )
    .await;
    assert_eq!(moved.0, 200, "{moved:?}");
    assert_eq!(
        status(
            &d,
            "writer",
            "DELETE",
            &format!("{wiki}/pages/{}", old["page_id"].as_str().unwrap())
        )
        .await,
        204
    );
    let after = person_json(
        &d,
        "writer",
        "GET",
        &format!("{path}/revisions"),
        Value::Null,
    )
    .await;
    assert_eq!(
        after, history,
        "all retained texts and provenance must survive"
    );
    let after = person_json(
        &d,
        "writer",
        "GET",
        &format!("{wiki}/pages/{}", accepted.1["slug"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(after.0, 200);
    assert_eq!(after.1["page"]["page_id"], json!(page));
    assert_eq!(after.1["page"]["parent_page_id"], new["page_id"]);
    assert_eq!(
        after.1["content_md"],
        if with_history {
            "new text"
        } else {
            "---\ntype: topic\n---\noriginal text"
        }
    );
    let retained: Value = sqlx::query_scalar(
        "select to_jsonb(r) - 'proposed_parent_page_id' from wiki_revision r where revision_id=$1",
    )
    .bind(revision)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(retained, provenance);
    let published = person_json(&d, "reader", "GET", &proposal, Value::Null).await;
    assert_eq!(published.0, 200);
    assert_eq!(published.1["proposal_id"], json!(revision));
    assert_eq!(published.1["parent_slug"], new["slug"]);
    // The same entry still owns its history and dependent edit/creation proposals.
    let edit = person_json(&d, "reader", "POST", &format!("{wiki}/proposals/edit"),
        json!({"slug": accepted.1["slug"], "base_revision_id": after.1["revision_id"], "content_md": "pending edit"})).await;
    assert_eq!(edit.0, 201, "{edit:?}");
    let pending = person_json(&d, "reader", "POST", &format!("{wiki}/proposals/page"),
        json!({"parent_slug": accepted.1["slug"], "title": "Pending child", "content_md": "pending"})).await;
    assert_eq!(pending.0, 201, "{pending:?}");
    assert_eq!(status(&d, "writer", "DELETE", &path).await, 204);
    let left: i64 = sqlx::query_scalar(
        "select count(*) from wiki_revision where page_id=$1 or proposed_parent_page_id=$1",
    )
    .bind(page)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(left, 0);
    let remaining: Vec<Uuid> =
        sqlx::query_scalar("select page_id from wiki_page where space_id=$1")
            .bind(space)
            .fetch_all(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(json!(remaining), json!([new["page_id"]]));
    for proposal in [&edit.1, &pending.1] {
        assert_eq!(
            status(
                &d,
                "reader",
                "GET",
                &format!(
                    "{wiki}/proposals/{}",
                    proposal["proposal_id"].as_str().unwrap()
                )
            )
            .await,
            404
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_accepted_page_move_keeps_current_content() {
    wiki_page_move_keeps_accepted_content(false).await;
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_accepted_page_move_keeps_history() {
    wiki_page_move_keeps_accepted_content(true).await;
}

async fn wiki_file_parent_deletion(accept: bool) {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    enable_wiki(&d, space).await;
    let wiki = format!("/spaces/{space}/wiki");
    let old = wiki_parent(&d, &wiki, "Old").await;
    let new = wiki_parent(&d, &wiki, "New").await;
    let source = write(&d, &token,
        &format!("/spaces/{space}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=report.txt"),
        b"frozen bytes", Uuid::new_v4()).await;
    assert_eq!(source.0, 200, "{source:?}");
    let proposed = person_json(
        &d,
        "reader",
        "POST",
        &format!("{wiki}/proposals/file?session_id={session}"),
        json!({"document_id": source.1["document_id"], "parent_slug": old["slug"]}),
    )
    .await;
    assert_eq!(proposed.0, 201, "{proposed:?}");
    assert_eq!(proposed.1["status"], "pending");
    let revision: Uuid = proposed.1["proposal_id"].as_str().unwrap().parse().unwrap();
    let proposal = format!("{wiki}/proposals/{revision}");
    let mut page = None;
    if accept {
        let accepted = person_json(
            &d,
            "writer",
            "POST",
            &format!("{proposal}/accept"),
            Value::Null,
        )
        .await;
        assert_eq!(accepted.0, 200, "{accepted:?}");
        let entry = person_json(
            &d,
            "writer",
            "GET",
            &format!("{wiki}/pages/{}", accepted.1["slug"].as_str().unwrap()),
            Value::Null,
        )
        .await;
        assert_eq!(entry.0, 200, "{entry:?}");
        let path = format!(
            "{wiki}/pages/{}",
            entry.1["page"]["page_id"].as_str().unwrap()
        );
        let moved = person_json(
            &d,
            "writer",
            "PATCH",
            &path,
            json!({"parent_page_id": new["page_id"]}),
        )
        .await;
        assert_eq!(moved.0, 200, "{moved:?}");
        page = Some(path);
    }
    let snapshot_sql = "select jsonb_build_object('revision',to_jsonb(r),'document',to_jsonb(d),'content',to_jsonb(c)) from wiki_revision r join document d on d.id=r.document_id join document_content c on c.id=d.current_content_id where r.revision_id=$1";
    let before: Value = sqlx::query_scalar(snapshot_sql)
        .bind(revision)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(before["revision"]["author_user_id"], "reader");
    assert_eq!(before["revision"]["agent_instance_id"], json!(agent));
    assert_eq!(before["revision"]["agent_name"], "Assistant");
    assert_eq!(before["content"]["cleanup_after"], Value::Null);
    let quota = used_bytes(&d).await;
    assert_eq!(quota, 24);
    assert_eq!(
        status(
            &d,
            "writer",
            "DELETE",
            &format!("{wiki}/pages/{}", old["page_id"].as_str().unwrap())
        )
        .await,
        204
    );
    if let Some(path) = page {
        let after: Value = sqlx::query_scalar(snapshot_sql)
            .bind(revision)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
        assert_eq!(
            after, before,
            "accepted bytes, validation, provenance and cleanup state are unchanged"
        );
        assert_eq!(after["revision"]["reviewed_by"], "writer");
        assert!(after["revision"]["reviewed_at"].is_string());
        assert_eq!(used_bytes(&d).await, quota);
        let current_parent: Option<Uuid> =
            sqlx::query_scalar("select parent_page_id from wiki_page where current_revision_id=$1")
                .bind(revision)
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(json!(current_parent), new["page_id"]);
        let bytes = d
            .request(
                "writer",
                "GET",
                &format!("{wiki}/revisions/{revision}/content"),
                Body::empty(),
                "",
                None,
            )
            .await;
        assert_eq!(bytes.status(), 200);
        assert_eq!(
            to_bytes(bytes.into_body(), 100).await.unwrap().as_ref(),
            b"frozen bytes"
        );
        assert_eq!(status(&d, "writer", "DELETE", &path).await, 204);
    }
    assert_eq!(status(&d, "reader", "GET", &proposal).await, 404);
    assert_eq!(used_bytes(&d).await, 12, "only the source still counts");
    let retired: bool = sqlx::query_scalar("select d.current_content_id is null and c.cleanup_after is not null from document d join document_content c on c.document_id=d.id where d.id=$1")
        .bind(revision).fetch_one(&d.e.pool).await.unwrap();
    assert!(retired);
    let entries: i64 = sqlx::query_scalar("select count(*) from wiki_page where kind='file'")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(
        entries, 0,
        "pending files must never be published at the root"
    );
    d.storage.cleanup_tick().await.unwrap();
    let cleaned: bool = sqlx::query_scalar(
        "select cleaned_at is not null from document_content where document_id=$1",
    )
    .bind(revision)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert!(cleaned);
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_accepted_file_move_keeps_copy() {
    wiki_file_parent_deletion(true).await;
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_pending_file_dies_with_destination() {
    wiki_file_parent_deletion(false).await;
}

/// A real authenticated HTTP export, with mutable source bytes owned by the pod.
/// It has no CP catalogue document and no dependency on open_writable_document.
async fn writable_fixture(
    owner: &str,
    quota: i64,
) -> (
    Documents,
    Uuid,
    Uuid,
    Value,
    Arc<tokio::sync::Mutex<Vec<u8>>>,
) {
    let mut d = Documents::start(quota).await;
    let space = d.folder.space_id;
    enable_wiki(&d, space).await;
    let session = conversation_in_runtime(&d, owner, space, "fixture").await;
    let parent = wiki_parent(&d, &format!("/spaces/{space}/wiki"), "Recipes").await;
    let bytes = Arc::new(tokio::sync::Mutex::new(
        b"# Mayonnaise\n\nHuman correction: two yolks.\n".to_vec(),
    ));
    let source = bytes.clone();
    let auth = Arc::new(d.identity.auth().await);
    let expected = owner.to_string();
    let server_auth = auth.clone();
    let app = Router::new().route(
        "/capabilities/writable_document/sessions/{session}/documents/{document}/export",
        axum::routing::get(
            move |axum::extract::Path((asked_session, document)): axum::extract::Path<(
                Uuid,
                String,
            )>,
                  axum::extract::Query(query): axum::extract::Query<
                std::collections::HashMap<String, String>,
            >,
                  headers: axum::http::HeaderMap| {
                let (auth, expected, bytes) =
                    (server_auth.clone(), expected.clone(), source.clone());
                async move {
                    use axum::response::IntoResponse;
                    let token = headers
                        .get("authorization")
                        .and_then(|h| h.to_str().ok())
                        .and_then(|h| h.strip_prefix("Bearer "));
                    let user = auth.authenticate(token).await.unwrap();
                    if user.uid != expected || asked_session != session || document != "recipe" {
                        return axum::http::StatusCode::FORBIDDEN.into_response();
                    }
                    let data = bytes.lock().await.clone();
                    let digest = format!("{:x}", Sha256::digest(&data));
                    if query
                        .get("expected_sha256")
                        .is_some_and(|expected| expected != &digest)
                    {
                        return axum::http::StatusCode::CONFLICT.into_response();
                    }
                    if query.get("format").map(String::as_str) == Some("docx") {
                        return ([("x-source-sha256", digest)], b"PK-word-export".to_vec())
                            .into_response();
                    }
                    ([("content-type", "text/markdown")], data).into_response()
                }
            },
        ),
    );
    let workspace_auth = auth.clone();
    let workspace_owner = owner.to_owned();
    let workspace_bytes = bytes.clone();
    let app = app.route(
        "/agents/sessions/{session}/workspace/content",
        axum::routing::get(
            move |axum::extract::Path(asked): axum::extract::Path<Uuid>,
                  axum::extract::Query(query): axum::extract::Query<
                std::collections::HashMap<String, String>,
            >,
                  headers: axum::http::HeaderMap| {
                let (auth, owner, bytes) = (
                    workspace_auth.clone(),
                    workspace_owner.clone(),
                    workspace_bytes.clone(),
                );
                async move {
                    use axum::response::IntoResponse;
                    let token = headers
                        .get("authorization")
                        .and_then(|h| h.to_str().ok())
                        .and_then(|h| h.strip_prefix("Bearer "));
                    let user = auth.authenticate(token).await.unwrap();
                    if user.uid != owner
                        || asked != session
                        || query.get("path").map(String::as_str) != Some("tables/example.csv")
                    {
                        return axum::http::StatusCode::FORBIDDEN.into_response();
                    }
                    ([("content-type", "text/plain")], bytes.lock().await.clone()).into_response()
                }
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let mut platform = control_plane::agents::PlatformConfig::default();
    platform
        .runtime_catalog_sources
        .push(control_plane::agents::RuntimeCatalogSource {
            runtime_id: "fixture".into(),
            base_url: base.clone(),
            public_base_url: None,
            enabled: true,
        });
    d._pod = PreparationPod {
        base,
        task,
        default_activation: Default::default(),
    };
    d.app = api::router(
        api::AppState {
            agent_catalog: platform,
            pool: d.e.pool.clone(),
            auth,
            content: Some(d.storage.clone()),
            processing: None,
            directory: None,
            onboarding: Default::default(),
            lifecycle: deletion(),
        },
        "/v1",
        &[],
    );
    (d, space, session, parent, bytes)
}

fn writable_request(parent: &Value, bytes: &[u8]) -> Value {
    json!({"draft":{"kind":"writable_document","document_id":"recipe","sha256":format!("{:x}",Sha256::digest(bytes))},
        "title":"Mayonnaise.md","parent_slug":parent["slug"]})
}

async fn share_writable(
    d: &Documents,
    owner: &str,
    space: Uuid,
    session: Uuid,
    body: Value,
    key: Uuid,
) -> (u16, Value) {
    json_response(
        d.request(
            owner,
            "POST",
            &format!("/spaces/{space}/wiki/proposals/file?session_id={session}"),
            Body::from(body.to_string()),
            "application/json",
            Some(key),
        )
        .await,
    )
    .await
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_writable_publication_and_pending_survive_source_changes_and_deletion() {
    for owner in ["writer", "reader"] {
        let (d, space, session, parent, source) = writable_fixture(owner, 1024).await;
        let reviewed = source.lock().await.clone();
        let body = writable_request(&parent, &reviewed);
        let key = Uuid::new_v4();
        let availability = person_json(
            &d,
            owner,
            "GET",
            &format!("/spaces/{space}/wiki/availability?session_id={session}"),
            json!({}),
        )
        .await;
        assert_eq!(availability.1["can_publish"], owner == "writer");
        let first = share_writable(&d, owner, space, session, body.clone(), key).await;
        assert_eq!(first.0, 201, "{first:?}");
        assert_eq!(
            first.1["status"],
            if owner == "writer" {
                "published"
            } else {
                "pending"
            }
        );
        *source.lock().await = b"Original changed after sharing".to_vec();
        // Replays do not refetch a source, including after an uncertain response.
        let replay = share_writable(&d, owner, space, session, body.clone(), key).await;
        assert_eq!((replay.0, replay.1), (200, first.1.clone()));
        let mut conflicting = body.clone();
        conflicting["title"] = json!("Other.md");
        let conflict = share_writable(&d, owner, space, session, conflicting, key).await;
        assert_eq!(conflict.1["code"], "idempotency_conflict");
        deletion()
            .accept_session(&d.e.pool, owner, space, session, false)
            .await
            .unwrap();
        sqlx::query("delete from session_metadata where session_id=$1")
            .bind(session)
            .execute(&d.e.pool)
            .await
            .unwrap();
        let revision = first.1["proposal_id"].as_str().unwrap();
        let mut tx = d.e.pool.begin().await.unwrap();
        let mutation = sqlx::query(
            "update wiki_revision set source_writable_document_id='other' where revision_id=$1",
        )
        .bind(Uuid::parse_str(revision).unwrap())
        .execute(&mut *tx)
        .await
        .unwrap_err();
        assert_eq!(
            mutation.as_database_error().unwrap().code().as_deref(),
            Some("23514")
        );
        tx.rollback().await.unwrap();
        if owner == "reader" {
            let accepted = person_json(
                &d,
                "writer",
                "POST",
                &format!("/spaces/{space}/wiki/proposals/{revision}/accept"),
                json!({}),
            )
            .await;
            assert_eq!(accepted.0, 200, "{accepted:?}");
        }
        let response = d
            .request(
                "reader",
                "GET",
                &format!("/spaces/{space}/wiki/revisions/{revision}/content"),
                Body::empty(),
                "",
                None,
            )
            .await;
        assert_eq!(response.status(), 200);
        assert_eq!(
            to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
            reviewed
        );
        let counts: (i64,i64,i64) = sqlx::query_as("select (select count(*) from document where purpose='output'),(select count(*) from document where purpose='wiki'),(select sum(reserved_bytes)::bigint from storage_budget)")
            .fetch_one(&d.e.pool).await.unwrap();
        assert_eq!(counts, (0, 1, 0));
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_writable_refuses_foreign_sources_changed_content_and_invalid_destinations() {
    let (d, space, session, parent, source) = writable_fixture("reader", 1024).await;
    let body = writable_request(&parent, &source.lock().await);
    assert_eq!(
        share_writable(&d, "writer", space, session, body.clone(), Uuid::new_v4())
            .await
            .0,
        404
    );
    for identity in ["https://untrusted.test/private", "../recipe", ""] {
        let mut unsafe_source = body.clone();
        unsafe_source["draft"]["document_id"] = json!(identity);
        assert_eq!(
            share_writable(&d, "reader", space, session, unsafe_source, Uuid::new_v4())
                .await
                .0,
            422
        );
    }
    let mut mixed = body.clone();
    mixed["document_id"] = json!(Uuid::new_v4());
    assert_eq!(
        share_writable(&d, "reader", space, session, mixed, Uuid::new_v4())
            .await
            .0,
        422
    );
    let mut foreign = body.clone();
    foreign["draft"]["document_id"] = json!("foreign");
    assert_eq!(
        share_writable(&d, "reader", space, session, foreign, Uuid::new_v4())
            .await
            .0,
        403
    );
    for field in ["parent_slug", "sha256"] {
        let mut missing = body.clone();
        if field == "sha256" {
            missing["draft"].as_object_mut().unwrap().remove(field);
        } else {
            missing.as_object_mut().unwrap().remove(field);
        }
        assert_eq!(
            share_writable(&d, "reader", space, session, missing, Uuid::new_v4())
                .await
                .0,
            422
        );
    }
    let mut forbidden = body.clone();
    forbidden["parent_slug"] = json!("__rules__");
    assert_eq!(
        share_writable(&d, "reader", space, session, forbidden, Uuid::new_v4())
            .await
            .0,
        404
    );
    let mut gone = body.clone();
    gone["parent_slug"] = json!("unknown");
    assert_eq!(
        share_writable(&d, "reader", space, session, gone, Uuid::new_v4())
            .await
            .0,
        404
    );
    *source.lock().await = b"New human correction".to_vec();
    let stale = share_writable(&d, "reader", space, session, body, Uuid::new_v4()).await;
    assert_eq!(stale.1["code"], "content_changed");
    let count: i64 = sqlx::query_scalar("select count(*) from document_upload")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_writable_quota_and_transfer_failure_release_reservations() {
    for quota in [1, 1024] {
        let (d, space, session, parent, source) = writable_fixture("reader", quota).await;
        let body = writable_request(&parent, &source.lock().await);
        d.proxy.fault.lock().await.deny_put = true;
        let key = Uuid::new_v4();
        let failed = share_writable(&d, "reader", space, session, body.clone(), key).await;
        assert!(failed.0 >= 400, "{failed:?}");
        if quota > 1 {
            let replay = share_writable(&d, "reader", space, session, body.clone(), key).await;
            assert_eq!(replay.1["code"], "upload_failed");
            d.proxy.fault.lock().await.deny_put = false;
            assert_eq!(
                share_writable(&d, "reader", space, session, body, Uuid::new_v4())
                    .await
                    .0,
                201
            );
        }
        let reserved: i64 = sqlx::query_scalar(
            "select coalesce(sum(reserved_bytes),0)::bigint from storage_budget",
        )
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
        assert_eq!(reserved, 0);
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_writable_copy_serializes_replays_and_rechecks_deleted_resources() {
    for removed in ["none", "session", "destination"] {
        let (d, space, session, parent, source) = writable_fixture("reader", 1024).await;
        let d = Arc::new(d);
        let body = writable_request(&parent, &source.lock().await);
        let key = Uuid::new_v4();
        let gate = Arc::new(crate::support::Gate::default());
        d.proxy.fault.lock().await.hold_put = Some(gate.clone());
        let (sender, request) = (d.clone(), body.clone());
        let copying = tokio::spawn(async move {
            share_writable(&sender, "reader", space, session, request, key).await
        });
        tokio::time::timeout(Duration::from_secs(10), gate.entered.notified())
            .await
            .unwrap();
        let replay = share_writable(&d, "reader", space, session, body.clone(), key).await;
        assert_eq!(replay.1["code"], "upload_in_progress");
        let mut changed = body;
        changed["title"] = json!("Different.md");
        assert_eq!(
            share_writable(&d, "reader", space, session, changed, key)
                .await
                .1["code"],
            "idempotency_conflict"
        );
        if removed == "session" {
            deletion()
                .accept_session(&d.e.pool, "reader", space, session, false)
                .await
                .unwrap();
        } else if removed == "destination" {
            assert_eq!(
                status(
                    &d,
                    "writer",
                    "DELETE",
                    &format!(
                        "/spaces/{space}/wiki/pages/{}",
                        parent["page_id"].as_str().unwrap()
                    )
                )
                .await,
                204
            );
        }
        // Frozen reviewed bytes stay valid if the original changes during transfer.
        *source.lock().await = b"Changed during transfer".to_vec();
        gate.release.notify_one();
        let result = copying.await.unwrap();
        assert_eq!(
            result.0,
            if removed == "none" { 201 } else { 404 },
            "{result:?}"
        );
        let reserved: i64 =
            sqlx::query_scalar("select sum(reserved_bytes)::bigint from storage_budget")
                .fetch_one(&d.e.pool)
                .await
                .unwrap();
        assert_eq!(reserved, 0);
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_writable_export_failure_and_size_limit_create_no_reservation() {
    let (d, space, session, parent, source) = writable_fixture("reader", 2 * 1024 * 1024).await;
    *source.lock().await = vec![b'a'; 1024 * 1024 + 1];
    let body = writable_request(&parent, &source.lock().await);
    assert_eq!(
        share_writable(&d, "reader", space, session, body.clone(), Uuid::new_v4())
            .await
            .0,
        413
    );
    d._pod.task.abort();
    assert_eq!(
        share_writable(&d, "reader", space, session, body, Uuid::new_v4())
            .await
            .0,
        503
    );
    let counts: (i64, i64) = sqlx::query_as(
        "select (select count(*) from document_upload),(select count(*) from document)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(counts, (0, 0));
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_destination_creation_commits_with_first_file_and_replays_without_duplicates() {
    let (d, space, session, parent, source) = writable_fixture("writer", 1024).await;
    let mut body = writable_request(&parent, &source.lock().await);
    body["destination_title"] = json!("New recipes");
    body["parent_slug"] = Value::Null;
    d.proxy.fault.lock().await.deny_put = true;
    let failed = share_writable(&d, "writer", space, session, body.clone(), Uuid::new_v4()).await;
    assert_ne!(failed.0, 201);
    let pages: i64 = sqlx::query_scalar("select count(*) from wiki_page where title='New recipes'")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(pages, 0, "failed transfer must not leave an empty page");
    d.proxy.fault.lock().await.deny_put = false;
    let key = Uuid::new_v4();
    let first = share_writable(&d, "writer", space, session, body.clone(), key).await;
    assert_eq!(first.0, 201, "{first:?}");
    let replay = share_writable(&d, "writer", space, session, body.clone(), key).await;
    assert_eq!((replay.0, replay.1), (200, first.1.clone()));
    body["title"] = json!("second.md");
    let second = share_writable(&d, "writer", space, session, body.clone(), Uuid::new_v4()).await;
    assert_eq!(second.0, 201, "{second:?}");
    assert_eq!(first.1["parent_slug"], second.1["parent_slug"]);
    let pages: i64 = sqlx::query_scalar("select count(*) from wiki_page where title='New recipes'")
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(pages, 1);
    let counts: (i64, i64) = sqlx::query_as("select (select count(*) from document where purpose='output'), (select sum(reserved_bytes)::bigint from storage_budget)").fetch_one(&d.e.pool).await.unwrap();
    assert_eq!(counts, (0, 0));
    let search = person_json(
        &d,
        "reader",
        "GET",
        &format!("/spaces/{space}/wiki/search?q=new%20recipes"),
        Value::Null,
    )
    .await;
    assert_eq!(search.0, 200, "{search:?}");
    assert_eq!(search.1["hits"].as_array().unwrap().len(), 1);
    assert_eq!(search.1["hits"][0]["title"], "New recipes");
    let files_indexed: i64 = sqlx::query_scalar("select count(*) from wiki_page_index i join wiki_page p using(page_id) where p.kind<>'page'")
        .fetch_one(&d.e.pool).await.unwrap();
    assert_eq!(files_indexed, 0);
    wiki_search::rebuilt(&d.e.pool).await;
    let (reader, space, session, parent, source) = writable_fixture("reader", 1024).await;
    let mut body = writable_request(&parent, &source.lock().await);
    body["destination_title"] = json!("Forbidden creation");
    assert_eq!(
        share_writable(&reader, "reader", space, session, body, Uuid::new_v4())
            .await
            .0,
        403
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_conversation_sources_keep_bytes_formats_and_authority() {
    let (d, space, session, parent, source) = writable_fixture("writer", 4096).await;
    let bytes = b"name,score\nDimi,12\n";
    *source.lock().await = bytes.to_vec();
    let body = json!({ "draft": { "kind": "workspace_file", "path": "tables/example.csv", "sha256": format!("{:x}", Sha256::digest(bytes)) }, "parent_slug": parent["slug"] });
    let first = share_writable(&d, "writer", space, session, body.clone(), Uuid::new_v4()).await;
    assert_eq!(first.0, 201, "{first:?}");
    assert_eq!(first.1["title"], "example.csv");
    // The pod serves workspace files as text/plain; the copy keeps the file's type.
    assert_eq!(first.1["mime"], "text/csv");
    for path in [
        "../example.csv",
        "https://foreign/file",
        ".deep/private",
        "/absolute",
        "unknown.csv",
    ] {
        let mut invalid = body.clone();
        invalid["draft"]["path"] = json!(path);
        let refused = share_writable(&d, "writer", space, session, invalid, Uuid::new_v4()).await;
        assert!(refused.0 >= 400, "{path}: {refused:?}");
    }
    let foreign = conversation_in_runtime(&d, "reader", space, "fixture").await;
    assert_eq!(
        share_writable(&d, "writer", space, foreign, body, Uuid::new_v4())
            .await
            .0,
        404
    );
    let mut word = writable_request(&parent, bytes);
    word["title"] = json!("recipe.docx");
    let word_copy = share_writable(&d, "writer", space, session, word, Uuid::new_v4()).await;
    assert_eq!(word_copy.0, 201, "{word_copy:?}");
    assert_eq!(
        word_copy.1["mime"],
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    // All copies are detached from the conversation lifecycle.
    deletion()
        .accept_session(&d.e.pool, "writer", space, session, false)
        .await
        .unwrap();
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(session)
        .execute(&d.e.pool)
        .await
        .unwrap();
    for (proposal, expected) in [
        (first.1, bytes.as_slice()),
        (word_copy.1, b"PK-word-export".as_slice()),
    ] {
        let id = proposal["proposal_id"].as_str().unwrap();
        let response = d
            .request(
                "reader",
                "GET",
                &format!("/spaces/{space}/wiki/revisions/{id}/content"),
                Body::empty(),
                "",
                None,
            )
            .await;
        assert_eq!(response.status(), 200);
        assert_eq!(
            to_bytes(response.into_body(), 4096).await.unwrap().as_ref(),
            expected
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn wiki_attachment_copy_preserves_source_bytes_after_conversation_retirement() {
    let (d, _processing) = setup_with_lifecycle(deletion()).await;
    let space = d.folder.space_id;
    enable_wiki(&d, space).await;
    let session = conversation(&d, "reader", space).await;
    let parent = wiki_parent(&d, &format!("/spaces/{space}/wiki"), "Inputs").await;
    let bytes = b"name,score\nDimi,12\n";
    let attached = attach(&d, "reader", space, session, "input.csv", bytes).await;
    assert_eq!(attached.0, 201, "{attached:?}");
    let document = attached.1["document_id"].as_str().unwrap().parse().unwrap();
    finish_processing(&d, document).await;
    let body = json!({"document_id": document, "parent_slug": parent["slug"]});
    let copy = share_writable(&d, "reader", space, session, body.clone(), Uuid::new_v4()).await;
    assert_eq!(copy.0, 201, "{copy:?}");
    assert_eq!(copy.1["status"], "pending");
    let foreign = conversation(&d, "reader", space).await;
    assert_eq!(
        share_writable(&d, "reader", space, foreign, body, Uuid::new_v4())
            .await
            .0,
        404
    );
    let retired = deletion()
        .accept_session(&d.e.pool, "reader", space, session, false)
        .await
        .unwrap();
    for _ in 0..2 {
        control_plane::lifecycle::cleanup::batch(
            &d.e.pool,
            retired.id,
            &Default::default(),
            Some(&d.storage),
        )
        .await
        .unwrap();
    }
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(session)
        .execute(&d.e.pool)
        .await
        .unwrap();
    let id = copy.1["proposal_id"].as_str().unwrap();
    let accepted = person_json(
        &d,
        "writer",
        "POST",
        &format!("/spaces/{space}/wiki/proposals/{id}/accept"),
        json!({}),
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let response = d
        .request(
            "reader",
            "GET",
            &format!("/spaces/{space}/wiki/revisions/{id}/content"),
            Body::empty(),
            "",
            None,
        )
        .await;
    assert_eq!(response.status(), 200);
    assert_eq!(
        to_bytes(response.into_body(), 4096).await.unwrap().as_ref(),
        bytes
    );
}

/// The native format is enforced before catalogue mutations, using checked provenance.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn wiki_format_writes_reads_conflicts_and_arbitration() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    enable_wiki(&d, space).await;
    let wiki = format!("/spaces/{space}/wiki");
    let delegated = format!("person=reader&run=test-run&agent={agent}&session_id={session}");
    let prefix =
        "---\r\ntype: topic\r\nx-extra:\r\n  huge: 123456789012345678901234567890\r\n---\r\n";
    let text = format!("{prefix}# Original\n");
    let created = person_json(
        &d,
        "writer",
        "POST",
        &format!("{wiki}/pages"),
        json!({"title":"Native", "content_md":text}),
    )
    .await;
    assert_eq!(created.0, 201, "{created:?}");
    let page = created.1["page"]["page_id"].as_str().unwrap();
    let slug = created.1["page"]["slug"].as_str().unwrap();
    let revision = created.1["revision_id"].clone();
    let path = format!("{wiki}/pages/{page}");
    let read = person_json(
        &d,
        "reader",
        "GET",
        &format!("{wiki}/pages/{slug}"),
        Value::Null,
    )
    .await;
    assert_eq!(read.0, 200, "{read:?}");
    assert_eq!(read.1["format"], created.1["format"]);
    assert_eq!(read.1["format"]["frontmatter_prefix"], prefix);
    assert_eq!(read.1["format"]["body_md"], "# Original\n");
    assert_eq!(read.1["content_md"], text);
    assert_eq!(read.1["format"]["verified"], json!([]));
    assert_eq!(read.1["format"]["trust"], "unverified");
    let before: i64 = sqlx::query_scalar("select count(*) from wiki_revision where space_id=$1")
        .bind(space)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    for (method, route, body) in [
        (
            "POST",
            format!("{wiki}/pages"),
            json!({"title":"Invalid", "content_md":"---\nverified: null\n---\n"}),
        ),
        (
            "PUT",
            format!("{path}/content"),
            json!({"base_revision_id":revision,"content_md":"---\nverified: null\n---\n"}),
        ),
        (
            "POST",
            format!("{wiki}/proposals/page"),
            json!({"title":"Invalid", "content_md":"---\nverified: null\n---\n"}),
        ),
        (
            "POST",
            format!("{wiki}/proposals/edit"),
            json!({"slug":slug,"base_revision_id":revision,"content_md":"---\nverified: null\n---\n"}),
        ),
    ] {
        let result = person_json(&d, "writer", method, &route, body).await;
        assert_eq!(result.0, 422, "{result:?}");
        assert_eq!(result.1["code"], "invalid_fields");
        assert!(
            result.1["detail"]
                .as_str()
                .unwrap()
                .starts_with("verified:")
        );
    }
    for (route, body) in [
        (
            "page",
            json!({"title":"Missing type", "content_md":"plain"}),
        ),
        (
            "edit",
            json!({"slug":slug,"base_revision_id":revision,"content_md":"plain"}),
        ),
    ] {
        let refused = delegated_json(
            &d,
            &token,
            "POST",
            &format!("{wiki}/proposals/{route}?{delegated}"),
            body,
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(refused.0, 422, "{refused:?}");
        assert!(refused.1["detail"].as_str().unwrap().starts_with("type:"));
    }
    let after: i64 = sqlx::query_scalar("select count(*) from wiki_revision where space_id=$1")
        .bind(space)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(after, before, "refusals create no revisions");
    let denied = person_json(
        &d,
        "reader",
        "PUT",
        &format!("{path}/content"),
        json!({"content_md":"plain","base_revision_id":revision}),
    )
    .await;
    assert_eq!(denied.0, 403);
    let edited = person_json(
        &d,
        "writer",
        "PUT",
        &format!("{path}/content"),
        json!({"content_md":format!("{prefix}Changed"),"base_revision_id":revision}),
    )
    .await;
    assert_eq!(edited.0, 200, "{edited:?}");
    let stale = person_json(
        &d,
        "writer",
        "PUT",
        &format!("{path}/content"),
        json!({"content_md":"mine","base_revision_id":revision}),
    )
    .await;
    assert_eq!(stale.0, 409, "{stale:?}");
    assert_eq!(stale.1["current_revision_id"], edited.1["revision_id"]);
    assert_eq!(stale.1["current_format"], edited.1["format"]);
    let restored = person_json(
        &d,
        "writer",
        "POST",
        &format!("{path}/revisions/{}/restore", revision.as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(restored.0, 200, "{restored:?}");
    assert_eq!(restored.1["content_md"], text);
    assert_eq!(restored.1["format"], created.1["format"]);
    let draft = delegated_json(
        &d,
        &token,
        "POST",
        &format!("{wiki}/proposals/page?{delegated}"),
        json!({"title":"Agent", "content_md":text}),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(draft.0, 201, "{draft:?}");
    let proposal = format!(
        "{wiki}/proposals/{}",
        draft.1["proposal_id"].as_str().unwrap()
    );
    assert_eq!(
        status(&d, "reader", "POST", &format!("{proposal}/submit")).await,
        200
    );
    let accepted = person_json(
        &d,
        "writer",
        "POST",
        &format!("{proposal}/accept"),
        Value::Null,
    )
    .await;
    assert_eq!(accepted.0, 200, "{accepted:?}");
    let published = person_json(
        &d,
        "reader",
        "GET",
        &format!("{wiki}/pages/{}", accepted.1["slug"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    assert_eq!(published.0, 200, "{published:?}");
    assert_eq!(published.1["content_md"], text);
    assert_eq!(published.1["format"]["verified"], json!([]));
    let rules = person_json(
        &d,
        "writer",
        "PUT",
        &format!("{wiki}/rules"),
        json!({"content_md":"---\nverified: rules are not native pages\n---\n"}),
    )
    .await;
    assert_eq!(rules.0, 200, "{rules:?}");
    assert!(rules.1["format"].is_null());
}

/// Direct fixture inserts represent nonconforming immutable stored candidates;
/// no production write or legacy exemption can create them through HTTP.
#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn wiki_format_refuses_stored_candidates_before_mutation() {
    let (d, space, session, agent, _) = delegated_outputs(Default::default()).await;
    enable_wiki(&d, space).await;
    let wiki = format!("/spaces/{space}/wiki");
    let page = wiki_parent(&d, &wiki, "Stored").await;
    let id: Uuid = page["page_id"].as_str().unwrap().parse().unwrap();
    for (text, field) in [
        ("plain agent text", "type"),
        ("---\nverified: null\n---\nbody", "verified"),
    ] {
        for draft in [true, false] {
            let revision = Uuid::new_v4();
            let mut tx = d.e.pool.begin().await.unwrap();
            sqlx::query("insert into wiki_revision(revision_id,space_id,entry_kind,content_md,status,author_user_id,agent_instance_id,agent_name,session_id,proposed_title) values($1,$2,'page',$3,'proposed','reader',$4,'Assistant',$5,$1::text)")
                .bind(revision).bind(space).bind(text).bind(agent).bind(session).execute(&mut *tx).await.unwrap();
            if !draft {
                sqlx::query("update wiki_revision set session_id=null where revision_id=$1")
                    .bind(revision)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            tx.commit().await.unwrap();
            let before: Value =
                sqlx::query_scalar("select to_jsonb(r) from wiki_revision r where revision_id=$1")
                    .bind(revision)
                    .fetch_one(&d.e.pool)
                    .await
                    .unwrap();
            let action = if draft { "submit" } else { "accept" };
            let user = if draft { "reader" } else { "writer" };
            let refused = person_json(
                &d,
                user,
                "POST",
                &format!("{wiki}/proposals/{revision}/{action}"),
                Value::Null,
            )
            .await;
            assert_eq!(refused.0, 422, "{refused:?}");
            assert!(refused.1["detail"].as_str().unwrap().starts_with(field));
            let after: Value =
                sqlx::query_scalar("select to_jsonb(r) from wiki_revision r where revision_id=$1")
                    .bind(revision)
                    .fetch_one(&d.e.pool)
                    .await
                    .unwrap();
            assert_eq!(before, after);
            if !draft {
                // A historical agent revision retains its stricter policy on restoration.
                sqlx::query("update wiki_revision set status='published',page_id=$2,session_id=null where revision_id=$1")
                    .bind(revision).bind(id).execute(&d.e.pool).await.unwrap();
                let restored = person_json(
                    &d,
                    "writer",
                    "POST",
                    &format!("{wiki}/pages/{id}/revisions/{revision}/restore"),
                    Value::Null,
                )
                .await;
                assert_eq!(restored.0, 422, "{restored:?}");
                assert!(restored.1["detail"].as_str().unwrap().starts_with(field));
            }
        }
    }
    // Historical human content can be nonconforming too; restoring must not rewrite it.
    let invalid = Uuid::new_v4();
    sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id) values($1,$2,$3,'page','---\nstatus: null\n---\n','published','writer')")
        .bind(invalid).bind(space).bind(id).execute(&d.e.pool).await.unwrap();
    let before: Value = sqlx::query_scalar("select to_jsonb(p) from wiki_page p where page_id=$1")
        .bind(id)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    let refused = person_json(
        &d,
        "writer",
        "POST",
        &format!("{wiki}/pages/{id}/revisions/{invalid}/restore"),
        Value::Null,
    )
    .await;
    assert_eq!(refused.0, 422, "{refused:?}");
    let after: Value = sqlx::query_scalar("select to_jsonb(p) from wiki_page p where page_id=$1")
        .bind(id)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(before, after);
    sqlx::query("update wiki_page set current_revision_id=$2 where page_id=$1")
        .bind(id)
        .bind(invalid)
        .execute(&d.e.pool)
        .await
        .unwrap();
    let read = person_json(
        &d,
        "reader",
        "GET",
        &format!("{wiki}/pages/{}", page["slug"].as_str().unwrap()),
        Value::Null,
    )
    .await;
    // Reading stays possible, so the page can be repaired through a conforming write.
    assert_eq!(read.0, 200, "{read:?}");
    assert!(read.1["format"].is_null());
    assert!(
        read.1["format_error"]
            .as_str()
            .unwrap()
            .starts_with("status:")
    );
    assert_eq!(read.1["content_md"], "---\nstatus: null\n---\n");
}

#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn wiki_preparation_checks_access_and_format_without_persistence() {
    let (d, space, session, agent, token) = delegated_outputs(Default::default()).await;
    let path = format!("/spaces/{space}/wiki/format");
    let source = "---\r\ntype: procedure\r\ndescription: Before.\r\nx-huge: 123456789012345678901234567890\r\n---\r\n# Procedure\r\n\n1. First  \n2. Second\n";
    let body = json!({"content_md":source});
    assert_eq!(
        person_json(&d, "writer", "POST", &path, body.clone())
            .await
            .0,
        404
    );
    enable_wiki(&d, space).await;
    let before: (i64, i64) = sqlx::query_as(
        "select (select count(*) from wiki_page), (select count(*) from wiki_revision)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    for person in ["reader", "stranger"] {
        let denied = person_json(&d, person, "POST", &path, body.clone()).await;
        assert!(matches!(denied.0, 403 | 404), "{denied:?}");
    }
    let anonymous = d
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/v1{path}"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(anonymous.status(), 401);
    let delegated = delegated_json(
        &d,
        &token,
        "POST",
        &format!("{path}?person=reader&run=test-run&agent={agent}&session_id={session}"),
        body.clone(),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(delegated.0, 200, "{delegated:?}");
    assert_eq!(delegated.1["page_type"], "procedure");
    for input in [
        "Body",
        "---\ntype: null\n---\nBody",
        "---\n\"type\": ''\nx-huge: 123456789012345678901234567890\n---\nBody",
    ] {
        let prepared = delegated_json(
            &d,
            &token,
            "POST",
            &format!("{path}?person=reader&run=test-run&agent={agent}&session_id={session}"),
            json!({"content_md":input,"properties":{"page_type":"untyped"}}),
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(prepared.0, 200, "{prepared:?}");
        assert_eq!(prepared.1["page_type"], "untyped");
        assert_eq!(prepared.1["body_md"], "Body");
        assert!(
            prepared.1["frontmatter_prefix"]
                .as_str()
                .unwrap()
                .contains("untyped")
        );
    }
    let wrong_session = delegated_json(
        &d,
        &token,
        "POST",
        &format!(
            "{path}?person=reader&run=test-run&agent={agent}&session_id={}",
            Uuid::new_v4()
        ),
        body.clone(),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(wrong_session.0, 404, "{wrong_session:?}");
    for properties in [
        Value::Null,
        json!({}),
        json!({"page_type":null,"description":null,"tags":null}),
    ] {
        let prepared = person_json(
            &d,
            "writer",
            "POST",
            &path,
            json!({"content_md":source,"properties":properties}),
        )
        .await;
        assert_eq!(prepared.0, 200, "{prepared:?}");
        assert_eq!(
            format!(
                "{}{}",
                prepared.1["frontmatter_prefix"].as_str().unwrap(),
                prepared.1["body_md"].as_str().unwrap()
            ),
            source
        );
    }
    let changed = person_json(
        &d,
        "writer",
        "POST",
        &path,
        json!({"content_md":source,"properties":{"description":"After.","tags":["ops"]}}),
    )
    .await;
    assert_eq!(changed.0, 200, "{changed:?}");
    assert_eq!(changed.1["description"], "After.");
    assert_eq!(changed.1["tags"], json!(["ops"]));
    assert!(
        changed.1["frontmatter_prefix"]
            .as_str()
            .unwrap()
            .contains("x-huge: 123456789012345678901234567890\r\n")
    );
    assert_eq!(
        changed.1["body_md"],
        "# Procedure\r\n\n1. First  \n2. Second\n"
    );
    for invalid in [
        json!({"content_md":"---\nunclosed"}),
        json!({"content_md":"---\ntype: imported\n---\nBody","properties":{"page_type":"topic"}}),
        json!({"content_md":source,"properties":{"page_type":"imported"}}),
        json!({"content_md":source,"properties":{"description":"two\nlines"}}),
        json!({"content_md":source,"properties":{"tags":[2]}}),
        json!({"content_md":source,"properties":{"title":"Unexpected"}}),
        json!({"content_md":source,"unexpected":true}),
        json!({"content_md":"x".repeat(100_001)}),
        json!({"content_md":"x".repeat(100_000),"properties":{"page_type":"topic"}}),
    ] {
        let refused = person_json(&d, "writer", "POST", &path, invalid).await;
        assert_eq!(refused.0, 422, "{refused:?}");
        assert!(refused.1["detail"].is_string(), "{refused:?}");
    }
    let after: (i64, i64) = sqlx::query_as(
        "select (select count(*) from wiki_page), (select count(*) from wiki_revision)",
    )
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!(before, after);
}

#[path = "wiki_search.rs"]
mod wiki_search;

#[path = "agent_memory.rs"]
mod agent_memory;

// A team agent run in a project proposes to the project's Wiki by default and to its
// team's on request, from the project conversation's own files; never to another space.
#[tokio::test]
#[ignore = "needs disposable Postgres and S3"]
async fn a_team_agent_in_a_project_proposes_to_the_project_and_team_wikis() {
    let (d, team, _, agent, token) = delegated_outputs(Default::default()).await;
    let project = control_plane::spaces::create_space(
        &d.e.pool,
        "owner",
        control_plane::domain::SpaceKind::Project,
        team,
        "Tender".into(),
        "owner",
    )
    .await
    .unwrap();
    sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'reader','member')")
        .bind(project.id)
        .execute(&d.e.pool)
        .await
        .unwrap();
    let session = Uuid::new_v4();
    sqlx::query("insert into session_metadata (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision)
        select $1,'reader',$2,agent_instance_id,template_id,source_runtime_id,display_name,1 from agent_instance where agent_instance_id=$3")
        .bind(session).bind(project.id).bind(agent).execute(&d.e.pool).await.unwrap();
    let written = write(
        &d,
        &token,
        &format!(
            "/spaces/{}/sessions/{session}/files?person=reader&run=test-run&agent={agent}&path=notes/summary.md",
            project.id
        ),
        b"summary",
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(written.0, 200, "{written:?}");
    let body = json!({"document_id": written.1["document_id"]});
    let propose = |space: Uuid| {
        format!(
            "/spaces/{space}/wiki/proposals/file?person=reader&run=test-run&agent={agent}&session_id={session}"
        )
    };
    for space in [project.id, team] {
        let proposed = delegated_json(
            &d,
            &token,
            "POST",
            &propose(space),
            body.clone(),
            Uuid::new_v4(),
        )
        .await;
        assert_eq!(proposed.0, 201, "{space}: {proposed:?}");
    }
    let rejected = delegated_json(
        &d,
        &token,
        "POST",
        &propose(project.organization),
        body,
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(rejected.0, 404, "{rejected:?}");
    // The agent's notes stay in the team and remain reachable from this project
    // conversation, but not through the project path.
    let memory = |space: Uuid| {
        format!(
            "/spaces/{space}/agent-instances/{agent}/memory?person=reader&run=test-run&agent={agent}&session_id={session}"
        )
    };
    let notes = delegated_json(
        &d,
        &token,
        "GET",
        &memory(team),
        Value::Null,
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(notes.0, 200, "{notes:?}");
    let wrong = delegated_json(
        &d,
        &token,
        "GET",
        &memory(project.id),
        Value::Null,
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(wrong.0, 404, "{wrong:?}");
}

/// The project process tools file a conversation attachment into an activity's
/// `Livrables` folder as a copy, for a person who can write; a read-only member
/// reads the process but files nothing.
#[tokio::test]
#[ignore = "needs Postgres and S3: make test-integration"]
async fn project_process_files_an_attachment_into_livrables() {
    use control_plane::domain::SpaceKind;
    const PROCESS: &str = "schema: 2\nkey: offer\nname: Offre\nroles:\n  - key: lead\n    name: Lead\nphases:\n  - key: analysis\n    name: Analyse\n    activities:\n      - key: read_rfp\n        name: Lire le DCE\n        deliverables:\n          - key: summary\n            name: Synthèse\n";
    let (d, _processing) = Box::pin(setup()).await;
    let team = d.folder.space_id;
    let project = control_plane::spaces::create_space(
        &d.e.pool,
        "alice",
        SpaceKind::Project,
        team,
        "Offre client".into(),
        "alice",
    )
    .await
    .unwrap()
    .id;
    crate::grant(&d.e, project, Role::Editor, "writer").await;
    crate::grant(&d.e, project, Role::Member, "reader").await;
    let associated = d
        .json(
            "writer",
            "POST",
            &format!("/spaces/{project}/process"),
            json!({"source": {"yaml": PROCESS}}),
        )
        .await;
    assert_eq!(associated.0, 201, "{associated:?}");
    let livrables: Uuid = serde_json::from_value(
        associated.1["folders"]["activities"]["read_rfp"]["deliverables_folder_id"].clone(),
    )
    .unwrap();
    let tool = |user: &'static str, session: Uuid, name: &'static str, arguments: Value| {
        let d = &d;
        async move {
            let request = Request::builder()
                .method("POST")
                .uri(format!(
                    "/v1/spaces/{project}/project-process/mcp?session_id={session}"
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
                    json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                        "params":{"name":name,"arguments":arguments}})
                    .to_string(),
                ))
                .unwrap();
            let response = Box::pin(d.app.clone().oneshot(request)).await.unwrap();
            let (status, body) = json_response(response).await;
            assert_eq!(status, 200, "{body:?}");
            body["result"].clone()
        }
    };

    let writing = conversation(&d, "writer", project).await;
    let attached = attach(&d, "writer", project, writing, "rapport.txt", b"rapport").await;
    assert_eq!(attached.0, 201, "{attached:?}");
    let attachment: Uuid = serde_json::from_value(attached.1["document_id"].clone()).unwrap();

    let reading = conversation(&d, "reader", project).await;
    let read = tool("reader", reading, "read_process_state", json!({})).await;
    assert_eq!(read["structuredContent"]["can_write"], false, "{read:?}");
    let refused = tool(
        "reader",
        reading,
        "file_deliverable",
        json!({"activity": "1.1", "document_id": attachment}),
    )
    .await;
    assert_eq!(refused["isError"], true, "{refused:?}");
    assert!(refused.to_string().contains("read-only"), "{refused:?}");

    let filed = tool(
        "writer",
        writing,
        "file_deliverable",
        json!({"activity": "1.1", "document_id": attachment}),
    )
    .await;
    let content = &filed["structuredContent"];
    assert_eq!(content["activity"], "1.1", "{filed:?}");
    assert_eq!(
        content["folder"]["path"],
        "1 Analyse/1.1 Lire le DCE/Livrables"
    );
    assert_eq!(content["document"]["name"], "rapport.txt");
    let copy: Uuid = serde_json::from_value(content["document"]["id"].clone()).unwrap();
    assert_ne!(copy, attachment);
    // A copy in the project's folder, with the same bytes; the attachment stays.
    let (folder, session, sha): (Option<Uuid>, Option<Uuid>, String) = sqlx::query_as(
        "select d.folder_id, d.session_id, c.sha256 from document d
         join document_content c on c.id = d.current_content_id where d.id = $1",
    )
    .bind(copy)
    .fetch_one(&d.e.pool)
    .await
    .unwrap();
    assert_eq!((folder, session), (Some(livrables), None));
    assert_eq!(sha, format!("{:x}", Sha256::digest(b"rapport")));
    let kept: Option<Uuid> = sqlx::query_scalar("select session_id from document where id = $1")
        .bind(attachment)
        .fetch_one(&d.e.pool)
        .await
        .unwrap();
    assert_eq!(kept, Some(writing));
    // The copy records the conversation and its agent.
    let agent: Option<String> =
        sqlx::query_scalar("select agent_name from document_upload where id = $1")
            .bind(copy)
            .fetch_one(&d.e.pool)
            .await
            .unwrap();
    assert_eq!(agent.as_deref(), Some("Assistant"));
    // Filing the same name again saves a numbered copy, like any folder copy.
    let twice = tool(
        "writer",
        writing,
        "file_deliverable",
        json!({"activity": "read_rfp", "document_id": attachment}),
    )
    .await;
    assert_eq!(
        twice["structuredContent"]["document"]["name"], "rapport (2).txt",
        "{twice:?}"
    );
    let state = tool("writer", writing, "read_process_state", json!({})).await;
    let activity = &state["structuredContent"]["phases"][0]["activities"][0];
    let names: Vec<&str> = activity["deliverables_folder"]["documents"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|document| document["name"].as_str())
        .collect();
    assert!(names.contains(&"rapport.txt"), "{state:?}");
    assert_eq!(activity["deliverables"][0]["document"], Value::Null);
}
