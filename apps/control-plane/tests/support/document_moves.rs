// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Moving a document or a folder within its space: same identity and contents, refused
//! while work copies its placement, and out of search until its index follows.
use super::*;
use control_plane::documents::moves::{move_document, move_folder};
use serde_json::{Value, json};

pub(crate) async fn stored(e: &Env, space_id: Uuid, folder_id: Uuid, name: &str) -> Document {
    let d = Document {
        retrievable: false,
        retrievable_pending: false,
        id: Uuid::new_v4(),
        space_id,
        folder_id: Some(folder_id),
        name: name.into(),
        mime: "application/pdf".into(),
        size: 1,
        sha256: format!("{:064x}", Uuid::new_v4().as_u128()),
        created_by: "alice".into(),
        created_at: chrono::Utc::now(),
    };
    environment::insert_document(&e.pool, &d).await.unwrap();
    d
}

/// Puts `document` in search, as a processing with vectors and its inclusion would.
pub(crate) async fn searchable(e: &Env, document: Uuid) {
    let processing = Uuid::new_v4();
    sqlx::query("insert into document_processing(id,document_id,actor,request_key,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id) select $1,$2,'alice',$1,'fast',$1::text,'{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=$2")
        .bind(processing).bind(document).execute(&e.pool).await.unwrap();
    sqlx::query("insert into generation(id,processing_id,document_id,stage,execution_id,activity_id,attempt,expires_at,prefix,committed_at,vector_ordinals,cleanup_after) values($1,$1,$2,'indexing',$1,$1,1,now()+interval '1 hour',$1::text||'/',now(),array[0,1],now()+interval '2 hours')")
        .bind(processing).bind(document).execute(&e.pool).await.unwrap();
    sqlx::query("update document_processing set status='succeeded',stage='done',completed_at=now() where id=$1")
        .bind(processing).execute(&e.pool).await.unwrap();
    sqlx::query("update document set published_generation=$2, retrievable=true where id=$1")
        .bind(document)
        .bind(processing)
        .execute(&e.pool)
        .await
        .unwrap();
}

/// Processing in flight on `document`, which copies its placement into the index.
async fn processing(e: &Env, document: Uuid) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query("insert into document_processing(id,document_id,actor,request_key,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id) select $1,$2,'alice',$1,'fast',$1::text,'{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=$2")
        .bind(id).bind(document).execute(&e.pool).await.unwrap();
    id
}

async fn finish(e: &Env, processing: Uuid) {
    sqlx::query("update document_processing set status='failed',completed_at=now(),error_code='worker_failed' where id=$1")
        .bind(processing).execute(&e.pool).await.unwrap();
}

/// Its folder, whether search may return it, and the inclusion command its move opened.
async fn placement(e: &Env, document: Uuid) -> (Option<Uuid>, bool, Option<bool>) {
    sqlx::query_as(
        "select v.folder_id, v.visible, d.retrieval_target from cp_read.document_visibility v
         join document d on d.id=v.document_id where v.document_id=$1",
    )
    .bind(document)
    .fetch_one(&e.pool)
    .await
    .unwrap()
}

