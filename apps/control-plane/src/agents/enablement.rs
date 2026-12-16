// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Organization authorization of capability offers: deny by default.

use std::collections::{BTreeSet, HashMap, HashSet};

use axum::http::StatusCode;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    domain::Space,
    error::{AppError, AppResult},
};

/// One organization's authorization of offers, read in one query.
#[derive(Clone)]
pub struct Policy {
    /// Capability ids enabled for every space, by source_id.
    enabled: HashMap<String, HashSet<String>>,
    local: HashMap<Uuid, HashMap<String, HashSet<String>>>,
    auto_add: HashSet<(String, String)>,
    required: HashMap<(String, String), BTreeSet<String>>,
}

impl Policy {
    /// A shared application is available when at least one authorized pod offers it.
    pub fn any_usable(&self, space: &Space, capability_id: &str) -> bool {
        self.enabled
            .keys()
            .any(|runtime| usable(self, space, runtime, capability_id))
    }

    pub async fn load<'e>(
        ex: impl sqlx::PgExecutor<'e>,
        organization_id: Uuid,
    ) -> sqlx::Result<Self> {
        Self::load_scoped(ex, organization_id, None).await
    }

    /// Admission needs only its own ancestors, never every team's restrictions.
    pub async fn load_for_space<'e>(
        ex: impl sqlx::PgExecutor<'e>,
        space: &Space,
    ) -> sqlx::Result<Self> {
        Self::load_scoped(ex, space.organization, Some(&space.path)).await
    }

    async fn load_scoped<'e>(
        ex: impl sqlx::PgExecutor<'e>,
        organization_id: Uuid,
        path: Option<&[Uuid]>,
    ) -> sqlx::Result<Self> {
        #[derive(sqlx::FromRow)]
        struct Row {
            source_id: String,
            capability_id: Option<String>,
            space_id: Option<Uuid>,
            auto_add: bool,
            templates: Vec<String>,
        }
        let rows: Vec<Row> = sqlx::query_as(
            "select p.source_id, p.capability_id, null::uuid as space_id, p.auto_add,
                array(select t.source_agent_id from runtime_template_capability t
                    join capability_offer o on o.source_id=t.runtime_id and o.capability_id=t.capability_id
                    where p.auto_add and t.runtime_id=p.source_id and t.capability_id=p.capability_id
                        and o.advertised and o.descriptor->'supports_default_activation'='true'::jsonb) as templates
             from organization_capability p where p.organization_id = $1
             union all
             select p.source_id, a.capability_id, p.space_id, false, array[]::text[]
             from space_capability_policy p join space s on s.id=p.space_id
             left join space_capability_permission a using (space_id, source_id)
             where s.organization_id=$1 and p.restricted and ($2::uuid[] is null or p.space_id=any($2))",
        )
        .bind(organization_id)
        .bind(path)
        .fetch_all(ex)
        .await?;
        let mut enabled: HashMap<String, HashSet<String>> = HashMap::new();
        let mut local: HashMap<Uuid, HashMap<String, HashSet<String>>> = HashMap::new();
        let mut auto_add = HashSet::new();
        let mut required: HashMap<(String, String), BTreeSet<String>> = HashMap::new();
        for Row {
            source_id: runtime,
            capability_id: capability,
            space_id: space,
            auto_add: automatic,
            templates,
        } in rows
        {
            if automatic && let Some(id) = &capability {
                auto_add.insert((runtime.clone(), id.clone()));
                for template in templates {
                    required
                        .entry((runtime.clone(), template))
                        .or_default()
                        .insert(id.clone());
                }
            }
            let entries = match space {
                Some(space) => local.entry(space).or_default().entry(runtime).or_default(),
                None => enabled.entry(runtime).or_default(),
            };
            if let Some(capability) = capability {
                entries.insert(capability);
            }
        }
        Ok(Self {
            enabled,
            local,
            auto_add,
            required,
        })
    }

    /// The organization's "enabled for all" decision, as stored.
    pub fn default_on(&self, source_id: &str, capability_id: &str) -> bool {
        self.enabled
            .get(source_id)
            .is_some_and(|ids| ids.contains(capability_id))
    }

    pub fn auto_add(&self, source_id: &str, capability_id: &str) -> bool {
        self.auto_add
            .contains(&(source_id.to_owned(), capability_id.to_owned()))
    }

    /// Add compatible, authorized native offers without changing the saved selection.
    pub fn effective_selection(
        &self,
        space: &Space,
        runtime: &str,
        template: &str,
        manual: &[String],
    ) -> Vec<String> {
        let mut selected = manual.to_vec();
        if let Some(required) = self
            .required
            .get(&(runtime.to_owned(), template.to_owned()))
        {
            for id in required {
                if usable(self, space, runtime, id) && !selected.contains(id) {
                    selected.push(id.clone());
                }
            }
        }
        selected
    }

    /// Fresh owning-pod discovery can narrow the last administrative observation.
    pub fn observe_template(&mut self, template: &super::AgentTemplateSummary) {
        if let Some(required) = self.required.get_mut(&(
            template.source_runtime_id.clone(),
            template.source_agent_id.clone(),
        )) {
            required.retain(|id| default_compatible(template, id));
        }
    }

    pub fn apply_required(&self, space: &Space, template: &mut super::AgentTemplateSummary) {
        template.required_capability_ids = self
            .effective_selection(
                space,
                &template.source_runtime_id,
                &template.source_agent_id,
                &[],
            )
            .into_iter()
            .filter(|id| default_compatible(template, id))
            .collect();
    }

    /// This policy with one offer disabled, to preview its revocation.
    pub fn without(&self, source_id: &str, capability_id: &str) -> Self {
        let mut policy = self.clone();
        if let Some(ids) = policy.enabled.get_mut(source_id) {
            ids.remove(capability_id);
        }
        policy
    }
}

