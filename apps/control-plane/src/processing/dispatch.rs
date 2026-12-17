// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! SQL is the delivery outbox. No Temporal RPC runs in an admission transaction.
use super::{config::ProcessingConfig, models::Stage};
use anyhow::{Context, Result};
use chrono::DateTime;
use chrono::Utc;
use futures::{StreamExt, TryStreamExt, stream};
use sqlx::{PgPool, postgres::PgListener, types::Json};
use std::time::Duration;
use temporalio_client::{
    Client, ClientOptions, ConnectionOptions, Url,
    grpc::WorkflowService,
    tonic::{Code, Request},
};
use temporalio_common::protos::temporal::api::{
    common::v1::{Payload, Payloads, WorkflowExecution, WorkflowType},
    taskqueue::v1::TaskQueue,
    workflowservice::v1::{
        DescribeNamespaceRequest, DescribeWorkflowExecutionRequest,
        RequestCancelWorkflowExecutionRequest, StartWorkflowExecutionRequest,
    },
};
use uuid::Uuid;

/// The outbox fields of a request; its submission is forwarded unread.
#[derive(sqlx::FromRow)]
struct Delivery {
    id: Uuid,
    stage: Stage,
    created_at: DateTime<Utc>,
    workflow_id: String,
    submission: Json<serde_json::Value>,
    run_id: Option<String>,
    first_dispatch_at: Option<DateTime<Utc>>,
    delivered_at: Option<DateTime<Utc>>,
    deadline_at: DateTime<Utc>,
}

/// Admission notifies this channel in its transaction; Postgres delivers it only on commit.
pub const WAKE_CHANNEL: &str = "document_processing_due";
/// Bounded Temporal RPCs in flight per tick.
const DISPATCH_CONCURRENCY: usize = 16;
/// Running work is described again at this cadence; KF callbacks and deadlines settle it first.
const RECONCILE_INTERVAL: Duration = Duration::from_secs(120);
/// An uncertain delivery is retried after this delay, reconciled by workflow identity.
const RETRY_DELAY: Duration = Duration::from_secs(15);
/// An inclusion command whose runs keep failing is delivered again at most this late.
const MAX_RETRY_DELAY: Duration = Duration::from_secs(1800);

async fn connect(config: &ProcessingConfig) -> Result<Client> {
    connect_temporal(&config.temporal, config.limits.queue_seconds).await
}

pub(crate) async fn connect_temporal(
    config: &crate::lifecycle::policy::TemporalConfig,
    horizon: u32,
) -> Result<Client> {
    let mut client = tokio::time::timeout(
        Duration::from_secs(config.connect_timeout_seconds),
        Client::connect(
            ConnectionOptions::new(Url::parse(&format!("http://{}", config.host))?)
                .identity("control-plane-processing")
                .build(),
            ClientOptions::new(&config.namespace).build(),
        ),
    )
    .await
    .context("processing Temporal connection timeout")?
    .map_err(|_| anyhow::anyhow!("processing Temporal unavailable"))?;
    let namespace = tokio::time::timeout(
        Duration::from_secs(config.rpc_timeout_seconds),
        client.describe_namespace(Request::new(DescribeNamespaceRequest {
            namespace: config.namespace.clone(),
            ..Default::default()
        })),
    )
    .await??
    .into_inner();
    let retention = namespace
        .config
        .and_then(|c| c.workflow_execution_retention_ttl)
        .map(|d| d.seconds)
        .unwrap_or(0);
    anyhow::ensure!(
        retention > horizon as i64,
        "Temporal retention must exceed the processing admission horizon"
    );
    Ok(client)
}

