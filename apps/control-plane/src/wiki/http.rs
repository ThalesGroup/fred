// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{
    access::{self, Access, Query},
    format::{PrepareWikiDocumentRequest, WikiFormat},
    *,
};
use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::RuntimeCaller,
    domain::Permission,
    extract::{ApiJson, ApiPath, ApiQuery, idempotency_key},
};
use axum::{
    Json,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(wiki_availability))
        .routes(routes!(agent_notes))
        .routes(routes!(propose_agent_notes))
        .routes(routes!(wiki_pages))
        .routes(routes!(wiki_search))
        .routes(routes!(prepare_wiki_document))
        .routes(routes!(create_wiki_page))
        .routes(routes!(wiki_rules))
        .routes(routes!(write_wiki_rules))
        .routes(routes!(wiki_page))
        .routes(routes!(write_wiki_page))
        .routes(routes!(patch_wiki_page))
        .routes(routes!(delete_wiki_page))
        .routes(routes!(wiki_revisions))
        .routes(routes!(restore_wiki_revision))
        .routes(routes!(wiki_revision_file))
        .routes(routes!(wiki_proposals))
        .routes(routes!(propose_wiki_page))
        .routes(routes!(propose_wiki_edit))
        .routes(routes!(propose_wiki_file))
        .routes(routes!(wiki_proposal))
        .routes(routes!(withdraw_wiki_proposal))
        .routes(routes!(submit_wiki_proposal))
        .routes(routes!(accept_wiki_proposal))
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .route_layer(axum::middleware::from_fn(crate::documents::http::no_store))
}

async fn open(
    s: &AppState,
    user: &CurrentUser,
    q: &Query,
    space: Uuid,
    permission: Permission,
    mutation: bool,
) -> Result<Access> {
    let access = access::open(s, user, q, space, permission, mutation).await?;
    access.require_enabled()?;
    Ok(access)
}

/// Confirmation and arbitration are the person's own decisions, never a workload's (D5, D6).
async fn person(
    s: &AppState,
    user: &CurrentUser,
    q: &Query,
    space: Uuid,
    permission: Permission,
    mutation: bool,
) -> Result<Access> {
    if q.delegation.agent.is_some() {
        return Err(AppError::Forbidden.into());
    }
    access::open(s, user, q, space, permission, mutation).await
}

/// Only the human confirmation path adopts a project organization. Draft creation
/// and ordinary Wiki publication do not acquire that authority.
async fn finish_confirmation(
    access: Access,
    outcome: Result<WikiProposal>,
) -> Result<WikiProposal> {
    let proposal = match outcome {
        Ok(proposal) if proposal.status == "published" && proposal.organizes_project => proposal,
        other => return finish(access, other).await,
    };
    if access.delegated || !access.editor {
        return Err(AppError::Forbidden.into());
    }
    let tx = crate::business_process::adopt_confirmed_proposal(
        access.tx,
        access.space,
        access.person,
        proposal.proposal_id,
    )
    .await?;
    tx.commit().await?;
    Ok(proposal)
}

async fn names(
    s: &AppState,
    subjects: std::collections::BTreeSet<String>,
) -> std::collections::HashMap<String, String> {
    let result = async {
        crate::api::organization_directory(s)?
            .display_names(subjects)
            .await
    };
    result.await.unwrap_or_else(|_| {
        tracing::warn!("Wiki author names unavailable");
        Default::default()
    })
}

async fn named_page(
    s: &AppState,
    mut page: WikiPageDetail,
    delegated: bool,
) -> Json<WikiPageDetail> {
    format::enrich(&mut page);
    // Call only after releasing the transaction: the directory can be remote.
    if !delegated {
        name_pages(s, std::slice::from_mut(&mut page.page)).await;
    }
    Json(page)
}

// Release the catalogue lock before interpreting a conflict response.
async fn finish<T>(access: Access, outcome: Result<T>) -> Result<T> {
    match outcome {
        Ok(value) => {
            access.tx.commit().await?;
            Ok(value)
        }
        Err(error) => {
            access.tx.rollback().await?;
            Err(format::error(error))
        }
    }
}

