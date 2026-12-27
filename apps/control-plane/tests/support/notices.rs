// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::*;
use control_plane::{api, notices};
use serde_json::{Value, json};

fn window(active: bool) -> Value {
    let now = chrono::Utc::now();
    json!({"body":"Maintenance", "severity":"info",
        "starts_at":now + chrono::Duration::hours(if active { -1 } else { 1 }),
        "ends_at":now + chrono::Duration::hours(2)})
}

async fn fixture() -> (Env, support::IdentityServer, axum::Router, Uuid, Uuid) {
    let e = env().await;
    let (org, team) = org_and_team(&e).await;
    for (subject, role) in [
        ("owner", Role::Owner),
        ("admin", Role::OrganizationAdmin),
        ("member", Role::Member),
    ] {
        authorization::write_role(
            &mut e.pool.acquire().await.unwrap(),
            None,
            subject,
            role,
            org.id,
            true,
        )
        .await
        .unwrap();
    }
    authorization::write_role(
        &mut e.pool.acquire().await.unwrap(),
        None,
        "child",
        Role::Member,
        team.id,
        true,
    )
    .await
    .unwrap();
    authorization::write_platform(
        &mut e.pool.acquire().await.unwrap(),
        "platform",
        control_plane::roles::PlatformRole::PlatformAdmin,
        true,
    )
    .await
    .unwrap();
    let identity = support::IdentityServer::start().await;
    let app = api::routes(api::AppState {
        agent_catalog: Default::default(),
        auth: std::sync::Arc::new(identity.auth().await),
        pool: e.pool.clone(),
        directory: Some(identity.directory()),
        content: None,
        processing: None,
        onboarding: Default::default(),
        lifecycle: Default::default(),
    });
    (e, identity, app, org.id, team.id)
}