/// Fail intents past their queue horizon or execution deadline.
pub async fn expire(pool: &PgPool, config: &ProcessingConfig) -> Result<()> {
    sqlx::query("update document_processing set status='failed',error_code=case when stage='queued' then 'delivery_unknown' else 'deadline_exceeded' end,completed_at=clock_timestamp(),revision=revision+1 where status in ('pending','running') and (deadline_at<=clock_timestamp() or (stage='queued' and created_at+make_interval(secs=>$1)<=clock_timestamp()))")
        .bind(config.limits.queue_seconds as f64).execute(pool).await?;
    // Temporal ends a workflow at its run's deadline: no cancellation is left to ask.
    sqlx::query("update document_processing set cancel_due_at=null where cancel_due_at is not null and deadline_at<=clock_timestamp()")
        .execute(pool).await?;
    super::reindex::expire(pool).await?;
    Ok(())
}
/// Lease one bounded batch with SKIP LOCKED, never-delivered intents first, release all SQL
/// locks, then settle it with bounded concurrent RPCs. Returns the number of leased rows.
pub async fn tick(pool: &PgPool, config: &ProcessingConfig, client: &Client) -> Result<usize> {
    expire(pool, config).await?;
    let owner = Uuid::new_v4();
    let rows:Vec<Delivery>=sqlx::query_as("with candidates as (select id from document_processing where status in ('pending','running') and delivery_due_at<=clock_timestamp() and (dispatch_until is null or dispatch_until<clock_timestamp()) order by first_dispatch_at is not null,delivery_due_at,id for update skip locked limit $1) update document_processing p set dispatch_owner=$2,dispatch_until=clock_timestamp()+make_interval(secs=>$3),first_dispatch_at=coalesce(first_dispatch_at,clock_timestamp()),delivery_attempts=delivery_attempts+1 from candidates c where p.id=c.id returning p.id,p.stage,p.created_at,p.workflow_id,p.submission,p.run_id,p.first_dispatch_at,p.delivered_at,p.deadline_at")
        .bind(config.limits.batch as i64).bind(owner).bind((config.temporal.rpc_timeout_seconds*config.limits.batch as u64+30) as f64).fetch_all(pool).await?;
    let leased = rows.len();
    stream::iter(rows.into_iter().map(Ok::<_, anyhow::Error>))
        .try_for_each_concurrent(DISPATCH_CONCURRENCY, |row| {
            settle(pool, config, client.clone(), owner, row)
        })
        .await?;
    Ok(leased)
}
async fn settle(
    pool: &PgPool,
    config: &ProcessingConfig,
    mut client: Client,
    owner: Uuid,
    row: Delivery,
) -> Result<()> {
    let result = tokio::time::timeout(
        Duration::from_secs(config.temporal.rpc_timeout_seconds),
        deliver(&mut client, config, &row),
    )
    .await;
    match result {
        Ok(Ok((run_id, closed))) => {
            // A closed workflow with no committed result cannot be silently restarted.
            sqlx::query("update document_processing set run_id=$3,delivered_at=coalesce(delivered_at,clock_timestamp()),dispatch_until=null,delivery_due_at=clock_timestamp()+make_interval(secs=>$5),status=case when $4 then 'failed' else status end,error_code=case when $4 then coalesce(error_code,'worker_failed') else error_code end,completed_at=case when $4 then clock_timestamp() else completed_at end,revision=revision+case when $4 then 1 else 0 end where id=$1 and dispatch_owner=$2 and status in ('pending','running')")
                .bind(row.id).bind(owner).bind(run_id).bind(closed).bind(RECONCILE_INTERVAL.as_secs_f64()).execute(pool).await?;
        }
        _ => {
            sqlx::query("update document_processing set dispatch_until=null,delivery_due_at=clock_timestamp()+make_interval(secs=>$3) where id=$1 and dispatch_owner=$2")
                .bind(row.id).bind(owner).bind(RETRY_DELAY.as_secs_f64()).execute(pool).await?;
            tracing::warn!(operation_id=%row.id,error_code="temporal_delivery_uncertain","Processing delivery will be reconciled");
        }
    }
    Ok(())
}
/// Repeat bounded ticks while each one leases a full batch.
async fn drain(pool: &PgPool, config: &ProcessingConfig, client: &Client) -> Result<()> {
    dispatch_reindexes(pool, config, client).await?;
    cancel_superseded(pool, config, client).await?;
    while tick(pool, config, client).await? == config.limits.batch as usize {}
    Ok(())
}

