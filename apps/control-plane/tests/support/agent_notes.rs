// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;

use super::super::test_database as database;

async fn fixture() -> (sqlx::PgPool, Uuid, [Uuid; 2]) {
    let pool = database::database().await;
    let space = Uuid::new_v4();
    sqlx::query(
        "insert into space(id,kind,name,organization_id) values($1,'organization','Notes',$1)",
    )
    .bind(space)
    .execute(&pool)
    .await
    .unwrap();
    let agents = [Uuid::new_v4(), Uuid::new_v4()];
    for agent in agents {
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name)
            values($1,$2,$1,'python','assistant','Helper-'||$1::text,'{}','alice',$1::text)")
            .bind(agent).bind(space).execute(&pool).await.unwrap();
    }
    (pool, space, agents)
}

async fn access(pool: &sqlx::PgPool, space: Uuid, editor: bool) -> Access {
    let mut tx = pool.begin().await.unwrap();
    let space = crate::db::space(&mut *tx, space).await.unwrap().into();
    Access {
        index: &super::super::index_pg::PostgresIndex,
        tx,
        space,
        person: "alice".into(),
        session: None,
        agent: None,
        enabled: false,
        editor,
        delegated: false,
    }
}

fn text(value: &str, base: Option<Uuid>) -> UpdateWikiContentRequest {
    UpdateWikiContentRequest {
        content_md: value.into(),
        base_revision_id: base,
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn agent_notes_publication_isolation_history_and_cascade() {
    let (pool, space, [first, second]) = fixture().await;
    let mut writer = access(&pool, space, true).await;
    let empty = writer.agent_notes(first).await.unwrap();
    assert!(empty.page.page_id.is_nil());
    assert_eq!(empty.revision_id, None);
    let published = writer
        .propose_agent_notes(first, text("Original", None))
        .await
        .unwrap();
    assert_eq!(published.status, "published");
    assert_eq!(published.kind, AGENT_NOTES);
    assert_eq!(published.owner_agent_instance_id, Some(first));
    assert_eq!(published.current_content_md, "");
    let current = writer.agent_notes(first).await.unwrap();
    let page = current.page.page_id;
    assert!(
        writer
            .agent_notes(second)
            .await
            .unwrap()
            .content_md
            .is_empty()
    );
    assert!(writer.pages().await.unwrap().pages.is_empty());
    assert!(
        by_slug(&mut writer.tx, space, &current.page.slug)
            .await
            .is_err()
    );
    assert!(
        writer
            .metadata(
                page,
                UpdateWikiMetadataRequest {
                    title: Some("Renamed".into()),
                    parent_page_id: None,
                    move_to_root: false,
                    position: None,
                }
            )
            .await
            .is_err()
    );
    assert!(writer.delete(page).await.is_err());
    writer.tx.commit().await.unwrap();

    let mut member = access(&pool, space, false).await;
    let pending = member
        .propose_agent_notes(first, text("Replacement", current.revision_id))
        .await
        .unwrap();
    assert_eq!(pending.status, "pending");
    assert_eq!(
        member.agent_notes(first).await.unwrap().content_md,
        "Original"
    );
    assert_eq!(
        member
            .proposals(None, Some(first))
            .await
            .unwrap()
            .proposals
            .len(),
        1
    );
    assert!(member.proposals(None, None).await.is_err());
    member.tx.commit().await.unwrap();
    let mut writer = access(&pool, space, true).await;
    let accepted = writer
        .decide(pending.proposal_id, false, format::revision)
        .await
        .unwrap();
    assert_eq!(accepted.current_content_md, "Original");
    let cleared = writer
        .propose_agent_notes(first, text("", Some(accepted.proposal_id)))
        .await
        .unwrap();
    assert_eq!(cleared.status, "published");
    assert!(
        writer
            .agent_notes(first)
            .await
            .unwrap()
            .content_md
            .is_empty()
    );
    let historical = writer.proposal(accepted.proposal_id).await.unwrap();
    assert_eq!(historical.current_content_md, "Original");
    assert_eq!(historical.kind, AGENT_NOTES);
    assert_eq!(writer.history(page, None).await.unwrap().revisions.len(), 3);
    assert!(matches!(
        writer.propose_agent_notes(first, text("stale", None)).await,
        Err(Error::Stale(_))
    ));
    assert!(
        writer
            .propose_agent_notes(first, text(&"x".repeat(4001), Some(cleared.proposal_id)))
            .await
            .is_err()
    );
    writer.tx.commit().await.unwrap();

    let session = Uuid::new_v4();
    sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision)
        values($1,'alice',$2,$3,$3,'python','Helper-'||$3::text,1)")
        .bind(session).bind(space).bind(second).execute(&pool).await.unwrap();
    let mut delegated = access(&pool, space, false).await;
    delegated.delegated = true;
    delegated.own_session(session).await.unwrap();
    assert!(delegated.agent_notes(first).await.is_err());
    assert!(delegated.require_page(page).await.is_err());
    assert!(delegated.proposal(accepted.proposal_id).await.is_err());
    assert!(
        delegated
            .propose_agent_notes(first, text("foreign", Some(cleared.proposal_id)))
            .await
            .is_err()
    );
    let draft = delegated
        .propose_agent_notes(second, text("Own notes", None))
        .await
        .unwrap();
    assert_eq!(draft.status, "draft");
    delegated.tx.commit().await.unwrap();
    let mut member = access(&pool, space, false).await;
    assert_eq!(
        member
            .decide(draft.proposal_id, true, format::revision)
            .await
            .unwrap()
            .status,
        "pending"
    );
    member.tx.commit().await.unwrap();
    let mut writer = access(&pool, space, true).await;
    writer
        .decide(draft.proposal_id, false, format::revision)
        .await
        .unwrap();
    let published_notes = writer.agent_notes(second).await.unwrap();
    writer.tx.commit().await.unwrap();

    let mut delegated = access(&pool, space, false).await;
    delegated.delegated = true;
    delegated.own_session(session).await.unwrap();
    let abandoned = delegated
        .propose_agent_notes(
            second,
            text("Unconfirmed change", published_notes.revision_id),
        )
        .await
        .unwrap();
    delegated.tx.commit().await.unwrap();
    sqlx::query("delete from session_metadata where session_id=$1")
        .bind(session)
        .execute(&pool)
        .await
        .unwrap();
    let mut writer = access(&pool, space, true).await;
    assert_eq!(
        writer.agent_notes(second).await.unwrap().content_md,
        "Own notes"
    );
    assert!(writer.proposal(abandoned.proposal_id).await.is_err());
    writer.tx.rollback().await.unwrap();

    super::super::reconcile(&pool).await.unwrap();
    let indexed: i64 = sqlx::query_scalar("select count(*) from wiki_page_index")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(indexed, 0);
    sqlx::query("delete from agent_instance where agent_instance_id=$1")
        .bind(first)
        .execute(&pool)
        .await
        .unwrap();
    let remaining: i64 = sqlx::query_scalar("select count(*) from wiki_revision where page_id=$1")
        .bind(page)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        remaining, 0,
        "deleting the owner also removes current and historical revisions"
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres"]
async fn agent_notes_initial_conflict_and_sql_invariants() {
    let (pool, space, [first, second]) = fixture().await;
    let mut member = access(&pool, space, false).await;
    let a = member
        .propose_agent_notes(first, text("A", None))
        .await
        .unwrap();
    let b = member
        .propose_agent_notes(first, text("B", None))
        .await
        .unwrap();
    let page = member.agent_notes(first).await.unwrap().page.page_id;
    member.tx.commit().await.unwrap();
    let mut writer = access(&pool, space, true).await;
    writer
        .decide(a.proposal_id, false, format::revision)
        .await
        .unwrap();
    assert!(matches!(
        writer.decide(b.proposal_id, false, format::revision).await,
        Err(Error::Stale(_))
    ));
    writer.tx.commit().await.unwrap();

    for sql in [
        "update wiki_page set owner_agent_instance_id=$2 where page_id=$1",
        "update wiki_page set kind='page',owner_agent_instance_id=null where page_id=$1 and $2::uuid is not null",
        "insert into wiki_page(page_id,space_id,slug,title,kind,updated_by,owner_agent_instance_id) select gen_random_uuid(),space_id,'duplicate','Notes','agent_notes','alice',owner_agent_instance_id from wiki_page where page_id=$1 and $2::uuid is not null",
        "insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id) select gen_random_uuid(),space_id,page_id,'agent_notes',repeat('x',4001),'published','alice' from wiki_page where page_id=$1 and $2::uuid is not null",
        "insert into wiki_page_index(page_id,space_id,revision_id,title,index_version,page_type,aliases,tags,body,search_vector) select page_id,space_id,current_revision_id,title,1,'untyped',array[]::text[],array[]::text[],'',to_tsvector('') from wiki_page where page_id=$1 and $2::uuid is not null",
    ] {
        let error = sqlx::query(sql)
            .bind(page)
            .bind(second)
            .execute(&pool)
            .await
            .unwrap_err();
        assert!(
            matches!(
                error.as_database_error().and_then(|e| e.code()).as_deref(),
                Some("23514" | "23503" | "23505")
            ),
            "{error}"
        );
    }

    // The existing Wiki also keeps proposal identity and the immutable comparison
    // after publication and later edits.
    let mut wiki = access(&pool, space, true).await;
    wiki.enabled = true;
    let destination = wiki
        .file_destination(None, "Notes", "report.pdf", true)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(destination, page);
    assert_eq!(
        wiki.file_destination(None, "Notes", "another.pdf", false)
            .await
            .unwrap(),
        Some(destination)
    );
    let created = wiki
        .propose_page(ProposeWikiPageRequest {
            title: "Guide".into(),
            content_md: "First".into(),
            parent_slug: None,
        })
        .await
        .unwrap();
    assert_eq!(created.kind, "page");
    let edit = wiki
        .propose_edit(ProposeWikiEditRequest {
            slug: created.slug.unwrap(),
            content_md: "Second".into(),
            base_revision_id: created.proposal_id,
        })
        .await
        .unwrap();
    assert_eq!(edit.kind, "edit");
    assert_eq!(edit.current_content_md, "First");
    assert_eq!(
        wiki.proposal(created.proposal_id).await.unwrap().kind,
        "page"
    );
    assert_eq!(wiki.proposals(None, None).await.unwrap().proposals.len(), 0);
    wiki.tx.commit().await.unwrap();
}
