// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{Connection, McpConfiguration, McpTool, discovery, store};
use crate::{
    api::AppState,
    authorization,
    domain::Permission,
    error::{AppError, AppResult},
    extract::{ApiJson, ApiPath},
    onboarding::AdmittedUser,
    spaces,
};
use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

pub(crate) fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(mcp_connections, create_mcp_connection))
        .routes(routes!(update_mcp_connection))
        .routes(routes!(test_mcp_connection))
        .routes(routes!(publish_mcp_connection))
        .routes(routes!(mcp_credentials))
        .merge(super::oauth::routes())
}

#[derive(Serialize, ToSchema)]
pub struct McpConnectionView {
    pub capability_id: String,
    /// Absent after a failed check or when the configuration has not been checked.
    pub tool_changes: Option<super::McpToolChanges>,
    pub space_id: Uuid,
    pub id: Uuid,
    pub logical_name: String,
    pub display_name: String,
    pub description: String,
    pub revision: i64,
    pub configuration: McpConfiguration,
    pub enabled: bool,
    pub available: bool,
    pub observation_revision: Option<i64>,
    pub observation_state: String,
    pub error_code: Option<String>,
    pub observed_by: Option<String>,
    pub checked_at: Option<chrono::DateTime<chrono::Utc>>,
    pub last_success_at: Option<chrono::DateTime<chrono::Utc>>,
    pub observed_tools: Vec<McpTool>,
    pub published_tools: Vec<McpTool>,
    pub published_revision: Option<i64>,
    /// Instances in the owning organization that select this connection.
    pub affected_instance_count: i64,
}

