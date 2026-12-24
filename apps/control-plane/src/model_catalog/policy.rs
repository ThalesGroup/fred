// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! SQL decisions only. Permission is not evidence of pod execution readiness.

use std::collections::BTreeSet;

use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, types::Json};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub use fred_rust_sdk::inference::ModelOfferKey;

#[derive(Serialize, ToSchema)]
pub struct OrganizationModelPolicy {
    pub organization_id: Uuid,
    /// Zero means no saved selection policy. Activations remain independent.
    pub revision: i64,
    /// Enabled offers derived from organization resource activations.
    pub permitted: Vec<ModelOfferKey>,
    pub default: Option<ModelOfferKey>,
    pub fallback: Option<ModelOfferKey>,
    /// Optional conversation-title model, within this organization's permitted offers.
    #[serde(default)]
    pub title: Option<ModelOfferKey>,
    /// Optional model for agent drafts. Without a choice, use the space default.
    pub creation_assistant: Option<ModelOfferKey>,
    /// Embedding model of the organization's documents, within its permitted offers.
    pub embedding: Option<ModelOfferKey>,
    /// Set by the first indexing: the corpus keeps this embedding model.
    pub embedding_locked: bool,
    /// Optional model describing document images, within its permitted chat offers.
    pub vision: Option<ModelOfferKey>,
    /// Optional reranking model for document search; absent uses the local cross-encoder.
    pub reranker: Option<ModelOfferKey>,
    /// The organization's permitted model for recorded chat dictation.
    pub transcription: Option<ModelOfferKey>,
    pub created_by: Option<String>,
    pub created_at: Option<DateTime<Utc>>,
    pub updated_by: Option<String>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReplaceModelPolicy {
    #[schema(minimum = 0)]
    pub expected_revision: i64,
    /// Required; null explicitly clears the choice. This is a complete replacement.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub default: Option<ModelOfferKey>,
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub fallback: Option<ModelOfferKey>,
    /// Optional conversation-title model, within this organization's permitted offers.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub title: Option<ModelOfferKey>,
    /// Optional model for agent drafts. Null follows the space default.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub creation_assistant: Option<ModelOfferKey>,
    /// Embedding model of the documents; unchangeable once the corpus is indexed.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub embedding: Option<ModelOfferKey>,
    /// Optional model describing document images during processing.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub vision: Option<ModelOfferKey>,
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub reranker: Option<ModelOfferKey>,
    /// Omit to preserve the saved choice; null disables dictation.
    #[serde(default, deserialize_with = "crate::extract::present")]
    pub transcription: Option<Option<ModelOfferKey>>,
}

#[derive(sqlx::FromRow)]
struct PolicyRow {
    revision: i64,
    default_source_id: Option<String>,
    default_upstream_model_id: Option<String>,
    fallback_source_id: Option<String>,
    fallback_upstream_model_id: Option<String>,
    title_source_id: Option<String>,
    title_upstream_model_id: Option<String>,
    creation_assistant_source_id: Option<String>,
    creation_assistant_upstream_model_id: Option<String>,
    embedding_source_id: Option<String>,
    embedding_upstream_model_id: Option<String>,
    embedding_locked: bool,
    vision_source_id: Option<String>,
    vision_upstream_model_id: Option<String>,
    reranker_source_id: Option<String>,
    reranker_upstream_model_id: Option<String>,
    transcription_source_id: Option<String>,
    transcription_upstream_model_id: Option<String>,
    created_by: String,
    created_at: DateTime<Utc>,
    updated_by: String,
    updated_at: DateTime<Utc>,
}

fn key(source: Option<String>, upstream: Option<String>) -> Option<ModelOfferKey> {
    source
        .zip(upstream)
        .map(|(source_id, upstream_model_id)| ModelOfferKey {
            source_id,
            upstream_model_id,
        })
}

/// Caller supplies a consistent read snapshot or the existing organization write lock.
pub(super) async fn read(
    conn: &mut PgConnection,
    organization_id: Uuid,
) -> AppResult<OrganizationModelPolicy> {
    let row: Option<PolicyRow> = sqlx::query_as(
        "select revision, default_source_id, default_upstream_model_id,
             fallback_source_id, fallback_upstream_model_id, title_source_id, title_upstream_model_id,
             creation_assistant_source_id, creation_assistant_upstream_model_id,
             embedding_source_id, embedding_upstream_model_id, embedding_locked_at is not null as embedding_locked,
             vision_source_id, vision_upstream_model_id, reranker_source_id, reranker_upstream_model_id,
             transcription_source_id, transcription_upstream_model_id,
             created_by, created_at, updated_by, updated_at
         from organization_model_policy where organization_id = $1",
    ).bind(organization_id).fetch_optional(&mut *conn).await?;
    let permissions: Vec<(String, String)> = sqlx::query_as(
        "select model_source_id, upstream_model_id from organization_resource_activation
         where organization_id = $1 and model_source_id is not null and enabled
         order by model_source_id, upstream_model_id",
    )
    .bind(organization_id)
    .fetch_all(conn)
    .await?;
    let permitted = permissions
        .into_iter()
        .map(|(source_id, upstream_model_id)| ModelOfferKey {
            source_id,
            upstream_model_id,
        })
        .collect();
    Ok(match row {
        Some(row) => OrganizationModelPolicy {
            organization_id,
            revision: row.revision,
            permitted,
            default: key(row.default_source_id, row.default_upstream_model_id),
            fallback: key(row.fallback_source_id, row.fallback_upstream_model_id),
            title: key(row.title_source_id, row.title_upstream_model_id),
            creation_assistant: key(
                row.creation_assistant_source_id,
                row.creation_assistant_upstream_model_id,
            ),
            embedding: key(row.embedding_source_id, row.embedding_upstream_model_id),
            embedding_locked: row.embedding_locked,
            vision: key(row.vision_source_id, row.vision_upstream_model_id),
            reranker: key(row.reranker_source_id, row.reranker_upstream_model_id),
            transcription: key(
                row.transcription_source_id,
                row.transcription_upstream_model_id,
            ),
            created_by: Some(row.created_by),
            created_at: Some(row.created_at),
            updated_by: Some(row.updated_by),
            updated_at: Some(row.updated_at),
        },
        None => OrganizationModelPolicy {
            organization_id,
            revision: 0,
            permitted,
            default: None,
            fallback: None,
            title: None,
            creation_assistant: None,
            embedding: None,
            embedding_locked: false,
            vision: None,
            reranker: None,
            transcription: None,
            created_by: None,
            created_at: None,
            updated_by: None,
            updated_at: None,
        },
    })
}

impl ReplaceModelPolicy {
    pub(super) fn validate(&self) -> AppResult<()> {
        if self.expected_revision < 0 {
            return Err(AppError::Unprocessable("invalid revision".into()));
        }
        for (_, choice) in self.choices() {
            if let Some(offer) = choice {
                validate_key(offer)?;
            }
        }
        Ok(())
    }