async fn name_pages(s: &AppState, pages: &mut [WikiPageSummary]) {
    let subjects = pages
        .iter()
        .flat_map(|page| {
            std::iter::once(page.updated_by.clone()).chain(page.author_user_id.clone())
        })
        .filter(|id| !id.is_empty())
        .collect();
    let authors = names(s, subjects).await;
    for page in pages {
        page.author_name = page
            .author_user_id
            .as_ref()
            .and_then(|id| authors.get(id))
            .cloned();
        page.updated_by_name = authors.get(&page.updated_by).cloned();
    }
}

#[utoipa::path(get,path="/spaces/{space_id}/agent-instances/{agent_instance_id}/notes",operation_id="agent_notes",
    params(("space_id"=Uuid,Path),("agent_instance_id"=Uuid,Path),
        ("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query)),
    responses((status=200,body=WikiPageDetail),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn agent_notes(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, agent)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = access::open(&s, &user, &q, space, Permission::Read, false).await?;
    let page = access.agent_notes(agent).await?;
    access.tx.commit().await?;
    Ok(named_page(&s, page, q.delegation.agent.is_some()).await)
}

/// A member proposes, an editor publishes, and an agent drafts for its bound
/// conversation. The first notes revision has a null base; text is at most 4000 characters.
#[utoipa::path(post,path="/spaces/{space_id}/agent-instances/{agent_instance_id}/notes",operation_id="propose_agent_notes",
    params(("space_id"=Uuid,Path),("agent_instance_id"=Uuid,Path),
        ("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query)),
    request_body=UpdateWikiContentRequest,
    responses((status=201,body=WikiProposal),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=409,body=WikiConflict),(status=422,body=crate::error::ErrorBody)))]
async fn propose_agent_notes(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, agent)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<UpdateWikiContentRequest>,
) -> Result<(StatusCode, Json<WikiProposal>)> {
    let mut access = access::open(&s, &user, &q, space, Permission::Read, true).await?;
    if let Some(session) = q.session_id
        && access.own_session(session).await? != agent
    {
        return Err(AppError::NotFound.into());
    }
    let outcome = access.propose_agent_notes(agent, body).await;
    let proposal = finish(access, outcome).await?;
    Ok((StatusCode::CREATED, Json(proposal)))
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/format",operation_id="prepare_wiki_document",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("space_id"=Uuid,Path),("session_id"=Option<Uuid>,Query,description="The bound conversation of a delegated call")),request_body=PrepareWikiDocumentRequest,
    responses((status=200,body=WikiFormat),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
        (status=422,body=crate::error::ErrorBody)))]
async fn prepare_wiki_document(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<PrepareWikiDocumentRequest>,
) -> Result<Json<WikiFormat>> {
    // A bound agent prepares a draft without publishing. Human editing keeps
    // its existing write permission; delegated calls retain the session check.
    let permission = if q.delegation.agent.is_some() {
        Permission::Read
    } else {
        Permission::Write
    };
    let access = open(&s, &user, &q, space, permission, false).await?;
    access.tx.commit().await?;
    Ok(Json(format::prepare(body)?))
}

#[derive(serde::Deserialize)]
struct SearchParams {
    #[serde(flatten)]
    access: Query,
    q: Option<String>,
    #[serde(rename = "type")]
    page_type: Option<String>,
    tag: Option<String>,
    limit: Option<String>,
    offset: Option<String>,
}

