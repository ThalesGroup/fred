// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Organization activation audiences narrow the enabled model catalogue.
//! Local owners can further restrict them, never bypass this organization ceiling.

use sqlx::PgConnection;

use super::{
    instance::{ModelOfferKey, RuntimeModels},
    local_policy::{SpaceModelPolicy, apply_policy},
};
use crate::{
    domain::{Space, SpaceKind},
    error::AppResult,
};

/// Reuse the local restriction projection in every picker, preparation and turn admission.
pub(super) async fn apply(
    conn: &mut PgConnection,
    space: &Space,
    models: &mut RuntimeModels,
) -> AppResult<()> {
    if space.kind == SpaceKind::Organization {
        return Ok(());
    }
    let rows: Vec<(String, String)> = sqlx::query_as(concat!(
        "select policy.model_source_id,policy.upstream_model_id from organization_resource_activation policy
         where policy.organization_id=$1 and policy.model_source_id is not null and policy.enabled
           and not (", crate::activation_audience_sql!("$2"), ")"
    ))
    .bind(space.organization)
    .bind(space.id)
    .fetch_all(conn)
    .await?;
    apply_policy(
        models,
        SpaceModelPolicy {
            disabled: rows
                .into_iter()
                .map(|(source_id, upstream_model_id)| ModelOfferKey {
                    source_id,
                    upstream_model_id,
                })
                .collect(),
            ..Default::default()
        },
    );
    Ok(())
}