async fn call(
    app: &axum::Router,
    identity: &support::IdentityServer,
    actor: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (u16, Value) {
    support::request(app, identity, Some(actor), method, path, body).await
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_http_roles_scope_admission_and_personal_closures() {
    let (e, identity, app, org, team) = fixture().await;
    let create = format!("/notices?organization_id={org}");
    for author in ["owner", "admin"] {
        assert_eq!(
            call(&app, &identity, author, "POST", &create, window(true))
                .await
                .0,
            201
        );
    }
    assert!(matches!(
        authorization::authorize_organization(&e.pool, "admin", org, Permission::Manage).await,
        Err(AppError::Forbidden)
    ));
    for actor in ["member", "child", "platform", "unknown"] {
        assert_ne!(
            call(&app, &identity, actor, "POST", &create, window(true))
                .await
                .0,
            201
        );
    }
    assert_eq!(
        support::request(&app, &identity, None, "GET", "/notices", Value::Null)
            .await
            .0,
        401
    );
    assert_eq!(
        call(&app, &identity, "unknown", "GET", "/notices", Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, &identity, "child", "GET", &create, Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        call(
            &app,
            &identity,
            "owner",
            "POST",
            &format!("/notices?organization_id={team}"),
            window(true)
        )
        .await
        .0,
        404
    );
    assert_eq!(
        call(&app, &identity, "owner", "POST", "/notices", window(true))
            .await
            .0,
        403
    );
    let (status, platform) = call(
        &app,
        &identity,
        "platform",
        "POST",
        "/notices",
        window(true),
    )
    .await;
    assert_eq!(status, 201, "{platform}");
    let id = platform["id"].as_str().unwrap();
    let dismiss = format!("/notices/{id}/acknowledgement");
    assert_eq!(
        call(&app, &identity, "member", "GET", "/notices", Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let (a, b) = tokio::join!(
        call(&app, &identity, "member", "PUT", &dismiss, Value::Null),
        call(&app, &identity, "member", "PUT", &dismiss, Value::Null)
    );
    assert_eq!((a.0, b.0), (204, 204));
    assert_eq!(
        call(&app, &identity, "member", "GET", "/notices", Value::Null)
            .await
            .1["items"],
        json!([])
    );
    assert_eq!(
        call(&app, &identity, "member", "GET", &create, Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        call(&app, &identity, "owner", "GET", "/notices", Value::Null)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        call(
            &app,
            &identity,
            "owner",
            "DELETE",
            &format!("/notices/{id}"),
            Value::Null
        )
        .await
        .0,
        403
    );
    let org_notice = call(
        &app,
        &identity,
        "owner",
        "GET",
        &format!("/notices/manage?organization_id={org}"),
        Value::Null,
    )
    .await
    .1["items"][0]
        .clone();
    let path = format!("/notices/{}", org_notice["id"].as_str().unwrap());
    for (method, suffix) in [("PUT", ""), ("DELETE", ""), ("PUT", "/acknowledgement")] {
        assert_ne!(
            call(
                &app,
                &identity,
                "platform",
                method,
                &format!("{path}{suffix}"),
                window(true)
            )
            .await
            .0,
            204
        );
        assert!(
            call(
                &app,
                &identity,
                "platform",
                method,
                &format!("{path}{suffix}"),
                window(true)
            )
            .await
            .0 >= 400
        );
    }
    assert_eq!(
        call(&app, &identity, "admin", "DELETE", &path, Value::Null)
            .await
            .0,
        204
    );
    assert_eq!(
        call(
            &app,
            &identity,
            "platform",
            "DELETE",
            &format!("/notices/{id}"),
            Value::Null
        )
        .await
        .0,
        204
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("select count(*) from notice_acknowledgement")
            .fetch_one(&e.pool)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_http_windows_validation_editing_and_pagination() {
    let (e, identity, app, org, _) = fixture().await;
    let scope = format!("/notices?organization_id={org}");
    let mut invalid = window(false);
    for text in [" \n\t".to_owned(), "é".repeat(1001)] {
        invalid["body"] = json!(text);
        assert_eq!(
            call(&app, &identity, "owner", "POST", &scope, invalid.clone())
                .await
                .0,
            422
        );
    }
    invalid = window(false);
    invalid["ends_at"] = invalid["starts_at"].clone();
    assert_eq!(
        call(&app, &identity, "owner", "POST", &scope, invalid)
            .await
            .0,
        422
    );
    let mut planned = window(false);
    planned["body"] = json!("  Après  ");
    let (status, row) = call(&app, &identity, "admin", "POST", &scope, planned.clone()).await;
    assert_eq!(status, 201);
    assert_eq!(row["body"], "Après");
    let id = Uuid::parse_str(row["id"].as_str().unwrap()).unwrap();
    let path = format!("/notices/{id}");
    assert_eq!(
        call(
            &app,
            &identity,
            "member",
            "PUT",
            &format!("{path}/acknowledgement"),
            Value::Null
        )
        .await
        .0,
        409
    );
    planned["body"] = json!("Changed");
    assert_eq!(
        call(&app, &identity, "owner", "PUT", &path, planned.clone())
            .await
            .0,
        200
    );
    let active = window(true);
    assert_eq!(
        call(&app, &identity, "admin", "PUT", &path, active.clone())
            .await
            .0,
        200
    );
    assert_eq!(
        call(&app, &identity, "admin", "PUT", &path, planned)
            .await
            .0,
        409
    );
    let mut changed = active.clone();
    changed["body"] = json!("Cannot change");
    assert_eq!(
        call(&app, &identity, "admin", "PUT", &path, changed)
            .await
            .0,
        409
    );
    let mut changed = active.clone();
    changed["severity"] = json!("error");
    assert_eq!(
        call(&app, &identity, "owner", "PUT", &path, changed)
            .await
            .0,
        409
    );
    let mut ended = active.clone();
    ended["ends_at"] = json!(chrono::Utc::now() - chrono::Duration::minutes(1));
    assert_eq!(
        call(&app, &identity, "owner", "PUT", &path, ended).await.0,
        200
    );
    assert_eq!(
        call(&app, &identity, "member", "GET", &scope, Value::Null)
            .await
            .1["items"],
        json!([])
    );
    assert_eq!(
        call(&app, &identity, "admin", "PUT", &path, active.clone())
            .await
            .0,
        200
    );
    assert_eq!(
        call(
            &app,
            &identity,
            "member",
            "PUT",
            &format!("{path}/acknowledgement"),
            Value::Null
        )
        .await
        .0,
        204
    );
    let mut moved = active;
    moved["organization_id"] = json!(Uuid::new_v4());
    assert_eq!(
        call(&app, &identity, "owner", "PUT", &path, moved).await.0,
        422
    );
    sqlx::query("insert into notice(id,organization_id,severity,body,starts_at,ends_at) select gen_random_uuid(),$1,'info','bulk',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour' from generate_series(1,101)")
        .bind(org).execute(&e.pool).await.unwrap();
    let first = call(
        &app,
        &identity,
        "owner",
        "GET",
        &format!("/notices/manage?organization_id={org}"),
        Value::Null,
    )
    .await
    .1;
    assert_eq!(first["items"].as_array().unwrap().len(), 100);
    let after = first["next_cursor"].as_str().unwrap();
    let second = call(
        &app,
        &identity,
        "owner",
        "GET",
        &format!("/notices/manage?organization_id={org}&after={after}"),
        Value::Null,
    )
    .await
    .1;
    assert_eq!(second["items"].as_array().unwrap().len(), 2);
    assert!(second["next_cursor"].is_null());
}

async fn wait_for_lock(pool: &PgPool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if sqlx::query_scalar::<_,bool>("select exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock')").fetch_one(pool).await.unwrap() { return; }
            tokio::task::yield_now().await;
        }
    }).await.expect("request must be waiting on the held database lock");
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_recheck_publication_after_lock_and_revocation() {
    let (e, _, _, org, _) = fixture().await;
    let row = notices::create(
        &e.pool,
        "admin",
        Some(org),
        serde_json::from_value(window(false)).unwrap(),
    )
    .await
    .unwrap();
    let mut held = hold_organization_lock(&e, org).await;
    // A concurrent publication starts this same notice while the editor is waiting.
    sqlx::query("update notice set starts_at=clock_timestamp()-interval '1 minute' where id=$1")
        .bind(row.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let pool = e.pool.clone();
    let id = row.id;
    let pending = tokio::spawn(async move {
        notices::update(
            &pool,
            "admin",
            id,
            serde_json::from_value(window(false)).unwrap(),
        )
        .await
    });
    wait_for_lock(&e.pool).await;
    held.commit().await.unwrap();
    assert!(matches!(
        pending.await.unwrap(),
        Err(AppError::Problem {
            code: "notice_started",
            ..
        })
    ));
    let mut held = hold_organization_lock(&e, org).await;
    let pool = e.pool.clone();
    let pending = tokio::spawn(async move {
        notices::create(
            &pool,
            "admin",
            Some(org),
            serde_json::from_value(window(true)).unwrap(),
        )
        .await
    });
    wait_for_lock(&e.pool).await;
    sqlx::query("delete from space_role_grant where space_id=$1 and subject='admin' and role='organization_admin'").bind(org).execute(&mut *held).await.unwrap();
    held.commit().await.unwrap();
    assert!(matches!(pending.await.unwrap(), Err(AppError::Forbidden)));
    let mut held = e.pool.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock($1)")
        .bind(bootstrap::LOCK_KEY)
        .execute(&mut *held)
        .await
        .unwrap();
    let pool = e.pool.clone();
    let pending = tokio::spawn(async move {
        notices::create(
            &pool,
            "platform",
            None,
            serde_json::from_value(window(true)).unwrap(),
        )
        .await
    });
    wait_for_lock(&e.pool).await;
    sqlx::query("delete from platform_role_grant where subject='platform'")
        .execute(&mut *held)
        .await
        .unwrap();
    held.commit().await.unwrap();
    assert!(matches!(pending.await.unwrap(), Err(AppError::Forbidden)));
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_delete_arbitrates_closure_and_cascades() {
    let (e, _, _, org, _) = fixture().await;
    let row = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    let mut held = e.pool.begin().await.unwrap();
    sqlx::query("delete from notice where id=$1")
        .bind(row.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let pool = e.pool.clone();
    let pending = tokio::spawn(async move { notices::acknowledge(&pool, "member", row.id).await });
    wait_for_lock(&e.pool).await;
    held.commit().await.unwrap();
    assert!(matches!(pending.await.unwrap(), Err(AppError::NotFound)));
    let row = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    notices::acknowledge(&e.pool, "member", row.id)
        .await
        .unwrap();
    // A fresh organization has no unrelated resources requiring the lifecycle worker.
    let isolated = Uuid::new_v4();
    sqlx::query("insert into space(id,organization_id,kind,name) values($1,$1,'organization','Notice cascade')").bind(isolated).execute(&e.pool).await.unwrap();
    let isolated_notice = Uuid::new_v4();
    sqlx::query("insert into notice(id,organization_id,severity,body,starts_at,ends_at) values($1,$2,'info','cascade',now(),now()+interval '1 hour')").bind(isolated_notice).bind(isolated).execute(&e.pool).await.unwrap();
    sqlx::query("insert into notice_acknowledgement(notice_id,user_id) values($1,'person')")
        .bind(isolated_notice)
        .execute(&e.pool)
        .await
        .unwrap();
    sqlx::query("delete from space where id=$1")
        .bind(isolated)
        .execute(&e.pool)
        .await
        .unwrap();
    assert!(
        !sqlx::query_scalar::<_, bool>("select exists(select 1 from notice where id=$1)")
            .bind(isolated_notice)
            .fetch_one(&e.pool)
            .await
            .unwrap()
    );
    assert!(
        !sqlx::query_scalar::<_, bool>(
            "select exists(select 1 from notice_acknowledgement where notice_id=$1)"
        )
        .bind(isolated_notice)
        .fetch_one(&e.pool)
        .await
        .unwrap()
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_sql_constraints_scope_and_reader_privileges() {
    let (e, _, _, org, team) = fixture().await;
    for (body, start, end, target) in [
        (" ", "now", "tomorrow", org),
        ("text", "infinity", "infinity", org),
        ("text", "tomorrow", "now", org),
        ("text", "now", "tomorrow", team),
    ] {
        let error=sqlx::query("insert into notice(id,organization_id,severity,body,starts_at,ends_at) values($1,$2,'info',$3,$4::text::timestamptz,$5::text::timestamptz)")
            .bind(Uuid::new_v4()).bind(target).bind(body).bind(start).bind(end).execute(&e.pool).await.unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().code().as_deref(),
            Some("23514")
        );
    }
    for role in [
        "fred_kf_reader",
        "fred_runtime_reader",
        "fred_monitor_reader",
    ] {
        for table in ["notice", "notice_acknowledgement"] {
            assert!(
                !sqlx::query_scalar::<_, bool>("select has_table_privilege($1,$2,'SELECT')")
                    .bind(role)
                    .bind(format!("control_plane.{table}"))
                    .fetch_one(&e.pool)
                    .await
                    .unwrap()
            );
        }
    }
    let row = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(window(false)).unwrap(),
    )
    .await
    .unwrap();
    let error = sqlx::query("update notice set organization_id=null where id=$1")
        .bind(row.id)
        .execute(&e.pool)
        .await
        .unwrap_err();
    assert_eq!(
        error.as_database_error().unwrap().code().as_deref(),
        Some("23514")
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_admission_two_organizations_and_retirement() {
    let (e, identity, app, org, _) = fixture().await;
    let other = support::member_organization(&e.pool, "Other announcements", "other-admin")
        .await
        .unwrap()
        .id;
    for (subject, role) in [("member", Role::Member), ("owner", Role::Owner)] {
        authorization::write_role(
            &mut e.pool.acquire().await.unwrap(),
            None,
            subject,
            role,
            other,
            true,
        )
        .await
        .unwrap();
    }
    let first = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    let second = notices::create(
        &e.pool,
        "owner",
        Some(other),
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    let global = notices::create(
        &e.pool,
        "platform",
        None,
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    notices::acknowledge(&e.pool, "member", global.id)
        .await
        .unwrap();
    for (scope, own, foreign) in [(org, first.id, second.id), (other, second.id, first.id)] {
        let rows = notices::list(&e.pool, "member", Some(scope), None, true)
            .await
            .unwrap();
        assert_eq!(rows.items.iter().map(|n| n.id).collect::<Vec<_>>(), [own]);
        assert!(!rows.items.iter().any(|n| n.id == foreign));
    }
    // The Admin in the first organization has no authority over the second one's IDs.
    for (method, suffix) in [("PUT", ""), ("DELETE", ""), ("PUT", "/acknowledgement")] {
        assert_eq!(
            call(
                &app,
                &identity,
                "admin",
                method,
                &format!("/notices/{}{suffix}", second.id),
                window(true)
            )
            .await
            .0,
            404
        );
    }
    let gated = api::routes(api::AppState {
        agent_catalog: Default::default(),
        auth: std::sync::Arc::new(identity.auth().await),
        pool: e.pool.clone(),
        directory: None,
        content: None,
        processing: None,
        lifecycle: Default::default(),
        onboarding: control_plane::onboarding::Onboarding {
            gcu_version: Some("notices-terms".into()),
            ..Default::default()
        },
    });
    assert_eq!(
        call(&gated, &identity, "member", "GET", "/notices", Value::Null)
            .await
            .0,
        403
    );
    let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
    lifecycle.config.enabled = true;
    lifecycle
        .accept(&e.pool, "platform", org, false)
        .await
        .unwrap();
    assert!(matches!(
        notices::create(
            &e.pool,
            "owner",
            Some(org),
            serde_json::from_value(window(true)).unwrap()
        )
        .await,
        Err(AppError::Problem {
            code: "space_pending_deletion",
            ..
        })
    ));
    assert!(
        notices::acknowledge(&e.pool, "member", first.id)
            .await
            .is_err()
    );
    assert!(
        notices::list(&e.pool, "member", Some(org), None, true)
            .await
            .is_err()
    );
    assert_eq!(
        notices::list(&e.pool, "member", Some(other), None, true)
            .await
            .unwrap()
            .items
            .len(),
        1
    );
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_start_boundary_uses_time_after_the_row_lock() {
    let (e, _, _, org, _) = fixture().await;
    let start = chrono::Utc::now() + chrono::Duration::milliseconds(200);
    let body = json!({"body":"original","severity":"info","starts_at":start,"ends_at":start+chrono::Duration::hours(1)});
    let row = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(body.clone()).unwrap(),
    )
    .await
    .unwrap();
    let mut held = e.pool.begin().await.unwrap();
    sqlx::query("select id from notice where id=$1 for update")
        .bind(row.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let mut changed = body;
    changed["body"] = json!("too late");
    let pool = e.pool.clone();
    let pending = tokio::spawn(async move {
        notices::update(
            &pool,
            "owner",
            row.id,
            serde_json::from_value(changed).unwrap(),
        )
        .await
    });
    wait_for_lock(&e.pool).await;
    // Observe the database clock, not a guessed sleep. The write began before publication.
    tokio::time::timeout(Duration::from_secs(5), async {
        while !sqlx::query_scalar::<_, bool>("select clock_timestamp()>$1")
            .bind(start)
            .fetch_one(&e.pool)
            .await
            .unwrap()
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    held.commit().await.unwrap();
    assert!(matches!(
        pending.await.unwrap(),
        Err(AppError::Problem {
            code: "notice_started",
            ..
        })
    ));
}

#[tokio::test]
#[ignore = "needs disposable Postgres: make test-integration"]
async fn notices_retirement_waits_for_inflight_write_until_commit() {
    let (e, _, _, org, _) = fixture().await;
    let notice = notices::create(
        &e.pool,
        "owner",
        Some(org),
        serde_json::from_value(window(true)).unwrap(),
    )
    .await
    .unwrap();
    let mut held = e.pool.begin().await.unwrap();
    sqlx::query("select id from notice where id=$1 for update")
        .bind(notice.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let pool = e.pool.clone();
    let writing = tokio::spawn(async move { notices::delete(&pool, "owner", notice.id).await });
    wait_for_lock(&e.pool).await;
    let pool = e.pool.clone();
    let retiring = tokio::spawn(async move {
        let mut lifecycle = control_plane::lifecycle::Lifecycle::default();
        lifecycle.config.enabled = true;
        lifecycle.accept(&pool, "platform", org, false).await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let waiting: i64 = sqlx::query_scalar("select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock'").fetch_one(&e.pool).await.unwrap();
            if waiting >= 2 { break; }
            tokio::task::yield_now().await;
        }
    }).await.expect("retirement waits for the notice transaction's organization lock");
    held.commit().await.unwrap();
    writing.await.unwrap().unwrap();
    retiring.await.unwrap().unwrap();
    assert!(matches!(
        notices::create(
            &e.pool,
            "owner",
            Some(org),
            serde_json::from_value(window(true)).unwrap()
        )
        .await,
        Err(AppError::Problem {
            code: "space_pending_deletion",
            ..
        })
    ));
}