impl SearchParams {
    fn validate(&self) -> Result<SearchQuery> {
        let q = self.q.as_deref().unwrap_or_default().trim();
        if !(1..=200).contains(&q.chars().count()) || q.contains('\0') {
            return Err(invalid("q: expected 1..200 characters after trimming"));
        }
        if self
            .tag
            .as_ref()
            .is_some_and(|tag| tag.chars().count() > 100)
        {
            return Err(invalid("tag: expected at most 100 characters"));
        }
        if self
            .page_type
            .as_deref()
            .is_some_and(|kind| !format::native_type(kind))
        {
            return Err(invalid("type: expected a native page type"));
        }
        let number = |value: &Option<String>, default, min, max, field| {
            value
                .as_ref()
                .map_or(Ok(default), |value| value.parse::<usize>())
                .ok()
                .filter(|n| (min..=max).contains(n))
                .ok_or_else(|| invalid(&format!("{field}: expected {min}..{max}")))
        };
        Ok(SearchQuery {
            q: q.into(),
            page_type: self.page_type.clone(),
            tag: self.tag.clone(),
            limit: number(&self.limit, 10, 1, 20, "limit")?,
            offset: number(&self.offset, 0, 0, 200, "offset")?,
        })
    }
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/search",operation_id="wiki_search",
    params(("space_id"=Uuid,Path),("q"=String,Query,min_length=1,max_length=200),
        ("type"=Option<String>,Query),("tag"=Option<String>,Query,max_length=100),
        ("limit"=Option<usize>,Query,minimum=1,maximum=20),("offset"=Option<usize>,Query,minimum=0,maximum=200),
        ("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query)),
    responses((status=200,body=WikiSearchResult),(status=401,body=crate::error::ErrorBody),
        (status=403,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn wiki_search(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<SearchParams>,
) -> Result<Json<WikiSearchResult>> {
    let query = q.validate()?;
    let mut access = open(&s, &user, &q.access, space, Permission::Read, false).await?;
    let result = access.search(&query).await?;
    access.tx.commit().await?;
    Ok(Json(result))
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/availability",operation_id="wiki_availability",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path)),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiAvailability)))]
async fn wiki_availability(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiAvailability>> {
    let mut access = access::open(&s, &user, &q, space, Permission::Read, false).await?;
    if let Some(session) = q.session_id {
        access.own_session(session).await?;
    }
    Ok(Json(WikiAvailability {
        enabled: access.enabled,
        can_publish: access.editor,
    }))
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/pages",operation_id="wiki_pages",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path)),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageTree)))]
async fn wiki_pages(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiPageTree>> {
    let mut access = open(&s, &user, &q, space, Permission::Read, false).await?;
    let mut tree = access.pages().await?;
    access.tx.commit().await?;
    if q.delegation.agent.is_none() {
        name_pages(&s, &mut tree.pages).await;
    }
    Ok(Json(tree))
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/pages/{page_id}",operation_id="wiki_page",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path),("page_id"=String,Path,description="Stable page slug")),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageDetail)))]
async fn wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, slug)): ApiPath<(Uuid, String)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = open(&s, &user, &q, space, Permission::Read, false).await?;
    if slug == RULES {
        return Err(AppError::Forbidden.into());
    }
    let page = store::by_slug(&mut access.tx, space, &slug).await?;
    access.tx.commit().await?;
    Ok(named_page(&s, page, q.delegation.agent.is_some()).await)
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/rules",operation_id="wiki_rules",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path)),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageDetail)))]
async fn wiki_rules(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = open(&s, &user, &q, space, Permission::Read, false).await?;
    let page = access.rules().await?;
    access.tx.commit().await?;
    Ok(named_page(&s, page, q.delegation.agent.is_some()).await)
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/pages",operation_id="create_wiki_page",
    params(("space_id"=Uuid,Path)),request_body=CreateWikiPageRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=201,body=WikiPageDetail),(status=409,body=crate::error::ErrorBody)))]
async fn create_wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<CreateWikiPageRequest>,
) -> Result<(StatusCode, Json<WikiPageDetail>)> {
    let mut access = open(&s, &user, &q, space, Permission::Write, true).await?;
    format::validate(&body.content_md, access.delegated)?;
    let page = access.create(body).await?;
    access.tx.commit().await?;
    Ok((StatusCode::CREATED, named_page(&s, page, false).await))
}

#[utoipa::path(put,path="/spaces/{space_id}/wiki/pages/{page_id}/content",operation_id="write_wiki_page",
    params(("space_id"=Uuid,Path),("page_id"=Uuid,Path)),request_body=UpdateWikiContentRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageDetail),(status=409,body=WikiConflict)))]
