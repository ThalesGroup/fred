// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The sole SQL owner of the rebuildable Wiki search projection.
use super::*;
use fred_wiki::{Page, index_document};
use futures::future::BoxFuture;
use sqlx::PgConnection;

const INDEX_VERSION: i32 = 1;
pub(super) struct PostgresIndex;

// Identity comparisons only: the catalogue reloads the selected current revision
// under the space writer lock before supplying its text to project().
const STALE: &str = "p.kind='page' and p.current_revision_id is not null and
    (i.page_id is null or i.revision_id<>p.current_revision_id or i.title<>p.title or i.index_version<$1)";

impl WikiIndex for PostgresIndex {
    fn project<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        space: Uuid,
        page: &'a WikiPageDetail,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let Some(revision) = page.revision_id.filter(|_| page.page.kind == "page") else {
                return Ok(());
            };
            let parsed = Page::parse(&page.content_md).and_then(|page| {
                page.validate_native()?;
                Ok(page)
            });
            let document = parsed.as_ref().ok().map(index_document);
            // Nonconforming stored text is readable, and remains findable as raw untyped text.
            let page_type = document
                .as_ref()
                .map_or("untyped", |d| d.page_type.as_ref());
            let description = document.as_ref().and_then(|d| d.description.as_deref());
            let read_when = document.as_ref().and_then(|d| d.read_when.as_deref());
            let tags: Vec<&str> = document
                .as_ref()
                .map(|d| d.tags.iter().map(|s| s.as_ref()).collect())
                .unwrap_or_default();
            let aliases: Vec<&str> = document
                .as_ref()
                .map(|d| d.aliases.iter().map(|s| s.as_ref()).collect())
                .unwrap_or_default();
            let body = document
                .as_ref()
                .map_or(page.content_md.as_str(), |d| d.body);
            sqlx::query("insert into wiki_page_index(page_id,space_id,revision_id,title,index_version,
                page_type,description,read_when,aliases,tags,body,search_vector)
                values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                    setweight(to_tsvector('french',$4||' '||array_to_string($9::text[],' ')) ||
                              to_tsvector('english',$4||' '||array_to_string($9::text[],' ')), 'A') ||
                    setweight(to_tsvector('french',coalesce($7,'')||' '||coalesce($8,'')||' '||array_to_string($10::text[],' ')) ||
                              to_tsvector('english',coalesce($7,'')||' '||coalesce($8,'')||' '||array_to_string($10::text[],' ')), 'B') ||
                    setweight(to_tsvector('french',$11) || to_tsvector('english',$11), 'C'))
                on conflict(page_id) do update set space_id=excluded.space_id, revision_id=excluded.revision_id,
                    title=excluded.title,index_version=excluded.index_version,page_type=excluded.page_type,
                    description=excluded.description,read_when=excluded.read_when,aliases=excluded.aliases,
                    tags=excluded.tags,body=excluded.body,search_vector=excluded.search_vector
                where wiki_page_index.index_version<=excluded.index_version")
                .bind(page.page.page_id).bind(space).bind(revision).bind(&page.page.title).bind(INDEX_VERSION)
                .bind(page_type).bind(description).bind(read_when).bind(aliases).bind(tags).bind(body)
                .execute(conn).await?;
            Ok(())
        })
    }

    fn reconcile<'a>(&'a self, conn: &'a mut PgConnection) -> BoxFuture<'a, Result<bool>> {
        Box::pin(async move {
            let future: bool = sqlx::query_scalar(
                "select exists(select 1 from wiki_page_index where index_version>$1)",
            )
            .bind(INDEX_VERSION)
            .fetch_one(&mut *conn)
            .await?;
            if future {
                tracing::warn!(
                    "Wiki index version is newer than this binary; reconciliation skipped"
                );
                return Ok(false);
            }
            let sql = format!("select s.id from space s where s.deletion_id is null and exists(
                select 1 from wiki_page p left join wiki_page_index i on i.page_id=p.page_id
                where p.space_id=s.id and {STALE}) order by s.id for no key update of s skip locked limit 1");
            let space: Option<Uuid> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .bind(INDEX_VERSION)
                .fetch_optional(&mut *conn)
                .await?;
            if let Some(space) = space {
                let sql = format!("select p.page_id from wiki_page p left join wiki_page_index i on i.page_id=p.page_id
                    where p.space_id=$2 and {STALE} order by p.page_id limit 100");
                let pages: Vec<Uuid> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                    .bind(INDEX_VERSION)
                    .bind(space)
                    .fetch_all(&mut *conn)
                    .await?;
                for current in store::current_pages(conn, space, &pages).await? {
                    self.project(conn, space, &current).await?;
                }
                return Ok(true);
            }
            // A skipped writer/reconciler is pending work, not successful exhaustion.
            let sql = format!("select exists(select 1 from wiki_page p join space s on s.id=p.space_id
                left join wiki_page_index i on i.page_id=p.page_id where s.deletion_id is null and {STALE})");
            Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .bind(INDEX_VERSION)
                .fetch_one(conn)
                .await?)
        })
    }

    fn search<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        space: Uuid,
        query: &'a SearchQuery,
    ) -> BoxFuture<'a, Result<Vec<SearchCandidate>>> {
        Box::pin(async move {
            // Only 201 ranked identities are retained. The last detects truncation.
            // Excerpts are deferred until the catalogue has confirmed the final hits.
            Ok(sqlx::query_as("with languages as (select websearch_to_tsquery('french',$2) as fr, websearch_to_tsquery('english',$2) as en),
                q as (select fr,en,fr||en as terms from languages),
                ranked as materialized (
                    select i.page_id,ts_rank_cd(i.search_vector,q.terms) as rank from wiki_page_index i cross join q
                    where i.space_id=$1 and i.search_vector@@q.terms
                      and ($3::text is null or i.page_type=$3) and ($4::text is null or i.tags@>array[$4])
                    order by rank desc,i.page_id limit 201),
                candidates as (select page_id,rank,count(*) over() as candidate_count from ranked
                    order by rank desc,page_id limit $5 offset $6)
                select i.page_id,i.revision_id,i.page_type,i.description,c.candidate_count
                from candidates c join wiki_page_index i on i.page_id=c.page_id
                order by c.rank desc,c.page_id")
                .bind(space).bind(&query.q).bind(&query.page_type).bind(&query.tag)
                .bind((3*query.limit) as i64).bind(query.offset as i64).fetch_all(conn).await?)
        })
    }

    fn excerpts<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        space: Uuid,
        query: &'a SearchQuery,
        pages: &'a [(Uuid, Uuid)],
    ) -> BoxFuture<'a, Result<Vec<(Uuid, String)>>> {
        Box::pin(async move {
            let (ids, revisions): (Vec<_>, Vec<_>) = pages.iter().copied().unzip();
            // A concurrent publication must drop the hit, never combine its old
            // metadata with an excerpt from a newer revision.
            Ok(sqlx::query_as("with q as (select websearch_to_tsquery('french',$2) as fr,
                    websearch_to_tsquery('english',$2) as en)
                select i.page_id,left(ts_headline(
                    case when to_tsvector('french',i.body)@@q.fr then 'french'::regconfig else 'english'::regconfig end,
                    i.body,q.fr||q.en,'StartSel=\"\", StopSel=\"\", MaxWords=20, MinWords=5, MaxFragments=1'),300)
                from wiki_page_index i join unnest($3::uuid[],$4::uuid[]) c(page_id,revision_id)
                    on i.page_id=c.page_id and i.revision_id=c.revision_id
                cross join q where i.space_id=$1")
                .bind(space).bind(&query.q).bind(ids).bind(revisions).fetch_all(conn).await?)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct CheckedIndex {
        replace_revision: bool,
    }

    impl WikiIndex for CheckedIndex {
        fn project<'a>(
            &'a self,
            conn: &'a mut PgConnection,
            space: Uuid,
            page: &'a WikiPageDetail,
        ) -> BoxFuture<'a, Result<()>> {
            PostgresIndex.project(conn, space, page)
        }
        fn reconcile<'a>(&'a self, conn: &'a mut PgConnection) -> BoxFuture<'a, Result<bool>> {
            PostgresIndex.reconcile(conn)
        }
        fn search<'a>(
            &'a self,
            conn: &'a mut PgConnection,
            space: Uuid,
            query: &'a SearchQuery,
        ) -> BoxFuture<'a, Result<Vec<SearchCandidate>>> {
            Box::pin(async move {
                let mut rows = PostgresIndex.search(conn, space, query).await?;
                assert_eq!(rows.len(), 3 * query.limit);
                // The first candidate must be discarded by catalogue confirmation.
                rows[0].revision_id = Uuid::new_v4();
                Ok(rows)
            })
        }
        fn excerpts<'a>(
            &'a self,
            conn: &'a mut PgConnection,
            space: Uuid,
            query: &'a SearchQuery,
            pages: &'a [(Uuid, Uuid)],
        ) -> BoxFuture<'a, Result<Vec<(Uuid, String)>>> {
            Box::pin(async move {
                assert_eq!(
                    pages.len(),
                    query.limit,
                    "only final confirmed hits reach headline SQL"
                );
                for &(page, revision) in pages {
                    let current: Uuid = sqlx::query_scalar(
                        "select current_revision_id from wiki_page where page_id=$1",
                    )
                    .bind(page)
                    .fetch_one(&mut *conn)
                    .await?;
                    assert_eq!(revision, current);
                }
                if self.replace_revision {
                    // Model a commit between confirmation and excerpt reads.
                    sqlx::query("update wiki_page_index set revision_id=$2,body='new revision must not leak' where page_id=$1")
                        .bind(pages[0].0).bind(Uuid::new_v4()).execute(&mut *conn).await?;
                }
                PostgresIndex.excerpts(conn, space, query, pages).await
            })
        }
    }

    #[tokio::test]
    #[ignore = "needs disposable Postgres"]
    async fn wiki_search_excerpts_only_confirmed_hits_and_same_revision() {
        let (pool, spaces, _) = corpus(6, 30).await;
        for index in [
            &CheckedIndex {
                replace_revision: false,
            },
            &CheckedIndex {
                replace_revision: true,
            },
        ] {
            let mut tx = pool.begin().await.unwrap();
            let space = crate::db::space(&mut *tx, spaces[0]).await.unwrap().into();
            let mut access = access::Access {
                index,
                tx,
                space,
                person: "fixture".into(),
                session: None,
                session_space: None,
                agent: None,
                enabled: true,
                editor: false,
                delegated: false,
                inherited: false,
            };
            let result = access
                .search(&SearchQuery {
                    q: "restart".into(),
                    page_type: None,
                    tag: None,
                    limit: 2,
                    offset: 0,
                })
                .await
                .unwrap();
            assert_eq!(
                result.hits.len(),
                if index.replace_revision { 1 } else { 2 }
            );
            assert_eq!(result.next_offset, Some(3));
            assert!(
                result
                    .hits
                    .iter()
                    .all(|hit| !hit.excerpt.contains("must not leak"))
            );
            access.tx.rollback().await.unwrap();
        }
    }

    async fn corpus(pages: usize, repetitions: usize) -> (sqlx::PgPool, Vec<Uuid>, usize) {
        let pool = test_database::database().await;
        let org = Uuid::new_v4();
        sqlx::query(
            "insert into space(id,kind,name,organization_id) values($1,'organization',$1::text,$1)",
        )
        .bind(org)
        .execute(&pool)
        .await
        .unwrap();
        let mut spaces = Vec::new();
        let text = format!(
            "---\ntype: procedure\ndescription: Restarting production services\ntags: [operations, service]\nx-fred-aliases: [reboot]\n---\n{}",
            "Restarting services requires observing metrics. Redémarrage après maintenance. "
                .repeat(repetitions)
        );
        for _ in 0..5 {
            let space = Uuid::new_v4();
            spaces.push(space);
            sqlx::query("insert into space(id,kind,name,organization_id,parent_id) values($1,'team',$1::text,$2,$2)")
                .bind(space).bind(org).execute(&pool).await.unwrap();
            let ids: Vec<Uuid> = (0..pages).map(|_| Uuid::new_v4()).collect();
            let mut tx = pool.begin().await.unwrap();
            sqlx::query(
                "insert into wiki_page(page_id,space_id,slug,title,updated_by)
                select id,$1,id::text,'Service '||id::text,'fixture' from unnest($2::uuid[]) id",
            )
            .bind(space)
            .bind(&ids)
            .execute(&mut *tx)
            .await
            .unwrap();
            sqlx::query("insert into wiki_revision(revision_id,space_id,page_id,entry_kind,content_md,status,author_user_id)
                select id,$1,id,'page',$3,'published','fixture' from unnest($2::uuid[]) id")
                .bind(space).bind(&ids).bind(&text).execute(&mut *tx).await.unwrap();
            sqlx::query("update wiki_page set current_revision_id=page_id where page_id=any($1)")
                .bind(&ids)
                .execute(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
        super::super::reconcile(&pool).await.unwrap();
        sqlx::query("analyze wiki_page_index")
            .execute(&pool)
            .await
            .unwrap();
        (pool, spaces, text.chars().count())
    }

    #[tokio::test]
    #[ignore = "needs disposable Postgres"]
    async fn wiki_search_bounds_candidates_and_excerpts_for_short_and_long_pages() {
        // Keep the sampler's functional assertions without its volume or repetitions.
        for repetitions in [30, 630] {
            let (pool, spaces, _) = corpus(35, repetitions).await;
            let query = SearchQuery {
                q: "restart".into(),
                page_type: None,
                tag: None,
                limit: 10,
                offset: 0,
            };
            let mut conn = pool.acquire().await.unwrap();
            for space in spaces {
                let result = PostgresIndex
                    .search(&mut conn, space, &query)
                    .await
                    .unwrap();
                assert_eq!(result.len(), 30);
                let selected: Vec<_> = result
                    .iter()
                    .take(query.limit)
                    .map(|row| (row.page_id, row.revision_id))
                    .collect();
                let excerpts = PostgresIndex
                    .excerpts(&mut conn, space, &query, &selected)
                    .await
                    .unwrap();
                assert_eq!(excerpts.len(), 10);
            }
        }
    }

    /// SQL only: no HTTP/auth, model calls or production capacity claim.
    #[tokio::test]
    #[ignore = "needs disposable Postgres; latency indicator, not a CI gate"]
    async fn wiki_search_latency_500_pages_in_five_spaces() {
        // Preserve the original small corpus and add roughly 50,000 characters/page.
        for repetitions in [30, 630] {
            let (pool, spaces, chars) = corpus(500, repetitions).await;
            let mut ranking = Vec::new();
            let mut combined = Vec::new();
            let query = SearchQuery {
                q: "restart".into(),
                page_type: None,
                tag: None,
                limit: 10,
                offset: 0,
            };
            let mut conn = pool.acquire().await.unwrap();
            for round in 0..110 {
                let start = std::time::Instant::now();
                let result = PostgresIndex
                    .search(&mut conn, spaces[round % 5], &query)
                    .await
                    .unwrap();
                assert_eq!(result.len(), 30);
                let ranked_ms = start.elapsed().as_secs_f64() * 1000.0;
                let selected: Vec<_> = result
                    .iter()
                    .take(query.limit)
                    .map(|row| (row.page_id, row.revision_id))
                    .collect();
                let excerpts = PostgresIndex
                    .excerpts(&mut conn, spaces[round % 5], &query, &selected)
                    .await
                    .unwrap();
                assert_eq!(excerpts.len(), 10);
                if round >= 10 {
                    ranking.push(ranked_ms);
                    combined.push(start.elapsed().as_secs_f64() * 1000.0);
                }
            }
            ranking.sort_by(f64::total_cmp);
            combined.sort_by(f64::total_cmp);
            eprintln!(
                "Wiki search SQL: 5 spaces x 500 pages, {chars} chars/page, FR+EN repetitive service prose, limit10, 10 final excerpts, 10 warmups/100 samples; ranking p50={:.2}ms p99={:.2}ms; ranking+excerpts p50={:.2}ms p99={:.2}ms; target50ms indicator only",
                ranking[49], ranking[98], combined[49], combined[98]
            );
        }
    }
}