async fn put(app: &axum::Router, token: &str, uri: String, body: Value) -> (u16, Value) {
    use tower::ServiceExt;
    let response = app
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("PUT")
                .uri(format!("/control-plane/v1{uri}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status().as_u16();
    let body = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

async fn folder(e: &Env, space: Uuid, parent: Option<Uuid>, name: &str) -> Folder {
    spaces::create_folder(&e.pool, "alice", space, parent, name.into(), ())
        .await
        .unwrap()
}

/// Makes `folder` one a knowledge base fills.
async fn mirror(e: &Env, space: Uuid, folder: Uuid) {
    sqlx::query("insert into kb_service(runtime_id,organization_id,issuer,client_id,audience) select 'kb-fixture',organization_id,'https://issuer.invalid','kb-worker','app' from space where id=$1").bind(space).execute(&e.pool).await.unwrap();
    sqlx::query("insert into capability_source(source_id,origin,kb_service_id) values('kb-fixture','knowledge_base','kb-fixture')").execute(&e.pool).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('kb-fixture','knowledge-base:test','1','{\"name\":\"Fixture\",\"description\":\"A mirror\"}',true)").execute(&e.pool).await.unwrap();
    sqlx::query("insert into kb_definition(id,runtime_id,config_schema,logical_name) values('test','kb-fixture','{\"fields\":[]}','test')").execute(&e.pool).await.unwrap();
    sqlx::query("insert into kb_instance(id,definition_id,space_id,folder_id,config,credential_refs,profile,created_by) values($1,'test',$2,$3,'{}','{}','fast','alice')")
        .bind(Uuid::new_v4()).bind(space).bind(folder).execute(&e.pool).await.unwrap();
}

// A move changes the folder only: same id, name, author and bytes, so links stay valid.
// Write on the space decides; another space, a knowledge base, a name taken there and
// work in flight refuse it and change nothing.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn document_move_keeps_identity_and_refuses_what_it_cannot_carry() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    let identity = support::IdentityServer::start().await;
    let app = content_app(&e, &identity).await;
    let token = identity.token("alice");
    let drafts = folder(&e, team.id, None, "Brouillons").await;
    let archives = folder(&e, team.id, None, "Archives").await;
    let report = stored(&e, team.id, drafts.id, "report.pdf").await;
    let to = |folder: Uuid| json!({ "folder_id": folder });
    let uri = |id: Uuid| format!("/documents/{id}/folder");

    // A reader cannot move; a stranger does not see the document.
    assert_eq!(
        put(
            &app,
            &identity.token("bob"),
            uri(report.id),
            to(archives.id)
        )
        .await
        .0,
        403
    );
    assert!(matches!(
        put(
            &app,
            &identity.token("mallory"),
            uri(report.id),
            to(archives.id)
        )
        .await
        .0,
        403 | 404
    ));

    assert_eq!(
        put(&app, &token, uri(report.id), to(archives.id)).await.0,
        204
    );
    let moved = db::document(&e.pool, report.id).await.unwrap();
    assert_eq!(
        (
            moved.id,
            moved.space_id,
            moved.folder_id,
            moved.name.as_str(),
            moved.sha256.as_str(),
            moved.created_by.as_str()
        ),
        (
            report.id,
            team.id,
            Some(archives.id),
            "report.pdf",
            report.sha256.as_str(),
            "alice"
        )
    );
    // Its own folder again changes nothing.
    assert!(
        !move_document(&e.pool, "alice", report.id, archives.id, ())
            .await
            .unwrap()
    );

    // Another space, even of the same organization: copied there, never moved.
    grant(&e, org.id, Role::Editor, "alice").await;
    let elsewhere = folder(&e, org.id, None, "Organisation").await;
    let (status, body) = put(&app, &token, uri(report.id), to(elsewhere.id)).await;
    assert_eq!((status, body["code"].as_str()), (422, Some("other_space")));
    assert_eq!(
        put(&app, &token, uri(Uuid::new_v4()), to(drafts.id))
            .await
            .0,
        404
    );

    // A name taken there, by a document or an upload under way.
    stored(&e, team.id, drafts.id, "report.pdf").await;
    let (status, body) = put(&app, &token, uri(report.id), to(drafts.id)).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("name_conflict"))
    );
    let minutes = stored(&e, team.id, archives.id, "minutes.pdf").await;
    let upload = Uuid::new_v4();
    sqlx::query("insert into document_upload(id,request_key,actor,organization_id,space_id,folder_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,reserved_bytes,kind) values($1,$1,'alice',$2,$3,$4,$3,'minutes.pdf','application/pdf',1,repeat('a',64),$1::text,'pending',now()+interval '1 hour',1,'upload')")
        .bind(upload).bind(org.id).bind(team.id).bind(drafts.id).execute(&e.pool).await.unwrap();
    let (status, body) = put(&app, &token, uri(minutes.id), to(drafts.id)).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("name_conflict"))
    );

    // Processing in flight copies the placement into the index: the move waits for it.
    let work = processing(&e, minutes.id).await;
    let elsewhere_in_team = folder(&e, team.id, None, "Contrats").await;
    let (status, body) = put(&app, &token, uri(minutes.id), to(elsewhere_in_team.id)).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("processing_active"))
    );
    assert_eq!(
        db::document(&e.pool, minutes.id).await.unwrap().folder_id,
        Some(archives.id)
    );
    finish(&e, work).await;

    // A knowledge base fills its folder alone: its documents stay, none comes in.
    let mirrored = folder(&e, team.id, None, "Miroir").await;
    mirror(&e, team.id, mirrored.id).await;
    let (status, body) = put(&app, &token, uri(minutes.id), to(mirrored.id)).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("knowledge_base_managed"))
    );
    // Even written directly, the schema refuses it.
    let direct = sqlx::query("update document set folder_id=$2 where id=$1")
        .bind(minutes.id)
        .bind(mirrored.id)
        .execute(&e.pool)
        .await;
    assert!(direct.is_err());
    assert_eq!(
        db::document(&e.pool, minutes.id).await.unwrap().folder_id,
        Some(archives.id)
    );
}