    /// Every single-model choice with the aptitude its use requires.
    fn choices(&self) -> [(Use, Option<&ModelOfferKey>); 8] {
        [
            (Use::Chat, self.default.as_ref()),
            (Use::Chat, self.fallback.as_ref()),
            (Use::Chat, self.title.as_ref()),
            (Use::Chat, self.creation_assistant.as_ref()),
            (Use::Embedding, self.embedding.as_ref()),
            (Use::Vision, self.vision.as_ref()),
            (Use::Rerank, self.reranker.as_ref()),
            (
                Use::Transcription,
                self.transcription.as_ref().and_then(Option::as_ref),
            ),
        ]
    }
}

pub(super) fn validate_key(offer: &ModelOfferKey) -> AppResult<()> {
    if !super::config::bounded_text(&offer.source_id, 64)
        || !offer
            .source_id
            .starts_with(|c: char| c.is_ascii_alphanumeric())
        || !offer
            .source_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        || !super::config::bounded_text(&offer.upstream_model_id, 256)
    {
        return Err(AppError::Unprocessable("invalid offer identity".into()));
    }
    Ok(())
}

/// The caller holds the organization lock shared by activation and policy writes.
pub(crate) async fn require_deactivatable(
    conn: &mut PgConnection,
    organization: Uuid,
    key: &ModelOfferKey,
) -> AppResult<()> {
    let policy = read(conn, organization).await?;
    if [
        policy.default,
        policy.fallback,
        policy.title,
        policy.creation_assistant,
        policy.embedding,
        policy.vision,
        policy.reranker,
        policy.transcription,
    ]
    .iter()
    .flatten()
    .any(|choice| choice == key)
    {
        return Err(AppError::Conflict(
            "Clear or replace this model's organization policy selections before disabling it."
                .into(),
        ));
    }
    Ok(())
}

/// Activation changes invalidate policy editors under the same organization lock.
pub(crate) async fn invalidate_revision(
    conn: &mut PgConnection,
    organization: Uuid,
    uid: &str,
) -> AppResult<()> {
    sqlx::query("insert into organization_model_policy(organization_id,revision,created_by,updated_by)
        values($1,1,$2,$2) on conflict(organization_id) do update
        set revision=organization_model_policy.revision+1,updated_by=excluded.updated_by,updated_at=clock_timestamp()")
        .bind(organization).bind(uid).execute(conn).await?;
    Ok(())
}

/// What a selected offer is used for, and therefore which aptitude it needs.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Use {
    Chat,
    Embedding,
    Vision,
    Rerank,
    Transcription,
}

/// Projection of `model_use_options` over the offer's effective metadata.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ModelUseOptions {
    pub unverified: bool,
    pub chat: bool,
    pub embedding: bool,
    pub vision: bool,
    pub rerank: bool,
    pub transcription: bool,
}

