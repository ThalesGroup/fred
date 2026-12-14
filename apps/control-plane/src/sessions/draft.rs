// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! A draft belongs to the person and its parent. The running space is an
//! authorization context, never part of a new composer's identity.

use super::{
    AgentInstance, AppError, AppResult, AppState, Permission, Space, agent_instances, onboarding,
    spaces,
};
use crate::{
    agents::{self, enablement},
    documents::{
        self,
        http::{no_store, upload_response},
        models::{Destination, UploadQuery, UploadReceipt},
    },
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::AdmittedUser,
    processing::models::Profile,
};
use axum::{
    Json,
    extract::{DefaultBodyLimit, Multipart, State, multipart::MultipartRejection},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use utoipa::ToSchema;
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt},
    routes,
};
use uuid::Uuid;

type Tx = Transaction<'static, Postgres>;

#[derive(Clone, Copy)]
enum Parent {
    Agent(Uuid),
    Session(Uuid),
}

#[derive(sqlx::FromRow)]
struct Draft {
    id: Uuid,
    generation: i64,
    body: String,
    file_ids: Vec<Uuid>,
}
#[derive(Serialize, ToSchema)]
pub struct ComposerDraft {
    generation: i64,
    text: String,
    files: Vec<UploadReceipt>,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveDraft {
    generation: i64,
    text: String,
    // Omit while an upload reservation is in flight to save only text.
    document_ids: Option<Vec<Uuid>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Transfer {
    generation: i64,
    retry_of: Option<Uuid>,
}

fn stale() -> AppError {
    documents::conflict(
        "draft_changed",
        "This composer was sent or changed. Reopen it to get the saved draft.",
    )
}

impl Parent {
    async fn authorize(
        self,
        conn: &mut PgConnection,
        user: &str,
        space: &Space,
    ) -> AppResult<AgentInstance> {
        agent_instances::require_instance_space(space.kind)?;
        let agent = match self {
            Self::Agent(id) => id,
            Self::Session(id) => {
                super::owned(&mut *conn, space.id, user, id)
                    .await?
                    .agent_instance_id
            }
        };
        let (_, instance) = agent_instances::callable_instance(conn, user, space, agent).await?;
        if let Self::Session(id) = self {
            super::require_association(conn, user, &id.to_string(), space.id, &instance).await?;
        }
        let policy = enablement::Policy::load_for_space(&mut *conn, space).await?;
        enablement::require_usable(
            &policy,
            space,
            &instance.source_runtime_id,
            &agent_instances::tuning::saved_selection(&instance.tuning.0)?,
        )?;
        Ok(instance)
    }
    async fn lock(
        self,
        state: &AppState,
        user: &str,
        running: Uuid,
    ) -> AppResult<(Tx, Space, AgentInstance, Draft)> {
        let (mut tx, space) =
            spaces::authorized_mutation(&state.pool, user, running, Permission::Read).await?;
        onboarding::require_accepted(&mut *tx, state.onboarding.gcu_version.as_deref(), user)
            .await?;
        let instance = self.authorize(&mut tx, user, &space).await?;
        agent_instances::require_executable(state, &space, &instance)?;
        let (agent, session) = match self {
            Self::Agent(id) => (Some(id), None),
            Self::Session(id) => (None, Some(id)),
        };
        sqlx::query("insert into composer_draft(user_id,agent_instance_id,session_id) values($1,$2,$3) on conflict do nothing")
        .bind(user).bind(agent).bind(session).execute(&mut *tx).await?;
        let draft = sqlx::query_as(
            "select * from composer_draft
             where user_id=$1 and (agent_instance_id=$2 or session_id=$3) for update",
        )
        .bind(user)
        .bind(agent)
        .bind(session)
        .fetch_one(&mut *tx)
        .await?;
        Ok((tx, space, instance, draft))
    }
}

async fn parent(conn: &mut PgConnection, user: &str, id: Uuid) -> AppResult<Parent> {
    let (agent, session): (Option<Uuid>, Option<Uuid>) = sqlx::query_as(
        "select agent_instance_id,session_id from composer_draft where id=$1 and user_id=$2",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::NotFound)?;
    agent
        .map(Parent::Agent)
        .or_else(|| session.map(Parent::Session))
        .ok_or(AppError::NotFound)
}

pub(crate) async fn check_receipt(
    state: &AppState,
    user: &str,
    running: Uuid,
    id: Uuid,
) -> AppResult<()> {
    let (mut tx, space) =
        spaces::authorized_mutation(&state.pool, user, running, Permission::Read).await?;
    let agent = parent(&mut tx, user, id)
        .await?
        .authorize(&mut tx, user, &space)
        .await?;
    agent_instances::require_executable(state, &space, &agent)?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn processing_writer(
    pool: &PgPool,
    user: &str,
    space: Uuid,
    id: Uuid,
) -> AppResult<Tx> {
    let (mut tx, _) = spaces::authorized_mutation(pool, user, space, Permission::Read).await?;
    parent(&mut tx, user, id).await?;
    Ok(tx)
}

pub(crate) async fn lock_upload(
    pool: &PgPool,
    user: &str,
    running: Uuid,
    id: Uuid,
    generation: i64,
    revision: i64,
) -> AppResult<Tx> {
    let (mut tx, space) =
        spaces::authorized_mutation(pool, user, running, Permission::Read).await?;
    let instance = parent(&mut tx, user, id)
        .await?
        .authorize(&mut tx, user, &space)
        .await?;
    agent_instances::require_revision(revision, instance.configuration_revision)?;
    sqlx::query("select id from composer_draft where id=$1 and generation=$2 for update")
        .bind(id)
        .bind(generation)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(stale)?;
    Ok(tx)
}

async fn read(
    state: &AppState,
    user: &str,
    space: Uuid,
    parent: Parent,
) -> AppResult<Json<ComposerDraft>> {
    let (mut tx, _, _, draft) = parent.lock(state, user, space).await?;
    let mut files: Vec<UploadReceipt> = sqlx::query_as(
        "select u.*,case when u.status='stored' then u.id end as document_id,
 (d.published_generation is not null and d.retrievable and not d.retrievable_pending) as ready
 from unnest($1::uuid[]) with ordinality f(id,n) join document_upload u on u.id=f.id
 left join document d on d.id=u.id and d.draft_id=$2 and d.deletion_id is null
 where u.draft_id=$2 and u.actor=$3 and (u.status<>'stored' or d.id is not null) order by f.n",
    )
    .bind(&draft.file_ids)
    .bind(draft.id)
    .bind(user)
    .fetch_all(&mut *tx)
    .await?;
    let mut summaries = crate::processing::store::summaries(&mut *tx, &draft.file_ids).await?;
    for file in &mut files {
        file.processing = summaries.remove(&file.upload_id);
    }
    tx.commit().await?;
    Ok(Json(ComposerDraft {
        generation: draft.generation,
        text: draft.body,
        files,
    }))
}

async fn save(
    state: &AppState,
    user: &str,
    space: Uuid,
    parent: Parent,
    body: SaveDraft,
) -> AppResult<StatusCode> {
    let (mut tx, _, _, draft) = parent.lock(state, user, space).await?;
    if body.generation != draft.generation
        || body.document_ids.as_ref().is_some_and(|ids| {
            ids.len() > draft.file_ids.len()
                || ids
                    .iter()
                    .enumerate()
                    .any(|(i, id)| !draft.file_ids.contains(id) || ids[..i].contains(id))
        })
    {
        return Err(stale());
    }
    sqlx::query("update composer_draft set body=$2,file_ids=coalesce($3,file_ids),updated_at=now() where id=$1")
        .bind(draft.id)
        .bind(body.text)
        .bind(body.document_ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn destination(
    state: &AppState,
    user: &str,
    running: Uuid,
    parent: Parent,
    generation: i64,
    headers: &HeaderMap,
) -> AppResult<Destination> {
    let (tx, space, agent, draft) = parent.lock(state, user, running).await?;
    if generation != draft.generation {
        return Err(stale());
    }
    tx.commit().await?;
    // The pod owns capability configuration and defaults. Never call it with SQL locks held.
    let template = agents::editable_template(
        &state.pool,
        &state.agent_catalog,
        space.organization,
        &agent.source_runtime_id,
        &agent.source_agent_id,
    )
    .await?
    .ok_or(AppError::NotFound)?;
    let selected = agent_instances::tuning::saved_selection(&agent.tuning.0)?;
    let controls = agent_instances::chat_controls::resolve(
        &state.agent_catalog,
        &template,
        &agent.tuning.0,
        &selected,
        headers.get(header::AUTHORIZATION),
    )
    .await;
    if !controls.iter().any(|c| c.widget == "attach_files") {
        return Err(AppError::Forbidden);
    }
    let space_id = match parent {
        Parent::Agent(_) => agent.space_id,
        Parent::Session(_) => running,
    };
    Ok(Destination::Draft {
        space_id,
        draft_id: draft.id,
        generation,
        revision: agent.configuration_revision,
        running_space: running,
    })
}

pub(crate) async fn usage(
    conn: &mut PgConnection,
    draft: Uuid,
    selection: Option<&[Uuid]>,
) -> AppResult<(i64, i64)> {
    Ok(sqlx::query_as("select count(*),coalesce(sum(size),0)::bigint from (
 select size from document_current where purpose='source' and deletion_id is null and
 ((draft_id=$1 and ($2::uuid[] is null or id=any($2))) or session_id=(select session_id from composer_draft where id=$1))
 union all select size from document_upload where draft_id=$1 and status='pending' and $2 is null) occupied")
 .bind(draft).bind(selection).fetch_one(conn).await?)
}

pub(super) fn routes() -> OpenApiRouter<AppState> {
    let limit = DefaultBodyLimit::max(documents::config::MAX_FILE_BYTES as usize + 64 * 1024);
    OpenApiRouter::new()
        .routes(routes!(get_agent_draft, save_agent_draft))
        .routes(routes!(upload_agent_draft).layer(limit))
        .routes(routes!(get_session_draft, save_session_draft))
        .routes(routes!(upload_session_draft).layer(limit))
        .route_layer(axum::middleware::from_fn(no_store))
}

#[utoipa::path(get, path="/spaces/{space_id}/agent-instances/{agent_instance_id}/draft", params(("space_id"=Uuid,Path),("agent_instance_id"=Uuid,Path)),
responses((status=200,body=ComposerDraft),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn get_agent_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<ComposerDraft>> {
    let parent = Parent::Agent(id);
    read(&s, &user.uid, space, parent).await
}

#[utoipa::path(put, path="/spaces/{space_id}/agent-instances/{agent_instance_id}/draft", params(("space_id"=Uuid,Path),("agent_instance_id"=Uuid,Path)),request_body=SaveDraft,
responses((status=204),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn save_agent_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<SaveDraft>,
) -> AppResult<StatusCode> {
    let parent = Parent::Agent(id);
    save(&s, &user.uid, space, parent, body).await
}

#[utoipa::path(post, path="/spaces/{space_id}/agent-instances/{agent_instance_id}/draft/attachments", params(("space_id"=Uuid,Path),("agent_instance_id"=Uuid,Path),("generation"=i64,Query),("retry_of"=Option<Uuid>,Query),("Idempotency-Key"=Uuid,Header)),request_body(content=crate::documents::http::FileUpload,content_type="multipart/form-data"),
responses((status=201,body=UploadReceipt),(status=200,body=UploadReceipt),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn upload_agent_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<Transfer>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> AppResult<Response> {
    let parent = Parent::Agent(id);
    let target = destination(&s, &user.uid, space, parent, query.generation, &headers).await?;
    upload_response(
        &s,
        &user,
        target,
        UploadQuery {
            retry_of: query.retry_of,
            profile: Some(Profile::Fast),
        },
        &headers,
        multipart,
        "../../../../../",
    )
    .await
}

#[utoipa::path(get, path="/spaces/{space_id}/sessions/{session_id}/draft", params(("space_id"=Uuid,Path),("session_id"=Uuid,Path)),
responses((status=200,body=ComposerDraft),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn get_session_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
) -> AppResult<Json<ComposerDraft>> {
    let parent = Parent::Session(id);
    read(&s, &user.uid, space, parent).await
}

#[utoipa::path(put, path="/spaces/{space_id}/sessions/{session_id}/draft", params(("space_id"=Uuid,Path),("session_id"=Uuid,Path)),request_body=SaveDraft,
responses((status=204),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn save_session_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<SaveDraft>,
) -> AppResult<StatusCode> {
    let parent = Parent::Session(id);
    save(&s, &user.uid, space, parent, body).await
}

#[utoipa::path(post, path="/spaces/{space_id}/sessions/{session_id}/draft/attachments", params(("space_id"=Uuid,Path),("session_id"=Uuid,Path),("generation"=i64,Query),("retry_of"=Option<Uuid>,Query),("Idempotency-Key"=Uuid,Header)),request_body(content=crate::documents::http::FileUpload,content_type="multipart/form-data"),
responses((status=201,body=UploadReceipt),(status=200,body=UploadReceipt),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn upload_session_draft(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(query): ApiQuery<Transfer>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> AppResult<Response> {
    let parent = Parent::Session(id);
    let target = destination(&s, &user.uid, space, parent, query.generation, &headers).await?;
    upload_response(
        &s,
        &user,
        target,
        UploadQuery {
            retry_of: query.retry_of,
            profile: Some(Profile::Fast),
        },
        &headers,
        multipart,
        "../../../../../",
    )
    .await
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Submission {
    pub submission_id: Uuid,
    pub first_message: bool,
    pub generation: i64,
    pub document_ids: Vec<Uuid>,
    pub input: String,
    pub revision: i64,
    /// Runtime-generated active-turn owner. Never copied from the browser.
    pub turn_token: Option<String>,
    pub title_attempt: Option<Uuid>,
    pub title: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct Acceptance {
    pub replay: bool,
    pub opening_rank: Option<i32>,
    pub attachments: Vec<agent_instances::RuntimeAttachment>,
}

fn busy() -> AppError {
    documents::conflict("conversation_busy", "A response is already in progress.")
}

pub(crate) async fn accept(
    state: &AppState,
    user: &str,
    running: Uuid,
    agent: Uuid,
    session: Uuid,
    send: &Submission,
) -> AppResult<Acceptance> {
    if send.input.trim().is_empty() {
        return Err(AppError::Unprocessable("Send requires a message.".into()));
    }
    let parent = if send.first_message {
        Parent::Agent(agent)
    } else {
        Parent::Session(session)
    };
    let (mut tx, space, instance, draft) = parent.lock(state, user, running).await?;
    if instance.agent_instance_id != agent
        || crate::embedded_agent::serves(&instance.source_runtime_id, &instance.source_agent_id)
            != send.turn_token.is_none()
    {
        return Err(AppError::Forbidden);
    }
    agent_instances::require_revision(send.revision, instance.configuration_revision)?;
    let prior: Option<(bool, Option<i32>)> = sqlx::query_as(
        "select m.session_id=$2 and m.user_id=$3 and m.space_id=$4 and m.agent_instance_id=$5
            and m.body=$6 and m.generation=$7 and m.file_ids=$8 and m.first_message=$9
            and m.revision=$10 and m.title is not distinct from $11 and s.deletion_id is null,
            m.opening_rank
         from composer_submission m join session_metadata s using(session_id) where m.id=$1",
    )
    .bind(send.submission_id)
    .bind(session)
    .bind(user)
    .bind(running)
    .bind(agent)
    .bind(&send.input)
    .bind(send.generation)
    .bind(&send.document_ids)
    .bind(send.first_message)
    .bind(send.revision)
    .bind(&send.title)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((matches, opening_rank)) = prior {
        if !matches {
            return Err(documents::conflict(
                "idempotency_conflict",
                "Submission identity already used.",
            ));
        }
        return Ok(Acceptance {
            replay: true,
            opening_rank,
            attachments: vec![],
        });
    }
    if draft.generation != send.generation {
        return Err(stale());
    }
    let ids = &send.document_ids;
    if !ids.is_empty() {
        let storage = state.content.as_ref().ok_or_else(documents::unavailable)?;
        let (owner, _) = storage.quota(&space)?;
        let (files, bytes) = usage(&mut tx, draft.id, Some(ids)).await?;
        if files > i64::from(storage.config.limits.conversation_files)
            || bytes > storage.config.limits.conversation_bytes
        {
            return Err(AppError::Unprocessable(
                "Conversation attachment limit exceeded.".into(),
            ));
        }
        let selected: Vec<Uuid> = sqlx::query_scalar(
            "select d.id from document d join document_upload u on u.id=d.id
             where d.id=any($1) and d.draft_id=$2 and d.created_by=$3 and d.quota_owner=$4
               and d.deletion_id is null and d.published_generation is not null
               and d.retrievable and not d.retrievable_pending
               and u.draft_generation=$5 and u.draft_revision=$6
               and not exists(select from document other where other.session_id=$7
                 and other.purpose='source' and other.name=d.name and other.deletion_id is null)
             order by d.id for update of d",
        )
        .bind(ids)
        .bind(draft.id)
        .bind(user)
        .bind(owner)
        .bind(send.generation)
        .bind(send.revision)
        .bind(session)
        .fetch_all(&mut *tx)
        .await?;
        if selected.len() != ids.len() {
            return Err(documents::conflict(
                "invalid_selection",
                "A selected file is unavailable, has a conflicting name or was prepared for an older agent.",
            ));
        }
    }
    if send.first_message {
        let inserted = sqlx::query(
            "insert into session_metadata
                (session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,
                 agent_display_name,title,agent_configuration_revision,title_pending,title_attempt)
             select $1,$2,$3,$4,$5,$6,$7,left($8,120),$9,false,$10
             where not exists(select from deletion where target_kind='session' and target_id=$1)
             on conflict(session_id) do nothing",
        )
        .bind(session)
        .bind(user)
        .bind(running)
        .bind(agent)
        .bind(instance.template_id)
        .bind(&instance.source_runtime_id)
        .bind(&instance.display_name)
        .bind(send.title.as_ref().unwrap_or(&send.input))
        .bind(send.revision)
        .bind(send.title_attempt)
        .execute(&mut *tx)
        .await?;
        if inserted.rows_affected() != 1 {
            return Err(super::association_conflict());
        }
    } else {
        sqlx::query("update session_metadata set updated_at=clock_timestamp() where session_id=$1 and deletion_id is null returning session_id")
    .bind(session).fetch_one(&mut *tx).await?;
    }
    // The session row serializes embedded admissions. Expiry fences a
    // disconnected writer even if the client never reads a terminal frame.
    if send.turn_token.is_none()
        && sqlx::query_scalar::<_, bool>(
            "select exists(select from composer_submission where session_id=$1
            and embedded_until>clock_timestamp())",
        )
        .bind(session)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(busy());
    }
    // Python's runtime migration claims the lease and writes the opening
    // before this insert returns. A missing runtime schema fails closed.
    let opening_rank: Option<i32> = sqlx::query_scalar(
        "insert into composer_submission
            (id,session_id,user_id,agent_instance_id,space_id,body,file_ids,generation,
             first_message,turn_token,runtime_id,template_id,revision,title,opening_rank,embedded_until)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
            case when $10::varchar is null then coalesce(
                (select turn_count from embedded_agent_conversation where session_id=$2),0) end,
            case when $10::varchar is null then clock_timestamp()+interval '5 minutes' end)
         returning opening_rank",
    )
    .bind(send.submission_id).bind(session).bind(user).bind(agent).bind(running)
    .bind(&send.input).bind(ids).bind(send.generation).bind(send.first_message)
    .bind(&send.turn_token).bind(&instance.source_runtime_id).bind(instance.template_id)
    .bind(send.revision).bind(&send.title)
    .fetch_one(&mut *tx).await.map_err(|err| match &err {
        sqlx::Error::Database(e) if e.constraint()==Some("composer_busy") => busy(),
        _ => AppError::from(err),
    })?;
    if !ids.is_empty() {
        sqlx::query(
            "update document set draft_id=null,session_id=$1,space_id=$2,exchange_id=$3
             where id=any($4) and draft_id=$5",
        )
        .bind(session)
        .bind(running)
        .bind(send.submission_id)
        .bind(ids)
        .bind(draft.id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "update composer_draft set generation=generation+1,body='',file_ids='{}',updated_at=now()
         where id=$1",
    )
    .bind(draft.id)
    .execute(&mut *tx)
    .await?;
    let attachments = sqlx::query_as(
        "select id as document_id,name,mime from document_current
         where session_id=$1 and space_id=$2 and deletion_id is null
           and published_generation is not null and retrievable and not retrievable_pending
         order by created_at,id",
    )
    .bind(session)
    .bind(running)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Acceptance {
        replay: false,
        opening_rank,
        attachments,
    })
}