/// A run a new version superseded, whose workflow is still to be cancelled.
#[derive(sqlx::FromRow)]
struct Cancellation {
    id: Uuid,
    workflow_id: String,
}

/// Asks Temporal to cancel the workflows of runs new versions superseded, one bounded
/// batch per drain. Their outcome is already final in SQL and their writes and claims are
/// refused, so this only frees the worker sooner. A run still being delivered waits for
/// its delivery lease; a workflow Temporal no longer runs needs nothing more; any other
/// answer is asked again later, until the run's deadline ends the workflow (`expire`).
async fn cancel_superseded(
    pool: &PgPool,
    config: &ProcessingConfig,
    client: &Client,
) -> Result<()> {
    let rows: Vec<Cancellation> = sqlx::query_as(
        "with due as (
           select id from document_processing
           where cancel_due_at<=now() and (dispatch_until is null or dispatch_until<now())
           order by cancel_due_at,id limit $1 for update skip locked
         )
         update document_processing p set cancel_due_at=clock_timestamp()+make_interval(secs=>$2)
         from due where p.id=due.id returning p.id,p.workflow_id",
    )
    .bind(i64::from(config.limits.batch))
    .bind(RETRY_DELAY.as_secs_f64())
    .fetch_all(pool)
    .await?;
    stream::iter(rows.into_iter().map(Ok::<_, anyhow::Error>))
        .try_for_each_concurrent(DISPATCH_CONCURRENCY, |row| async move {
            let request = RequestCancelWorkflowExecutionRequest {
                namespace: config.temporal.namespace.clone(),
                workflow_execution: Some(WorkflowExecution {
                    workflow_id: row.workflow_id,
                    run_id: String::new(),
                }),
                identity: "control-plane".into(),
                request_id: row.id.to_string(),
                reason: "superseded by a new version of the document".into(),
                ..Default::default()
            };
            let answered = tokio::time::timeout(
                Duration::from_secs(config.temporal.rpc_timeout_seconds),
                client
                    .clone()
                    .request_cancel_workflow_execution(Request::new(request)),
            )
            .await;
            match answered {
                Ok(Ok(_)) => {}
                Ok(Err(e)) if e.code() == Code::NotFound => {}
                _ => {
                    tracing::warn!(operation_id=%row.id, error_code="temporal_cancel_uncertain",
                        "Superseded processing cancellation will be asked again");
                    return Ok(());
                }
            }
            sqlx::query("update document_processing set cancel_due_at=null where id=$1")
                .bind(row.id)
                .execute(pool)
                .await?;
            tracing::info!(operation_id=%row.id, outcome="cancelled",
                "Superseded processing workflow cancellation requested");
            Ok(())
        })
        .await
}

#[derive(sqlx::FromRow)]
struct ReindexDelivery {
    id: Uuid,
    execution_id: Uuid,
    status: String,
    deadline_at: DateTime<Utc>,
}