async fn write_wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<UpdateWikiContentRequest>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = open(&s, &user, &q, space, Permission::Write, true).await?;
    if matches!(
        store::page(&mut access.tx, space, id)
            .await?
            .page
            .kind
            .as_str(),
        "rules" | "agent_notes"
    ) {
        return Err(AppError::Forbidden.into());
    }
    format::validate(&body.content_md, access.delegated)?;
    let outcome = access.write(id, body).await;
    let page = finish(access, outcome).await?;
    Ok(named_page(&s, page, false).await)
}

#[utoipa::path(put,path="/spaces/{space_id}/wiki/rules",operation_id="write_wiki_rules",
    params(("space_id"=Uuid,Path)),request_body=UpdateWikiContentRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageDetail),(status=409,body=WikiConflict)))]
async fn write_wiki_rules(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<UpdateWikiContentRequest>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = open(&s, &user, &q, space, Permission::Write, true).await?;
    let page = access.write_rules(body).await?;
    access.tx.commit().await?;
    Ok(Json(page))
}

#[utoipa::path(patch,path="/spaces/{space_id}/wiki/pages/{page_id}",operation_id="patch_wiki_page",
    params(("space_id"=Uuid,Path),("page_id"=Uuid,Path)),request_body=UpdateWikiMetadataRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageSummary),(status=409,body=crate::error::ErrorBody)))]
async fn patch_wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<UpdateWikiMetadataRequest>,
) -> Result<Json<WikiPageSummary>> {
    let mut access = open(&s, &user, &q, space, Permission::Write, true).await?;
    let page = access.metadata(id, body).await?;
    access.tx.commit().await?;
    Ok(Json(page))
}

#[utoipa::path(delete,path="/spaces/{space_id}/wiki/pages/{page_id}",operation_id="delete_wiki_page",
    params(("space_id"=Uuid,Path),("page_id"=Uuid,Path)),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=204),(status=409,body=crate::error::ErrorBody)))]
async fn delete_wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<StatusCode> {
    let mut access = open(&s, &user, &q, space, Permission::Write, true).await?;
    access.delete(id).await?;
    access.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/pages/{page_id}/revisions",operation_id="wiki_revisions",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path),("page_id"=Uuid,Path),("cursor"=Option<String>,Query)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiRevisionList)))]
async fn wiki_revisions(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiRevisionList>> {
    let mut access = access::open(&s, &user, &q, space, Permission::Read, false).await?;
    access.require_page(id).await?;
    let mut history = access.history(id, q.cursor.as_deref()).await?;
    access.tx.commit().await?;
    let subjects = history
        .revisions
        .iter()
        .flat_map(|r| [Some(r.author_user_id.clone()), r.reviewed_by.clone()])
        .flatten()
        .collect();
    history.authors = names(&s, subjects).await;
    Ok(Json(history))
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/pages/{page_id}/revisions/{revision_id}/restore",operation_id="restore_wiki_revision",
    params(("space_id"=Uuid,Path),("page_id"=Uuid,Path),("revision_id"=Uuid,Path)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,body=WikiPageDetail),(status=409,body=WikiConflict)))]