// A document in search leaves it while its chunks take their new placement: search,
// which checks every hit against the catalogue, never returns it from its old folder.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn a_document_in_search_moves_with_its_index_projection() {
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let drafts = folder(&e, team.id, None, "Brouillons").await;
    let archives = folder(&e, team.id, None, "Archives").await;
    let indexed = stored(&e, team.id, drafts.id, "indexed.pdf").await;
    searchable(&e, indexed.id).await;
    assert_eq!(
        placement(&e, indexed.id).await,
        (Some(drafts.id), true, None)
    );

    // Moved alone, outside the command that rewrites its chunks: refused at commit.
    let direct = sqlx::query("update document set folder_id=$2 where id=$1")
        .bind(indexed.id)
        .bind(archives.id)
        .execute(&e.pool)
        .await
        .unwrap_err();
    assert!(
        direct
            .to_string()
            .contains("moves with its index projection"),
        "{direct}"
    );

    assert!(
        move_document(&e.pool, "alice", indexed.id, archives.id, ())
            .await
            .unwrap()
    );
    // Out of search for everyone until the worker confirms; it stays included.
    assert_eq!(
        placement(&e, indexed.id).await,
        (Some(archives.id), false, Some(true))
    );
    let current = db::document(&e.pool, indexed.id).await.unwrap();
    assert!(current.retrievable && current.retrievable_pending);
    // Its inclusion command is under way: it moves again once that is done.
    assert!(matches!(
        move_document(&e.pool, "alice", indexed.id, drafts.id, ()).await,
        Err(AppError::Problem {
            code: "processing_active",
            ..
        })
    ));

    // While the organization's corpus is rebuilt, nothing in search moves.
    let other = stored(&e, team.id, drafts.id, "other.pdf").await;
    searchable(&e, other.id).await;
    sqlx::query("insert into organization_vector_reindex(id,organization_id,requested_by,status,admission,total) select gen_random_uuid(),organization_id,'alice','running','{}',0 from space where id=$1")
        .bind(team.id).execute(&e.pool).await.unwrap();
    assert!(matches!(
        move_document(&e.pool, "alice", other.id, archives.id, ()).await,
        Err(AppError::Problem {
            code: "corpus_reindex_running",
            ..
        })
    ));
    assert_eq!(placement(&e, other.id).await, (Some(drafts.id), true, None));
}