async fn dispatch_reindexes(
    pool: &PgPool,
    config: &ProcessingConfig,
    client: &Client,
) -> Result<()> {
    let rows: Vec<ReindexDelivery> = sqlx::query_as(
        "with due as (
           select id from organization_vector_reindex
           where status in ('pending','running') and dispatch_after<=now() and deadline_at>now()
           order by dispatch_after,id limit $1 for update skip locked
         )
         update organization_vector_reindex r
           set dispatch_after=clock_timestamp()+make_interval(secs=>$2)
         from due where r.id=due.id returning r.id,r.execution_id,r.status,r.deadline_at",
    )
    .bind(i64::from(config.limits.batch))
    .bind(RECONCILE_INTERVAL.as_secs_f64())
    .fetch_all(pool)
    .await?;
    stream::iter(rows.into_iter().map(Ok::<_, anyhow::Error>))
        .try_for_each_concurrent(DISPATCH_CONCURRENCY, |row| async move {
            let workflow_id = format!("manager-vector-reindex-{}-{}", row.id, row.execution_id);
            // Only identities travel in Temporal history. The authorized worker
            // claims the model binding from Control Plane inside each activity.
            let submission = serde_json::json!({"id":row.id,"execution_id":row.execution_id});
            let result = tokio::time::timeout(
                Duration::from_secs(config.temporal.rpc_timeout_seconds),
                deliver_workflow(
                    &mut client.clone(),
                    &config.temporal,
                    WorkflowDelivery {
                        id: row.execution_id,
                        workflow_id: &workflow_id,
                        run_id: None, // Resolve the latest run after Continue-As-New.
                        task_queue: &config.temporal.task_queue,
                        workflow_type: "ReindexCorpus",
                        submission: &submission,
                        deadline_at: row.deadline_at,
                        may_start: row.status == "pending",
                        describe_first: true,
                    },
                ),
            )
            .await;
            match result {
                Ok(Ok((_, true))) => {
                    sqlx::query(
                        "update organization_vector_reindex set status='failed',error_code='worker_failed',
                           completed_at=clock_timestamp(),lease=null,lease_until=null
                         where id=$1 and execution_id=$2 and status in ('pending','running')",
                    )
                    .bind(row.id)
                    .bind(row.execution_id)
                    .execute(pool)
                    .await?;
                }
                Ok(Ok((_, false))) => {}
                _ => {
                    sqlx::query(
                        "update organization_vector_reindex
                         set dispatch_after=clock_timestamp()+make_interval(secs=>$3)
                         where id=$1 and execution_id=$2 and status in ('pending','running')",
                    )
                    .bind(row.id)
                    .bind(row.execution_id)
                    .bind(RETRY_DELAY.as_secs_f64())
                    .execute(pool)
                    .await?;
                    tracing::warn!(operation_id=%row.id, "Corpus reconstruction delivery will retry");
                }
            }
            Ok(())
        })
        .await
}
async fn deliver(
    client: &mut Client,
    config: &ProcessingConfig,
    row: &Delivery,
) -> Result<(String, bool)> {
    deliver_workflow(
        client,
        &config.temporal,
        WorkflowDelivery {
            id: row.id,
            workflow_id: &row.workflow_id,
            run_id: row.run_id.as_deref(),
            task_queue: &config.temporal.task_queue,
            workflow_type: "ProcessPush",
            submission: &row.submission.0,
            deadline_at: row.deadline_at,
            may_start: row.delivered_at.is_none()
                && row.stage == Stage::Queued
                && row.created_at + chrono::Duration::seconds(config.limits.queue_seconds as i64)
                    > Utc::now(),
            describe_first: row.first_dispatch_at.is_some() || row.run_id.is_some(),
        },
    )
    .await
}

/// Shared Temporal transport, not a job store: each domain owns admission,
/// SQL leases, deadlines, callbacks and reconciliation of its own rows.
pub(crate) struct WorkflowDelivery<'a> {
    pub id: Uuid,
    pub workflow_id: &'a str,
    pub run_id: Option<&'a str>,
    pub task_queue: &'a str,
    pub workflow_type: &'a str,
    pub submission: &'a serde_json::Value,
    pub deadline_at: DateTime<Utc>,
    pub may_start: bool,
    pub describe_first: bool,
}