async fn restore_wiki_revision(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id, revision)): ApiPath<(Uuid, Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiPageDetail>> {
    let mut access = access::open(&s, &user, &q, space, Permission::Write, true).await?;
    access.require_page(id).await?;
    let outcome = access.restore(id, revision, format::revision).await;
    let page = finish(access, outcome).await?;
    Ok(named_page(&s, page, false).await)
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/proposals/page",operation_id="propose_wiki_page",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("space_id"=Uuid,Path),("session_id"=Option<Uuid>,Query,description="The bound conversation of a delegated call")),request_body=ProposeWikiPageRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=201,description="Draft for a delegated call; pending, or accepted for an editor",body=WikiProposal),(status=409,body=crate::error::ErrorBody)))]
async fn propose_wiki_page(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<ProposeWikiPageRequest>,
) -> Result<(StatusCode, Json<WikiProposal>)> {
    let mut access = open(&s, &user, &q, space, Permission::Read, true).await?;
    format::validate(&body.content_md, access.delegated)?;
    let outcome = access.propose_page(body).await;
    let proposal = finish(access, outcome).await?;
    Ok((StatusCode::CREATED, Json(proposal)))
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/proposals/edit",operation_id="propose_wiki_edit",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("space_id"=Uuid,Path),("session_id"=Option<Uuid>,Query,description="The bound conversation of a delegated call")),request_body=ProposeWikiEditRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=201,description="Draft for a delegated call; pending, or accepted for an editor",body=WikiProposal),(status=409,body=WikiConflict)))]
async fn propose_wiki_edit(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    ApiJson(body): ApiJson<ProposeWikiEditRequest>,
) -> Result<(StatusCode, Json<WikiProposal>)> {
    let mut access = open(&s, &user, &q, space, Permission::Read, true).await?;
    format::validate(&body.content_md, access.delegated)?;
    let outcome = access.propose_edit(body).await;
    let proposal = finish(access, outcome).await?;
    Ok((StatusCode::CREATED, Json(proposal)))
}

/// A draft for its author's live conversation, a pending proposal for its author and the
/// editors, an accepted one for every reader; refused or withdrawn is 404.
#[utoipa::path(get,path="/spaces/{space_id}/wiki/proposals/{proposal_id}",operation_id="wiki_proposal",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path),("proposal_id"=Uuid,Path)),responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=200,body=WikiProposal)))]
async fn wiki_proposal(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiProposal>> {
    let mut access = access::open(&s, &user, &q, space, Permission::Read, false).await?;
    Ok(Json(access.proposal(id).await?))
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/proposals/{proposal_id}/submit",operation_id="submit_wiki_proposal",
    params(("space_id"=Uuid,Path),("proposal_id"=Uuid,Path)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,description="A delegated call",body=crate::error::ErrorBody),(status=404,description="Not the caller's draft in a live conversation",body=crate::error::ErrorBody),(status=200,description="`pending`, or `published` for an editor",body=WikiProposal),(status=409,body=WikiConflict)))]
async fn submit_wiki_proposal(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiProposal>> {
    let mut access = person(&s, &user, &q, space, Permission::Read, true).await?;
    let outcome = access.decide(id, true, format::revision).await;
    let proposal = finish_confirmation(access, outcome).await?;
    Ok(Json(proposal))
}

#[utoipa::path(post,path="/spaces/{space_id}/wiki/proposals/{proposal_id}/accept",operation_id="accept_wiki_proposal",
    params(("space_id"=Uuid,Path),("proposal_id"=Uuid,Path)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,description="Not an editor, or a delegated call",body=crate::error::ErrorBody),(status=404,description="No pending proposal",body=crate::error::ErrorBody),(status=200,body=WikiProposal),(status=409,description="Outdated proposal or taken sibling name",body=WikiConflict)))]
async fn accept_wiki_proposal(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiProposal>> {
    let mut access = person(&s, &user, &q, space, Permission::Write, true).await?;
    let outcome = access.decide(id, false, format::revision).await;
    let proposal = finish_confirmation(access, outcome).await?;
    Ok(Json(proposal))
}

/// The author withdraws a draft or pending proposal; an editor refuses a pending one.
#[utoipa::path(delete,path="/spaces/{space_id}/wiki/proposals/{proposal_id}",operation_id="withdraw_wiki_proposal",
    params(("space_id"=Uuid,Path),("proposal_id"=Uuid,Path)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,description="A delegated call",body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=204)))]
