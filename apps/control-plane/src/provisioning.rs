// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Additive provisioning. Preflight is read-only; each identity mutation holds the
//! platform lock, and space reconciliation holds platform then organization locks.
//! No distributed rollback: replay resolves identities and committed IDs. The caller
//! authenticates the operator once; each mutation boundary rechecks SQL authority.

use crate::{
    authorization, bootstrap, db,
    domain::{Role, Space, SpaceKind, SpaceRow},
    keycloak::Directory,
    logging,
    roles::PlatformPermission,
    spaces,
};
use anyhow::{Result, ensure};
use serde::Serialize;
use sqlx::{PgPool, Postgres, Transaction};
use std::collections::{BTreeMap, btree_map};
use uuid::Uuid;

pub use crate::blueprint::Bundle;
use crate::error::AppError;

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct Failure {
    pub status: axum::http::StatusCode,
    /// `provisioning_rejected`: preflight refused, nothing was written.
    /// `provisioning_incomplete`: a later phase failed; earlier phases may be committed.
    pub code: &'static str,
    message: String,
}
impl Failure {
    fn at(phase: &'static str, error: anyhow::Error, report: &Report) -> Self {
        use axum::http::StatusCode as S;
        // A refusal raised by this module carries a fixed reason, never a supplied value.
        let refusal = error.downcast_ref::<Refusal>();
        let status = if let Some(r) = refusal {
            r.status
        } else if let Some(e) = error.downcast_ref::<AppError>() {
            match e {
                AppError::Forbidden | AppError::Denied(_) => S::FORBIDDEN,
                AppError::BadRequest(_) | AppError::Unprocessable(_) => S::UNPROCESSABLE_ENTITY,
                AppError::Conflict(_) | AppError::NotFound => S::CONFLICT,
                AppError::Unavailable(_) => S::SERVICE_UNAVAILABLE,
                AppError::Internal(_) => S::SERVICE_UNAVAILABLE,
                AppError::Problem { status, .. } => *status,
            }
        } else if let Some(e) = error.downcast_ref::<sqlx::Error>() {
            match e {
                sqlx::Error::Database(db)
                    if db.is_unique_violation() || db.is_foreign_key_violation() =>
                {
                    S::CONFLICT
                }
                sqlx::Error::Io(_)
                | sqlx::Error::Tls(_)
                | sqlx::Error::PoolTimedOut
                | sqlx::Error::PoolClosed => S::SERVICE_UNAVAILABLE,
                _ => S::INTERNAL_SERVER_ERROR,
            }
        } else {
            S::SERVICE_UNAVAILABLE
        };
        // Never retain the dependency error chain or interpolate supplied values.
        let reason = refusal.map_or(
            match status {
                S::FORBIDDEN => "forbidden",
                S::UNPROCESSABLE_ENTITY => "invalid identity or space declaration",
                S::CONFLICT => "state or authorization conflict",
                S::INTERNAL_SERVER_ERROR => "internal failure",
                _ => "dependency unavailable",
            },
            |r| r.reason,
        );
        let (code, message) = if phase == "preflight" {
            (
                "provisioning_rejected",
                format!(
                    "provisioning preflight refused: {reason}; nothing was written; correct the cause and import again"
                ),
            )
        } else {
            (
                "provisioning_incomplete",
                format!(
                    "provisioning {phase} failed: {reason}; {report}; correct the cause and replay (acknowledgments may be incomplete)"
                ),
            )
        };
        if status.is_server_error() {
            tracing::error!(
                stage = phase,
                error_code = code,
                reason,
                "Provisioning import failed"
            );
        } else {
            tracing::warn!(
                stage = phase,
                error_code = code,
                reason,
                "Provisioning import refused"
            );
        }
        Self {
            status,
            code,
            message,
        }
    }
}

/// A provisioning refusal whose reason is a fixed text, safe for the operator and logs.
#[derive(Debug, thiserror::Error)]
#[error("{reason}")]
struct Refusal {
    status: axum::http::StatusCode,
    reason: &'static str,
}
fn invalid(reason: &'static str) -> anyhow::Error {
    Refusal {
        status: axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        reason,
    }
    .into()
}
fn conflict(reason: &'static str) -> anyhow::Error {
    Refusal {
        status: axum::http::StatusCode::CONFLICT,
        reason,
    }
    .into()
}