pub(crate) async fn deliver_workflow(
    client: &mut Client,
    config: &crate::lifecycle::policy::TemporalConfig,
    row: WorkflowDelivery<'_>,
) -> Result<(String, bool)> {
    if row.describe_first {
        match describe(client, config, row.workflow_id, row.run_id).await {
            Ok(result) => return Ok(result),
            Err(error) if error.code() == Code::NotFound && row.may_start => {}
            Err(_) => anyhow::bail!("workflow history unavailable"),
        }
    }
    anyhow::ensure!(
        row.may_start && row.deadline_at > Utc::now(),
        "workflow admission expired"
    );
    let payload = Payload {
        metadata: [("encoding".into(), b"json/plain".to_vec())].into(),
        data: serde_json::to_vec(row.submission)?,
        ..Default::default()
    };
    let request = StartWorkflowExecutionRequest {
        namespace: config.namespace.clone(),
        workflow_id: row.workflow_id.into(),
        workflow_type: Some(WorkflowType {
            name: row.workflow_type.into(),
        }),
        task_queue: Some(TaskQueue {
            name: row.task_queue.into(),
            ..Default::default()
        }),
        input: Some(Payloads {
            payloads: vec![payload],
        }),
        identity: "control-plane".into(),
        request_id: row.id.to_string(),
        workflow_id_reuse_policy: 3,
        workflow_id_conflict_policy: 1,
        workflow_execution_timeout: Some(
            Duration::from_secs((row.deadline_at - Utc::now()).num_seconds().max(1) as u64)
                .try_into()?,
        ),
        ..Default::default()
    };
    match client.start_workflow_execution(Request::new(request)).await {
        Ok(reply) => Ok((reply.into_inner().run_id, false)),
        Err(e) if e.code() == Code::AlreadyExists => {
            describe(client, config, row.workflow_id, row.run_id)
                .await
                .map_err(Into::into)
        }
        Err(_) => anyhow::bail!("workflow start uncertain"),
    }
}
/// The run of `workflow_id` (its latest without `run_id`), and whether it closed.
async fn describe(
    client: &mut Client,
    config: &crate::lifecycle::policy::TemporalConfig,
    workflow_id: &str,
    run_id: Option<&str>,
) -> std::result::Result<(String, bool), temporalio_client::tonic::Status> {
    let result = client
        .describe_workflow_execution(Request::new(DescribeWorkflowExecutionRequest {
            namespace: config.namespace.clone(),
            execution: Some(WorkflowExecution {
                workflow_id: workflow_id.into(),
                run_id: run_id.unwrap_or_default().into(),
            }),
        }))
        .await?
        .into_inner();
    let info = result
        .workflow_execution_info
        .ok_or_else(|| temporalio_client::tonic::Status::data_loss("missing execution"))?;
    let execution = info
        .execution
        .ok_or_else(|| temporalio_client::tonic::Status::data_loss("missing identity"))?;
    Ok((execution.run_id, info.status != 1))
}
async fn listen(pool: &PgPool) -> Option<PgListener> {
    let listener = async {
        let mut listener = PgListener::connect_with(pool).await?;
        listener.listen(WAKE_CHANNEL).await?;
        Ok::<_, sqlx::Error>(listener)
    }
    .await;
    if listener.is_err() {
        tracing::warn!(
            error_code = "processing_wake_unavailable",
            "Processing dispatcher polls until its wake-up listener reconnects"
        );
    }
    listener.ok()
}
async fn notified(listener: &mut Option<PgListener>) -> sqlx::Result<()> {
    match listener {
        Some(listener) => listener.recv().await.map(drop),
        None => std::future::pending().await,
    }
}
/// Polling stays the safety net for notifications lost while no listener was connected.
/// Cancelling `recv` when the tick wins is harmless: that tick drains every committed intent.
async fn wake(interval: &mut tokio::time::Interval, listener: &mut Option<PgListener>) {
    let event = tokio::select! {
        _ = interval.tick() => None,
        result = notified(listener) => Some(result),
    };
    match event {
        // A burst of admissions wakes one drain.
        Some(Ok(())) => {
            if let Some(listener) = listener.as_mut() {
                while listener.next_buffered().is_some() {}
            }
        }
        Some(Err(_)) => {
            tracing::warn!(
                error_code = "processing_wake_unavailable",
                "Processing dispatcher lost its wake-up listener; polling continues"
            );
            *listener = None;
        }
        None => {}
    }
}
pub async fn run(pool: PgPool, config: ProcessingConfig) {
    let mut interval = tokio::time::interval(Duration::from_secs(config.limits.poll_seconds));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut client = None;
    let mut listener = None;
    let mut retrievals = Retrievals::default();
    loop {
        // Listening precedes the first immediate tick, so no commit falls between them.
        if listener.is_none() {
            listener = listen(&pool).await;
        }
        wake(&mut interval, &mut listener).await;
        // Disabling admission still drains and reconciles previously accepted work.
        if client.is_none() {
            client = connect(&config).await.ok();
        }
        if let Some(c) = client.as_ref() {
            if drain(&pool, &config, c).await.is_err() {
                client = None;
                tracing::warn!(
                    error_code = "processing_dispatch_retry",
                    "Processing dispatcher will reconnect"
                );
            } else if retrievals.deliver(&pool, &config, c).await.is_err() {
                // Temporal outcomes are settled per command: this is the database.
                tracing::warn!(
                    error_code = "retrieval_dispatch_retry",
                    "Search inclusion commands will be read again"
                );
            }
        } else {
            // Expire queued work even during an extended Temporal outage.
            let _ = expire(&pool, &config).await;
            tracing::warn!(
                error_code = "temporal_unavailable",
                "Processing dispatcher will reconnect"
            );
        }
    }
}

