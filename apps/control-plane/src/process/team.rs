// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Team processes: drafts saved with optimistic revisions, immutable versions.
//! Editors of the team (Write) create, edit and publish; members read.

use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use fred_business_process::process::{ProcessReport, ProcessScope};
use uuid::Uuid;

use super::*;
use crate::{
    authorization,
    domain::Permission,
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
    spaces,
};

#[derive(sqlx::FromRow)]
struct DefinitionRow {
    id: Uuid,
    key: Option<String>,
    name: String,
    description: Option<String>,
    draft_yaml: String,
    draft_revision: i32,
    draft_valid: bool,
    updated_at: DateTime<Utc>,
    latest_version: Option<i32>,
    published_yaml: Option<String>,
    projects_count: i64,
}

macro_rules! select_definitions {
    () => {
        "select d.id, d.key, d.name, d.description, d.draft_yaml, d.draft_revision,
        d.draft_valid, d.updated_at, v.version as latest_version, v.yaml as published_yaml,
        (select count(*) from process_instance i where i.source_definition_id = d.id) as projects_count
    from process_definition d
    left join lateral (select version, yaml from process_version
        where definition_id = d.id order by version desc limit 1) v on true
    where d.space_id = $1 and d.archived_at is null"
    };
}

/// Listing fields of the last valid draft.
fn listed(report: &ProcessReport) -> (Option<String>, String, Option<String>) {
    match report.valid_definition() {
        Some(def) => (
            Some(def.key.clone()),
            truncate(&def.name, 1000),
            def.description.as_deref().map(|d| truncate(d, 1000)),
        ),
        None => (None, String::new(), None),
    }
}

async fn team(
    s: &AppState,
    user: &CurrentUser,
    id: Uuid,
    permission: Permission,
) -> AppResult<Space> {
    let space = authorization::authorize(&s.pool, &user.uid, id, permission).await?;
    require_kind(&space, SpaceKind::Team)?;
    Ok(space)
}

async fn detail(
    s: &AppState,
    user: &CurrentUser,
    space: &Space,
    id: Uuid,
) -> AppResult<ProcessDetail> {
    let row: DefinitionRow = sqlx::query_as(concat!(select_definitions!(), " and d.id = $2"))
        .bind(space.id)
        .bind(id)
        .fetch_optional(&s.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let versions: Vec<(i32, DateTime<Utc>, String)> = sqlx::query_as(
        "select version, published_at, published_by from process_version
         where definition_id = $1 order by version desc",
    )
    .bind(id)
    .fetch_all(&s.pool)
    .await?;
    let report = parse(&row.draft_yaml, ProcessScope::Team)?;
    let mut diagnostics = report.diagnostics.clone();
    let agents = match &report.definition {
        Some(def) => {
            let resolved = agents::resolve(&s.pool, &user.uid, space, def).await?;
            diagnostics.extend(agents::warnings(&row.draft_yaml, &resolved));
            resolved.into_iter().map(|(_, agent)| agent).collect()
        }
        None => Vec::new(),
    };
    Ok(ProcessDetail {
        id: row.id,
        key: row.key,
        name: row.name,
        description: row.description,
        draft_yaml: row.draft_yaml,
        draft_revision: row.draft_revision,
        draft_valid: row.draft_valid,
        diagnostics,
        versions: versions
            .into_iter()
            .map(
                |(version, published_at, published_by)| ProcessVersionSummary {
                    version,
                    published_at,
                    published_by,
                },
            )
            .collect(),
        published_yaml: row.published_yaml,
        agents,
        updated_at: row.updated_at,
    })
}

#[utoipa::path(operation_id = "process_list", get, path = "/spaces/{space_id}/processes",
    params(("space_id" = Uuid, Path)), responses(
    (status = 200, body = [ProcessSummary]), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn list_processes(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<ProcessSummary>>> {
    let space = team(&s, &user, space_id, Permission::Read).await?;
    let rows: Vec<DefinitionRow> = sqlx::query_as(concat!(
        select_definitions!(),
        " order by d.updated_at desc, d.id"
    ))
    .bind(space.id)
    .fetch_all(&s.pool)
    .await?;
    let items = rows
        .into_iter()
        .map(|row| {
            // The draft's structure; a draft that does not read shows the published
            // version's rather than an empty process (its "to fix" flag says why).
            let structure = |yaml: &str| {
                let report =
                    fred_business_process::process::parse_process(yaml, ProcessScope::Team);
                report.definition.map(|def| {
                    let refs: std::collections::BTreeSet<&str> =
                        def.agent_refs().into_iter().map(|(_, r)| r).collect();
                    (count(def.phases.len()), count(refs.len()))
                })
            };
            let (phases, agents) = structure(&row.draft_yaml)
                .or_else(|| row.published_yaml.as_deref().and_then(structure))
                .unwrap_or_default();
            ProcessSummary {
                id: row.id,
                key: row.key,
                name: row.name,
                description: row.description,
                latest_version: row.latest_version,
                draft_valid: row.draft_valid,
                draft_changed_since_publish: row.published_yaml.as_deref()
                    != Some(row.draft_yaml.as_str()),
                phases_count: phases,
                agents_count: agents,
                projects_count: row.projects_count,
                updated_at: row.updated_at,
            }
        })
        .collect();
    Ok(Json(items))
}

#[utoipa::path(operation_id = "process_create", post, path = "/spaces/{space_id}/processes",
    params(("space_id" = Uuid, Path)), request_body = CreateProcessRequest, responses(
    (status = 201, body = ProcessDetail), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn create_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<CreateProcessRequest>,
) -> AppResult<(StatusCode, Json<ProcessDetail>)> {
    let user = person.token();
    let yaml = body.yaml.unwrap_or_default();
    let report = parse(&yaml, ProcessScope::Team)?;
    let (key, name, description) = listed(&report);
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Team)?;
    let id = Uuid::new_v4();
    sqlx::query(
        "insert into process_definition(id, space_id, draft_yaml, draft_valid, key, name, description,
            created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $8)",
    )
    .bind(id)
    .bind(space.id)
    .bind(&yaml)
    .bind(report.is_valid())
    .bind(key)
    .bind(name)
    .bind(description)
    .bind(&user.uid)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(detail(&s, user, &space, id).await?),
    ))
}

