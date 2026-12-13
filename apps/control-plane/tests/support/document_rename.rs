// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::*;
use control_plane::documents::rename::{Renamed, rename};
use serde_json::Value;

async fn stored(e: &Env, space_id: Uuid, folder_id: Uuid, name: &str) -> Document {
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

async fn patch(app: &axum::Router, token: &str, id: Uuid, name: &str) -> (u16, Value) {
    use tower::ServiceExt;
    let response = app
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .method("PATCH")
                .uri(format!("/control-plane/v1/documents/{id}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    serde_json::json!({ "name": name }).to_string(),
                ))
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

async fn name_of(e: &Env, id: Uuid) -> String {
    db::document(&e.pool, id).await.unwrap().name
}

// A rename changes the label only: same ID, placement, author and contents.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn document_rename_keeps_identity_and_follows_space_write() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    grant(&e, org.id, Role::Member, "bob").await;
    grant(&e, team.id, Role::Member, "bob").await;
    let identity = support::IdentityServer::start().await;
    let app = content_app(&e, &identity).await;
    let folder = spaces::create_folder(&e.pool, "alice", team.id, None, "Contrats".into(), ())
        .await
        .unwrap();
    let scan = stored(&e, team.id, folder.id, "scan001.pdf").await;
    let content: Uuid = sqlx::query_scalar("select current_content_id from document where id=$1")
        .bind(scan.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();

    // A reader of the space cannot rename; a stranger does not see the document.
    assert_eq!(
        patch(&app, &identity.token("bob"), scan.id, "Contrat Dupont.pdf")
            .await
            .0,
        403
    );
    assert!(matches!(
        patch(
            &app,
            &identity.token("mallory"),
            scan.id,
            "Contrat Dupont.pdf"
        )
        .await
        .0,
        403 | 404
    ));
    assert_eq!(name_of(&e, scan.id).await, "scan001.pdf");

    assert_eq!(
        patch(
            &app,
            &identity.token("alice"),
            scan.id,
            "Contrat Dupont.pdf"
        )
        .await
        .0,
        204
    );
    let renamed = db::document(&e.pool, scan.id).await.unwrap();
    assert_eq!(renamed.name, "Contrat Dupont.pdf");
    assert_eq!(
        (
            renamed.space_id,
            renamed.folder_id,
            renamed.created_by.as_str(),
            renamed.sha256.as_str()
        ),
        (
            scan.space_id,
            scan.folder_id,
            scan.created_by.as_str(),
            scan.sha256.as_str()
        )
    );
    let after: Uuid = sqlx::query_scalar("select current_content_id from document where id=$1")
        .bind(scan.id)
        .fetch_one(&e.pool)
        .await
        .unwrap();
    assert_eq!(after, content, "contents are untouched");

    // The same name again is a harmless replay.
    assert_eq!(
        rename(&e.pool, "alice", scan.id, "Contrat Dupont.pdf", ())
            .await
            .unwrap(),
        Renamed {
            name: "Contrat Dupont.pdf".into(),
            changed: false
        }
    );
    // Names are stored in NFC, like uploaded filenames; the extension compares without case.
    assert_eq!(
        rename(&e.pool, "alice", scan.id, "Re\u{301}sume\u{301}.PDF", ())
            .await
            .unwrap()
            .name,
        "Résumé.PDF"
    );

    // A missing or retired document is not found.
    assert_eq!(
        patch(&app, &identity.token("alice"), Uuid::new_v4(), "x.pdf")
            .await
            .0,
        404
    );
}

// Refusals leave the name unchanged: clash, extension, invalid name, work in flight.
#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn document_rename_refuses_clashes_extension_changes_and_active_processing() {
    use tracing_subscriber::prelude::*;
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    grant(&e, team.id, Role::Editor, "alice").await;
    let identity = support::IdentityServer::start().await;
    let app = content_app(&e, &identity).await;
    let folder = spaces::create_folder(&e.pool, "alice", team.id, None, "Réunions".into(), ())
        .await
        .unwrap();
    let other = spaces::create_folder(&e.pool, "alice", team.id, None, "Archives".into(), ())
        .await
        .unwrap();
    let report = stored(&e, team.id, folder.id, "report.pdf").await;
    stored(&e, team.id, folder.id, "minutes.pdf").await;
    stored(&e, team.id, other.id, "elsewhere.pdf").await;
    let token = identity.token("alice");

    let (status, body) = patch(&app, &token, report.id, "minutes.pdf").await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("name_conflict"))
    );

    // A pending upload already holds its name in the folder.
    let upload = Uuid::new_v4();
    sqlx::query("insert into document_upload(id,request_key,actor,organization_id,space_id,folder_id,quota_owner,name,mime,size,sha256,object_key,status,expires_at,reserved_bytes,kind) values($1,$1,'alice',$2,$3,$4,$3,'arriving.pdf','application/pdf',1,repeat('a',64),$1::text,'pending',now()+interval '1 hour',1,'upload')")
        .bind(upload).bind(org.id).bind(team.id).bind(folder.id).execute(&e.pool).await.unwrap();
    let (status, body) = patch(&app, &token, report.id, "arriving.pdf").await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("name_conflict"))
    );

    let (status, body) = patch(&app, &token, report.id, "report.docx").await;
    assert_eq!(
        (status, body["code"].as_str()),
        (422, Some("extension_changed"))
    );
    for invalid in ["", "../report.pdf", "a/b.pdf", "x\r\n.pdf"] {
        assert_eq!(patch(&app, &token, report.id, invalid).await.0, 422);
    }

    // Processing in flight carries the old name: the rename waits for it.
    let processing = Uuid::new_v4();
    sqlx::query("insert into document_processing(id,document_id,actor,request_key,profile,workflow_id,submission,deadline_at,profile_settings,preparation_seconds,extraction_seconds,indexing_seconds,content_id,expected_content_id,expected_generation_id) select $1,$2,'alice',$1,'fast','fixture-rename','{}',now()+interval '1 hour','{}',60,60,60,current_content_id,current_content_id,published_generation from document where id=$2")
        .bind(processing).bind(report.id).execute(&e.pool).await.unwrap();
    let (status, body) = patch(&app, &token, report.id, "renamed.pdf").await;
    assert_eq!(
        (status, body["code"].as_str()),
        (409, Some("processing_active"))
    );
    assert_eq!(name_of(&e, report.id).await, "report.pdf");
    sqlx::query("update document_processing set status='failed',completed_at=now(),error_code='worker_failed' where id=$1")
        .bind(processing).execute(&e.pool).await.unwrap();

    // The same name in another folder is another document; the rename is audited.
    let capture = AuditCapture::default();
    let _other = tracing::Dispatch::new(tracing::subscriber::NoSubscriber::default());
    let _thread =
        tracing::subscriber::set_default(tracing_subscriber::registry().with(capture.clone()));
    assert!(
        rename(&e.pool, "alice", report.id, "elsewhere.pdf", ())
            .await
            .unwrap()
            .changed
    );
    let events = capture.0.lock().unwrap();
    let audits: Vec<_> = events
        .iter()
        .filter(|event| event["audit_event"] == "document.renamed")
        .collect();
    assert_eq!(audits.len(), 1, "{events:?}");
    assert_eq!(audits[0]["target"], "fred.security.audit");
    assert_eq!(audits[0]["actor_uid"], "alice");
    assert_eq!(audits[0]["document_id"], report.id.to_string());
    assert_eq!(audits[0]["outcome"], "succeeded");
}