impl ModelUseOptions {
    pub(super) fn allows(&self, use_: Use) -> bool {
        match use_ {
            Use::Chat => self.chat,
            Use::Embedding => self.embedding,
            Use::Vision => self.vision,
            Use::Rerank => self.rerank,
            Use::Transcription => self.transcription,
        }
    }
}

#[derive(sqlx::FromRow)]
struct Candidate {
    source_id: String,
    upstream_model_id: String,
    enabled: bool,
    observed_ok: bool,
    current: bool,
    advertised: bool,
    uses: Json<ModelUseOptions>,
    connection: Json<fred_rust_sdk::inference::ModelConnection>,
}

/// Authorization follows the provider inventory. An aptitude is required only
/// when selecting an offer for a specific use.
pub(super) fn selectable(
    enabled: bool,
    observed_ok: bool,
    current: bool,
    advertised: bool,
) -> bool {
    enabled && observed_ok && current && advertised
}

/// Shared source boundary for policy writes, recommendations and refresh admission.
/// Lock assignments until the caller commits; no remote work under these locks.
pub(super) async fn require_assigned(
    conn: &mut PgConnection,
    organization_id: Uuid,
    sources: &BTreeSet<String>,
) -> AppResult<()> {
    let assigned: Vec<String> = sqlx::query_scalar(
        "select source_id from organization_model_source
         where organization_id = $1 and source_id = any($2) order by source_id for share",
    )
    .bind(organization_id)
    .bind(sources.iter().collect::<Vec<_>>())
    .fetch_all(conn)
    .await?;
    if assigned.len() != sources.len() {
        return Err(AppError::problem(
            StatusCode::FORBIDDEN,
            "model_source_not_assigned",
            "A model source is not assigned to this organization. Ask the platform operator for an explicit source assignment.",
        ));
    }
    Ok(())
}

/// Locks only newly activated/selected offers and their sources, in source/key order.
/// Publication and configuration cannot invalidate the facts before this policy commits.
pub(crate) async fn require_selectable(
    conn: &mut PgConnection,
    organization_id: Uuid,
    candidates: &BTreeSet<ModelOfferKey>,
    uses: &[(Use, &ModelOfferKey)],
) -> AppResult<()> {
    require_assigned(
        conn,
        organization_id,
        &candidates.iter().map(|k| k.source_id.clone()).collect(),
    )
    .await?;
    if candidates.is_empty() {
        return Ok(());
    }
    let rows: Vec<Candidate> = sqlx::query_as(
        "select o.source_id, o.upstream_model_id,
             coalesce((s.configuration->>'enabled')::boolean, false) as enabled,
             b.state = 'ok' as observed_ok,
             coalesce(b.snapshot_source_revision = (s.configuration->>'revision')::bigint, false) as current,
             o.advertised, model_use_options(effective_model_metadata($2,o.source_id,o.upstream_model_id)) as uses,
             s.configuration->'inference' as connection
         from model_source s join model_source_observation b on b.source_id = s.source_id
         join model_offer o on o.source_id = s.source_id
         join jsonb_to_recordset($1) as x(source_id text, upstream_model_id text)
             on (o.source_id, o.upstream_model_id) = (x.source_id, x.upstream_model_id)
         order by s.source_id, o.upstream_model_id for share of s, b, o",
    )
    .bind(Json(candidates))
    .bind(organization_id)
    .fetch_all(conn)
    .await?;
    let found: BTreeSet<_> = rows
        .iter()
        .map(|row| ModelOfferKey {
            source_id: row.source_id.clone(),
            upstream_model_id: row.upstream_model_id.clone(),
        })
        .collect();
    if found != *candidates {
        return Err(AppError::problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "unknown_model_offer",
            "A newly activated or selected offer does not exist.",
        ));
    }
    if rows
        .iter()
        .any(|row| !selectable(row.enabled, row.observed_ok, row.current, row.advertised))
    {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "model_offer_not_selectable",
            "New activations and selections require an offer advertised by the current enabled source.",
        ));
    }
    for (use_, key) in uses {
        let row = rows.iter().find(|row| {
            row.source_id == key.source_id && row.upstream_model_id == key.upstream_model_id
        });
        if row.is_some_and(|row| {
            !row.uses.allows(*use_)
                || (*use_ == Use::Transcription
                    && !super::config::supports_transcription(&row.connection))
        }) {
            return Err(AppError::problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "model_offer_unsuited",
                "The offer is incompatible with this use. Dictation requires a standard API-key connection.",
            ));
        }
    }
    Ok(())
}

