// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Stored processes follow the current formalism (`fred_business_process::process`
//! upgrades): team drafts, published versions, and each project's applied and draft
//! copies with their state. Schema initialization runs it after the migrations, in one
//! transaction, in three steps:
//! - the `context` of phases and activities becomes their `guidance`, its key renamed
//!   and its text kept (the steps after it read the texts with the current format);
//! - phase gates become checkpoints of their own, and their decisions move to them;
//! - activities lose their `review_by` and the process its `completion.by`; validations
//!   leave the state, which keeps what was done (see `upgrade_review_state`), and each
//!   instance's status is derived again.
//!
//! A text or state already upgraded is left as it is, so a second run changes nothing.
//! The rewrite is Rust rather than SQL because it restructures YAML while keeping its
//! comments, which the domain library's editor already does. The journal is never
//! rewritten: its earlier event kinds stay readable as they were written.

use std::collections::HashMap;

use fred_business_process::process::{self as bp, GateDecision, ProcessScope, ProcessState};
use sqlx::{PgConnection, PgPool, types::Json as SqlJson};
use uuid::Uuid;

/// A cheap first filter: only these texts are read as YAML. A gate may open its item.
const HAS_GATE: &str = r"(^|\n)[ \t]*(-[ \t]+)?gate:";
/// The same for a `context` key, plain or quoted, in block or flow style.
const HAS_CONTEXT: &str = r#"context["']?[ \t]*:"#;
/// The same for a reviewer, written in block or flow style, or a completion block.
const HAS_REVIEW: &str = r"review_by[ \t]*:|(^|\n)completion:";