#[derive(Debug, Default, Serialize, utoipa::ToSchema)]
pub struct Report {
    pub identities_resolved: usize,
    pub identities_created: usize,
    pub spaces_reconciled: usize,
    pub grants_acknowledged: usize,
    /// Declared skills absent from their space, created by this import.
    pub skills_created: usize,
    /// Declared skills already present by name; never replaced, even if edited.
    pub skills_kept: usize,
    /// Declared prompts absent by logical name, created with their category.
    pub prompts_created: usize,
    /// Existing prompts left unchanged, including their category and text.
    pub prompts_kept: usize,
}
impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "identities_resolved={}, identities_created={}, spaces_reconciled={}, grants_acknowledged={}, skills_created={}, skills_kept={}, prompts_created={}, prompts_kept={}",
            self.identities_resolved,
            self.identities_created,
            self.spaces_reconciled,
            self.grants_acknowledged,
            self.skills_created,
            self.skills_kept,
            self.prompts_created,
            self.prompts_kept
        )
    }
}

pub struct Importer<'a> {
    pub pool: &'a PgPool,
    pub directory: &'a Directory,
    /// Operator uid, authenticated at admission against the directory's realm.
    pub operator: &'a str,
}
impl Importer<'_> {
    /// Recheck platform administration at every mutation boundary, including after lock waits;
    /// bearer expiry after admission does not bound the import's duration.
    /// All predictable conflicts are checked for the whole bundle before writes.
    /// Directory traversal does not hold mutation locks; reconciliation rereads state.
    async fn preflight(&self, bundle: &Bundle) -> Result<()> {
        authorization::require_platform(
            self.pool,
            self.operator,
            PlatformPermission::ManagePlatform,
        )
        .await?;
        let mut subjects = BTreeMap::new();
        let mut emails = std::collections::BTreeSet::new();
        for entry in &bundle.users {
            let user = &entry.identity;
            match self.directory.find_username(&user.username).await? {
                Some(found) => {
                    subjects.insert(user.username.clone(), found.id);
                }
                None if !user.password.as_ref().is_some_and(|p| !p.is_empty()) => {
                    return Err(invalid("missing identity requires a password"));
                }
                None => {
                    let email =
                        crate::keycloak::effective_email(&user.username, user.email.as_deref());
                    if !emails.insert(email.to_lowercase())
                        || self.directory.email_in_use(&email).await?
                    {
                        return Err(conflict("new identity email is already in use"));
                    }
                }
            }
        }
        let mut tx = bootstrap::locked(self.pool).await?;
        authorization::require_platform(
            &mut *tx,
            self.operator,
            PlatformPermission::ManagePlatform,
        )
        .await?;
        let resolved = self.resolve_spaces(&mut tx, bundle).await?;
        self.validate_parents(&mut tx, bundle, &resolved, &subjects, None)
            .await?;
        tx.rollback().await?;
        Ok(())
    }

    /// Resolve organization names under the platform lock, then lock every organization
    /// in UUID order and resolve children from SQL placement. The
    /// returned IDs are candidates until the enclosing SQL commit.
    async fn resolve_spaces(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        bundle: &Bundle,
    ) -> Result<Vec<(Space, bool)>> {
        let mut resolved: Vec<(Space, bool)> = Vec::new();
        let mut children: BTreeMap<Uuid, Vec<SpaceRow>> = BTreeMap::new();
        for organizations in [true, false] {
            for declaration in bundle
                .spaces
                .iter()
                .filter(|s| (s.kind == SpaceKind::Organization) == organizations)
            {
                let parent = declaration.parent.map(|p| &resolved[p].0);
                let parent_new = declaration.parent.is_some_and(|p| resolved[p].1);
                let existing = match parent {
                    _ if parent_new => None,
                    None => db::organization_named(&mut **tx, &declaration.name).await?,
                    Some(parent) => {
                        if crate::lifecycle::store::reserved(
                            &mut **tx,
                            parent.id,
                            &declaration.name,
                        )
                        .await?
                        {
                            return Err(conflict("space is pending deletion"));
                        }
                        if let btree_map::Entry::Vacant(slot) = children.entry(parent.id) {
                            let ids: Vec<Uuid> =
                                sqlx::query_scalar("select id from space where parent_id=$1")
                                    .bind(parent.id)
                                    .fetch_all(&mut **tx)
                                    .await?;
                            slot.insert(db::spaces(&mut **tx, &ids).await?);
                        }
                        children[&parent.id]
                            .iter()
                            .find(|c| c.name == declaration.name)
                            .cloned()
                    }
                };
                if let Some(row) = &existing {
                    crate::lifecycle::store::require_active(&mut **tx, row.id).await?;
                }
                let is_new = existing.is_none();
                let row = if let Some(existing) = existing {
                    if existing.kind != declaration.kind {
                        return Err(conflict("incompatible space collision"));
                    }
                    existing
                } else {
                    if !declaration.roles.values().any(|r| r.contains(&Role::Owner)) {
                        return Err(invalid("new space requires a declared owner"));
                    }
                    if declaration.kind == SpaceKind::Organization
                        && !declaration
                            .roles
                            .values()
                            .any(|r| r.contains(&Role::OrganizationAdmin))
                    {
                        return Err(invalid("new organization requires a declared admin"));
                    }
                    let id = Uuid::new_v4();
                    SpaceRow {
                        id,
                        name: declaration.name.clone(),
                        description: None,
                        kind: declaration.kind,
                        personal_owner: None,
                        parent_id: parent.map(|p| p.id),
                        organization_id: parent.map_or(id, |p| p.organization),
                    }
                };
                let space = Space::from(row);
                resolved.push((space, is_new));
            }
            if !organizations {
                break;
            }
            let mut organizations: Vec<_> = resolved
                .iter()
                .filter(|(s, _)| s.kind == SpaceKind::Organization)
                .map(|(s, _)| s)
                .collect();
            organizations.sort_by_key(|s| s.id);
            for org in organizations {
                spaces::lock_organization(tx, org).await?;
            }
        }
        Ok(resolved)
    }

    async fn validate_parents(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        bundle: &Bundle,
        resolved: &[(Space, bool)],
        subjects: &BTreeMap<String, String>,
        organization: Option<Uuid>,
    ) -> Result<()> {
        for (i, child) in bundle.spaces.iter().enumerate() {
            if organization.is_some_and(|o| resolved[i].0.organization != o) {
                continue;
            }
            let Some(p) = child.parent else {
                continue;
            };
            for (username, roles) in &child.roles {
                if roles.is_empty() {
                    continue;
                }
                // Declared or existing, the parent membership must be direct; any
                // declared parent role is imported with its membership.
                if bundle.spaces[p]
                    .roles
                    .get(username)
                    .is_some_and(|r| !r.is_empty())
                {
                    continue;
                }
                let allowed =
                    if let Some(subject) = subjects.get(username).filter(|_| !resolved[p].1) {
                        authorization::direct_roles_on(&mut **tx, subject, resolved[p].0.id)
                            .await?
                            .contains(&Role::Member)
                    } else {
                        false
                    };
                if !allowed {
                    return Err(invalid("child role requires parent membership"));
                }
            }
        }
        Ok(())
    }

    pub async fn run(&self, bundle: &Bundle) -> Result<Report> {
        let mut report = Report::default();
        // Error causes from SQL may contain user-supplied values. Return only safe phase
        // and counters; upstream bodies and bundle values never enter the error chain.
        self.preflight(bundle)
            .await
            .map_err(|e| Failure::at("preflight", e, &report))?;
        let mut subjects = BTreeMap::new();
        for entry in &bundle.users {
            let result = async {
                let mut tx = bootstrap::locked(self.pool).await?;
                authorization::require_platform(
                    &mut *tx,
                    self.operator,
                    PlatformPermission::ManagePlatform,
                )
                .await?;
                // Authorize external dispatch; a timeout is not remote rollback.

                let user = &entry.identity;
                let (resolved, created) = self
                    .directory
                    .ensure_user(
                        &user.username,
                        user.password.as_deref(),
                        user.email.as_deref(),
                        user.first_name.as_deref(),
                        user.last_name.as_deref(),
                    )
                    .await?;
                report.identities_resolved += 1;
                report.identities_created += usize::from(created);
                subjects.insert(user.username.clone(), resolved.id);
                tx.commit().await?;
                Ok::<_, anyhow::Error>(())
            }
            .await;
            result.map_err(|e| Failure::at("identities", e, &report))?;
        }
        self.reconcile(bundle, &subjects, &mut report)
            .await
            .map_err(|e| Failure::at("roles/spaces", e, &report))?;
        Ok(report)
    }

    async fn reconcile(
        &self,
        bundle: &Bundle,
        subjects: &BTreeMap<String, String>,
        report: &mut Report,
    ) -> Result<()> {
        let mut tx = bootstrap::locked(self.pool).await?;
        authorization::require_platform(
            &mut *tx,
            self.operator,
            PlatformPermission::ManagePlatform,
        )
        .await?;
        let resolved = self.resolve_spaces(&mut tx, bundle).await?;
        // Validate the whole bundle under the same locks as its writes.
        self.validate_parents(&mut tx, bundle, &resolved, subjects, None)
            .await?;
        // Verify every admin before publishing any subtree. External IAM deletion is
        // not transactional with PostgreSQL; this is an existence check, not an account lease.
        let admins: std::collections::BTreeSet<_> = bundle
            .spaces
            .iter()
            .flat_map(|s| &s.roles)
            .filter(|(_, roles)| roles.contains(&Role::OrganizationAdmin))
            .map(|(username, _)| subjects[username].clone())
            .collect();
        let admins: Vec<_> = admins.into_iter().collect();
        for batch in admins.chunks(8) {
            let mut checks = tokio::task::JoinSet::new();
            for subject in batch {
                let directory = self.directory.clone();
                let subject = subject.clone();
                checks.spawn(async move { directory.exists(&subject).await });
            }
            while let Some(result) = checks.join_next().await {
                ensure!(result??, "identity disappeared before admin grant");
            }
        }
        for (declaration, (space, is_new)) in bundle.spaces.iter().zip(&resolved) {
            if *is_new {
                db::insert_space(&mut tx, space).await?;
            }
            for (username, roles) in &declaration.roles {
                let subject = &subjects[username];
                for role in roles {
                    authorization::write_role(
                        &mut tx,
                        Some(self.operator),
                        subject,
                        *role,
                        space.id,
                        true,
                    )
                    .await?;
                    report.grants_acknowledged += 1;
                }
            }
        }
        // Install-if-absent under the same locks: a replay keeps every space's edits.
        let (mut created, mut kept) = (0, 0);
        for skill in &bundle.skills {
            let (space, _) = &resolved[skill.space];
            let present: bool = sqlx::query_scalar(
                "select exists(select 1 from skill where space_id=$1 and name=$2)",
            )
            .bind(space.id)
            .bind(&skill.name)
            .fetch_one(&mut *tx)
            .await?;
            if present {
                kept += 1;
            } else {
                crate::skills::save(
                    &mut tx,
                    space.id,
                    self.operator,
                    &skill.name,
                    &skill.files,
                    None,
                    true,
                )
                .await?;
                created += 1;
            }
        }
        let (mut prompts_created, mut prompts_kept) = (0, 0);
        for declaration in &bundle.prompts {
            let (space, _) = &resolved[declaration.space];
            let present: bool = sqlx::query_scalar(
                "select exists(select 1 from prompt where space_id=$1 and logical_name=$2)",
            )
            .bind(space.id)
            .bind(&declaration.prompt.logical_name)
            .fetch_one(&mut *tx)
            .await?;
            if present {
                prompts_kept += 1;
                continue;
            }
            // Resolve categories only for missing prompts: replay must not undo a rename
            // or recreate a category deliberately removed from an existing prompt.
            let category: Option<Uuid> =
                sqlx::query_scalar("select id from prompt_category where space_id=$1 and name=$2")
                    .bind(space.id)
                    .bind(&declaration.category)
                    .fetch_optional(&mut *tx)
                    .await?;
            let category = match category {
                Some(id) => id,
                None => {
                    crate::prompts::categories::create(&mut *tx, space.id, &declaration.category)
                        .await?
                        .id
                }
            };
            let mut body = declaration.prompt.clone();
            body.category_id = Some(category);
            crate::prompts::create(&mut *tx, space.id, &body, self.operator).await?;
            prompts_created += 1;
        }
        for entry in &bundle.users {
            for role in &entry.platform {
                let subject = &subjects[&entry.identity.username];
                authorization::write_platform(&mut tx, subject, *role, true).await?;
                report.grants_acknowledged += 1;
                logging::audit_relation(
                    Some(self.operator),
                    subject,
                    role.relation(),
                    "platform:root",
                    true,
                );
            }
        }
        tx.commit().await?;
        report.spaces_reconciled = resolved.len();
        report.skills_created = created;
        report.skills_kept = kept;
        report.prompts_created = prompts_created;
        report.prompts_kept = prompts_kept;
        Ok(())
    }
}