// A move's projection is delivered by the processing dispatcher from SQL, so one whose
// delivery was lost (here, the move ran with no dispatcher at all) is not stranded: it
// is delivered again, by the same workflow however often, until the worker confirms it.
#[tokio::test]
#[ignore = "needs Postgres and Docker: make test-integration"]
async fn a_lost_reprojection_is_delivered_again() {
    use crate::document_storage::processing::{ready_temporal, start_temporal};
    use temporalio_client::{grpc::WorkflowService, tonic::Request};
    use temporalio_common::protos::temporal::api::{
        common::v1::WorkflowExecution, workflowservice::v1::DescribeWorkflowExecutionRequest,
    };
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let drafts = folder(&e, team.id, None, "Brouillons").await;
    let archives = folder(&e, team.id, None, "Archives").await;
    let indexed = stored(&e, team.id, drafts.id, "indexed.pdf").await;
    searchable(&e, indexed.id).await;
    assert!(
        move_document(&e.pool, "alice", indexed.id, archives.id, ())
            .await
            .unwrap()
    );
    sqlx::query("insert into document_storage(namespace,endpoint,bucket,prefix) values(gen_random_uuid(),'http://s3.invalid','originals','') on conflict do nothing")
        .execute(&e.pool).await.unwrap();
    let (operation, installation): (Uuid, Uuid) = sqlx::query_as(
        "select d.retrieval_id, s.namespace from document d, document_storage s where d.id=$1",
    )
    .bind(indexed.id)
    .fetch_one(&e.pool)
    .await
    .unwrap();
    let (_temporal, host) = start_temporal();
    let mut client = ready_temporal(&host).await;
    let config: control_plane::processing::config::ProcessingConfig =
        serde_json::from_value(json!({
            "temporal":{"host":host,"namespace":"default","task_queue":"ingestion"},
            "worker_contract_file":"unused.json",
            "worker":{"issuer":"https://issuer.invalid","audience":"app","client_id":"worker"},
            "derived":{"endpoint":"http://s3.invalid","bucket":"originals","allow_insecure":true}
        }))
        .unwrap();
    // A replacement dispatcher respects the command's persisted reconcile cadence.
    for expected in [1, 0] {
        assert_eq!(
            control_plane::processing::dispatch::deliver_retrievals(&e.pool, &config, &client)
                .await
                .unwrap(),
            expected
        );
    }
    let workflow = client
        .describe_workflow_execution(Request::new(DescribeWorkflowExecutionRequest {
            namespace: "default".into(),
            execution: Some(WorkflowExecution {
                workflow_id: format!("manager-retrievable-{installation}-{operation}"),
                run_id: String::new(),
            }),
        }))
        .await
        .unwrap()
        .into_inner()
        .workflow_execution_info
        .unwrap();
    assert_eq!(
        workflow.status, 1,
        "one running delivery of the same command"
    );
    // The command and the document's place out of search are unchanged until KF confirms.
    assert_eq!(
        placement(&e, indexed.id).await,
        (Some(archives.id), false, Some(true))
    );
}

