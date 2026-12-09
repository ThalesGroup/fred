// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use crate::{
    api::AppState,
    auth::CurrentUser,
    authorization::{self, Delegation},
    domain::{Permission, Space},
    error::{AppError, AppResult},
    onboarding,
    roles::SpacePermission,
    spaces,
};
use axum::extract::FromRef;
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct Query {
    #[serde(flatten)]
    pub delegation: Delegation,
    pub session_id: Option<Uuid>,
    /// Admission fact accepted only from the existing trusted delegation.
    #[serde(default)]
    pub can_update_workspace: bool,
}

pub(super) struct Access {
    pub tx: Transaction<'static, Postgres>,
    pub space: Space,
    pub person: String,
    pub delegated: bool,
}

pub(super) async fn open(
    state: &AppState,
    caller: &CurrentUser,
    query: &Query,
    space_id: Uuid,
    permission: Permission,
    human_only: bool,
) -> AppResult<Access> {
    if human_only && (caller.is_workload() || query.delegation.agent.is_some()) {
        return Err(AppError::Forbidden);
    }
    let person = query.delegation.subject(state, caller)?.to_owned();
    let delegated = query.delegation.agent.is_some();
    if delegated && permission == Permission::Write && !query.can_update_workspace {
        return Err(AppError::Forbidden);
    }
    if !delegated {
        let admission = onboarding::AdmissionState::from_ref(state);
        onboarding::require_admitted(&admission.pool, &admission.auth, &person).await?;
        if admission.auth.enabled() {
            onboarding::require_accepted(&admission.pool, admission.version.as_deref(), &person)
                .await?;
        }
    }
    let mut tx = spaces::storage_transaction(&state.pool, space_id, true).await?;
    let space = if delegated {
        // The native capability was selected at admission. As with Wiki, resource
        // checks below retain that authority without refreshing memberships.
        Space::from(crate::db::space(&mut *tx, space_id).await?)
    } else {
        authorization::authorize(&mut *tx, &person, space_id, permission).await?
    };
    crate::lifecycle::store::require_active(&mut *tx, space.id).await?;
    crate::lifecycle::store::require_active(&mut *tx, space.organization).await?;
    if delegated {
        let session = query
            .session_id
            .ok_or_else(|| super::invalid("A bound conversation is required."))?;
        let agent = query
            .delegation
            .agent
            .as_deref()
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or_else(|| super::invalid("Invalid bound agent."))?;
        // Check and lock together: retirement cannot pass between an existence
        // check and the contribution's transaction.
        let valid: Option<Uuid> = sqlx::query_scalar("select session_id from session_metadata where session_id=$1 and space_id=$2 and user_id=$3 and agent_instance_id=$4 and deletion_id is null for share")
            .bind(session).bind(space_id).bind(&person).bind(agent).fetch_optional(&mut *tx).await?;
        if valid.is_none() {
            return Err(AppError::NotFound);
        }
    }
    Ok(Access {
        tx,
        space,
        person,
        delegated,
    })
}

impl Access {
    /// Methods are published Wiki content: discovering or adopting one retains
    /// the Wiki's enablement policy, not just the space's membership boundary.
    pub async fn method_spaces(&mut self) -> AppResult<Vec<Uuid>> {
        let sources = self.source_spaces().await?;
        if self.delegated {
            // Native process admission checked Wiki availability for this turn.
            return Ok(sources);
        }
        let mut allowed = Vec::new();
        for id in sources {
            let space = Space::from(crate::db::space(&mut *self.tx, id).await?);
            let policy =
                crate::agents::enablement::Policy::load_for_space(&mut *self.tx, &space).await?;
            if policy.any_usable(&space, "team_wiki") {
                allowed.push(id);
            }
        }
        Ok(allowed)
    }

    /// Direct membership is checked separately for each ancestor: placement is not a grant.
    pub async fn source_spaces(&mut self) -> AppResult<Vec<Uuid>> {
        if self.delegated {
            return Ok(vec![self.space.id]);
        }
        let mut allowed = vec![self.space.id];
        for id in self.space.path.clone() {
            if id == self.space.id {
                continue;
            }
            let facts = authorization::load_facts(&mut *self.tx, &self.person, id).await?;
            if authorization::decide(&facts, SpacePermission::Read).is_ok() {
                allowed.push(id);
            }
        }
        Ok(allowed)
    }
}