/// The caller owns the authorized transaction and its platform/organization lock.
pub(super) async fn replace(
    conn: &mut PgConnection,
    organization_id: Uuid,
    uid: &str,
    mut request: ReplaceModelPolicy,
) -> AppResult<OrganizationModelPolicy> {
    let current = read(conn, organization_id).await?;
    if request.transcription.is_none() {
        request.transcription = Some(current.transcription.clone());
    }
    request.validate()?;
    if current.revision != request.expected_revision {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "model_policy_revision_conflict",
            "Model policy changed; reload it before replacing it.",
        ));
    }
    let permitted: BTreeSet<_> = current.permitted.iter().cloned().collect();
    if request
        .choices()
        .into_iter()
        .flat_map(|(_, choice)| choice)
        .any(|choice| !permitted.contains(choice))
    {
        return Err(AppError::Unprocessable(
            "Selected models must be enabled for the organization.".into(),
        ));
    }
    require_assigned(
        conn,
        organization_id,
        &permitted.iter().map(|k| k.source_id.clone()).collect(),
    )
    .await?;
    if current.embedding_locked && request.embedding != current.embedding {
        return Err(AppError::problem(
            StatusCode::CONFLICT,
            "embedding_model_locked",
            "The organization's documents are indexed with this embedding model; it cannot change.",
        ));
    }
    if request.embedding != current.embedding {
        crate::processing::reindex::require_writable(conn, organization_id).await?;
    }
    let mut candidates = BTreeSet::new();
    let current_choices = [
        current.default.as_ref(),
        current.fallback.as_ref(),
        current.title.as_ref(),
        current.creation_assistant.as_ref(),
        current.embedding.as_ref(),
        current.vision.as_ref(),
        current.reranker.as_ref(),
        current.transcription.as_ref(),
    ];
    let mut uses = Vec::new();
    for ((use_, choice), old) in request.choices().into_iter().zip(current_choices) {
        if choice != old
            && let Some(choice) = choice
        {
            candidates.insert(choice.clone());
            uses.push((use_, choice));
        }
    }
    require_selectable(conn, organization_id, &candidates, &uses).await?;
    let revision = current
        .revision
        .checked_add(1)
        .ok_or_else(|| AppError::Conflict("model policy revision exhausted".into()))?;
    // The database also records that the organization model policy has been initialized.
    sqlx::query(
        "insert into organization_model_policy
             (organization_id, revision, default_source_id, default_upstream_model_id,
              fallback_source_id, fallback_upstream_model_id, title_source_id, title_upstream_model_id,
              creation_assistant_source_id, creation_assistant_upstream_model_id,
              embedding_source_id, embedding_upstream_model_id, vision_source_id, vision_upstream_model_id,
              reranker_source_id, reranker_upstream_model_id,
              transcription_source_id, transcription_upstream_model_id,
              created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $19)
         on conflict (organization_id) do update set revision = excluded.revision,
             default_source_id = excluded.default_source_id,
             default_upstream_model_id = excluded.default_upstream_model_id,
             fallback_source_id = excluded.fallback_source_id,
             fallback_upstream_model_id = excluded.fallback_upstream_model_id,
             title_source_id = excluded.title_source_id,
             title_upstream_model_id = excluded.title_upstream_model_id,
             creation_assistant_source_id = excluded.creation_assistant_source_id,
             creation_assistant_upstream_model_id = excluded.creation_assistant_upstream_model_id,
             embedding_source_id = excluded.embedding_source_id,
             embedding_upstream_model_id = excluded.embedding_upstream_model_id,
             vision_source_id = excluded.vision_source_id,
             vision_upstream_model_id = excluded.vision_upstream_model_id,
             reranker_source_id = excluded.reranker_source_id,
             reranker_upstream_model_id = excluded.reranker_upstream_model_id,
             transcription_source_id = excluded.transcription_source_id,
             transcription_upstream_model_id = excluded.transcription_upstream_model_id,
             updated_by = excluded.updated_by, updated_at = now()",
    )
    .bind(organization_id)
    .bind(revision)
    .bind(request.default.as_ref().map(|k| &k.source_id))
    .bind(request.default.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.fallback.as_ref().map(|k| &k.source_id))
    .bind(request.fallback.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.title.as_ref().map(|k| &k.source_id))
    .bind(request.title.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.creation_assistant.as_ref().map(|k| &k.source_id))
    .bind(request.creation_assistant.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.embedding.as_ref().map(|k| &k.source_id))
    .bind(request.embedding.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.vision.as_ref().map(|k| &k.source_id))
    .bind(request.vision.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.reranker.as_ref().map(|k| &k.source_id))
    .bind(request.reranker.as_ref().map(|k| &k.upstream_model_id))
    .bind(request.transcription.as_ref().and_then(Option::as_ref).map(|k| &k.source_id))
    .bind(request.transcription.as_ref().and_then(Option::as_ref).map(|k| &k.upstream_model_id))
    .bind(uid)
    .execute(&mut *conn)
    .await?;
    read(conn, organization_id).await
}