fn default_compatible(template: &super::AgentTemplateSummary, id: &str) -> bool {
    template.supports_capabilities
        && template.available_capabilities.iter().any(|entry| {
            entry.get("id").and_then(serde_json::Value::as_str) == Some(id)
                && entry
                    .get("supports_default_activation")
                    .and_then(serde_json::Value::as_bool)
                    == Some(true)
        })
}

/// The single rule deciding whether `space` may use an offer. Team exceptions
/// and the personal-space class belong here and in `Policy`, nowhere else.
pub fn usable(policy: &Policy, space: &Space, source_id: &str, capability_id: &str) -> bool {
    policy.default_on(source_id, capability_id)
        && space.path.iter().all(|id| {
            policy
                .local
                .get(id)
                .and_then(|runtimes| runtimes.get(source_id))
                .is_none_or(|allowed| allowed.contains(capability_id))
        })
}

/// The first selected capability `space` may no longer use.
pub fn first_unusable<'a>(
    policy: &Policy,
    space: &Space,
    source_id: &str,
    selected: &'a [String],
) -> Option<&'a str> {
    selected
        .iter()
        .map(String::as_str)
        .find(|id| !usable(policy, space, selection_source(source_id, id), id))
}

pub fn require_usable(
    policy: &Policy,
    space: &Space,
    source_id: &str,
    selected: &[String],
) -> AppResult<()> {
    first_unusable(policy, space, source_id, selected).map_or(Ok(()), |id| Err(not_enabled(id)))
}

pub fn not_enabled(capability_id: &str) -> AppError {
    AppError::problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "agent_capability_unavailable",
        format!("Capability {capability_id} is not enabled for this space."),
    )
}

/// Offers of `source_id` that `space` may select.
pub async fn usable_capability_ids<'e>(
    ex: impl sqlx::PgExecutor<'e>,
    space: &Space,
    source_id: &str,
) -> AppResult<BTreeSet<String>> {
    let policy = Policy::load(ex, space.organization).await?;
    Ok([source_id, crate::mcp_connections::SOURCE_ID]
        .into_iter()
        .flat_map(|source| policy.enabled.get(source).into_iter().flatten())
        .filter(|id| usable(&policy, space, selection_source(source_id, id), id))
        .cloned()
        .collect())
}

/// Returns whether the stored decision changed. Caller holds the organization lock.
pub(crate) async fn set_default_on(
    conn: &mut PgConnection,
    organization_id: Uuid,
    source_id: &str,
    capability_id: &str,
    default_on: bool,
    actor: &str,
) -> AppResult<bool> {
    // Shared row lock: a concurrent refresh cannot withdraw the offer before we write.
    let grantable: bool = sqlx::query_scalar(
        "select advertised or exists(select 1 from organization_capability p
            where p.organization_id=$3 and p.source_id=capability_offer.source_id
                and p.capability_id=capability_offer.capability_id) from capability_offer
         where source_id = $1 and capability_id = $2 and not exists(select 1 from kb_service k where k.runtime_id=capability_offer.source_id and k.organization_id<>$3) and (application_id is null or exists (select 1 from application a where a.id=capability_offer.application_id and a.organization_id=$3)) and (connection_id is null or exists (select 1 from mcp_connection c where c.id=capability_offer.connection_id and c.space_id=$3)) for share",
    )
    .bind(source_id)
    .bind(capability_id)
    .bind(organization_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(AppError::NotFound)?;
    let result = if default_on {
        if !grantable {
            return Err(AppError::Conflict(
                "This offer is unavailable; it cannot be enabled.".into(),
            ));
        }
        sqlx::query(
            "insert into organization_capability (organization_id, source_id, capability_id, enabled_by)
             values ($1, $2, $3, $4) on conflict do nothing",
        )
        .bind(organization_id)
        .bind(source_id)
        .bind(capability_id)
        .bind(actor)
        .execute(&mut *conn)
        .await?
    } else {
        sqlx::query(
            "delete from organization_capability
             where organization_id = $1 and source_id = $2 and capability_id = $3",
        )
        .bind(organization_id)
        .bind(source_id)
        .bind(capability_id)
        .execute(&mut *conn)
        .await?
    };
    Ok(result.rows_affected() == 1)
}

/// Selection provenance is independent of the executing pod. Native IDs retain their pod.
pub fn selection_source<'a>(runtime: &'a str, id: &str) -> &'a str {
    if id.starts_with("managed-mcp:") {
        crate::mcp_connections::SOURCE_ID
    } else {
        runtime
    }
}

/// Updates the existing authorization row; revocation deletes this decision too.
pub(crate) async fn set_auto_add(
    conn: &mut PgConnection,
    organization: Uuid,
    source: &str,
    capability: &str,
    value: bool,
) -> AppResult<bool> {
    if value {
        let eligible: bool = sqlx::query_scalar(
            "select exists(select 1 from capability_offer o join capability_source s using(source_id)
             where o.source_id=$1 and o.capability_id=$2 and s.origin='pod' and o.advertised
                and o.descriptor->'supports_default_activation'='true'::jsonb)")
            .bind(source).bind(capability).fetch_one(&mut *conn).await?;
        if !eligible {
            return Err(AppError::Unprocessable(
                "This native tool cannot be activated with defaults.".into(),
            ));
        }
    }
    Ok(sqlx::query(
        "update organization_capability set auto_add=$4
        where organization_id=$1 and source_id=$2 and capability_id=$3 and auto_add<>$4",
    )
    .bind(organization)
    .bind(source)
    .bind(capability)
    .bind(value)
    .execute(conn)
    .await?
    .rows_affected()
        == 1)
}
