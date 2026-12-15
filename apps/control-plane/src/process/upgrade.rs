// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Stored processes written with phase gates take their checkpoints out of the phases
//! (`fred_business_process::process::upgrade_gates`): team drafts, published versions,
//! and each project's applied and draft copies, whose decisions move to the new
//! checkpoints. Schema initialization runs it after the migrations, in one
//! transaction; a text without a gate is left as it is, so a second run changes
//! nothing. The rewrite is Rust rather than SQL because it restructures YAML while
//! keeping its comments, which the domain library's editor already does.

use std::collections::HashMap;

use fred_business_process::process::{self as bp, GateDecision};
use sqlx::{PgConnection, PgPool, types::Json as SqlJson};
use uuid::Uuid;

/// A cheap first filter: only these texts are read as YAML. A gate may open its item.
const HAS_GATE: &str = r"(^|\n)[ \t]*(-[ \t]+)?gate:";

pub async fn upgrade_gates(pool: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    // As in the migrations: a lock held elsewhere fails the start instead of hanging it.
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    let drafts: Vec<(Uuid, String)> =
        sqlx::query_as("select id, draft_yaml from process_definition where draft_yaml ~ $1")
            .bind(HAS_GATE)
            .fetch_all(&mut *tx)
            .await?;
    for (id, yaml) in drafts {
        if let Some(upgraded) = bp::upgrade_gates(&yaml) {
            // A new revision: an editor still open on the gate text cannot save it back.
            sqlx::query(
                "update process_definition set draft_yaml = $2, draft_revision = draft_revision + 1
                    where id = $1",
            )
            .bind(id)
            .bind(upgraded.yaml)
            .execute(&mut *tx)
            .await?;
        }
    }
    let versions: Vec<(Uuid, i32, String)> =
        sqlx::query_as("select definition_id, version, yaml from process_version where yaml ~ $1")
            .bind(HAS_GATE)
            .fetch_all(&mut *tx)
            .await?;
    let versions: Vec<_> = versions
        .into_iter()
        .filter_map(|(id, version, yaml)| Some((id, version, bp::upgrade_gates(&yaml)?.yaml)))
        .collect();
    if !versions.is_empty() {
        // A published version keeps its meaning; only its shape changes, once, here.
        sqlx::query("alter table process_version disable trigger process_version_immutable")
            .execute(&mut *tx)
            .await?;
        for (id, version, yaml) in versions {
            sqlx::query(
                "update process_version set yaml = $3 where definition_id = $1 and version = $2",
            )
            .bind(id)
            .bind(version)
            .bind(yaml)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("alter table process_version enable trigger process_version_immutable")
            .execute(&mut *tx)
            .await?;
    }
    let instances: Vec<(Uuid, String, String, SqlJson<serde_json::Value>)> = sqlx::query_as(
        "select space_id, applied_yaml, draft_yaml, state from process_instance
            where applied_yaml ~ $1 or draft_yaml ~ $1",
    )
    .bind(HAS_GATE)
    .fetch_all(&mut *tx)
    .await?;
    for (space, applied, draft, state) in instances {
        let applied_upgraded = bp::upgrade_gates(&applied);
        let applied_changed = applied_upgraded.is_some();
        let (applied, state) = match applied_upgraded {
            Some(upgraded) => {
                let decisions = gate_decisions(&mut tx, space, &upgraded.moved).await?;
                let state = bp::upgrade_gate_state(&state.0, &upgraded.moved, |phase| {
                    decisions[phase].clone()
                });
                (upgraded.yaml, state)
            }
            None => (applied, state.0),
        };
        let draft_upgraded = bp::upgrade_gates(&draft);
        let draft_changed = draft_upgraded.is_some();
        let draft = draft_upgraded.map_or(draft, |upgraded| upgraded.yaml);
        // New revisions for what changed: a page still open on the old shape reloads.
        sqlx::query(
            "update process_instance set applied_yaml = $2, draft_yaml = $3, state = $4,
                    applied_revision = applied_revision + $5::int,
                    state_revision = state_revision + $5::int,
                    draft_revision = draft_revision + $6::int
                where space_id = $1",
        )
        .bind(space)
        .bind(applied)
        .bind(draft)
        .bind(SqlJson(state))
        .bind(i32::from(applied_changed))
        .bind(i32::from(draft_changed))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

/// The last decision the journal holds for each gated phase: who took it, the day in
/// the follow-up time zone and the comment; else the instance's author and last change.
async fn gate_decisions(
    conn: &mut PgConnection,
    space: Uuid,
    moved: &[bp::MovedGate],
) -> Result<HashMap<String, GateDecision>, sqlx::Error> {
    let mut found = HashMap::new();
    for gate in moved {
        let (recorded_by, decided_on, comment): (String, String, Option<String>) = sqlx::query_as(
            "select actor, day, comment from (
                    select 0 as rank, at, actor,
                        to_char(at at time zone 'Europe/Paris', 'YYYY-MM-DD') as day, comment
                    from process_event where space_id = $1 and target = $2
                        and kind in ('phase_validated', 'phase_go', 'phase_no_go', 'phase_skipped')
                    union all
                    select 1, updated_at, created_by,
                        to_char(updated_at at time zone 'Europe/Paris', 'YYYY-MM-DD'), null
                    from process_instance where space_id = $1) decided
                 order by rank, at desc limit 1",
        )
        .bind(space)
        .bind(&gate.phase)
        .fetch_one(&mut *conn)
        .await?;
        found.insert(
            gate.phase.clone(),
            GateDecision {
                recorded_by,
                decided_on,
                comment,
            },
        );
    }
    Ok(found)
}