/// Caller holds the organization lock. Deployment adds declared sources on each
/// pass; a durable receipt prevents reseeding administered or deleted policies.
pub(super) async fn initialize(
    conn: &mut PgConnection,
    organization: Uuid,
    source_ids: &[String],
    permitted: &[ModelOfferKey],
    request: ReplaceModelPolicy,
) -> AppResult<()> {
    request.validate()?;
    let receipt: Option<Option<chrono::DateTime<chrono::Utc>>> = sqlx::query_scalar(
        "select completed_at from organization_model_initialization where organization_id = $1",
    )
    .bind(organization)
    .fetch_optional(&mut *conn)
    .await?;
    assign_sources(conn, organization, source_ids).await?;
    if receipt.as_ref().is_some_and(Option::is_some) {
        return Ok(());
    }
    if receipt.is_none() {
        require_selectable(
            conn,
            organization,
            &permitted.iter().cloned().collect(),
            &[],
        )
        .await?;
        sqlx::query("insert into organization_resource_activation
            (id,organization_id,model_source_id,upstream_model_id,enabled,team_scope,personal_enabled,updated_by)
            select gen_random_uuid(),$1,x.source_id,x.upstream_model_id,true,'all',false,'deployment:model-initialization'
            from jsonb_to_recordset($2) as x(source_id text,upstream_model_id text)
            on conflict(organization_id,model_source_id,upstream_model_id) do nothing")
            .bind(organization).bind(Json(permitted)).execute(&mut *conn).await?;
        replace(
            conn,
            organization,
            "deployment:model-initialization",
            request,
        )
        .await?;
    }
    sqlx::query(
        "insert into organization_model_initialization (organization_id, completed_at) values ($1, now())
         on conflict (organization_id) do update set completed_at = excluded.completed_at",
    ).bind(organization).execute(&mut *conn).await?;
    Ok(())
}

/// Caller holds the organization lock; existing assignments are retained.
pub(super) async fn assign_sources(
    conn: &mut PgConnection,
    organization: Uuid,
    source_ids: &[String],
) -> AppResult<()> {
    let sources: Vec<String> = sqlx::query_scalar(
        "select source_id from model_source where source_id = any($1) order by source_id for share",
    )
    .bind(source_ids)
    .fetch_all(&mut *conn)
    .await?;
    if sources.len() != source_ids.len() {
        return Err(AppError::problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "model_source_unknown",
            "An assigned source does not exist.",
        ));
    }
    sqlx::query(
        "insert into organization_model_source (organization_id, source_id)
         select $1, source_id from unnest($2::text[]) as source_id
         on conflict (organization_id, source_id) do nothing",
    )
    .bind(organization)
    .bind(&sources)
    .execute(&mut *conn)
    .await?;
    Ok(())
}