// A folder moves with its whole subtree, by path, inside its space; never into itself,
// over 15 levels, onto a name taken there, or with work in flight below it.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn folder_move_carries_its_subtree_and_refuses_cycles_and_clashes() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    let identity = support::IdentityServer::start().await;
    let app = content_app(&e, &identity).await;
    let token = identity.token("alice");
    let uri = |id: Uuid| format!("/folders/{id}/parent");
    let to = |parent: Option<Uuid>| json!({ "parent_id": parent });

    let offers = folder(&e, team.id, None, "Offres").await;
    let year = folder(&e, team.id, Some(offers.id), "2027").await;
    let lots = folder(&e, team.id, Some(year.id), "Lots").await;
    let archives = folder(&e, team.id, None, "Archives").await;
    let indexed = stored(&e, team.id, lots.id, "lot1.pdf").await;
    searchable(&e, indexed.id).await;

    assert_eq!(
        put(
            &app,
            &identity.token("bob"),
            uri(year.id),
            to(Some(archives.id))
        )
        .await
        .0,
        403
    );
    // Into itself or below it.
    for parent in [year.id, lots.id] {
        let (status, body) = put(&app, &token, uri(year.id), to(Some(parent))).await;
        assert_eq!((status, body["code"].as_str()), (422, Some("folder_cycle")));
    }
    // A name taken there.
    folder(&e, team.id, Some(archives.id), "2027").await;
    let (status, body) = put(&app, &token, uri(year.id), to(Some(archives.id))).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("name_conflict"))
    );
    // Another space.
    grant(&e, org.id, Role::Editor, "alice").await;
    let elsewhere = folder(&e, org.id, None, "Organisation").await;
    let (status, body) = put(&app, &token, uri(year.id), to(Some(elsewhere.id))).await;
    assert_eq!((status, body["code"].as_str()), (422, Some("other_space")));
    // Work in flight anywhere below.
    let work = processing(&e, indexed.id).await;
    let (status, body) = put(&app, &token, uri(year.id), to(None)).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("processing_active"))
    );
    finish(&e, work).await;

    assert_eq!(put(&app, &token, uri(year.id), to(None)).await.0, 204);
    let paths: Vec<(Uuid, Option<Uuid>, String)> =
        sqlx::query_as("select id, parent_id, path from folder where id=any($1) order by path")
            .bind(vec![year.id, lots.id])
            .fetch_all(&e.pool)
            .await
            .unwrap();
    assert_eq!(
        paths,
        vec![
            (year.id, None, format!("/{}/", year.id)),
            (lots.id, Some(year.id), format!("/{}/{}/", year.id, lots.id)),
        ]
    );
    // Its documents keep their folder and id; the one in search re-projects.
    assert_eq!(
        placement(&e, indexed.id).await,
        (Some(lots.id), false, Some(true))
    );
    // Already there: nothing changes.
    assert!(
        !move_folder(&e.pool, "alice", year.id, None, ())
            .await
            .unwrap()
    );

    // A knowledge base's folder neither moves nor receives one.
    let mirrored = folder(&e, team.id, None, "Miroir").await;
    mirror(&e, team.id, mirrored.id).await;
    for (id, parent) in [
        (mirrored.id, Some(archives.id)),
        (offers.id, Some(mirrored.id)),
    ] {
        let (status, body) = put(&app, &token, uri(id), to(parent)).await;
        assert_eq!(
            (status, body["code"].as_str()),
            (409, Some("knowledge_base_managed"))
        );
    }
    // The schema holds it for a folder created there too.
    let child = Uuid::new_v4();
    let refused = sqlx::query(
        "insert into folder(id,space_id,parent_id,name,path) values($1,$2,$3,'Sous',$4)",
    )
    .bind(child)
    .bind(team.id)
    .bind(mirrored.id)
    .bind(format!("/{}/{child}/", mirrored.id))
    .execute(&e.pool)
    .await
    .unwrap_err();
    assert_eq!(
        refused.as_database_error().and_then(|e| e.constraint()),
        Some("folder_immutable")
    );

    // At most 15 levels: two levels cannot go under the 14th.
    let mut deep = None;
    for level in 0..14 {
        deep = Some(folder(&e, team.id, deep, &format!("N{level}")).await.id);
    }
    let (status, _) = put(&app, &token, uri(year.id), to(deep)).await;
    assert_eq!(status, 422);
    assert_eq!(db::folder(&e.pool, year.id).await.unwrap().parent_id, None);
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn folder_move_bounds_only_documents_needing_reprojection() {
    let e = env().await;
    let (_, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let source = folder(&e, team.id, None, "Source").await;
    let destination = folder(&e, team.id, None, "Destination").await;
    let mut documents = Vec::new();
    for i in 0..201 {
        documents.push(stored(&e, team.id, source.id, &format!("{i}.pdf")).await.id);
    }
    // Stored-only documents neither consume the reprojection bound nor open commands.
    assert!(
        move_folder(&e.pool, "alice", source.id, Some(destination.id), ())
            .await
            .unwrap()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "select count(*) from document where retrieval_id is not null"
        )
        .fetch_one(&e.pool)
        .await
        .unwrap(),
        0
    );
    for document in &documents {
        searchable(&e, *document).await;
    }
    // Refusal is atomic: no path change and no partially opened inclusion commands.
    let error = move_folder(&e.pool, "alice", source.id, None, ())
        .await
        .unwrap_err();
    assert!(format!("{error:?}").contains("move_too_large"));
    assert_eq!(
        db::folder(&e.pool, source.id).await.unwrap().parent_id,
        Some(destination.id)
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "select count(*) from document where retrieval_id is not null"
        )
        .fetch_one(&e.pool)
        .await
        .unwrap(),
        0
    );
    sqlx::query("update document set retrievable=false where id=$1")
        .bind(documents[0])
        .execute(&e.pool)
        .await
        .unwrap();
    assert!(
        move_folder(&e.pool, "alice", source.id, None, ())
            .await
            .unwrap()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from document where retrievable_pending")
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        200
    );
    assert!(
        !db::document(&e.pool, documents[0])
            .await
            .unwrap()
            .retrievable_pending
    );
}
