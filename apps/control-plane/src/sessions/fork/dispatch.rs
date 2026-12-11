// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Drained by the existing preparation dispatcher on its existing pod queues.
use super::{ForkConfirmation, confirm};
use crate::{
    capability_preparation::queue,
    lifecycle::policy::TemporalConfig,
    processing::dispatch::{WorkflowDelivery, deliver_workflow},
};
use anyhow::Result;
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use std::time::Duration;
use temporalio_client::Client;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct Delivery {
    session_id: Uuid,
    attempt_id: Uuid,
    runtime_id: String,
    installation_id: Uuid,
    deadline_at: DateTime<Utc>,
    delivered_at: Option<DateTime<Utc>>,
    run_id: Option<String>,
}

async fn fail(pool: &PgPool, session: Uuid, attempt: Uuid, error: &str) -> Result<()> {
    match confirm(
        pool,
        session,
        ForkConfirmation {
            attempt_id: attempt,
            error: Some(error.into()),
            warnings: vec![],
        },
    )
    .await
    {
        Ok(()) | Err(crate::error::AppError::NotFound | crate::error::AppError::Conflict(_)) => {
            Ok(())
        }
        Err(error) => Err(error.into()),
    }
}

pub(crate) async fn expire(pool: &PgPool) -> Result<()> {
    let rows: Vec<(Uuid,Uuid)> = sqlx::query_as("select s.session_id,s.fork_attempt_id from session_fork_delivery d join session_metadata s using(session_id) join space p on p.id=s.space_id join space o on o.id=p.organization_id where s.fork_state='pending' and s.deletion_id is null and p.deletion_id is null and o.deletion_id is null and d.deadline_at<=clock_timestamp() order by d.deadline_at,s.session_id limit 20")
        .fetch_all(pool).await?;
    for (session, attempt) in rows {
        fail(
            pool,
            session,
            attempt,
            "Conversation preparation deadline exceeded.",
        )
        .await?;
    }
    Ok(())
}

pub(crate) async fn tick(pool: &PgPool, config: &TemporalConfig, client: &Client) -> Result<()> {
    let owner = Uuid::new_v4();
    let rows: Vec<Delivery> = sqlx::query_as("with candidates as (
        select d.session_id from session_fork_delivery d join session_metadata s using(session_id)
        join space p on p.id=s.space_id join space o on o.id=p.organization_id
        where s.fork_state='pending' and s.deletion_id is null and p.deletion_id is null and o.deletion_id is null
        and d.deadline_at>clock_timestamp() and d.due_at<=clock_timestamp()
        and (d.dispatch_until is null or d.dispatch_until<clock_timestamp())
        order by d.due_at,d.session_id limit 20 for update of d skip locked),
        claimed as (update session_fork_delivery d set dispatch_owner=$1,
            dispatch_until=clock_timestamp()+make_interval(secs=>$2)
            from candidates c where d.session_id=c.session_id returning d.*)
        select d.session_id,s.fork_attempt_id attempt_id,s.runtime_id,n.namespace installation_id,
            d.deadline_at,d.delivered_at,d.run_id
        from claimed d join session_metadata s using(session_id) cross join document_storage n where n.singleton")
        .bind(owner).bind((config.rpc_timeout_seconds*20+30) as f64).fetch_all(pool).await?;
    for row in rows {
        let workflow = format!("conversation-fork-{}-{}", row.session_id, row.attempt_id);
        let submission =
            serde_json::json!({"session_id":row.session_id,"attempt_id":row.attempt_id});
        let result = tokio::time::timeout(
            Duration::from_secs(config.rpc_timeout_seconds),
            deliver_workflow(
                &mut client.clone(),
                config,
                WorkflowDelivery {
                    id: row.attempt_id,
                    workflow_id: &workflow,
                    run_id: row.run_id.as_deref(),
                    task_queue: &queue(row.installation_id, &row.runtime_id),
                    workflow_type: "PrepareConversationFork",
                    submission: &submission,
                    deadline_at: row.deadline_at,
                    may_start: row.delivered_at.is_none(),
                    describe_first: true,
                },
            ),
        )
        .await;
        match result {
            Ok(Ok((run, closed))) => {
                sqlx::query("update session_fork_delivery set run_id=$3,delivered_at=coalesce(delivered_at,clock_timestamp()),dispatch_owner=null,dispatch_until=null,due_at=clock_timestamp()+interval '30 seconds' where session_id=$1 and dispatch_owner=$2")
                    .bind(row.session_id).bind(owner).bind(run).execute(pool).await?;
                if closed {
                    fail(
                        pool,
                        row.session_id,
                        row.attempt_id,
                        "Conversation preparation stopped before confirmation.",
                    )
                    .await?;
                }
            }
            _ => {
                sqlx::query("update session_fork_delivery set dispatch_owner=null,dispatch_until=null,due_at=clock_timestamp()+interval '15 seconds' where session_id=$1 and dispatch_owner=$2")
                    .bind(row.session_id).bind(owner).execute(pool).await?;
                tracing::warn!(session_id=%row.session_id, error_code="fork_delivery_uncertain", "Conversation preparation delivery will retry");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    mod database {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/support/database.rs"
        ));
    }

    #[tokio::test]
    #[ignore = "needs disposable Postgres: CONTROL_PLANE_IT_POSTGRES"]
    async fn retired_spaces_do_not_starve_fork_expiration() {
        let pool = database::database().await;
        let retired = Uuid::new_v4();
        let live = Uuid::new_v4();
        for organization in [retired, live] {
            sqlx::query(
                "insert into space(id,kind,name,organization_id) values($1,'organization',$2,$1)",
            )
            .bind(organization)
            .bind(organization.to_string())
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$1,$1,'fixture','fixture','Agent','{}','alice','fixture')")
                .bind(organization).execute(&pool).await.unwrap();
            for _ in 0..if organization == retired { 20 } else { 1 } {
                let session = Uuid::new_v4();
                sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision,fork_source_session_id,fork_source_exchange_id,fork_state,fork_attempt_id) values($1,'alice',$2,$2,$2,'fixture','Agent',1,$3,'reply','pending',$4)")
                    .bind(session).bind(organization).bind(Uuid::new_v4()).bind(Uuid::new_v4()).execute(&pool).await.unwrap();
                sqlx::query("insert into session_fork_delivery(session_id,deadline_at) values($1,clock_timestamp()-make_interval(hours=>$2))")
                    .bind(session).bind(if organization == retired { 2_i32 } else { 1_i32 }).execute(&pool).await.unwrap();
            }
        }
        sqlx::query("insert into deletion(id,target_id,target_kind,organization_id,actor_subject,requested_at,due_at) values($1,$1,'organization',$1,'alice',clock_timestamp(),clock_timestamp()+interval '7 days')")
            .bind(retired).execute(&pool).await.unwrap();
        sqlx::query("update space set deletion_id=$1 where id=$1")
            .bind(retired)
            .execute(&pool)
            .await
            .unwrap();
        expire(&pool).await.unwrap();
        let failed: i64 = sqlx::query_scalar(
            "select count(*) from session_metadata where space_id=$1 and fork_state='failed'",
        )
        .bind(live)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(failed, 1);
        let pending: i64 = sqlx::query_scalar(
            "select count(*) from session_metadata where space_id=$1 and fork_state='pending'",
        )
        .bind(retired)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(pending, 20);
    }
}
