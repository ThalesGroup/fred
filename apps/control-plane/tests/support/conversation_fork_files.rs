// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use axum::{
    body::{Body, Bytes, to_bytes},
    http::{Request, Response},
    routing::any,
};
use control_plane::documents::{
    Storage,
    config::{ContentConfig, Limits},
};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex};

#[derive(Default)]
struct Objects {
    values: Mutex<HashMap<String, (Bytes, String)>>,
    unavailable: AtomicBool,
    fail_put: AtomicBool,
    pause_put: AtomicBool,
    entered: tokio::sync::Notify,
    resume: tokio::sync::Notify,
}
struct Files {
    f: Fixture,
    objects: Arc<Objects>,
    server: tokio::task::JoinHandle<()>,
    _spool: tempfile::TempDir,
    target: Uuid,
    attempt: Uuid,
}
impl Drop for Files {
    fn drop(&mut self) {
        self.server.abort();
    }
}
impl Files {
    async fn new(limits: Limits) -> Self {
        let mut f = Fixture::new().await;
        let objects = Arc::new(Objects::default());
        let handler = objects.clone();
        let app = Router::new().fallback(any(move |req: Request<Body>| {
            let objects = handler.clone();
            async move {
                let mut reply = Response::builder();
                let error = |code: &str| Body::from(format!("<Error><Code>{code}</Code></Error>"));
                if let Some(query) = req
                    .uri()
                    .query()
                    .filter(|query| !query.starts_with("x-id="))
                {
                    return match query {
                        "versioning" => reply.body(Body::from("<VersioningConfiguration/>")),
                        "object-lock" => reply
                            .status(404)
                            .body(error("ObjectLockConfigurationNotFoundError")),
                        "lifecycle" => reply
                            .status(404)
                            .body(error("NoSuchLifecycleConfiguration")),
                        _ => panic!("Unexpected S3 query {query}"),
                    }
                    .unwrap();
                }
                if objects.unavailable.load(Ordering::SeqCst) {
                    return reply.status(503).body(error("ServiceUnavailable")).unwrap();
                }
                let key = req.uri().path().to_owned();
                if req.method() == "PUT" {
                    if objects.pause_put.load(Ordering::SeqCst) {
                        objects.entered.notify_one();
                        objects.resume.notified().await;
                    }
                    if objects.fail_put.load(Ordering::SeqCst) {
                        return reply.status(403).body(error("AccessDenied")).unwrap();
                    }
                    let owner = req
                        .headers()
                        .get("x-amz-meta-fred-installation")
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .to_owned();
                    let bytes = to_bytes(req.into_body(), 1024 * 1024).await.unwrap();
                    objects.values.lock().unwrap().insert(key, (bytes, owner));
                    reply.body(Body::empty()).unwrap()
                } else if req.method() == "DELETE" {
                    objects.values.lock().unwrap().remove(&key);
                    reply.status(204).body(Body::empty()).unwrap()
                } else {
                    let value = objects.values.lock().unwrap().get(&key).cloned();
                    if let Some((bytes, owner)) = value {
                        reply = reply
                            .header("x-amz-meta-fred-installation", owner)
                            .header("content-length", bytes.len());
                        reply.body(Body::from(bytes)).unwrap()
                    } else {
                        reply.status(404).body(error("NoSuchKey")).unwrap()
                    }
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let spool = tempfile::tempdir().unwrap();
        let mut config: ContentConfig = serde_json::from_value(json!({"endpoint":endpoint,"bucket":"fixture","prefix":"fixture","allow_insecure":true,"temp_dir":spool.path()})).unwrap();
        config.limits = limits;
        sqlx::query("update document_storage set endpoint=$1 where singleton")
            .bind(endpoint)
            .execute(&f.pool)
            .await
            .unwrap();
        let storage = Storage::start(&f.pool, None, config, "fixture".into(), "fixture".into())
            .await
            .unwrap();
        sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) select organization_id,'organization_total',$2,0,0 from space where id=$1")
            .bind(f.space).bind(storage.config.limits.organization_total_bytes.unwrap_or(i64::MAX)).execute(&f.pool).await.unwrap();
        sqlx::query("insert into storage_budget(space_id,scope,limit_bytes,used_bytes,reserved_bytes) values($1,'local',$2,0,0)")
            .bind(f.space).bind(storage.config.limits.team_bytes).execute(&f.pool).await.unwrap();
        f.state.content = Some(storage);
        f.app = routes(f.state.clone());
        f.advertised.store(true, Ordering::SeqCst);
        let target = Uuid::new_v4();
        assert_eq!(f.fork(target, "reply").await.0, 202);
        let attempt = f.attempt(target).await;
        Self {
            f,
            objects,
            server,
            _spool: spool,
            target,
            attempt,
        }
    }
    async fn source(&self, name: &str, bytes: &[u8]) -> (Uuid, Uuid) {
        self.file("output", name, bytes).await
    }
    async fn file(&self, purpose: &str, name: &str, bytes: &[u8]) -> (Uuid, Uuid) {
        let document = Uuid::new_v4();
        sqlx::query("insert into document(id,space_id,session_id,name,purpose,created_by,quota_owner) values($1,$2,$3,$4,$5,'alice',$2)")
            .bind(document).bind(self.f.space).bind(self.f.source).bind(name).bind(purpose).execute(&self.f.pool).await.unwrap();
        (document, self.version(document, bytes, None).await)
    }
    async fn version(&self, document: Uuid, bytes: &[u8], preview: Option<Uuid>) -> Uuid {
        let content = Uuid::new_v4();
        let key = format!("fixture/{content}/input/file");
        let owner: Uuid = sqlx::query_scalar("select namespace from document_storage")
            .fetch_one(&self.f.pool)
            .await
            .unwrap();
        self.objects.values.lock().unwrap().insert(
            format!("/fixture/{key}"),
            (Bytes::copy_from_slice(bytes), owner.to_string()),
        );
        sqlx::query("insert into document_content(id,document_id,kind,source_content_id,object_key,mime,size,sha256,published_at) values($1,$2,case when $3::uuid is null then 'primary' else 'preview' end,$3,$4,'application/pdf',$5,$6,clock_timestamp())")
            .bind(content).bind(document).bind(preview).bind(key).bind(bytes.len() as i64).bind(format!("{:x}", Sha256::digest(bytes))).execute(&self.f.pool).await.unwrap();
        if preview.is_none() {
            sqlx::query("update document set current_content_id=$2 where id=$1")
                .bind(document)
                .bind(content)
                .execute(&self.f.pool)
                .await
                .unwrap();
        }
        content
    }
    async fn copy(&self, document: Uuid, content: Uuid) -> (u16, Value) {
        self.f.worker("POST", &format!("/session-forks/{}/files", self.target), json!({"attempt_id":self.attempt,"source_document_id":document,"source_content_id":content}), "fork-worker").await
    }
    async fn work(&self) -> Value {
        let response = self
            .f
            .worker(
                "GET",
                &format!(
                    "/session-forks/{}/work?attempt_id={}",
                    self.target, self.attempt
                ),
                Value::Null,
                "fork-worker",
            )
            .await;
        assert_eq!(response.0, 200, "{response:?}");
        response.1
    }
    async fn bytes(&self, result: &Value) -> Bytes {
        let id = Uuid::parse_str(result["target_content_id"].as_str().unwrap()).unwrap();
        let key: String = sqlx::query_scalar("select object_key from document_content where id=$1")
            .bind(id)
            .fetch_one(&self.f.pool)
            .await
            .unwrap();
        self.objects.values.lock().unwrap()[&format!("/fixture/{key}")]
            .0
            .clone()
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_copy_exact_old_versions_and_hidden_previews_and_replay_after_source_deletion() {
    let t = Files::new(Limits::default()).await;
    let (doc, old) = t.source("same.pdf", b"old").await;
    let new = t.version(doc, b"new", None).await;
    let preview = t.version(doc, b"preview", Some(old)).await;
    let result = t.copy(doc, preview).await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(result.1["status"], "copied");
    assert_eq!(t.bytes(&result.1).await, "preview");
    assert_eq!(result.1["source_primary_content_id"], old.to_string());
    let primary = t.copy(doc, old).await;
    assert_eq!(t.bytes(&primary.1).await, "old");
    assert_eq!(
        result.1["target_document_id"],
        primary.1["target_document_id"]
    );
    assert_eq!(
        result.1["target_primary_content_id"],
        primary.1["target_content_id"]
    );
    let second = t.copy(doc, new).await;
    assert_eq!(t.bytes(&second.1).await, "new");
    assert_ne!(
        primary.1["target_document_id"],
        second.1["target_document_id"]
    );
    assert_ne!(primary.1["target_path"], second.1["target_path"]);
    let documents: i64 = sqlx::query_scalar("select count(*) from document where session_id=$1")
        .bind(t.target)
        .fetch_one(&t.f.pool)
        .await
        .unwrap();
    assert_eq!(documents, 2);
    assert_eq!(
        t.f.person("DELETE", &t.f.path(t.f.source), Value::Null)
            .await
            .0,
        202
    );
    assert_eq!(t.copy(doc, old).await, primary);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 204);
    assert_eq!(t.copy(doc, preview).await, result);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_missing_bytes_are_terminal_but_outages_and_failed_puts_retry() {
    let t = Files::new(Limits::default()).await;
    let (doc, content) = t.source("file.pdf", b"bytes").await;
    t.objects.unavailable.store(true, Ordering::SeqCst);
    let outage = t.copy(doc, content).await;
    assert_eq!(outage.0, 503, "{outage:?}");
    let terminal: bool = sqlx::query_scalar(
        "select unavailable_code is not null from session_fork_file where target_session_id=$1",
    )
    .bind(t.target)
    .fetch_one(&t.f.pool)
    .await
    .unwrap();
    assert!(!terminal);
    assert_eq!(t.work().await["files_ready"], false);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 409);
    t.objects.unavailable.store(false, Ordering::SeqCst);
    t.objects.fail_put.store(true, Ordering::SeqCst);
    assert_eq!(t.copy(doc, content).await.0, 503);
    t.objects.fail_put.store(false, Ordering::SeqCst);
    let success = t.copy(doc, content).await;
    assert_eq!(success.0, 200, "{success:?}");
    assert_eq!(t.bytes(&success.1).await, "bytes");
    let retries: i64 = sqlx::query_scalar(
        "select count(*) from document_upload where session_id=$1 and retry_of is not null",
    )
    .bind(t.target)
    .fetch_one(&t.f.pool)
    .await
    .unwrap();
    assert_eq!(retries, 2);
    let (missing, content) = t.source("missing.pdf", b"gone").await;
    t.objects
        .values
        .lock()
        .unwrap()
        .remove(&format!("/fixture/fixture/{content}/input/file"));
    let unavailable = t.copy(missing, content).await;
    assert_eq!(unavailable.0, 200, "{unavailable:?}");
    assert_eq!(unavailable.1["status"], "unavailable");
    assert_eq!(unavailable.1["unavailable_code"], "source_unavailable");
    assert_eq!(
        t.copy(missing, Uuid::new_v4()).await.1["status"],
        "unavailable"
    );
    assert_eq!(
        t.copy(Uuid::new_v4(), Uuid::new_v4()).await.1["status"],
        "unavailable"
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_fence_publication_and_reject_wrong_identity_and_quota() {
    let mut t = Files::new(Limits {
        conversation_files: 1,
        ..Default::default()
    })
    .await;
    let (doc, content) = t.source("file.pdf", b"bytes").await;
    let wrong =
        t.f.worker(
            "POST",
            &format!("/session-forks/{}/files", t.target),
            json!({"attempt_id":t.attempt,"source_document_id":doc,"source_content_id":content}),
            "other-worker",
        )
        .await;
    assert_eq!(wrong.0, 403);
    t.objects.pause_put.store(true, Ordering::SeqCst);
    let copying = t.copy(doc, content);
    let mutation = async {
        t.objects.entered.notified().await;
        assert_eq!(t.f.confirm(t.target, t.attempt, Some("Retry")).await.0, 204);
        assert_eq!(t.f.fork(t.target, "reply").await.0, 202);
        t.objects.resume.notify_one();
    };
    let (stale, _) = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        tokio::join!(copying, mutation)
    })
    .await
    .expect("copy reached the fenced PUT");
    assert_eq!(stale.0, 409, "{stale:?}");
    t.objects.pause_put.store(false, Ordering::SeqCst);
    assert_eq!(t.copy(doc, content).await.0, 409);
    t.attempt = t.f.attempt(t.target).await;
    let result = t.copy(doc, content).await;
    assert_eq!(result.0, 200, "{result:?}");
    let (other, other_content) = t.source("other.pdf", b"other").await;
    let quota = t.copy(other, other_content).await;
    assert_eq!(quota.0, 422, "{quota:?}");
    assert_eq!(
        t.f.person("DELETE", &t.f.path(t.target), Value::Null)
            .await
            .0,
        202
    );
    assert_eq!(t.copy(doc, content).await.0, 404);
}

impl Files {
    async fn enable_processing(&mut self) {
        use control_plane::{
            model_catalog::{self, config::ModelSource},
            processing::{Processing, config::ProcessingConfig, worker_contract::WorkerContract},
        };
        let storage = self.f.state.content.clone().unwrap();
        let config: ProcessingConfig = serde_json::from_value(json!({
            "enabled":true,"temporal":{"host":"localhost:7233","namespace":"default","task_queue":"ingestion"},
            "worker_contract_file":"tests/fixtures/processing/worker-contract.json",
            "worker":{"issuer":self.f.identity.realm,"audience":"app","client_id":"worker"},
            "derived":{"endpoint":storage.config.endpoint,"bucket":storage.config.bucket,"prefix":storage.config.prefix,"allow_insecure":true}
        })).unwrap();
        let installation: Uuid = sqlx::query_scalar("select namespace from document_storage")
            .fetch_one(&self.f.pool)
            .await
            .unwrap();
        self.f.state.processing = Some(Arc::new(Processing {
            pool: self.f.pool.clone(),
            terms: None,
            installation,
            auth: self.f.identity.auth().await,
            originals: storage.clone(),
            derived: storage.objects.clone(),
            contract: WorkerContract::load(&config.worker_contract_file, "ingestion").unwrap(),
            config,
        }));
        let source: ModelSource = serde_json::from_value(json!({"source_id":"fixture","revision":1,"enabled":true,
            "inventory":{"kind":"declared","models":[{"id":"fixture-embed"}]},
            "inference":{"credential_binding":"fixture","api_root":"https://models.invalid/v1","wire":"openai_chat","route":"standard","dialect":"openai","auth":{"kind":"none"}},
            "visibility_scope":"fixture","embedding_models":["fixture-embed"]})).unwrap();
        model_catalog::configure_sources(&self.f.pool, std::slice::from_ref(&source))
            .await
            .unwrap();
        model_catalog::refresh(&self.f.pool, &source).await.unwrap();
        let mut tx = self.f.pool.begin().await.unwrap();
        for statement in [
            "insert into organization_model_source(organization_id,source_id) select id,'fixture' from space where kind='organization'",
            "insert into organization_model_policy(organization_id,revision,embedding_source_id,embedding_upstream_model_id,created_by,updated_by) select id,1,'fixture','fixture-embed','fixture','fixture' from space where kind='organization'",
            "insert into organization_resource_activation(id,enabled,team_scope,personal_enabled,updated_by,organization_id,model_source_id,upstream_model_id) select gen_random_uuid(),true,'all',true,'fixture',id,'fixture','fixture-embed' from space where kind='organization'",
        ] {
            sqlx::query(statement).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
        self.f.app = routes(self.f.state.clone());
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_attachments_reingest_and_charge_new_bytes_with_unique_version_names() {
    let mut t = Files::new(Limits {
        conversation_files: 2,
        ..Default::default()
    })
    .await;
    t.enable_processing().await;
    let (doc, old) = t.file("source", "same.pdf", b"first").await;
    let first = t.copy(doc, old).await;
    assert_eq!(first.0, 200, "{first:?}");
    sqlx::query("update document set name='renamed.pdf' where id=$1")
        .bind(doc)
        .execute(&t.f.pool)
        .await
        .unwrap();
    let (second_doc, new) = t.file("source", "same.pdf", b"second").await;
    let second = t.copy(second_doc, new).await;
    assert_eq!(second.0, 200, "{second:?}");
    assert_eq!(t.bytes(&first.1).await, "first");
    assert_eq!(t.bytes(&second.1).await, "second");
    assert_ne!(first.1["target_path"], second.1["target_path"]);
    let rows: Vec<(Uuid, Uuid, String, String, Option<Uuid>)> = sqlx::query_as("select d.id,p.content_id,p.profile,p.status,d.published_generation from document d join document_processing p on p.document_id=d.id where d.session_id=$1")
        .bind(t.target).fetch_all(&t.f.pool).await.unwrap();
    assert_eq!(rows.len(), 2);
    assert!(
        rows.iter()
            .all(|(doc, content, profile, status, generation)| doc == content
                && profile == "fast"
                && status == "pending"
                && generation.is_none())
    );
    let used: i64 = sqlx::query_scalar(
        "select used_bytes from storage_budget where space_id=$1 and scope='local'",
    )
    .bind(t.f.space)
    .fetch_one(&t.f.pool)
    .await
    .unwrap();
    assert_eq!(used, 22); // two sources 5 + 6 and independent copies 5 + 6
    let (other, content) = t.file("source", "other.pdf", b"x").await;
    let full = t.copy(other, content).await;
    assert_eq!(full.0, 422, "{full:?}");
    assert_eq!(full.1["code"], "conversation_files_exceeded");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_readiness_waits_for_publication_and_retries_ingestion_without_recopying() {
    let mut t = Files::new(Limits::default()).await;
    t.enable_processing().await;
    let (source, content) = t.file("source", "attachment.pdf", b"bytes").await;
    let copied = t.copy(source, content).await;
    assert_eq!(copied.0, 200, "{copied:?}");
    let document = Uuid::parse_str(copied.1["target_document_id"].as_str().unwrap()).unwrap();
    let first: Uuid = sqlx::query_scalar("select id from document_processing where document_id=$1")
        .bind(document)
        .fetch_one(&t.f.pool)
        .await
        .unwrap();
    let pending = t.work().await;
    assert_eq!(pending["files_ready"], false);
    assert!(pending["files_error"].is_null());
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 409);

    sqlx::query("update document_processing set status='failed',completed_at=clock_timestamp(),error_code='worker_failed' where id=$1")
        .bind(first).execute(&t.f.pool).await.unwrap();
    let failed = t.work().await;
    assert_eq!(failed["files_ready"], false);
    assert_eq!(
        failed["files_error"],
        "Conversation attachment processing failed."
    );
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 409);
    assert_eq!(
        t.f.confirm(t.target, t.attempt, Some("Processing failed."))
            .await
            .0,
        204
    );
    let previous = t.attempt;
    let (a, b) = tokio::join!(t.f.fork(t.target, "reply"), t.f.fork(t.target, "reply"));
    assert_eq!(a.0, 202, "{a:?}");
    assert_eq!(b.0, 202, "{b:?}");
    t.attempt = t.f.attempt(t.target).await;
    assert_ne!(t.attempt, previous);
    assert_eq!(t.f.confirm(t.target, previous, None).await.0, 409);
    let attempts: Vec<(Uuid,Option<Uuid>,String)> = sqlx::query_as("select id,retry_of,status from document_processing where document_id=$1 order by created_at,id")
        .bind(document).fetch_all(&t.f.pool).await.unwrap();
    assert_eq!(attempts.len(), 2);
    assert_eq!(attempts[1].1, Some(first));
    assert_eq!(attempts[1].2, "pending");
    assert_eq!(t.copy(source, content).await, copied);
    let uploads: i64 =
        sqlx::query_scalar("select count(*) from document_upload where session_id=$1")
            .bind(t.target)
            .fetch_one(&t.f.pool)
            .await
            .unwrap();
    assert_eq!(uploads, 1);
    let pending = t.work().await;
    assert_eq!(pending["files_ready"], false);
    assert!(pending["files_error"].is_null());

    // Simulate the processor's committed indexing result, preserving SQL constraints.
    let generation = Uuid::new_v4();
    sqlx::query("insert into generation(id,processing_id,document_id,stage,execution_id,activity_id,attempt,expires_at,prefix,committed_at,vector_ordinals,cleanup_after) values($1,$2,$3,'indexing',$1,$1,1,clock_timestamp()+interval '1 hour',$1::text,clock_timestamp(),'{}',clock_timestamp()+interval '2 hours')")
        .bind(generation).bind(attempts[1].0).bind(document).execute(&t.f.pool).await.unwrap();
    sqlx::query("update document_processing set status='succeeded',stage='done',completed_at=clock_timestamp() where id=$1")
        .bind(attempts[1].0).execute(&t.f.pool).await.unwrap();
    // Processing success without official publication is insufficient.
    assert_eq!(t.work().await["files_ready"], false);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 409);
    sqlx::query("update document set published_generation=$2 where id=$1")
        .bind(document)
        .bind(generation)
        .execute(&t.f.pool)
        .await
        .unwrap();
    assert_eq!(t.work().await["files_ready"], false);
    sqlx::query("update document set retrievable=true,retrieval_id=$2,retrieval_actor='alice',retrieval_target=true,retrieval_phase='ready',retrieval_confirmed=false where id=$1")
        .bind(document).bind(Uuid::new_v4()).execute(&t.f.pool).await.unwrap();
    assert_eq!(t.work().await["files_ready"], false);
    sqlx::query("update document set retrieval_confirmed=true where id=$1")
        .bind(document)
        .execute(&t.f.pool)
        .await
        .unwrap();
    // Neither readiness nor confirmation reopens the source after a completed copy.
    sqlx::query("delete from document where session_id=$1")
        .bind(t.f.source)
        .execute(&t.f.pool)
        .await
        .unwrap();
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(t.f.source)
        .execute(&t.f.pool)
        .await
        .unwrap();
    assert_eq!(t.work().await["files_ready"], true);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 204);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 204);
    assert_eq!(
        t.f.confirm(t.target, t.attempt, Some("Late failure"))
            .await
            .0,
        409
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_readiness_warns_for_missing_sources_but_refuses_deleted_copies() {
    let t = Files::new(Limits::default()).await;
    assert_eq!(t.work().await["files_ready"], true);
    let unavailable = t.copy(Uuid::new_v4(), Uuid::new_v4()).await;
    assert_eq!(unavailable.0, 200, "{unavailable:?}");
    let work = t.work().await;
    assert_eq!(work["files_ready"], true);
    assert_eq!(
        work["file_warnings"],
        json!(["Some source files are unavailable."])
    );
    let (source, content) = t.source("output.pdf", b"bytes").await;
    let copied = t.copy(source, content).await;
    assert_eq!(copied.0, 200, "{copied:?}");
    assert_eq!(t.work().await["files_ready"], true);
    let document = Uuid::parse_str(copied.1["target_document_id"].as_str().unwrap()).unwrap();
    sqlx::query("delete from document where id=$1")
        .bind(document)
        .execute(&t.f.pool)
        .await
        .unwrap();
    let missing = t.work().await;
    assert_eq!(missing["files_ready"], false);
    assert_eq!(
        missing["files_error"],
        "A copied conversation file is no longer available."
    );
    assert_eq!(missing["file_warnings"], work["file_warnings"]);
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 409);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_processing_claims_and_publishes_only_while_target_is_live() {
    use control_plane::processing::{cleanup::VectorPlan, models::*, store};
    for retire in [false, true] {
        let mut t = Files::new(Limits::default()).await;
        t.enable_processing().await;
        // Keep the synthetic original JSON-readable for the HTTP fixture helper.
        let (source, content) = t.file("source", "attachment.pdf", b"\"bytes\"").await;
        let copied = t.copy(source, content).await;
        assert_eq!(copied.0, 200, "{copied:?}");
        let document = Uuid::parse_str(copied.1["target_document_id"].as_str().unwrap()).unwrap();
        let id: Uuid =
            sqlx::query_scalar("select id from document_processing where document_id=$1")
                .bind(document)
                .fetch_one(&t.f.pool)
                .await
                .unwrap();
        let processing = t.f.state.processing.as_ref().unwrap();
        let work = store::row(&t.f.pool, id)
            .await
            .unwrap()
            .work(processing.installation);
        for stage in [Stage::Preparation, Stage::Extraction, Stage::Indexing] {
            let descriptor = processing
                .claim(Claim {
                    work: work.clone(),
                    stage,
                    execution_id: Uuid::new_v4(),
                    activity_id: Uuid::new_v4(),
                    attempt: 1,
                })
                .await
                .unwrap();
            if stage == Stage::Preparation {
                let original =
                    t.f.worker(
                        "GET",
                        &format!(
                            "/document-processing/{id}/original?generation={}",
                            descriptor.generation
                        ),
                        Value::Null,
                        "worker",
                    )
                    .await;
                assert_eq!(original.0, 200, "{original:?}");
            }
            let indexing = stage == Stage::Indexing;
            if indexing {
                processing
                    .plan_vectors(VectorPlan {
                        work: work.clone(),
                        generation: descriptor.generation,
                        count: 1,
                    })
                    .await
                    .unwrap();
            }
            let metadata = json!({"identity":{"document_uid":document},"source":{"retrievable":true},"processing":{"stages":{"vector":"done"}}}).to_string();
            let mut artifacts = vec![];
            for (name, bytes) in [
                ("metadata.json", metadata.as_bytes()),
                ("output.md", b"text".as_slice()),
                ("chunks.jsonl", b"{}".as_slice()),
            ] {
                t.objects.values.lock().unwrap().insert(
                    format!("/fixture/{}{name}", descriptor.output_prefix),
                    (
                        Bytes::copy_from_slice(bytes),
                        processing.installation.to_string(),
                    ),
                );
                artifacts.push(Artifact {
                    path: name.into(),
                    size: bytes.len() as i64,
                    sha256: format!("{:x}", Sha256::digest(bytes)),
                });
            }
            if indexing && retire {
                assert_eq!(
                    t.f.person("DELETE", &t.f.path(t.target), Value::Null)
                        .await
                        .0,
                    202
                );
            }
            let result = processing
                .commit(Commit {
                    work: work.clone(),
                    stage,
                    manifest: Manifest {
                        generation: descriptor.generation,
                        artifacts,
                        chunks: i64::from(indexing),
                        vectors: i64::from(indexing),
                        vector_ordinals: if indexing { vec![0] } else { vec![] },
                        rows: None,
                    },
                })
                .await;
            if indexing && retire {
                assert!(result.is_err());
                assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 404);
            } else {
                assert!(result.is_ok(), "{result:?}");
                assert_eq!(t.work().await["files_ready"], indexing);
            }
        }
        if !retire {
            assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 204);
        }
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_sql_receipts_reject_cross_target_data_and_cascade_only_with_target() {
    let t = Files::new(Limits::default()).await;
    let (doc, content) = t.source("file.pdf", b"data").await;
    let forged = sqlx::query("insert into session_fork_file(target_session_id,source_document_id,source_content_id,target_document_id,target_content_id,target_path) values($1,$2,$3,$2,$3,'forged')")
        .bind(t.target).bind(doc).bind(content).execute(&t.f.pool).await;
    assert!(forged.is_err());
    let copied = t.copy(doc, content).await;
    assert_eq!(copied.0, 200, "{copied:?}");
    assert!(
        sqlx::query(
            "update session_fork_file set source_document_id=$2 where target_session_id=$1"
        )
        .bind(t.target)
        .bind(Uuid::new_v4())
        .execute(&t.f.pool)
        .await
        .is_err()
    );
    // Receipts have one lifetime FK, to the target, never to the source/journal.
    let fks: Vec<String> = sqlx::query_scalar("select confrelid::regclass::text from pg_constraint where conrelid='session_fork_file'::regclass and contype='f'").fetch_all(&t.f.pool).await.unwrap();
    assert_eq!(fks, vec!["session_metadata"]);
    let missing = Uuid::new_v4();
    let pending = Uuid::new_v4();
    assert_eq!(t.f.fork(pending, "reply").await.0, 202);
    sqlx::query("insert into session_fork_file(target_session_id,source_document_id,source_content_id,unavailable_code) values($1,$2,$2,'source_unavailable')").bind(pending).bind(missing).execute(&t.f.pool).await.unwrap();
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(pending)
        .execute(&t.f.pool)
        .await
        .unwrap();
    let left: i64 =
        sqlx::query_scalar("select count(*) from session_fork_file where target_session_id=$1")
            .bind(pending)
            .fetch_one(&t.f.pool)
            .await
            .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_attachment_quota_and_source_ownership_are_enforced() {
    let mut t = Files::new(Limits {
        team_bytes: 9,
        ..Default::default()
    })
    .await;
    t.enable_processing().await;
    let (doc, content) = t.file("source", "source.pdf", b"12345").await;
    let quota = t.copy(doc, content).await;
    assert_eq!(quota.0, 422, "{quota:?}");
    assert_eq!(quota.1["code"], "quota_exceeded");
    let foreign = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) select $1,'bob',space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision from session_metadata where session_id=$2")
        .bind(foreign).bind(t.f.source).execute(&t.f.pool).await.unwrap();
    let foreign_doc = Uuid::new_v4();
    sqlx::query("insert into document(id,space_id,session_id,name,purpose,created_by,quota_owner) values($1,$2,$3,'foreign','output','bob',$2)")
        .bind(foreign_doc).bind(t.f.space).bind(foreign).execute(&t.f.pool).await.unwrap();
    let foreign_content = t.version(foreign_doc, b"x", None).await;
    assert_eq!(t.copy(foreign_doc, foreign_content).await.0, 403);
    sqlx::query("update session_fork_delivery set deadline_at=clock_timestamp()-interval '1 second' where session_id=$1").bind(t.target).execute(&t.f.pool).await.unwrap();
    assert_eq!(t.copy(doc, content).await.0, 409);
}

impl Files {
    async fn write(
        &self,
        session: Uuid,
        bytes: &str,
        expected: Option<Uuid>,
        key: Uuid,
    ) -> (u16, Value) {
        use tower::ServiceExt;
        let now = chrono::Utc::now().timestamp();
        let token = self.f.identity.sign(json!({"sub":"service-account-agent","preferred_username":"service-account-agent","azp":"agent","client_id":"agent","iss":self.f.identity.realm,"aud":"fred-delegation","iat":now,"exp":now+300,"resource_access":{"fred-delegation":{"roles":["delegation_caller"]}}}));
        let expected = expected
            .map(|id| format!("&expected_content_id={id}"))
            .unwrap_or_default();
        let path = format!(
            "/spaces/{}/sessions/{session}/files?path=file.pdf&person=alice&run=fixture&agent={}{}",
            self.f.space, self.f.agent, expected
        );
        let body = format!(
            "--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"file.pdf\"\r\nContent-Type: application/pdf\r\n\r\n{bytes}\r\n--fixture--\r\n"
        );
        let response = self
            .f
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", "multipart/form-data; boundary=fixture")
                    .header("idempotency-key", key.to_string())
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn ordinary_output_writer_keeps_its_pending_fork_guard_and_revision_receipts() {
    let mut t = Files::new(Limits::default()).await;
    let mut config: control_plane::config::Configuration =
        serde_yaml_ng::from_str(include_str!("../../config/configuration.yaml")).unwrap();
    config.security.user.realm_url = t.f.identity.realm.clone();
    config.security.m2m = None;
    config.security.delegation.accept_delegated_calls = true;
    config.security.delegation.service_accounts_only = true;
    t.f.state.auth = Arc::new(
        control_plane::auth::Authenticator::start(config.security().unwrap())
            .await
            .unwrap(),
    );
    t.f.app = routes(t.f.state.clone());
    assert_eq!(t.write(t.target, "x", None, Uuid::new_v4()).await.0, 404);
    let key = Uuid::new_v4();
    let first = t.write(t.f.source, "first", None, key).await;
    assert_eq!(first.0, 200, "{first:?}");
    assert_eq!(t.write(t.f.source, "first", None, key).await, first);
    let content = Uuid::parse_str(first.1["content_id"].as_str().unwrap()).unwrap();
    let next = t
        .write(t.f.source, "next", Some(content), Uuid::new_v4())
        .await;
    assert_eq!(next.0, 200, "{next:?}");
    assert_eq!(first.1["document_id"], next.1["document_id"]);
    assert_ne!(first.1["content_id"], next.1["content_id"]);
    assert_eq!(
        t.write(t.f.source, "stale", Some(content), Uuid::new_v4())
            .await
            .0,
        409
    );
    let doc = Uuid::parse_str(first.1["document_id"].as_str().unwrap()).unwrap();
    let copied = t.copy(doc, content).await;
    assert_eq!(copied.0, 200, "{copied:?}");
    assert_eq!(t.bytes(&copied.1).await, "first");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_files_missing_preview_preserves_the_exact_copied_primary_proof() {
    let t = Files::new(Limits::default()).await;
    let (doc, primary) = t.source("slides.pptx", b"slides").await;
    let preview = t.version(doc, b"preview", Some(primary)).await;
    t.objects
        .values
        .lock()
        .unwrap()
        .remove(&format!("/fixture/fixture/{preview}/input/file"));
    let result = t.copy(doc, preview).await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(result.1["status"], "unavailable");
    assert!(result.1["target_document_id"].is_null());
    assert!(result.1["target_content_id"].is_null());
    let copied = t.copy(doc, primary).await;
    assert_eq!(copied.0, 200, "{copied:?}");
    assert_eq!(t.bytes(&copied.1).await, "slides");
    assert_eq!(result.1["source_primary_content_id"], primary.to_string());
    assert_eq!(
        result.1["target_primary_content_id"],
        copied.1["target_content_id"]
    );
    assert_eq!(
        result.1["target_primary_document_id"],
        copied.1["target_document_id"]
    );
    assert_eq!(
        t.f.person("DELETE", &t.f.path(t.f.source), Value::Null)
            .await
            .0,
        202
    );
    assert_eq!(t.copy(doc, preview).await, result);
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn fork_delegation_files_follow_target_ownership_and_copy_of_copy() {
    let mut t = Files::new(Limits::default()).await;
    let parent = t.f.source;
    let child = Uuid::new_v4();
    let foreign = Uuid::new_v4();
    for (id, person) in [(child, "alice"), (foreign, "bob")] {
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,title,agent_configuration_revision,parent_session_id,parent_exchange_id) select $1,$2,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,title,agent_configuration_revision,session_id,'retained-exchange' from session_metadata where session_id=$3")
            .bind(id).bind(person).bind(parent).execute(&t.f.pool).await.unwrap();
    }
    let context =
        t.f.worker(
            "GET",
            &format!(
                "/session-forks/{}/work?attempt_id={}&include_delegations=true",
                t.target, t.attempt
            ),
            Value::Null,
            "fork-worker",
        )
        .await;
    assert_eq!(context.0, 200, "{context:?}");
    assert_eq!(context.1["delegations"].as_array().unwrap().len(), 1);
    assert_eq!(context.1["delegations"][0]["session_id"], child.to_string());
    t.f.source = child;
    let (doc, version) = t.source("delegated.pdf", b"child evidence").await;
    t.f.source = foreign;
    let (foreign_doc, foreign_version) = t.source("private.pdf", b"other person").await;
    t.f.source = parent;
    assert_eq!(t.copy(doc, version).await.0, 403);
    let path = format!("/session-forks/{}/files", t.target);
    let copy = |document, content, exchange| json!({"attempt_id":t.attempt,"source_document_id":document,"source_content_id":content,"parent_exchange_id":exchange});
    assert_eq!(
        t.f.worker(
            "POST",
            &path,
            copy(doc, version, "future-exchange"),
            "fork-worker"
        )
        .await
        .0,
        403
    );
    assert_eq!(
        t.f.worker(
            "POST",
            &path,
            copy(foreign_doc, foreign_version, "retained-exchange"),
            "fork-worker"
        )
        .await
        .0,
        403
    );
    let request = copy(doc, version, "retained-exchange");
    let result =
        t.f.worker("POST", &path, request.clone(), "fork-worker")
            .await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(t.bytes(&result.1).await, "child evidence");
    assert_eq!(t.f.confirm(t.target, t.attempt, None).await.0, 204);
    assert_eq!(
        t.f.person("DELETE", &t.f.path(parent), Value::Null).await.0,
        202
    );
    let storage = t.f.state.content.as_ref().unwrap();
    let source_deletions: Vec<Uuid> =
        sqlx::query_scalar("select id from deletion where target_id=any($1)")
            .bind(vec![parent, child, foreign])
            .fetch_all(&t.f.pool)
            .await
            .unwrap();
    for id in source_deletions {
        sqlx::query("update deletion set due_at=now() where id=$1")
            .bind(id)
            .execute(&t.f.pool)
            .await
            .unwrap();
        // Advance the content deadline frozen by the retirement trigger as well.
        sqlx::query("update document_content set cleanup_after=now() where document_id in (select id from document where deletion_id=$1)")
        .bind(id).execute(&t.f.pool).await.unwrap();
        storage.purge_retired_originals(id).await.unwrap();
    }
    let cleaned: bool =
        sqlx::query_scalar("select cleaned_at is not null from document_content where id=$1")
            .bind(version)
            .fetch_one(&t.f.pool)
            .await
            .unwrap();
    assert!(cleaned);
    assert_eq!(t.bytes(&result.1).await, "child evidence");
    // Retired source and child are not required to replay the committed copy.
    let replay = t.f.worker("POST", &path, request, "fork-worker").await;
    assert_eq!(replay, result);
    let first = t.target;
    t.f.source = first;
    let second = Uuid::new_v4();
    assert_eq!(t.f.fork(second, "reply").await.0, 202);
    t.target = second;
    t.attempt = t.f.attempt(second).await;
    let first_doc = Uuid::parse_str(result.1["target_document_id"].as_str().unwrap()).unwrap();
    let first_content = Uuid::parse_str(result.1["target_content_id"].as_str().unwrap()).unwrap();
    let next = t.copy(first_doc, first_content).await;
    assert_eq!(next.0, 200, "{next:?}");
    assert_ne!(next.1["target_document_id"], result.1["target_document_id"]);
    assert_eq!(t.bytes(&next.1).await, "child evidence");
    assert_eq!(
        t.f.person("DELETE", &t.f.path(first), Value::Null).await.0,
        202
    );
    assert_eq!(t.bytes(&next.1).await, "child evidence");
    let owned: Uuid = sqlx::query_scalar("select session_id from document where id=$1")
        .bind(Uuid::parse_str(next.1["target_document_id"].as_str().unwrap()).unwrap())
        .fetch_one(&t.f.pool)
        .await
        .unwrap();
    assert_eq!(owned, second);
    let first_deletion: Uuid =
        sqlx::query_scalar("select deletion_id from session_metadata where session_id=$1")
            .bind(first)
            .fetch_one(&t.f.pool)
            .await
            .unwrap();
    sqlx::query("update deletion set due_at=now() where id=$1")
        .bind(first_deletion)
        .execute(&t.f.pool)
        .await
        .unwrap();
    sqlx::query("update document_content set cleanup_after=now() where document_id in (select id from document where deletion_id=$1)")
        .bind(first_deletion).execute(&t.f.pool).await.unwrap();
    storage
        .purge_retired_originals(first_deletion)
        .await
        .unwrap();
    assert_eq!(t.bytes(&next.1).await, "child evidence");
    assert_eq!(t.f.confirm(second, t.attempt, None).await.0, 204);
    assert_eq!(
        t.f.person("DELETE", &t.f.path(second), Value::Null).await.0,
        202
    );
    let second_deletion: Uuid =
        sqlx::query_scalar("select deletion_id from session_metadata where session_id=$1")
            .bind(second)
            .fetch_one(&t.f.pool)
            .await
            .unwrap();
    sqlx::query("update deletion set due_at=now() where id=$1")
        .bind(second_deletion)
        .execute(&t.f.pool)
        .await
        .unwrap();
    sqlx::query("update document_content set cleanup_after=now() where document_id in (select id from document where deletion_id=$1)")
        .bind(second_deletion).execute(&t.f.pool).await.unwrap();
    storage
        .purge_retired_originals(second_deletion)
        .await
        .unwrap();
    for content in [
        first_content,
        Uuid::parse_str(next.1["target_content_id"].as_str().unwrap()).unwrap(),
    ] {
        let (key, cleaned): (String, bool) = sqlx::query_as(
            "select object_key,cleaned_at is not null from document_content where id=$1",
        )
        .bind(content)
        .fetch_one(&t.f.pool)
        .await
        .unwrap();
        assert!(cleaned);
        assert!(
            !t.objects
                .values
                .lock()
                .unwrap()
                .contains_key(&format!("/fixture/{key}"))
        );
    }
}