#[utoipa::path(operation_id = "process_get", get, path = "/spaces/{space_id}/processes/{process_id}",
    params(("space_id" = Uuid, Path), ("process_id" = Uuid, Path)), responses(
    (status = 200, body = ProcessDetail), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn get_process(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, process_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<ProcessDetail>> {
    let space = team(&s, &user, space_id, Permission::Read).await?;
    Ok(Json(detail(&s, &user, &space, process_id).await?))
}

#[utoipa::path(operation_id = "process_archive", delete, path = "/spaces/{space_id}/processes/{process_id}",
    params(("space_id" = Uuid, Path), ("process_id" = Uuid, Path)), responses(
    (status = 204), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn archive_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath((space_id, process_id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let user = person.token();
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Team)?;
    // Projects keep their copies; the key stays reserved.
    let archived = sqlx::query(
        "update process_definition set archived_at = clock_timestamp(), updated_by = $3,
            updated_at = clock_timestamp()
         where id = $1 and space_id = $2 and archived_at is null",
    )
    .bind(process_id)
    .bind(space.id)
    .bind(&user.uid)
    .execute(&mut *tx)
    .await?;
    if archived.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(operation_id = "process_save_draft", put, path = "/spaces/{space_id}/processes/{process_id}/draft",
    params(("space_id" = Uuid, Path), ("process_id" = Uuid, Path)), request_body = SaveProcessDraftRequest,
    responses(
    (status = 200, body = ProcessDraftSaved), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn save_process_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, process_id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<SaveProcessDraftRequest>,
) -> AppResult<Json<ProcessDraftSaved>> {
    // An invalid draft is still saved: it only cannot be published.
    let report = parse(&body.yaml, ProcessScope::Team)?;
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Team)?;
    let draft_revision = write_draft(
        &mut tx,
        space.id,
        process_id,
        body.base_revision,
        &body.yaml,
        &report,
        &user.uid,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(ProcessDraftSaved {
        draft_revision,
        draft_valid: report.is_valid(),
        diagnostics: report.diagnostics,
    }))
}

/// Saves a team draft on top of `base_revision`; returns the new revision. A stale
/// base is a conflict. Shared by the editor and the process assistant.
pub(super) async fn write_draft(
    tx: &mut sqlx::PgConnection,
    space_id: Uuid,
    process_id: Uuid,
    base_revision: i32,
    yaml: &str,
    report: &ProcessReport,
    actor: &str,
) -> AppResult<i32> {
    let (key, name, description) = listed(report);
    let revision: Option<i32> = sqlx::query_scalar(
        "update process_definition set draft_yaml = $4, draft_revision = draft_revision + 1,
            draft_valid = $5, key = coalesce($6, key), name = case when $6 is null then name else $7 end,
            description = case when $6 is null then description else $8 end,
            updated_by = $9, updated_at = clock_timestamp()
         where id = $1 and space_id = $2 and draft_revision = $3 and archived_at is null
         returning draft_revision",
    )
    .bind(process_id)
    .bind(space_id)
    .bind(base_revision)
    .bind(yaml)
    .bind(report.is_valid())
    .bind(key)
    .bind(name)
    .bind(description)
    .bind(actor)
    .fetch_optional(&mut *tx)
    .await?;
    match revision {
        Some(revision) => Ok(revision),
        None => Err(stale(tx, space_id, process_id).await),
    }
}

async fn stale(tx: &mut sqlx::PgConnection, space_id: Uuid, id: Uuid) -> AppError {
    let exists: Result<Option<i32>, _> = sqlx::query_scalar(
        "select draft_revision from process_definition where id = $1 and space_id = $2 and archived_at is null",
    )
    .bind(id)
    .bind(space_id)
    .fetch_optional(tx)
    .await;
    match exists {
        Ok(Some(_)) => AppError::Conflict("The draft changed since this revision.".into()),
        Ok(None) => AppError::NotFound,
        Err(error) => error.into(),
    }
}

#[utoipa::path(operation_id = "process_publish", post, path = "/spaces/{space_id}/processes/{process_id}/publish",
    params(("space_id" = Uuid, Path), ("process_id" = Uuid, Path)), request_body = PublishProcessRequest,
    responses(
    (status = 200, body = ProcessDetail), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 409, body = crate::error::ErrorBody),
    (status = 422, body = crate::error::ErrorBody), (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn publish_process(
    State(s): State<AppState>,
    person: crate::authorization::HumanActor,
    ApiPath((space_id, process_id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<PublishProcessRequest>,
) -> AppResult<Json<ProcessDetail>> {
    let user = person.token();
    let (mut tx, space) =
        spaces::authorized_mutation(&s.pool, &user.uid, space_id, Permission::Write).await?;
    require_kind(&space, SpaceKind::Team)?;
    let row: Option<(String, i32, Option<String>)> = sqlx::query_as(
        "select draft_yaml, draft_revision, published_key from process_definition
         where id = $1 and space_id = $2 and archived_at is null for update",
    )
    .bind(process_id)
    .bind(space.id)
    .fetch_optional(&mut *tx)
    .await?;
    let (yaml, revision, published_key) = row.ok_or(AppError::NotFound)?;
    if revision != body.base_revision {
        return Err(AppError::Conflict(
            "The draft changed since this revision.".into(),
        ));
    }
    let report = parse(&yaml, ProcessScope::Team)?;
    let def = report.valid_definition().ok_or_else(|| invalid(&report))?;
    if published_key.as_ref().is_some_and(|k| *k != def.key) {
        return Err(AppError::Unprocessable(format!(
            "A published key does not change: keep `key: {}`.",
            published_key.unwrap_or_default()
        )));
    }
    let taken: bool = sqlx::query_scalar(
        "select exists(select 1 from process_definition where space_id = $1 and id <> $2
            and published_key = $3)",
    )
    .bind(space.id)
    .bind(process_id)
    .bind(&def.key)
    .fetch_one(&mut *tx)
    .await?;
    // The text must change, not the revision: 422, as for any invalid draft.
    if taken {
        return Err(AppError::Unprocessable(format!(
            "Another process of this team already uses the key `{}`.",
            def.key
        )));
    }
    sqlx::query(
        "insert into process_version(definition_id, version, yaml, key, name, published_by)
         select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5
         from process_version where definition_id = $1",
    )
    .bind(process_id)
    .bind(&yaml)
    .bind(&def.key)
    .bind(&def.name)
    .bind(&user.uid)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update process_definition set published_key = $2, updated_by = $3, updated_at = clock_timestamp()
         where id = $1",
    )
    .bind(process_id)
    .bind(&def.key)
    .bind(&user.uid)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(detail(&s, user, &space, process_id).await?))
}

#[utoipa::path(operation_id = "process_validate", post, path = "/spaces/{space_id}/processes/validate",
    params(("space_id" = Uuid, Path)), request_body = ValidateProcessRequest, responses(
    (status = 200, body = ProcessValidation), (status = 400, body = crate::error::ErrorBody),
    (status = 401, body = crate::error::ErrorBody), (status = 403, body = crate::error::ErrorBody),
    (status = 404, body = crate::error::ErrorBody), (status = 422, body = crate::error::ErrorBody),
    (status = 500, body = crate::error::ErrorBody)))]
pub(super) async fn validate_process(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<ValidateProcessRequest>,
) -> AppResult<Json<ProcessValidation>> {
    authorization::authorize(&s.pool, &user.uid, space_id, Permission::Read).await?;
    let report = parse(&body.yaml, body.scope)?;
    Ok(Json(ProcessValidation {
        valid: report.is_valid(),
        diagnostics: report.diagnostics,
    }))
}