/// A document retains its inclusion command until it ends, so the command is its own
/// outbox, which `Retrievals` delivers until then. The workflow id is the operation, and
/// SQL fences the writer, so a redelivery never launches a second writer.
pub async fn deliver_retrieval(
    config: &ProcessingConfig,
    installation: Uuid,
    document: Uuid,
    operation: Uuid,
) -> Result<()> {
    let mut client = connect(config).await?;
    retrieval(&mut client, config, installation, document, operation)
        .await
        .map(drop)
}

/// Starts the command's workflow unless a run of it is under way. A run that closed with
/// the command unconfirmed failed without abandoning it (an outage or a crash): a new run
/// replaces it, and the result says so. A command the worker can never apply ends when
/// it abandons it, not here.
async fn retrieval(
    client: &mut Client,
    config: &ProcessingConfig,
    installation: Uuid,
    document: Uuid,
    operation: Uuid,
) -> Result<bool> {
    let workflow_id = format!("manager-retrievable-{installation}-{operation}");
    let rpc = Duration::from_secs(config.temporal.rpc_timeout_seconds);
    let replaced =
        match tokio::time::timeout(rpc, describe(client, &config.temporal, &workflow_id, None))
            .await?
        {
            Ok((_, false)) => return Ok(false),
            Ok((_, true)) => true,
            Err(e) if e.code() == Code::NotFound => false,
            Err(_) => anyhow::bail!("retrieval workflow history unavailable"),
        };
    let request = StartWorkflowExecutionRequest {
        namespace: config.temporal.namespace.clone(),
        workflow_id,
        workflow_type: Some(WorkflowType {
            name: "SetDocumentRetrievable".into(),
        }),
        task_queue: Some(TaskQueue {
            name: config.temporal.task_queue.clone(),
            ..Default::default()
        }),
        input: Some(Payloads {
            payloads: vec![Payload {
                metadata: [("encoding".into(), b"json/plain".to_vec())].into(),
                data: serde_json::to_vec(
                    &serde_json::json!({"document_id":document,"operation_id":operation}),
                )?,
                ..Default::default()
            }],
        }),
        identity: "control-plane-processing".into(),
        request_id: Uuid::new_v4().to_string(), // A new run replaces one that failed.
        workflow_id_reuse_policy: 2, // ALLOW_DUPLICATE_FAILED_ONLY; SQL fences the writer.
        workflow_id_conflict_policy: 1,
        ..Default::default()
    };
    match tokio::time::timeout(rpc, client.start_workflow_execution(Request::new(request))).await? {
        Ok(_) => Ok(replaced),
        // Another delivery started it meanwhile, or its run completed: nothing to replace.
        Err(e) if e.code() == Code::AlreadyExists => Ok(false),
        Err(_) => anyhow::bail!("retrieval delivery uncertain"),
    }
}

