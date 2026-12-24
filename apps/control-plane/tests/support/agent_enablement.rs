// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use control_plane::agents::template_id;

/// Explicit test setup: legacy journey fixtures permit every team and personal space.
pub async fn activate_template(
    conn: &mut sqlx::PgConnection,
    org: Uuid,
    runtime: &str,
    key: &str,
    on: bool,
) -> sqlx::Result<bool> {
    sqlx::query(
        "insert into runtime_catalog(runtime_id,reachable) values($1,true) on conflict do nothing",
    )
    .bind(runtime)
    .execute(&mut *conn)
    .await?;
    sqlx::query("insert into agent_template_offer(runtime_id,source_agent_id,advertised,supports_capabilities) values($1,$2,true,true) on conflict do nothing").bind(runtime).bind(key).execute(&mut *conn).await?;
    Ok(sqlx::query("insert into organization_resource_activation(id,organization_id,template_runtime_id,template_source_agent_id,enabled,team_scope,personal_enabled,updated_by) values($1,$2,$3,$4,$5,'all',true,'fixture') on conflict(organization_id,template_runtime_id,template_source_agent_id) do update set enabled=excluded.enabled,revision=organization_resource_activation.revision+1")
        .bind(Uuid::new_v4()).bind(org).bind(runtime).bind(key).bind(on).execute(conn).await?.rows_affected()>0)
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn defaults_are_isolated_and_revocable() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    let other = support::member_organization(&e.pool, "Other", "bob")
        .await
        .unwrap();
    let other_team = spaces::create_space(
        &e.pool,
        "bob",
        SpaceKind::Team,
        other.id,
        "Other team".into(),
        "bob",
    )
    .await
    .unwrap();
    let template = template_id(org.id, "runtime", "hello");
    assert!(
        !control_plane::authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    let mut tx = e.pool.begin().await.unwrap();
    assert!(
        activate_template(&mut tx, org.id, "runtime", "hello", true)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    assert!(
        control_plane::authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    assert!(
        !control_plane::authorization::can_use_agent(&e.pool, template, &other_team)
            .await
            .unwrap()
    );
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    assert!(
        control_plane::authorization::can_use_agent(&e.pool, template, &personal)
            .await
            .unwrap()
    );
    let mut tx = e.pool.begin().await.unwrap();
    assert!(
        activate_template(&mut tx, org.id, "runtime", "hello", false)
            .await
            .unwrap()
    );
    tx.commit().await.unwrap();
    assert!(
        !control_plane::authorization::can_use_agent(&e.pool, template, &team)
            .await
            .unwrap()
    );
    assert!(
        !control_plane::authorization::can_use_agent(&e.pool, template, &personal)
            .await
            .unwrap()
    );
}

#[tokio::test]
#[ignore = "needs Postgres: make test-integration"]
async fn template_observations_and_admissions_respect_explicit_audiences() {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    let project = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Project,
        team.id,
        "Project".into(),
        "alice",
    )
    .await
    .unwrap();
    let sibling = spaces::create_space(
        &e.pool,
        "alice",
        SpaceKind::Team,
        org.id,
        "Sibling".into(),
        "alice",
    )
    .await
    .unwrap();
    let (personal, _) = spaces::create_personal_space(&e.pool, "alice", org.id)
        .await
        .unwrap();
    let mut conn = e.pool.acquire().await.unwrap();
    let templates = vec![control_plane::agents::RuntimeTemplate {
        template_agent_id: "empty".into(),
        title: "Empty".into(),
        description: "No tools".into(),
        kind: "react".into(),
        public_version: None,
        metadata: Default::default(),
    }];
    control_plane::agents::catalog::replace_templates(&mut conn, "observed", &templates)
        .await
        .unwrap();
    let template = template_id(org.id, "observed", "empty");
    assert!(
        !control_plane::authorization::can_use_agent(&mut *conn, template, &team)
            .await
            .unwrap()
    );
    let activation = Uuid::new_v4();
    sqlx::query("insert into organization_resource_activation(id,organization_id,template_runtime_id,template_source_agent_id,enabled,updated_by) values($1,$2,'observed','empty',true,'alice')").bind(activation).bind(org.id).execute(&mut *conn).await.unwrap();
    sqlx::query("insert into organization_resource_activation_team(activation_id,organization_id,team_id) values($1,$2,$3)").bind(activation).bind(org.id).bind(team.id).execute(&mut *conn).await.unwrap();
    for (space, allowed) in [
        (&team, true),
        (&project, true),
        (&sibling, false),
        (&personal, false),
    ] {
        assert_eq!(
            control_plane::authorization::can_use_agent(&mut *conn, template, space)
                .await
                .unwrap(),
            allowed
        );
    }
    sqlx::query("update organization_resource_activation set personal_enabled=true where id=$1")
        .bind(activation)
        .execute(&mut *conn)
        .await
        .unwrap();
    assert!(
        control_plane::authorization::can_use_agent(&mut *conn, template, &personal)
            .await
            .unwrap()
    );
    control_plane::agents::catalog::replace_templates(&mut conn, "observed", &[])
        .await
        .unwrap();
    let retained:(bool,i64)=sqlx::query_as("select advertised,(select count(*) from organization_resource_activation where id=$1) from agent_template_offer where runtime_id='observed' and source_agent_id='empty'").bind(activation).fetch_one(&mut *conn).await.unwrap();
    assert_eq!(retained, (false, 1));
    sqlx::query("update organization_resource_activation set enabled=false where id=$1")
        .bind(activation)
        .execute(&mut *conn)
        .await
        .unwrap();
    assert!(
        !control_plane::authorization::can_use_agent(&mut *conn, template, &personal)
            .await
            .unwrap()
    );
}
