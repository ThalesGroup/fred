// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use super::{Grant, OAuthGrantReference, denied, required, unavailable};
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

const KEY: &str = "MCP_OAUTH_ENCRYPTION_KEY";
#[derive(sqlx::FromRow)]
pub(super) struct Record {
    pub id: Uuid,
    pub encrypted_payload: Option<Vec<u8>>,
}
/// Two typed owners share the lease algorithm, never a generic credential table.
#[derive(Clone, Copy)]
pub(super) enum Owner {
    Resource,
    Workforce,
}
impl Owner {
    fn table(self) -> &'static str {
        match self {
            Self::Resource => "mcp_oauth_grant",
            Self::Workforce => "mcp_oauth_workforce_session",
        }
    }
}
#[derive(Deserialize, Serialize)]
pub(super) struct Pending {
    pub grant_id: Uuid,
    pub workforce_id: Option<Uuid>,
    pub metadata: super::protocol::Metadata,
    pub verifier: String,
    pub nonce: Option<String>,
    pub return_path: String,
}
#[derive(sqlx::FromRow)]
pub(super) struct Callback {
    pub organization_id: Uuid,
    pub connection_id: Uuid,
    pub configuration_id: Uuid,
    pub person: String,
    pub encrypted_payload: Vec<u8>,
}
fn aad(purpose: &str, person: &str, c: &super::super::Connection, id: Uuid) -> Vec<u8> {
    serde_json::to_vec(&(
        purpose,
        person,
        c.space_id,
        c.id,
        c.configuration_id,
        &c.configuration.authentication,
        id,
    ))
    .unwrap_or_default()
}
pub(super) fn resource_aad(person: &str, c: &super::super::Connection, id: Uuid) -> Vec<u8> {
    aad("resource", person, c, id)
}
pub(super) fn workforce_aad(
    person: &str,
    organization: Uuid,
    client: &super::WorkforceClient,
    id: Uuid,
) -> Vec<u8> {
    serde_json::to_vec(&(
        "workforce",
        person,
        organization,
        &client.issuer,
        &client.client_id,
        id,
    ))
    .unwrap_or_default()
}
pub(super) fn seal<T: Serialize>(aad: &[u8], value: &T) -> AppResult<Vec<u8>> {
    crate::credential_cipher::seal(
        KEY,
        aad,
        &serde_json::to_vec(value).map_err(|_| unavailable())?,
    )
    .ok_or_else(unavailable)
}
pub(super) fn open<T: serde::de::DeserializeOwned>(aad: &[u8], bytes: Vec<u8>) -> AppResult<T> {
    let clear = crate::credential_cipher::open(KEY, aad, bytes).ok_or_else(required)?;
    serde_json::from_slice(&clear).map_err(|_| required())
}
pub(super) fn grant(record: &Record, aad: &[u8]) -> AppResult<Option<Grant>> {
    record
        .encrypted_payload
        .clone()
        .map(|bytes| open(aad, bytes))
        .transpose()
}
pub(crate) async fn admit(
    conn: &mut PgConnection,
    c: &super::super::Connection,
    person: &str,
) -> AppResult<Option<OAuthGrantReference>> {
    let id: Option<Uuid>=sqlx::query_scalar("select id from mcp_oauth_grant where connection_id=$1 and person=$2 and configuration_id=$3")
        .bind(c.id).bind(person).bind(c.configuration_id).fetch_optional(conn).await?;
    Ok(id.map(|grant_id| OAuthGrantReference {
        grant_id,
        configuration_id: c.configuration_id,
    }))
}
pub(super) async fn resource(
    pool: &PgPool,
    c: &super::super::Connection,
    person: &str,
    id: Option<Uuid>,
) -> AppResult<Record> {
    sqlx::query_as("select id,encrypted_payload from mcp_oauth_grant where connection_id=$1 and person=$2 and configuration_id=$3 and ($4::uuid is null or id=$4)")
        .bind(c.id).bind(person).bind(c.configuration_id).bind(id).fetch_optional(pool).await?.ok_or_else(required)
}
pub(super) async fn workforce(
    pool: &PgPool,
    organization: Uuid,
    person: &str,
    client: &super::WorkforceClient,
) -> AppResult<Record> {
    sqlx::query_as("select id,encrypted_payload from mcp_oauth_workforce_session where organization_id=$1 and person=$2 and issuer=$3 and client_id=$4")
        .bind(organization).bind(person).bind(&client.issuer).bind(&client.client_id).fetch_optional(pool).await?.ok_or_else(required)
}
pub(super) async fn reserve(
    conn: &mut PgConnection,
    c: &super::super::Connection,
    person: &str,
    workforce: Option<&super::WorkforceClient>,
) -> AppResult<(Uuid, Option<Uuid>)> {
    // Starting/restarting authorization fences older callbacks and admitted refs.
    sqlx::query("delete from mcp_oauth_callback where connection_id=$1 and person=$2")
        .bind(c.id)
        .bind(person)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from mcp_oauth_grant where connection_id=$1 and person=$2")
        .bind(c.id)
        .bind(person)
        .execute(&mut *conn)
        .await?;
    let grant=sqlx::query_scalar("insert into mcp_oauth_grant(organization_id,connection_id,configuration_id,person) values($1,$2,$3,$4) returning id")
        .bind(c.space_id).bind(c.id).bind(c.configuration_id).bind(person).fetch_one(&mut *conn).await?;
    let workforce = if let Some(client) = workforce {
        Some(sqlx::query_scalar("insert into mcp_oauth_workforce_session(organization_id,person,issuer,client_id) values($1,$2,$3,$4) on conflict(organization_id,person,issuer,client_id) do update set issuer=excluded.issuer returning id")
            .bind(c.space_id).bind(person).bind(&client.issuer).bind(&client.client_id).fetch_one(conn).await?)
    } else {
        None
    };
    Ok((grant, workforce))
}
pub(super) async fn save_callback(
    conn: &mut PgConnection,
    c: &super::super::Connection,
    person: &str,
    state_hash: &str,
    pending: &Pending,
) -> AppResult<()> {
    let encrypted = seal(&aad("callback", person, c, Uuid::nil()), pending)?;
    sqlx::query("insert into mcp_oauth_callback(state_hash,organization_id,connection_id,configuration_id,person,encrypted_payload,expires_at) values($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '10 minutes')")
        .bind(state_hash).bind(c.space_id).bind(c.id).bind(c.configuration_id).bind(person).bind(encrypted).execute(conn).await?;
    Ok(())
}
pub(super) async fn consume(pool: &PgPool, state_hash: &str) -> AppResult<Callback> {
    sqlx::query_as("delete from mcp_oauth_callback where state_hash=$1 and expires_at>clock_timestamp() returning organization_id,connection_id,configuration_id,person,encrypted_payload")
        .bind(state_hash).fetch_optional(pool).await?.ok_or_else(denied)
}
pub(super) fn pending(callback: &Callback, c: &super::super::Connection) -> AppResult<Pending> {
    if c.configuration_id != callback.configuration_id {
        return Err(denied());
    }
    open(
        &aad("callback", &callback.person, c, Uuid::nil()),
        callback.encrypted_payload.clone(),
    )
}
pub(super) async fn claim(
    pool: &PgPool,
    owner: Owner,
    id: Uuid,
    payload: Option<&[u8]>,
) -> AppResult<Option<Uuid>> {
    let lease = Uuid::new_v4();
    let query = format!(
        "update {} set lease=$2,lease_until=clock_timestamp()+interval '30 seconds' where id=$1 and encrypted_payload is not distinct from $3 and (lease_until is null or lease_until<clock_timestamp()) returning lease",
        owner.table()
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(query))
        .bind(id)
        .bind(lease)
        .bind(payload)
        .fetch_optional(pool)
        .await?)
}
pub(super) async fn replace(
    conn: &mut PgConnection,
    owner: Owner,
    id: Uuid,
    lease: Option<Uuid>,
    payload: Option<Vec<u8>>,
) -> AppResult<()> {
    let query = format!(
        "update {} set encrypted_payload=$3,lease=null,lease_until=null where id=$1 and ($2::uuid is null or lease=$2)",
        owner.table()
    );
    let changed = sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(id)
        .bind(lease)
        .bind(payload)
        .execute(conn)
        .await?;
    if changed.rows_affected() != 1 {
        return Err(required());
    }
    Ok(())
}
pub(super) async fn release(pool: &PgPool, owner: Owner, id: Uuid, lease: Uuid) -> AppResult<()> {
    let query = format!(
        "update {} set lease=null,lease_until=null where id=$1 and lease=$2",
        owner.table()
    );
    sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(id)
        .bind(lease)
        .execute(pool)
        .await?;
    Ok(())
}
pub(super) async fn disconnect(
    conn: &mut PgConnection,
    c: &super::super::Connection,
    person: &str,
) -> AppResult<()> {
    sqlx::query("delete from mcp_oauth_callback where connection_id=$1 and person=$2")
        .bind(c.id)
        .bind(person)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from mcp_oauth_grant where connection_id=$1 and person=$2")
        .bind(c.id)
        .bind(person)
        .execute(&mut *conn)
        .await?;
    // The workforce session is shared within this organization. Preserve it for
    // other connected resources; disconnect never restores this resource grant.
    sqlx::query("delete from mcp_oauth_workforce_session w where w.organization_id=$1 and w.person=$2 and not exists(select 1 from mcp_oauth_grant g join mcp_connection c on c.id=g.connection_id where g.organization_id=w.organization_id and g.person=w.person and c.configuration#>>'{authentication,flow}'='id_jag')")
        .bind(c.space_id).bind(person).execute(conn).await?;
    Ok(())
}
pub(crate) async fn invalidate(conn: &mut PgConnection, id: Uuid) -> AppResult<()> {
    sqlx::query("delete from mcp_oauth_callback where connection_id=$1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from mcp_oauth_grant where connection_id=$1")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}
/// The identity cache is not an account owner. Call transactionally from a future
/// account-erasure owner; there is no general person-erasure journey today.
pub async fn purge_subject(conn: &mut PgConnection, person: &str) -> AppResult<()> {
    sqlx::query("delete from mcp_oauth_callback where person=$1")
        .bind(person)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from mcp_oauth_grant where person=$1")
        .bind(person)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from mcp_oauth_workforce_session where person=$1")
        .bind(person)
        .execute(conn)
        .await?;
    Ok(())
}
pub(crate) async fn expire(pool: &PgPool, limit: i64) -> AppResult<()> {
    sqlx::query("delete from mcp_oauth_callback where state_hash in(select state_hash from mcp_oauth_callback where expires_at<=clock_timestamp() order by expires_at limit $1 for update skip locked)")
        .bind(limit).execute(pool).await?;
    Ok(())
}