async fn view(s: &AppState, c: Connection) -> AppResult<McpConnectionView> {
    let affected_instance_count = sqlx::query_scalar(
        "select count(*) from agent_instance a join space s on s.id=a.space_id join space owner on owner.id=$2 where s.organization_id=owner.organization_id and a.tuning -> 'selected_capability_ids' ? $1",
    )
    .bind(c.capability_id())
    .bind(c.space_id)
    .fetch_one(&s.pool)
    .await?;
    Ok(McpConnectionView {
        capability_id: c.capability_id(),
        tool_changes: c.tool_changes(),
        available: c.available(),
        id: c.id,
        space_id: c.space_id,
        logical_name: c.logical_name,
        display_name: c.display_name,
        description: c.description,
        revision: c.revision,
        configuration: c.configuration.0,
        enabled: c.enabled,
        observation_revision: c.observation_revision,
        observation_state: c.observation_state,
        error_code: c.error_code,
        observed_by: c.observed_by,
        checked_at: c.checked_at,
        last_success_at: c.last_success_at,
        observed_tools: c.observed_tools.0,
        published_tools: c.published_tools.0,
        published_revision: c.published_revision,
        affected_instance_count,
    })
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateMcpConnection {
    pub logical_name: String,
    pub display_name: String,
    pub description: String,
    pub configuration: McpConfiguration,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateMcpConnection {
    pub expected_revision: i64,
    pub display_name: String,
    pub description: String,
    pub configuration: McpConfiguration,
    pub enabled: bool,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct McpRevision {
    pub expected_revision: i64,
}
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct McpPublication {
    pub expected_revision: i64,
    pub expected_checked_at: chrono::DateTime<chrono::Utc>,
}

fn validate(
    s: &AppState,
    space_id: Uuid,
    name: &str,
    description: &str,
    config: &McpConfiguration,
) -> AppResult<()> {
    validate_metadata(name, description)?;
    super::oauth::validate_configuration(s, space_id, config)?;
    if config
        .validate(space_id, &s.agent_catalog.mcp_credentials)
        .is_err()
    {
        return Err(AppError::Unprocessable(
            "Invalid MCP configuration or credential destination.".into(),
        ));
    }
    Ok(())
}
fn validate_metadata(name: &str, description: &str) -> AppResult<()> {
    if name.trim().is_empty() || name.chars().count() > 255 || description.chars().count() > 2000 {
        return Err(AppError::Unprocessable(
            "Invalid MCP name or description.".into(),
        ));
    }
    Ok(())
}
fn audit(actor: &str, c: &Connection, operation: &'static str) {
    tracing::info!(target: fred_rust_sdk::logging::AUDIT_TARGET, actor, operation,
        space_id = %c.space_id, connection_id = %c.id, revision = c.revision, enabled = c.enabled,
        observation_state = %c.observation_state, "managed MCP connection");
}
fn conflict() -> AppError {
    AppError::Conflict("MCP connection changed; refresh before continuing.".into())
}

#[utoipa::path(get, path="/spaces/{space_id}/mcp-connections", params(("space_id"=Uuid,Path)), responses((status=200, body=[McpConnectionView]), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody)))]
async fn mcp_connections(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<McpConnectionView>>> {
    authorization::authorize_organization(&s.pool, &user.uid, space_id, Permission::Manage).await?;
    let mut result = Vec::new();
    for c in store::list(&s.pool, space_id).await? {
        result.push(view(&s, c).await?);
    }
    Ok(Json(result))
}
#[derive(Serialize, ToSchema)]
pub struct McpCredentialReference {
    pub credential_binding: String,
    pub url: String,
    pub available: bool,
    pub issuer: Option<String>,
    pub client_id: Option<String>,
}
#[utoipa::path(get, path="/spaces/{space_id}/mcp-credentials", params(("space_id"=Uuid,Path)), responses((status=200, body=[McpCredentialReference]), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody)))]
async fn mcp_credentials(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
) -> AppResult<Json<Vec<McpCredentialReference>>> {
    authorization::authorize_organization(&s.pool, &user.uid, space_id, Permission::Manage).await?;
    Ok(Json(
        s.agent_catalog
            .mcp_credentials
            .iter()
            .filter(|b| b.space_id == space_id)
            .map(|b| McpCredentialReference {
                credential_binding: b.credential_binding.clone(),
                url: b.url.clone(),
                available: std::env::var(&b.secret_env).is_ok_and(|v| !v.is_empty()),
                issuer: None,
                client_id: None,
            })
            .chain(
                s.agent_catalog
                    .mcp_oauth
                    .iter()
                    .flat_map(|oauth| oauth.clients.iter())
                    .filter(|b| b.space_id == space_id)
                    .map(|b| McpCredentialReference {
                        credential_binding: b.credential_binding.clone(),
                        url: b.resource.clone(),
                        available: std::env::var(&b.secret_env).is_ok_and(|v| !v.is_empty()),
                        issuer: Some(b.issuer.clone()),
                        client_id: Some(b.client_id.clone()),
                    }),
            )
            .collect(),
    ))
}

#[utoipa::path(post, path="/spaces/{space_id}/mcp-connections", params(("space_id"=Uuid,Path)), request_body=CreateMcpConnection, responses((status=201, body=McpConnectionView), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody), (status=409, body=crate::error::ErrorBody), (status=422, body=crate::error::ErrorBody)))]
async fn create_mcp_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath(space_id): ApiPath<Uuid>,
    ApiJson(body): ApiJson<CreateMcpConnection>,
) -> AppResult<(StatusCode, Json<McpConnectionView>)> {
    authorization::authorize_organization(&s.pool, &user.uid, space_id, Permission::Manage).await?;
    validate(
        &s,
        space_id,
        &body.display_name,
        &body.description,
        &body.configuration,
    )?;
    if !crate::domain::valid_logical_name(&body.logical_name) {
        return Err(AppError::Unprocessable("Invalid logical name.".into()));
    }
    let id = Uuid::new_v4();
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(space_id),
        Permission::Manage,
    )
    .await?;
    let count: i64 = sqlx::query_scalar("select count(*) from mcp_connection where space_id=$1")
        .bind(space_id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= 64 {
        return Err(AppError::Conflict("MCP connection limit reached.".into()));
    }
    let inserted=sqlx::query("insert into mcp_connection(id,logical_name,display_name,description,configuration,updated_by,space_id) values($1,$2,$3,$4,$5,$6,$7) on conflict(space_id,logical_name) do nothing")
        .bind(id).bind(body.logical_name).bind(body.display_name.trim()).bind(body.description)
        .bind(sqlx::types::Json(body.configuration)).bind(&user.uid).bind(space_id).execute(&mut *tx).await?;
    if inserted.rows_affected() != 1 {
        return Err(AppError::Conflict(
            "MCP logical name already exists.".into(),
        ));
    }
    let c = store::get(&mut *tx, space_id, id).await?;
    store::update_offer(&mut tx, &c).await?;
    tx.commit().await?;
    audit(&user.uid, &c, "created");
    Ok((StatusCode::CREATED, Json(view(&s, c).await?)))
}

#[utoipa::path(put, path="/spaces/{space_id}/mcp-connections/{id}", params(("space_id"=Uuid,Path), ("id"=Uuid,Path)), request_body=UpdateMcpConnection, responses((status=200, body=McpConnectionView), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody), (status=409, body=crate::error::ErrorBody), (status=422, body=crate::error::ErrorBody)))]
async fn update_mcp_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<UpdateMcpConnection>,
) -> AppResult<Json<McpConnectionView>> {
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(space_id),
        Permission::Manage,
    )
    .await?;
    let current = store::get(&mut *tx, space_id, id).await?;
    if current.revision != body.expected_revision {
        return Err(conflict());
    }
    // Withdrawal must remain possible after provisioning changes. It cannot change
    // the technical configuration or bypass the normal checks for activation.
    if !body.enabled && body.configuration == current.configuration.0 {
        validate_metadata(&body.display_name, &body.description)?;
    } else {
        validate(
            &s,
            space_id,
            &body.display_name,
            &body.description,
            &body.configuration,
        )?;
    }
    if body.configuration != current.configuration.0 {
        super::oauth::invalidate(&mut tx, id).await?;
    }
    // A metadata/activation edit preserves a successful technical observation.
    // A destination/authentication edit discards it and requires testing and explicit
    // publication again.
    sqlx::query(
        "delete from mcp_connection_observation o using mcp_connection c
        where c.id=o.connection_id and c.id=$1 and c.configuration<>$2",
    )
    .bind(id)
    .bind(sqlx::types::Json(&body.configuration))
    .execute(&mut *tx)
    .await?;
    let changed=sqlx::query("update mcp_connection set display_name=$3,description=$4,
        published_revision=case when configuration=$5 and published_revision=revision then revision+1 else published_revision end,
        configuration_id=case when configuration=$5 then configuration_id else gen_random_uuid() end,
        configuration=$5,enabled=$6,revision=revision+1,updated_by=$7,updated_at=clock_timestamp()
        where id=$1 and revision=$2")
        .bind(id).bind(body.expected_revision).bind(body.display_name.trim()).bind(body.description)
        .bind(sqlx::types::Json(body.configuration)).bind(body.enabled).bind(&user.uid).execute(&mut *tx).await?;
    if changed.rows_affected() != 1 {
        return Err(conflict());
    }
    let c = store::get(&mut *tx, space_id, id).await?;
    store::update_offer(&mut tx, &c).await?;
    tx.commit().await?;
    audit(&user.uid, &c, "updated");
    Ok(Json(view(&s, c).await?))
}

#[utoipa::path(post, path="/spaces/{space_id}/mcp-connections/{id}/test", params(("space_id"=Uuid,Path), ("id"=Uuid,Path)), request_body=McpRevision, responses((status=200, body=McpConnectionView), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody), (status=409, body=crate::error::ErrorBody)))]
async fn test_mcp_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<McpRevision>,
) -> AppResult<Json<McpConnectionView>> {
    let token = Uuid::new_v4();
    let (mut claim, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(space_id),
        Permission::Manage,
    )
    .await?;
    let c = store::get(&mut *claim, space_id, id).await?;
    let claimed = sqlx::query(
        "insert into mcp_connection_observation(connection_id,refresh_token)
        select id,$3 from mcp_connection where id=$1 and revision=$2
        on conflict(connection_id) do update set refresh_token=excluded.refresh_token",
    )
    .bind(id)
    .bind(body.expected_revision)
    .bind(token)
    .execute(&mut *claim)
    .await?;
    if claimed.rows_affected() != 1 {
        return Err(conflict());
    }
    claim.commit().await?;
    // No SQL transaction, connection or durable lock during MCP negotiation/listing.
    let observation = if matches!(
        c.configuration.authentication,
        super::McpAuthentication::Oauth { .. }
    ) {
        match super::oauth::access_token(&s, &c, &user.uid, None, None).await {
            Ok((token, _)) => {
                discovery::discover_with_token(
                    space_id,
                    &c.configuration,
                    &s.agent_catalog.mcp_credentials,
                    Some(token),
                )
                .await
            }
            Err(_) => Err("oauth_connection_required"),
        }
    } else {
        discovery::discover(space_id, &c.configuration, &s.agent_catalog.mcp_credentials).await
    };
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(space_id),
        Permission::Manage,
    )
    .await?;
    let (state, error, tools) = match observation {
        Ok(tools) => ("available", None, Some(sqlx::types::Json(tools))),
        Err(code) => ("unavailable", Some(code), None),
    };
    let observed=sqlx::query("update mcp_connection_observation o set state=$4,error_code=$5,
        observed_tools=coalesce($6,o.observed_tools),checked_at=clock_timestamp(),observed_by=$7,
        last_success_at=case when $4='available' then clock_timestamp() else o.last_success_at end,refresh_token=null
        from mcp_connection c where c.id=o.connection_id and o.connection_id=$1 and c.revision=$2 and o.refresh_token=$3")
        .bind(id).bind(body.expected_revision).bind(token).bind(state).bind(error).bind(tools).bind(&user.uid)
        .execute(&mut *tx).await?;
    if observed.rows_affected() != 1 {
        return Err(conflict());
    }
    let c = store::get(&mut *tx, space_id, id).await?;
    store::update_offer(&mut tx, &c).await?;
    tx.commit().await?;
    audit(&user.uid, &c, "observed");
    Ok(Json(view(&s, c).await?))
}

#[utoipa::path(post, path="/spaces/{space_id}/mcp-connections/{id}/publish", params(("space_id"=Uuid,Path), ("id"=Uuid,Path)), request_body=McpPublication, responses((status=200, body=McpConnectionView), (status=401, body=crate::error::ErrorBody), (status=403, body=crate::error::ErrorBody), (status=404, body=crate::error::ErrorBody), (status=409, body=crate::error::ErrorBody)))]
async fn publish_mcp_connection(
    State(s): State<AppState>,
    AdmittedUser(user): AdmittedUser,
    ApiPath((space_id, id)): ApiPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<McpPublication>,
) -> AppResult<Json<McpConnectionView>> {
    let (mut tx, _) = spaces::governance_mutation(
        &s.pool,
        &user.uid,
        spaces::MutationTarget::Organization(space_id),
        Permission::Manage,
    )
    .await?;
    store::get(&mut *tx, space_id, id).await?;
    let published=sqlx::query("update mcp_connection c set published_tools=o.observed_tools,published_revision=c.revision+1,
        revision=c.revision+1,updated_by=$3,updated_at=clock_timestamp()
        from mcp_connection_observation o where o.connection_id=c.id and c.id=$1 and c.revision=$2
        and o.state='available' and jsonb_array_length(o.observed_tools)>0 and o.checked_at=$4")
        .bind(id).bind(body.expected_revision).bind(&user.uid).bind(body.expected_checked_at).execute(&mut *tx).await?;
    if published.rows_affected() != 1 {
        return Err(conflict());
    }
    let c = store::get(&mut *tx, space_id, id).await?;
    store::update_offer(&mut tx, &c).await?;
    tx.commit().await?;
    audit(&user.uid, &c, "published");
    Ok(Json(view(&s, c).await?))
}