pub async fn upgrade(pool: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    // As in the migrations: a lock held elsewhere fails the start instead of hanging it.
    sqlx::query("set local lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    upgrade_guidance(&mut tx).await?;
    upgrade_gates(&mut tx).await?;
    upgrade_reviews(&mut tx).await?;
    tx.commit().await
}

/// Team drafts matching `filter`, rewritten by `rewrite` when it changes them.
async fn upgrade_drafts(
    conn: &mut PgConnection,
    filter: &str,
    rewrite: impl Fn(&str) -> Option<String>,
) -> Result<(), sqlx::Error> {
    let drafts: Vec<(Uuid, String)> =
        sqlx::query_as("select id, draft_yaml from process_definition where draft_yaml ~ $1")
            .bind(filter)
            .fetch_all(&mut *conn)
            .await?;
    for (id, yaml) in drafts {
        if let Some(upgraded) = rewrite(&yaml) {
            // A new revision: an editor still open on the old text cannot save it back.
            sqlx::query(
                "update process_definition set draft_yaml = $2, draft_revision = draft_revision + 1
                    where id = $1",
            )
            .bind(id)
            .bind(upgraded)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Published versions matching `filter`, rewritten by `rewrite` when it changes them. A
/// published version keeps its meaning; only its shape changes, once, here.
async fn upgrade_versions(
    conn: &mut PgConnection,
    filter: &str,
    rewrite: impl Fn(&str) -> Option<String>,
) -> Result<(), sqlx::Error> {
    let versions: Vec<(Uuid, i32, String)> =
        sqlx::query_as("select definition_id, version, yaml from process_version where yaml ~ $1")
            .bind(filter)
            .fetch_all(&mut *conn)
            .await?;
    let versions: Vec<_> = versions
        .into_iter()
        .filter_map(|(id, version, yaml)| Some((id, version, rewrite(&yaml)?)))
        .collect();
    if versions.is_empty() {
        return Ok(());
    }
    sqlx::query("alter table process_version disable trigger process_version_immutable")
        .execute(&mut *conn)
        .await?;
    for (id, version, yaml) in versions {
        sqlx::query(
            "update process_version set yaml = $3 where definition_id = $1 and version = $2",
        )
        .bind(id)
        .bind(version)
        .bind(yaml)
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query("alter table process_version enable trigger process_version_immutable")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Only the texts change: no state holds a `context`, so each instance's state and
/// status stay as they are.
async fn upgrade_guidance(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    upgrade_drafts(&mut *conn, HAS_CONTEXT, bp::upgrade_guidance).await?;
    upgrade_versions(&mut *conn, HAS_CONTEXT, bp::upgrade_guidance).await?;
    let instances: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select space_id, applied_yaml, draft_yaml from process_instance
            where applied_yaml ~ $1 or draft_yaml ~ $1",
    )
    .bind(HAS_CONTEXT)
    .fetch_all(&mut *conn)
    .await?;
    for (space, applied, draft) in instances {
        let (applied, applied_changed) = match bp::upgrade_guidance(&applied) {
            Some(upgraded) => (upgraded, true),
            None => (applied, false),
        };
        let (draft, draft_changed) = match bp::upgrade_guidance(&draft) {
            Some(upgraded) => (upgraded, true),
            None => (draft, false),
        };
        if !applied_changed && !draft_changed {
            continue;
        }
        // New revisions for what changed: a page still open on the old text reloads.
        sqlx::query(
            "update process_instance set applied_yaml = $2, draft_yaml = $3,
                    applied_revision = applied_revision + $4::int,
                    draft_revision = draft_revision + $5::int
                where space_id = $1",
        )
        .bind(space)
        .bind(applied)
        .bind(draft)
        .bind(i32::from(applied_changed))
        .bind(i32::from(draft_changed))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn upgrade_gates(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    let gates = |yaml: &str| bp::upgrade_gates(yaml).map(|upgraded| upgraded.yaml);
    upgrade_drafts(&mut *conn, HAS_GATE, gates).await?;
    upgrade_versions(&mut *conn, HAS_GATE, gates).await?;
    let instances: Vec<(Uuid, String, String, SqlJson<serde_json::Value>)> = sqlx::query_as(
        "select space_id, applied_yaml, draft_yaml, state from process_instance
            where applied_yaml ~ $1 or draft_yaml ~ $1",
    )
    .bind(HAS_GATE)
    .fetch_all(&mut *conn)
    .await?;
    for (space, applied, draft, state) in instances {
        let applied_upgraded = bp::upgrade_gates(&applied);
        let applied_changed = applied_upgraded.is_some();
        let (applied, state) = match applied_upgraded {
            Some(upgraded) => {
                let decisions = gate_decisions(&mut *conn, space, &upgraded.moved).await?;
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
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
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

async fn upgrade_reviews(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    upgrade_drafts(&mut *conn, HAS_REVIEW, bp::upgrade_reviews).await?;
    upgrade_versions(&mut *conn, HAS_REVIEW, bp::upgrade_reviews).await?;
    let instances: Vec<(Uuid, String, String, SqlJson<serde_json::Value>)> = sqlx::query_as(
        "select space_id, applied_yaml, draft_yaml, state from process_instance
            where applied_yaml ~ $1 or draft_yaml ~ $1
                or state ? 'phases' or state ? 'completion' or state::text like '%validated_by%'",
    )
    .bind(HAS_REVIEW)
    .fetch_all(&mut *conn)
    .await?;
    for (space, applied, draft, state) in instances {
        let applied_upgraded = bp::upgrade_reviews(&applied);
        let draft_upgraded = bp::upgrade_reviews(&draft);
        let legacy_state = state.0.get("phases").is_some()
            || state.0.get("completion").is_some()
            || state.0.to_string().contains("\"validated_by\"");
        // The filter is cheap and wide (any `completion:` block): a row already upgraded
        // is left as it is, so a boot rewrites nothing twice.
        if applied_upgraded.is_none() && draft_upgraded.is_none() && !legacy_state {
            continue;
        }
        let applied_changed = applied_upgraded.is_some();
        let applied = applied_upgraded.unwrap_or(applied);
        let draft_changed = draft_upgraded.is_some();
        let draft = draft_upgraded.unwrap_or(draft);
        let report = bp::parse_process(&applied, ProcessScope::Project);
        let Some(def) = report.valid_definition() else {
            // A copy invalid for another reason keeps its state: its texts lose the retired
            // keys, and the project fixes the rest from its editor.
            tracing::warn!(%space, "process state not upgraded: its applied process is invalid");
            sqlx::query(
                "update process_instance set applied_yaml = $2, draft_yaml = $3,
                        applied_revision = applied_revision + $4::int,
                        draft_revision = draft_revision + $5::int
                    where space_id = $1",
            )
            .bind(space)
            .bind(applied)
            .bind(draft)
            .bind(i32::from(applied_changed))
            .bind(i32::from(draft_changed))
            .execute(&mut *conn)
            .await?;
            continue;
        };
        let state_upgraded = bp::upgrade_review_state(def, &state.0);
        let state_changed = state_upgraded.is_some();
        let state = state_upgraded.unwrap_or(state.0);
        // Without the documents filed in deliverables folders, which only the next action
        // or read loads: an optional phase someone started that way reads as passed over
        // in the stored status until then. The view never reads this column.
        let status = serde_json::from_value::<ProcessState>(state.clone())
            .map(|typed| bp::process_status(def, &typed))
            .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
        sqlx::query(
            "update process_instance set applied_yaml = $2, draft_yaml = $3, state = $4,
                    status = $5,
                    applied_revision = applied_revision + $6::int,
                    state_revision = state_revision + $7::int,
                    draft_revision = draft_revision + $8::int
                where space_id = $1",
        )
        .bind(space)
        .bind(applied)
        .bind(draft)
        .bind(SqlJson(state))
        .bind(status.as_str())
        .bind(i32::from(applied_changed))
        .bind(i32::from(state_changed))
        .bind(i32::from(draft_changed))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}