async fn withdraw_wiki_proposal(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id)): ApiPath<(Uuid, Uuid)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<StatusCode> {
    let mut access = person(&s, &user, &q, space, Permission::Read, true).await?;
    access.delete_proposal(id).await?;
    access.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get,path="/spaces/{space_id}/wiki/proposals",operation_id="wiki_proposals",
    params(("space_id"=Uuid,Path),("cursor"=Option<String>,Query),("owner_agent_instance_id"=Option<Uuid>,Query,description="Only this agent's notes proposals; omitted selects the common Wiki")),
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=200,description="Pending proposals: all for an editor, otherwise the caller's",body=WikiProposalList)))]
async fn wiki_proposals(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Json<WikiProposalList>> {
    let mut access = person(&s, &user, &q, space, Permission::Read, false).await?;
    let mut list = access
        .proposals(q.cursor.as_deref(), q.owner_agent_instance_id)
        .await?;
    access.tx.commit().await?;
    let subjects = list
        .proposals
        .iter()
        .map(|p| p.author_user_id.clone())
        .collect();
    list.authors = names(&s, subjects).await;
    Ok(Json(list))
}

/// A person proposes from their own conversation (`session_id`); a delegated turn
/// drafts from its bound one. `Idempotency-Key` makes the copy safe to retry.
#[utoipa::path(post,path="/spaces/{space_id}/wiki/proposals/file",operation_id="propose_wiki_file",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("space_id"=Uuid,Path),("session_id"=Uuid,Query),
        ("Idempotency-Key"=Uuid,Header,description="Caller-chosen request UUID; replaying it is safe")),request_body=ProposeWikiFileRequest,
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),
        (status=201,description="Draft for a delegated call; pending, or accepted for an editor",body=WikiProposal),
        (status=200,description="Replay of a stored request key",body=WikiProposal),
        (status=404,description="Not an output of the caller's live conversation",body=crate::error::ErrorBody),
        (status=408,description="`upload_timeout`",body=crate::error::ErrorBody),
        (status=409,description="`content_changed`, `revision_changed`, a taken sibling name, `idempotency_conflict`, `upload_in_progress`, `upload_failed` or `upload_expired`",body=crate::error::ErrorBody),
        (status=413,description="`file_too_large`",body=crate::error::ErrorBody),
        (status=429,description="`transfer_capacity`",body=crate::error::ErrorBody),
        (status=503,description="`storage_unavailable`",body=crate::error::ErrorBody)))]
async fn propose_wiki_file(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath(space): ApiPath<Uuid>,
    ApiQuery(q): ApiQuery<Query>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<ProposeWikiFileRequest>,
) -> Result<(StatusCode, Json<WikiProposal>)> {
    let key = idempotency_key(&headers)?;
    let (fresh, proposal) = files::propose(&s, &user, &q, space, key, body, &headers).await?;
    let status = if fresh {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(proposal)))
}

/// The copied file, or the PDF preview copied with it.
#[derive(Clone, Copy, PartialEq, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum WikiFilePart {
    Content,
    Preview,
}

/// Bytes of an accepted file, or of a proposal as `GET /proposals/{id}` shows it.
#[utoipa::path(get,path="/spaces/{space_id}/wiki/revisions/{revision_id}/{part}",operation_id="wiki_revision_file",
    params(("person"=Option<String>,Query),("run"=Option<String>,Query),("agent"=Option<String>,Query),("session_id"=Option<Uuid>,Query),("space_id"=Uuid,Path),("revision_id"=Uuid,Path),("part"=inline(WikiFilePart),Path)),
    responses((status=401,body=crate::error::ErrorBody),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=429,description="`transfer_capacity`",body=crate::error::ErrorBody),(status=503,body=crate::error::ErrorBody),
        (status=200,description="File bytes",headers(("X-Content-Id"=Uuid,description="Identity of the returned bytes")))))]
async fn wiki_revision_file(
    State(s): State<AppState>,
    RuntimeCaller(user): RuntimeCaller,
    ApiPath((space, id, part)): ApiPath<(Uuid, Uuid, WikiFilePart)>,
    ApiQuery(q): ApiQuery<Query>,
) -> Result<Response> {
    let mut access = open(&s, &user, &q, space, Permission::Read, false).await?;
    let (content, key, name, size, sha256) = access
        .revision_file(id, part == WikiFilePart::Preview)
        .await?;
    access.tx.commit().await?;
    let storage = s
        .content
        .as_ref()
        .ok_or_else(crate::documents::unavailable)?;
    Ok(storage
        .stream_content(content, &key, &name, size, &sha256)
        .await?)
}
