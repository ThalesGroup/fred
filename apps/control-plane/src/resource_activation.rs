// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Organization-owned activation; technical availability and local restrictions stay separate.

use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    api::AppState,
    authorization,
    domain::{Permission, Space, SpaceKind},
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath, ApiQuery},
    onboarding::AdmittedUser,
    spaces,
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    Capability,
    Model,
    Agent,
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ResourceTarget {
    pub kind: ResourceKind,
    pub source_id: String,
    pub resource_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TeamScope {
    All,
    Selected,
}

#[derive(Clone, Serialize, ToSchema)]
pub struct ResourceActivation {
    pub target: ResourceTarget,
    pub revision: i64,
    pub enabled: bool,
    pub team_scope: TeamScope,
    pub personal_enabled: bool,
    pub team_ids: Vec<Uuid>,
    pub personal_supported: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplaceResourceActivation {
    pub target: ResourceTarget,
    pub expected_revision: i64,
    pub enabled: bool,
    pub team_scope: TeamScope,
    pub personal_enabled: bool,
    #[schema(max_items = 4096)]
    pub team_ids: Vec<Uuid>,
}

#[derive(Clone, sqlx::FromRow)]
pub(crate) struct Audience {
    pub enabled: bool,
    pub team_scope: String,
    pub personal_enabled: bool,
    pub team_ids: Vec<Uuid>,
}
impl Audience {
    pub fn allows(&self, space: &Space) -> bool {
        self.enabled
            && match space.kind {
                SpaceKind::Organization => true,
                SpaceKind::Personal => self.personal_enabled,
                SpaceKind::Team | SpaceKind::Project => {
                    self.team_scope == "all"
                        || self.team_ids.contains(&if space.kind == SpaceKind::Team {
                            space.id
                        } else {
                            space.parent_id.unwrap_or(space.id)
                        })
                }
            }
    }
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    revision: i64,
    #[sqlx(flatten)]
    audience: Audience,
    capability_source_id: Option<String>,
    capability_id: Option<String>,
    model_source_id: Option<String>,
    upstream_model_id: Option<String>,
    template_runtime_id: Option<String>,
    template_source_agent_id: Option<String>,
    personal_supported: bool,
}
impl Stored {
    fn response(self) -> ResourceActivation {
        let target = if let (Some(source_id), Some(resource_id)) =
            (self.capability_source_id, self.capability_id)
        {
            ResourceTarget {
                kind: ResourceKind::Capability,
                source_id,
                resource_id,
            }
        } else if let (Some(source_id), Some(resource_id)) =
            (self.model_source_id, self.upstream_model_id)
        {
            ResourceTarget {
                kind: ResourceKind::Model,
                source_id,
                resource_id,
            }
        } else {
            ResourceTarget {
                kind: ResourceKind::Agent,
                source_id: self.template_runtime_id.unwrap_or_default(),
                resource_id: self.template_source_agent_id.unwrap_or_default(),
            }
        };
        ResourceActivation {
            target,
            revision: self.revision,
            enabled: self.audience.enabled,
            team_scope: if self.audience.team_scope == "all" {
                TeamScope::All
            } else {
                TeamScope::Selected
            },
            personal_enabled: self.audience.personal_enabled,
            team_ids: self.audience.team_ids,
            personal_supported: self.personal_supported,
        }
    }
}

macro_rules! activation_select { () => { "select a.*, array(select t.team_id from organization_resource_activation_team t join space team on team.id=t.team_id where t.activation_id=a.id and team.deletion_id is null order by t.team_id) as team_ids,
    not exists(select 1 from capability_offer o where o.source_id=a.capability_source_id and o.capability_id=a.capability_id and o.application_id is not null) as personal_supported
    from organization_resource_activation a" }; }

fn kind(target: &ResourceTarget) -> &'static str {
    match target.kind {
        ResourceKind::Capability => "capability",
        ResourceKind::Model => "model",
        ResourceKind::Agent => "agent",
    }
}

async fn stored(
    conn: &mut PgConnection,
    organization: Uuid,
    target: &ResourceTarget,
) -> AppResult<Option<Stored>> {
    Ok(sqlx::query_as(concat!(
        activation_select!(),
        " where a.organization_id=$1 and
        (($2='capability' and a.capability_source_id=$3 and a.capability_id=$4) or
         ($2='model' and a.model_source_id=$3 and a.upstream_model_id=$4) or
         ($2='agent' and a.template_runtime_id=$3 and a.template_source_agent_id=$4))"
    ))
    .bind(organization)
    .bind(kind(target))
    .bind(&target.source_id)
    .bind(&target.resource_id)
    .fetch_optional(conn)
    .await?)
}

/// Resolve typed identities from retained observations, including withdrawn offers. No network I/O.
async fn target_state(
    conn: &mut PgConnection,
    organization: Uuid,
    target: &ResourceTarget,
) -> AppResult<(bool, bool)> {
    if [&target.source_id, &target.resource_id]
        .iter()
        .any(|id| id.is_empty() || id.trim() != id.as_str() || id.len() > 512)
    {
        return Err(AppError::Unprocessable("Invalid resource identity.".into()));
    }
    let query = match target.kind {
        ResourceKind::Capability => "select o.advertised, o.application_id is null from capability_offer o
            where o.source_id=$1 and o.capability_id=$2
            and not exists(select 1 from kb_service k where k.runtime_id=o.source_id and k.organization_id<>$3)
            and (o.application_id is null or exists(select 1 from application p where p.id=o.application_id and p.organization_id=$3))
            and (o.connection_id is null or exists(select 1 from mcp_connection c where c.id=o.connection_id and c.space_id=$3))",
        ResourceKind::Model => "select o.advertised,true from model_offer o join organization_model_source s using(source_id) where o.source_id=$1 and o.upstream_model_id=$2 and s.organization_id=$3",
        ResourceKind::Agent => "select o.advertised,true from agent_template_offer o where o.runtime_id=$1 and o.source_agent_id=$2 and $3::uuid is not null",
    };
    sqlx::query_as(query)
        .bind(&target.source_id)
        .bind(&target.resource_id)
        .bind(organization)
        .fetch_optional(conn)
        .await?
        .ok_or(AppError::NotFound)
}

pub(crate) async fn read(
    conn: &mut PgConnection,
    organization: Uuid,
    target: &ResourceTarget,
) -> AppResult<ResourceActivation> {
    let (_, personal_supported) = target_state(conn, organization, target).await?;
    Ok(stored(conn, organization, target)
        .await?
        .map(Stored::response)
        .unwrap_or(ResourceActivation {
            target: target.clone(),
            revision: 0,
            enabled: false,
            team_scope: TeamScope::Selected,
            personal_enabled: false,
            team_ids: vec![],
            personal_supported,
        }))
}

pub(crate) fn routes() -> utoipa_axum::router::OpenApiRouter<AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(read_resource_activation))
        .routes(utoipa_axum::routes!(replace_resource_activation))
        .routes(utoipa_axum::routes!(list_resource_activations))
        .routes(utoipa_axum::routes!(list_activation_teams))
}

#[utoipa::path(get,path="/organizations/{organization_id}/resource-activation",params(("organization_id"=Uuid,Path),("kind"=ResourceKind,Query),("source_id"=String,Query),("resource_id"=String,Query)),responses((status=200,body=ResourceActivation),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody)))]
async fn read_resource_activation(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
    ApiQuery(target): ApiQuery<ResourceTarget>,
) -> AppResult<Json<ResourceActivation>> {
    let mut tx = s.pool.begin().await?;
    authorization::authorize_organization(&mut *tx, &user.uid, org, Permission::Manage).await?;
    let value = read(&mut tx, org, &target).await?;
    tx.commit().await?;
    Ok(Json(value))
}

#[utoipa::path(put,path="/organizations/{organization_id}/resource-activation",params(("organization_id"=Uuid,Path)),request_body=ReplaceResourceActivation,responses((status=200,body=ResourceActivation),(status=403,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),(status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn replace_resource_activation(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
    ApiJson(body): ApiJson<ReplaceResourceActivation>,
) -> AppResult<Json<ResourceActivation>> {
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(org),
        Permission::Manage,
    )
    .await?;
    let previous = read(&mut tx, org, &body.target).await?;
    if previous.revision != body.expected_revision {
        return Err(AppError::Conflict(
            "Resource activation changed; reload before saving.".into(),
        ));
    }
    let unique: std::collections::BTreeSet<_> = body.team_ids.iter().collect();
    if body.expected_revision < 0
        || body.team_ids.len() > 4096
        || unique.len() != body.team_ids.len()
        || (body.team_scope == TeamScope::All && !body.team_ids.is_empty())
        || (!previous.personal_supported && body.personal_enabled)
    {
        return Err(AppError::Unprocessable("Invalid resource audience.".into()));
    }
    let (mut advertised, _) = target_state(&mut tx, org, &body.target).await?;
    if body.enabled && body.target.kind != ResourceKind::Model {
        // Lock only the target. Dependency permission reads use the organization
        // lock; locking their offers here would invert discovery's offer/template order.
        let query = if body.target.kind == ResourceKind::Capability {
            "select advertised from capability_offer where source_id=$1 and capability_id=$2 for share"
        } else {
            "select advertised from agent_template_offer where runtime_id=$1 and source_agent_id=$2 for share"
        };
        advertised = sqlx::query_scalar(query)
            .bind(&body.target.source_id)
            .bind(&body.target.resource_id)
            .fetch_one(&mut *tx)
            .await?;
    }
    if body.enabled && !previous.enabled && !advertised {
        return Err(AppError::Conflict(
            "A withdrawn resource cannot be activated.".into(),
        ));
    }
    let teams:i64=sqlx::query_scalar("select count(*) from space where id=any($1) and organization_id=$2 and kind='team' and deletion_id is null").bind(&body.team_ids).bind(org).fetch_one(&mut *tx).await?;
    if teams != body.team_ids.len() as i64 {
        return Err(AppError::Unprocessable(
            "Select active teams of this organization.".into(),
        ));
    }
    if previous.revision == 0 {
        let count:i64=sqlx::query_scalar("select count(*) from organization_resource_activation where organization_id=$1 and (($2='capability' and capability_id is not null) or ($2='model' and upstream_model_id is not null) or ($2='agent' and template_source_agent_id is not null))").bind(org).bind(kind(&body.target)).fetch_one(&mut *tx).await?;
        if count >= 4096 {
            return Err(AppError::Unprocessable(
                "The organization activation limit has been reached.".into(),
            ));
        }
    }
    if body.enabled && body.target.kind == ResourceKind::Agent {
        let (configurable,dependencies):(bool,Vec<String>)=sqlx::query_as("select supports_capabilities,default_capability_ids from agent_template_offer where runtime_id=$1 and source_agent_id=$2").bind(&body.target.source_id).bind(&body.target.resource_id).fetch_one(&mut *tx).await?;
        for capability_id in dependencies {
            let target = ResourceTarget {
                kind: ResourceKind::Capability,
                source_id: crate::agents::enablement::selection_source(
                    &body.target.source_id,
                    &capability_id,
                )
                .to_owned(),
                resource_id: capability_id,
            };
            let permission = read(&mut tx, org, &target)
                .await
                .map_err(|error| match error {
                    AppError::NotFound => AppError::Conflict(
                        "Observe and enable this agent's tool dependencies first.".into(),
                    ),
                    other => other,
                })?;
            if !permission.enabled
                || (!configurable
                    && ((body.personal_enabled && !permission.personal_enabled)
                        || (body.team_scope == TeamScope::All
                            && permission.team_scope != TeamScope::All)
                        || (permission.team_scope == TeamScope::Selected
                            && body
                                .team_ids
                                .iter()
                                .any(|id| !permission.team_ids.contains(id)))))
            {
                return Err(AppError::Conflict(
                    "Enable this agent's tool dependencies for its audience first.".into(),
                ));
            }
        }
    }

    if body.target.kind == ResourceKind::Model {
        let key = crate::model_catalog::instance::ModelOfferKey {
            source_id: body.target.source_id.clone(),
            upstream_model_id: body.target.resource_id.clone(),
        };
        if !body.enabled {
            crate::model_catalog::policy::require_deactivatable(&mut tx, org, &key).await?;
        }
        if body.enabled && !previous.enabled {
            crate::model_catalog::policy::require_selectable(
                &mut tx,
                org,
                &std::collections::BTreeSet::from([key]),
                &[],
            )
            .await?;
        }
        crate::model_catalog::policy::invalidate_revision(&mut tx, org, &user.uid).await?;
    }
    let id = stored(&mut tx, org, &body.target)
        .await?
        .map(|row| row.id)
        .unwrap_or_else(Uuid::new_v4);
    sqlx::query("insert into organization_resource_activation(id,organization_id,enabled,team_scope,personal_enabled,updated_by,capability_source_id,capability_id,model_source_id,upstream_model_id,template_runtime_id,template_source_agent_id)
        values($1,$2,$3,$4,$5,$6,case when $7='capability' then $8 end,case when $7='capability' then $9 end,case when $7='model' then $8 end,case when $7='model' then $9 end,case when $7='agent' then $8 end,case when $7='agent' then $9 end)
        on conflict(id) do update set enabled=excluded.enabled,team_scope=excluded.team_scope,personal_enabled=excluded.personal_enabled,revision=organization_resource_activation.revision+1,updated_by=excluded.updated_by,updated_at=clock_timestamp()")
        .bind(id).bind(org).bind(body.enabled).bind(if body.team_scope==TeamScope::All {"all"}else{"selected"}).bind(body.personal_enabled).bind(&user.uid).bind(kind(&body.target)).bind(&body.target.source_id).bind(&body.target.resource_id).execute(&mut *tx).await?;
    sqlx::query("delete from organization_resource_activation_team where activation_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("insert into organization_resource_activation_team(activation_id,organization_id,team_id) select $1,$2,unnest($3::uuid[])").bind(id).bind(org).bind(&body.team_ids).execute(&mut *tx).await?;
    if body.target.kind == ResourceKind::Capability && !body.enabled {
        sqlx::query("delete from organization_capability_setting where organization_id=$1 and source_id=$2 and capability_id=$3")
            .bind(org).bind(&body.target.source_id).bind(&body.target.resource_id).execute(&mut *tx).await?;
    }
    let value = read(&mut tx, org, &body.target).await?;
    tx.commit().await?;
    tracing::info!(target:"fred.security.audit",audit_event="resource.activation_changed",actor_uid=%user.uid,organization_id=%org,resource_kind=%kind(&body.target),source_id=%body.target.source_id,resource_id=%body.target.resource_id,revision=value.revision);
    Ok(Json(value))
}

#[derive(Deserialize)]
struct PageQuery {
    after: Option<Uuid>,
    name: Option<String>,
}
#[derive(Serialize, ToSchema)]
pub struct ResourceActivations {
    pub items: Vec<ResourceActivation>,
    pub next_cursor: Option<Uuid>,
}
#[utoipa::path(get,path="/organizations/{organization_id}/resource-activations",params(("organization_id"=Uuid,Path),("after"=Option<Uuid>,Query)),responses((status=200,body=ResourceActivations),(status=403,body=crate::error::ErrorBody)))]
async fn list_resource_activations(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
    ApiQuery(page): ApiQuery<PageQuery>,
) -> AppResult<Json<ResourceActivations>> {
    let mut tx = s.pool.begin().await?;
    authorization::authorize_organization(&mut *tx, &user.uid, org, Permission::Manage).await?;
    let rows: Vec<Stored> = sqlx::query_as(concat!(
        activation_select!(),
        " where a.organization_id=$1 and ($2::uuid is null or a.id>$2) order by a.id limit 101"
    ))
    .bind(org)
    .bind(page.after)
    .fetch_all(&mut *tx)
    .await?;
    let next_cursor = (rows.len() > 100).then(|| rows[99].id);
    Ok(Json(ResourceActivations {
        items: rows.into_iter().take(100).map(Stored::response).collect(),
        next_cursor,
    }))
}
#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub struct ActivationTeam {
    pub id: Uuid,
    pub name: String,
}
#[derive(Serialize, ToSchema)]
pub struct ActivationTeams {
    pub teams: Vec<ActivationTeam>,
    pub next_cursor: Option<Uuid>,
}
#[utoipa::path(get,path="/organizations/{organization_id}/resource-activation/teams",params(("organization_id"=Uuid,Path),("after"=Option<Uuid>,Query),("name"=Option<String>,Query)),responses((status=200,body=ActivationTeams),(status=403,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn list_activation_teams(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(org): ApiPath<Uuid>,
    ApiQuery(page): ApiQuery<PageQuery>,
) -> AppResult<Json<ActivationTeams>> {
    let mut tx = s.pool.begin().await?;
    authorization::authorize_organization(&mut *tx, &user.uid, org, Permission::Manage).await?;
    if page.name.as_ref().is_some_and(|name| name.len() > 256) {
        return Err(AppError::Unprocessable("Team filter is too long.".into()));
    }
    let rows:Vec<ActivationTeam>=sqlx::query_as("select id,name from space where organization_id=$1 and kind='team' and deletion_id is null and ($2::uuid is null or id>$2) and position(lower($3) in lower(name))>0 order by id limit 101").bind(org).bind(page.after).bind(page.name.unwrap_or_default()).fetch_all(&mut *tx).await?;
    let next_cursor = (rows.len() > 100).then(|| rows[99].id);
    Ok(Json(ActivationTeams {
        teams: rows.into_iter().take(100).collect(),
        next_cursor,
    }))
}

/// SQL list filters share the admission audience rule. `policy` is the typed
/// activation join; the argument names the consuming space, not the agent owner.
#[macro_export]
macro_rules! activation_audience_sql {
    ($space:literal) => { concat!("policy.enabled and exists(select 1 from space activation_space where activation_space.id=", $space,
        " and (activation_space.kind='organization' or (activation_space.kind='personal' and policy.personal_enabled) or (activation_space.kind in ('team','project') and (policy.team_scope='all' or exists(select 1 from organization_resource_activation_team at where at.activation_id=policy.id and at.team_id=case when activation_space.kind='team' then activation_space.id else activation_space.parent_id end)))))") };
}