/// When this dispatcher visits each unconfirmed inclusion command again, and how many
/// visits in a row found its run failed or Temporal unreachable. SQL holds the commands,
/// so a restart only visits each once more.
#[derive(Default)]
pub struct Retrievals(std::collections::HashMap<Uuid, Visit>);

struct Visit {
    at: tokio::time::Instant,
    setbacks: u32,
}

impl Retrievals {
    /// Delivers each unconfirmed inclusion command when first seen, then visits it at the
    /// reconcile cadence until it ends: one whose delivery was lost (an outage during a
    /// move or a toggle) is not stranded out of search. A run that keeps failing is
    /// started again later and later. Errs only when SQL cannot be read; Temporal outcomes
    /// are logged once per visit, not per command.
    pub async fn deliver(
        &mut self,
        pool: &PgPool,
        config: &ProcessingConfig,
        client: &Client,
    ) -> Result<()> {
        let commands: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
            "select s.namespace, d.id, d.retrieval_id from document d
             cross join document_storage s where s.singleton and d.retrievable_pending",
        )
        .fetch_all(pool)
        .await?;
        let now = tokio::time::Instant::now();
        let pending: std::collections::HashSet<Uuid> = commands.iter().map(|c| c.2).collect();
        self.0.retain(|operation, _| pending.contains(operation));
        let due: Vec<_> = commands
            .into_iter()
            .filter(|c| self.0.get(&c.2).is_none_or(|visit| visit.at <= now))
            .collect();
        let outcomes: Vec<(Uuid, Result<bool>)> = stream::iter(due)
            .map(|(installation, document, operation)| {
                let mut client = client.clone();
                async move {
                    let outcome =
                        retrieval(&mut client, config, installation, document, operation).await;
                    (operation, outcome)
                }
            })
            .buffer_unordered(DISPATCH_CONCURRENCY)
            .collect()
            .await;
        let (mut replaced, mut uncertain) = (0, 0);
        let mut error = None;
        for (operation, outcome) in outcomes {
            let setbacks = self.0.get(&operation).map_or(0, |visit| visit.setbacks);
            let setbacks = match outcome {
                Ok(false) => 0,
                Ok(true) => {
                    replaced += 1;
                    setbacks + 1
                }
                Err(e) => {
                    uncertain += 1;
                    error = Some(e);
                    setbacks + 1
                }
            };
            let at = now + delay(setbacks);
            self.0.insert(operation, Visit { at, setbacks });
        }
        if replaced > 0 {
            tracing::warn!(
                commands = replaced,
                error_code = "retrieval_run_failed",
                "Search inclusion runs that failed were started again"
            );
        }
        if let Some(error) = error {
            tracing::warn!(commands = uncertain, error = %error,
                error_code = "retrieval_delivery_uncertain", "Search inclusion will be delivered again");
        }
        Ok(())
    }
}

/// The next visit of a command: at the reconcile cadence while its run is under way,
/// else after a delay that doubles with each setback in a row, up to `MAX_RETRY_DELAY`.
fn delay(setbacks: u32) -> Duration {
    match setbacks {
        0 => RECONCILE_INTERVAL,
        n => RETRY_DELAY
            .saturating_mul(1 << (n - 1).min(16))
            .min(MAX_RETRY_DELAY),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failing_inclusion_command_is_delivered_later_and_later() {
        let delays: Vec<u64> = (0..10).map(|n| delay(n).as_secs()).collect();
        assert_eq!(delays, [120, 15, 30, 60, 120, 240, 480, 960, 1800, 1800]);
        assert_eq!(delay(u32::MAX), MAX_RETRY_DELAY);
    }
}
