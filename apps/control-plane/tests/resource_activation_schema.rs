// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use sqlx::{AssertSqlSafe, PgPool};
use uuid::Uuid;

#[path = "support/database.rs"]
mod database;

fn violation(error: sqlx::Error, code: &str) {
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some(code)
    );
}

struct Fixture {
    pool: PgPool,
    org: Uuid,
    other: Uuid,
    team: Uuid,
    project: Uuid,
    personal: Uuid,
    foreign_team: Uuid,
}

async fn fixture() -> Fixture {
    let pool = database::database().await;
    let [org, other, team, project, personal, foreign_team] =
        std::array::from_fn(|_| Uuid::new_v4());
    sqlx::query(
        "insert into space(id,kind,name,organization_id,parent_id,personal_owner) values
        ($1,'organization','A',$1,null,null),($2,'organization','B',$2,null,null),
        ($3,'team','Bid',$1,$1,null),($4,'project','Tender',$1,$3,null),
        ($5,'personal','Bob',$1,null,'bob'),($6,'team','Foreign',$2,$2,null)",
    )
    .bind(org)
    .bind(other)
    .bind(team)
    .bind(project)
    .bind(personal)
    .bind(foreign_team)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql("insert into runtime_catalog(runtime_id,reachable) values('pod',true);
        insert into capability_offer(source_id,capability_id,version,descriptor,advertised)
            values('pod','tool','1','{}',true),('pod','spare','1','{}',true);
        insert into agent_template_offer(runtime_id,source_agent_id,advertised)
            values('pod','assistant',true),('pod','without-capabilities',true);
        insert into model_source(source_id,configuration)
            values('provider','{\"source_id\":\"provider\",\"revision\":1}');
        insert into model_offer(source_id,upstream_model_id,metadata,first_seen_at,last_seen_at,advertised)
            values('provider','model','{}',now(),now(),true);")
        .execute(&pool).await.unwrap();
    sqlx::query(
        "insert into organization_model_source(organization_id,source_id) values($1,'provider')",
    )
    .bind(org)
    .execute(&pool)
    .await
    .unwrap();
    Fixture {
        pool,
        org,
        other,
        team,
        project,
        personal,
        foreign_team,
    }
}

async fn activate(f: &Fixture, org: Uuid, kind: &str) -> Result<Uuid, sqlx::Error> {
    let id = Uuid::new_v4();
    sqlx::query(
        "insert into organization_resource_activation
        (id,organization_id,updated_by,capability_source_id,capability_id,
         model_source_id,upstream_model_id,template_runtime_id,template_source_agent_id)
        values($1,$2,'owner',case when $3='capability' then 'pod' end,
         case when $3='capability' then 'tool' end,
         case when $3='model' then 'provider' end,case when $3='model' then 'model' end,
         case when $3='template' then 'pod' end,case when $3='template' then 'assistant' end)",
    )
    .bind(id)
    .bind(org)
    .bind(kind)
    .execute(&f.pool)
    .await?;
    Ok(id)
}

async fn select_team(
    f: &Fixture,
    activation: Uuid,
    org: Uuid,
    team: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("insert into organization_resource_activation_team(activation_id,organization_id,team_id) values($1,$2,$3)")
        .bind(activation).bind(org).bind(team).execute(&f.pool).await?;
    Ok(())
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_reuses_owned_offer_isolation_and_local_ceilings() {
    let f = fixture().await;
    let connection = Uuid::new_v4();
    sqlx::query("insert into mcp_connection(id,logical_name,display_name,description,configuration,updated_by,space_id) values($1,'tools','Tools','', $2,'owner',$3)")
        .bind(connection).bind(serde_json::json!({"url":"https://tools.invalid/mcp","authentication":{"kind":"none"}}))
        .bind(f.org).execute(&f.pool).await.unwrap();
    let mcp_id = format!("managed-mcp:{connection}");
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised,connection_id) values('$mcp',$1,'1','{}',true,$2)")
        .bind(&mcp_id).bind(connection).execute(&f.pool).await.unwrap();
    sqlx::query("insert into kb_service(runtime_id,organization_id,issuer,client_id,audience) values('collector',$1,'https://issuer.invalid','worker','app')")
        .bind(f.org).execute(&f.pool).await.unwrap();
    sqlx::raw_sql("insert into capability_source(source_id,origin,kb_service_id) values('collector','knowledge_base','collector');
        insert into capability_offer(source_id,capability_id,version,descriptor,advertised) values('collector','knowledge-base:folder','1','{}',true);")
        .execute(&f.pool).await.unwrap();
    let application = Uuid::new_v4();
    let app_id = format!("application:{application}");
    let mut tx = f.pool.begin().await.unwrap();
    sqlx::query(
        "insert into application_service(origin,organization_id) values('https://app.invalid',$1)",
    )
    .bind(f.org)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("insert into application(id,logical_name,ui_base_url,metadata,updated_by,organization_id) values($1,'app','https://app.invalid/','{}','owner',$2)")
        .bind(application).bind(f.org).execute(&mut *tx).await.unwrap();
    sqlx::query("insert into capability_offer(source_id,capability_id,version,descriptor,advertised,application_id) values('$applications',$1,'1','{\"kind\":\"application\"}',true,$2)")
        .bind(&app_id).bind(application).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    sqlx::query("insert into space_capability_policy(space_id,source_id,revision,restricted,updated_by) select $1,source_id,1,true,'owner' from capability_source where source_id in ('$mcp','$applications','collector')")
        .bind(f.foreign_team).execute(&f.pool).await.unwrap();
    for (source, offer) in [
        ("$mcp", mcp_id.as_str()),
        ("$applications", app_id.as_str()),
        ("collector", "knowledge-base:folder"),
    ] {
        for org in [f.org, f.other] {
            let result = sqlx::query("insert into organization_resource_activation(id,organization_id,updated_by,capability_source_id,capability_id) values($1,$2,'owner',$3,$4)")
                .bind(Uuid::new_v4()).bind(org).bind(source).bind(offer).execute(&f.pool).await;
            if org == f.org {
                result.unwrap();
            } else {
                violation(result.unwrap_err(), "23514");
            }
        }
        violation(sqlx::query("insert into space_capability_permission(space_id,source_id,capability_id) values($1,$2,$3)")
            .bind(f.foreign_team).bind(source).bind(offer).execute(&f.pool).await.unwrap_err(), "23514");
    }
    // Removing owning resources also removes their activation decisions.
    sqlx::query("delete from mcp_connection where id=$1")
        .bind(connection)
        .execute(&f.pool)
        .await
        .unwrap();
    sqlx::query("delete from application where id=$1")
        .bind(application)
        .execute(&f.pool)
        .await
        .unwrap();
    sqlx::query("delete from kb_service where runtime_id='collector'")
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from organization_resource_activation")
            .fetch_one(&f.pool)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_unique_constraints_arbitrate_concurrent_writers() {
    let f = fixture().await;
    let (a, b) = tokio::join!(
        activate(&f, f.org, "template"),
        activate(&f, f.org, "template")
    );
    let id = match (a, b) {
        (Ok(id), Err(error)) | (Err(error), Ok(id)) => {
            violation(error, "23505");
            id
        }
        results => panic!("expected one activation: {results:?}"),
    };
    let (a, b) = tokio::join!(
        select_team(&f, id, f.org, f.team),
        select_team(&f, id, f.org, f.team)
    );
    match (a, b) {
        (Ok(()), Err(error)) | (Err(error), Ok(())) => violation(error, "23505"),
        results => panic!("expected one team association: {results:?}"),
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_targets_are_typed_unique_and_disabled_by_default() {
    let f = fixture().await;
    for kind in ["capability", "model", "template"] {
        let id = activate(&f, f.org, kind).await.unwrap();
        let state: (bool, String, bool, i64) = sqlx::query_as("select enabled,team_scope,personal_enabled,revision from organization_resource_activation where id=$1")
            .bind(id).fetch_one(&f.pool).await.unwrap();
        assert_eq!(state, (false, "selected".into(), false, 1));
        violation(activate(&f, f.org, kind).await.unwrap_err(), "23505");
    }
    // Platform offers may be independently authorized in different organizations.
    activate(&f, f.other, "capability").await.unwrap();
    activate(&f, f.other, "template").await.unwrap();
    // A model source must first be assigned to that organization.
    violation(activate(&f, f.other, "model").await.unwrap_err(), "23503");
    violation(activate(&f, f.org, "none").await.unwrap_err(), "23514");
    for space in [f.team, f.project, f.personal] {
        violation(
            activate(&f, space, "capability").await.unwrap_err(),
            "23514",
        );
    }
    // Even an unused source half is invalid: MATCH FULL closes the polymorphic gap.
    for (columns, values, code) in [
        (
            "capability_source_id,capability_id,template_runtime_id,template_source_agent_id",
            "'pod','tool','pod','assistant'",
            "23514",
        ),
        (
            "capability_source_id,capability_id,model_source_id",
            "'pod','spare','provider'",
            "23503",
        ),
        ("capability_source_id,capability_id", "null,'tool'", "23503"),
        ("model_source_id,upstream_model_id", "null,'model'", "23503"),
        (
            "template_runtime_id,template_source_agent_id",
            "null,'assistant'",
            "23503",
        ),
        (
            "capability_source_id,capability_id",
            "'pod','unknown'",
            "23503",
        ),
        (
            "model_source_id,upstream_model_id",
            "'provider','unknown'",
            "23503",
        ),
        (
            "template_runtime_id,template_source_agent_id",
            "'pod','unknown'",
            "23503",
        ),
    ] {
        // SQL fragments are fixed test cases, never input.
        violation(sqlx::query(AssertSqlSafe(format!("insert into organization_resource_activation(id,organization_id,updated_by,{columns}) values($1,$2,'owner',{values})")))
            .bind(Uuid::new_v4()).bind(f.org).execute(&f.pool).await.unwrap_err(), code);
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_team_selection_cannot_cross_organizations_or_address_other_space_kinds() {
    let f = fixture().await;
    let id = activate(&f, f.org, "capability").await.unwrap();
    select_team(&f, id, f.org, f.team).await.unwrap();
    violation(
        select_team(&f, id, f.org, f.team).await.unwrap_err(),
        "23505",
    );
    violation(
        select_team(&f, id, f.org, f.foreign_team)
            .await
            .unwrap_err(),
        "23503",
    );
    violation(
        select_team(&f, id, f.other, f.foreign_team)
            .await
            .unwrap_err(),
        "23503",
    );
    for space in [f.org, f.project, f.personal, Uuid::new_v4()] {
        violation(
            select_team(&f, id, f.org, space).await.unwrap_err(),
            "23514",
        );
    }
    violation(sqlx::query("update organization_resource_activation_team set organization_id=$2,team_id=$3 where activation_id=$1")
        .bind(id).bind(f.other).bind(f.foreign_team).execute(&f.pool).await.unwrap_err(), "23503");
    // Retargeting would transfer an existing selection to a different resource.
    for assignment in [
        "id=gen_random_uuid()",
        "organization_id=$2",
        "capability_id='other'",
        "capability_source_id=null,capability_id=null,template_runtime_id='pod',template_source_agent_id='assistant'",
    ] {
        let statement = format!(
            "update organization_resource_activation set {assignment} where id=$1 and organization_id<>$2"
        );
        violation(
            sqlx::query(AssertSqlSafe(statement))
                .bind(id)
                .bind(f.other)
                .execute(&f.pool)
                .await
                .unwrap_err(),
            "23514",
        );
    }
    for assignment in [
        "team_scope='inherit'",
        "revision=0",
        "updated_by=''",
        "updated_by=' owner '",
    ] {
        violation(
            sqlx::query(AssertSqlSafe(format!(
                "update organization_resource_activation set {assignment} where id=$1"
            )))
            .bind(id)
            .execute(&f.pool)
            .await
            .unwrap_err(),
            "23514",
        );
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_cascades_follow_the_typed_resource_and_team_lifecycles() {
    let f = fixture().await;
    for kind in ["capability", "model", "template"] {
        let id = activate(&f, f.org, kind).await.unwrap();
        select_team(&f, id, f.org, f.team).await.unwrap();
    }
    // Availability is not permission: withdrawing an offer retains its decision.
    sqlx::query("update capability_offer set advertised=false where source_id='pod'")
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from organization_resource_activation")
            .fetch_one(&f.pool)
            .await
            .unwrap(),
        3
    );
    sqlx::query("delete from space where id=$1")
        .bind(f.project)
        .execute(&f.pool)
        .await
        .unwrap();
    sqlx::query("delete from space where id=$1")
        .bind(f.team)
        .execute(&f.pool)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from organization_resource_activation_team")
            .fetch_one(&f.pool)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from organization_resource_activation")
            .fetch_one(&f.pool)
            .await
            .unwrap(),
        3
    );
    sqlx::raw_sql(
        "delete from capability_offer where source_id='pod';
        delete from agent_template_offer where runtime_id='pod';
        delete from organization_model_source;",
    )
    .execute(&f.pool)
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from organization_resource_activation")
            .fetch_one(&f.pool)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_replaces_old_authorities_and_keeps_private_tables_private() {
    let f = fixture().await;
    for kind in ["capability", "model", "template"] {
        let id = activate(&f, f.org, kind).await.unwrap();
        select_team(&f, id, f.org, f.team).await.unwrap();
        sqlx::query("update organization_resource_activation set enabled=true,team_scope='all',personal_enabled=true where id=$1")
            .bind(id).execute(&f.pool).await.unwrap();
    }
    for table in [
        "organization_capability",
        "organization_model_permission",
        "agent_template_policy",
        "organization_model_scope",
    ] {
        assert!(
            sqlx::query_scalar::<_, bool>("select to_regclass($1) is null")
                .bind(format!("control_plane.{table}"))
                .fetch_one(&f.pool)
                .await
                .unwrap()
        );
    }
    for table in [
        "organization_resource_activation",
        "organization_resource_activation_team",
        "agent_template_offer",
    ] {
        for role in ["fred_kf", "fred_runtime", "fred_monitor"] {
            assert!(
                !sqlx::query_scalar::<_, bool>(
                    "select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE')"
                )
                .bind(role)
                .bind(format!("control_plane.{table}"))
                .fetch_one(&f.pool)
                .await
                .unwrap()
            );
        }
    }
}

#[tokio::test]
#[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
async fn activation_model_slots_require_enabled_decisions_and_allow_atomic_replacement() {
    let f = fixture().await;
    let activation = activate(&f, f.org, "model").await.unwrap();
    sqlx::query("insert into organization_model_policy(organization_id,revision,created_by,updated_by) values($1,1,'owner','owner')")
        .bind(f.org).execute(&f.pool).await.unwrap();
    for slot in [
        "default",
        "fallback",
        "title",
        "embedding",
        "vision",
        "creation_assistant",
        "transcription",
        "reranker",
    ] {
        violation(sqlx::query(AssertSqlSafe(format!("update organization_model_policy set {slot}_source_id='provider',{slot}_upstream_model_id='model' where organization_id=$1")))
            .bind(f.org).execute(&f.pool).await.unwrap_err(), "23503");
    }
    sqlx::query("update organization_resource_activation set enabled=true where id=$1")
        .bind(activation)
        .execute(&f.pool)
        .await
        .unwrap();
    sqlx::query("update organization_model_policy set default_source_id='provider',default_upstream_model_id='model' where organization_id=$1")
        .bind(f.org).execute(&f.pool).await.unwrap();
    violation(
        sqlx::query("update organization_resource_activation set enabled=false where id=$1")
            .bind(activation)
            .execute(&f.pool)
            .await
            .unwrap_err(),
        "23503",
    );
    violation(
        sqlx::query("delete from organization_resource_activation where id=$1")
            .bind(activation)
            .execute(&f.pool)
            .await
            .unwrap_err(),
        "23503",
    );
    // Both changes are allowed in either order inside one transaction, never half-applied.
    let mut tx = f.pool.begin().await.unwrap();
    sqlx::query("update organization_resource_activation set enabled=false where id=$1")
        .bind(activation)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("update organization_model_policy set default_source_id=null,default_upstream_model_id=null where organization_id=$1")
        .bind(f.org).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
}
