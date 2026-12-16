//! Prompt popularity: first submitted insertion occurrence, or declared public copy.
use crate::{
    authorization,
    domain::Permission,
    error::{AppError, AppResult},
    sessions,
};
use fred_rust_sdk::PromptUse;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

#[derive(Default, serde::Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PromptUsesRequest {
    #[serde(default)]
    #[schema(max_items = 20)]
    pub prompt_uses: Vec<PromptUse>,
}

pub(crate) fn routes() -> utoipa_axum::router::OpenApiRouter<crate::api::AppState> {
    utoipa_axum::router::OpenApiRouter::new()
        .routes(utoipa_axum::routes!(record_session_prompt_uses))
}

/// The runtime calls this only after accepting an in-thread message. It shares
/// normal execution's owner checks and receipt, without re-admitting the active turn.
#[utoipa::path(post,path="/spaces/{space_id}/sessions/{session_id}/prompt-uses",params(
    ("space_id"=Uuid,Path),("session_id"=Uuid,Path)),request_body=PromptUsesRequest,
    responses((status=204),(status=401,body=crate::error::ErrorBody),(status=404,body=crate::error::ErrorBody),
    (status=409,body=crate::error::ErrorBody),(status=422,body=crate::error::ErrorBody)))]
async fn record_session_prompt_uses(
    axum::extract::State(state): axum::extract::State<crate::api::AppState>,
    crate::onboarding::AdmittedUser(user): crate::onboarding::AdmittedUser,
    crate::extract::ApiPath((space, session)): crate::extract::ApiPath<(Uuid, Uuid)>,
    crate::extract::ApiJson(body): crate::extract::ApiJson<PromptUsesRequest>,
) -> AppResult<axum::http::StatusCode> {
    if body.prompt_uses.is_empty() {
        return Err(AppError::Unprocessable(
            "Expected at least one submitted prompt insertion.".into(),
        ));
    }
    record_insertions(&state.pool, &user.uid, space, session, &body.prompt_uses).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

pub(crate) async fn ensure_counter(
    conn: &mut PgConnection,
    organization: Uuid,
    prompt: Uuid,
) -> AppResult<()> {
    sqlx::query("insert into prompt_usage(prompt_id,organization_id) values($1,$2) on conflict(prompt_id) do nothing")
        .bind(prompt).bind(organization).execute(conn).await?;
    Ok(())
}

/// A copied draft remains sendable if its source disappears or accounting fails.
/// Both normal runtime adapters use the strict owner below, bounded and cosmetic.
pub(crate) async fn record_admitted_insertions(
    pool: &PgPool,
    actor: &str,
    space: Uuid,
    session: Uuid,
    uses: &[PromptUse],
) {
    if uses.is_empty() {
        return;
    }
    if !matches!(
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            record_insertions(pool, actor, space, session, uses)
        )
        .await,
        Ok(Ok(()))
    ) {
        tracing::warn!(event = "prompt_use", outcome = "skipped");
    }
}

/// Called only after actual execution admission. Source identifiers grant no rights.
/// The session row serializes consumption and purge across replicas; totals survive purge.
pub(crate) async fn record_insertions(
    pool: &PgPool,
    actor: &str,
    space: Uuid,
    session: Uuid,
    uses: &[PromptUse],
) -> AppResult<()> {
    if uses.is_empty() {
        return Ok(());
    }
    let mut prompts = std::collections::HashSet::new();
    let mut occurrences = std::collections::HashSet::new();
    if uses.len() > 20
        || uses
            .iter()
            .any(|u| !prompts.insert(u.prompt_id) || !occurrences.insert(u.occurrence_id))
    {
        return Err(AppError::Unprocessable(
            "At most 20 distinct prompt insertions are allowed.".into(),
        ));
    }
    let mut tx = sessions::lock_owner(pool, actor, space, session).await?;
    // Consistent counter lock order when two conversations submit several prompts.
    let mut ordered: Vec<_> = uses.iter().collect();
    ordered.sort_by_key(|u| u.prompt_id);
    for usage in ordered {
        let previous: Option<Uuid> = sqlx::query_scalar(
            "select prompt_id from prompt_use_receipt where session_id=$1 and occurrence_id=$2",
        )
        .bind(session)
        .bind(usage.occurrence_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(previous) = previous {
            if previous != usage.prompt_id {
                return Err(AppError::Conflict(
                    "Prompt insertion occurrence already names another prompt.".into(),
                ));
            }
            continue;
        }
        let (source, organization): (Uuid, Uuid) = sqlx::query_as("select p.space_id,s.organization_id from prompt p join space s on s.id=p.space_id
            join space conversation on conversation.id=$2 where p.prompt_id=$1 and s.organization_id=conversation.organization_id
            and (p.space_id=$2 or (s.kind='personal' and s.personal_owner=$3)) for key share of p")
            .bind(usage.prompt_id).bind(space).bind(actor).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
        authorization::authorize(&mut *tx, actor, source, Permission::Read).await?;
        ensure_counter(&mut tx, organization, usage.prompt_id).await?;
        sqlx::query(
            "insert into prompt_use_receipt(session_id,occurrence_id,prompt_id) values($1,$2,$3)",
        )
        .bind(session)
        .bind(usage.occurrence_id)
        .bind(usage.prompt_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("update prompt_usage set usage_count=usage_count+1 where prompt_id=$1")
            .bind(usage.prompt_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "needs disposable Postgres"]
    async fn home_prompt_insertion_receipts_are_scoped_atomic_and_purged() {
        let pool = crate::test_database::database().await;
        let org = Uuid::new_v4();
        let team = Uuid::new_v4();
        let outside = Uuid::new_v4();
        let prompt = Uuid::new_v4();
        let session = Uuid::new_v4();
        sqlx::query("insert into space(id,kind,name,organization_id,parent_id) values($1,'organization','Org',$1,null),($2,'team','Team',$1,$1),($3,'organization','Outside',$3,null)")
            .bind(org).bind(team).bind(outside).execute(&pool).await.unwrap();
        sqlx::query("insert into space_role_grant(space_id,subject,role) values($1,'alice','member'),($2,'alice','member')")
            .bind(org).bind(team).execute(&pool).await.unwrap();
        sqlx::query("insert into agent_instance(agent_instance_id,space_id,template_id,source_runtime_id,source_agent_id,display_name,tuning,created_by,logical_name) values($1,$1,$1,'runtime','fixture','Agent','{}','alice','fixture')")
            .bind(team).execute(&pool).await.unwrap();
        sqlx::query("insert into session_metadata(session_id,user_id,space_id,agent_instance_id,template_id,runtime_id,agent_display_name,agent_configuration_revision) values($1,'alice',$2,$2,$2,'runtime','Agent',1)")
            .bind(session).bind(team).execute(&pool).await.unwrap();
        sqlx::query("insert into prompt(prompt_id,space_id,logical_name,display_name,text,created_by,updated_by) values($1,$2,'prompt','Prompt','Text','alice','alice')")
            .bind(prompt).bind(team).execute(&pool).await.unwrap();
        let uses = [PromptUse {
            prompt_id: prompt,
            occurrence_id: Uuid::new_v4(),
        }];
        assert!(
            record_insertions(&pool, "bob", team, session, &uses)
                .await
                .is_err()
        );
        let (a, b) = tokio::join!(
            record_insertions(&pool, "alice", team, session, &uses),
            record_insertions(&pool, "alice", team, session, &uses)
        );
        a.unwrap();
        b.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("select usage_count from prompt_usage where prompt_id=$1")
                .bind(prompt)
                .fetch_one(&pool)
                .await
                .unwrap(),
            1
        );
        let next = [PromptUse {
            prompt_id: prompt,
            occurrence_id: Uuid::new_v4(),
        }];
        record_insertions(&pool, "alice", team, session, &next)
            .await
            .unwrap();
        sqlx::query("delete from space_role_grant where subject='alice' and space_id=$1")
            .bind(team)
            .execute(&pool)
            .await
            .unwrap();
        let revoked = [PromptUse {
            prompt_id: prompt,
            occurrence_id: Uuid::new_v4(),
        }];
        assert!(
            record_insertions(&pool, "alice", team, session, &revoked)
                .await
                .is_err()
        );
        record_admitted_insertions(&pool, "alice", team, session, &revoked).await;
        sqlx::query(
            "insert into space_role_grant(space_id,subject,role) values($1,'alice','member')",
        )
        .bind(team)
        .execute(&pool)
        .await
        .unwrap();
        let changed = [PromptUse {
            prompt_id: Uuid::new_v4(),
            occurrence_id: uses[0].occurrence_id,
        }];
        assert!(matches!(
            record_insertions(&pool, "alice", team, session, &changed).await,
            Err(AppError::Conflict(_))
        ));
        let foreign = Uuid::new_v4();
        ensure_counter(&mut pool.acquire().await.unwrap(), outside, foreign)
            .await
            .unwrap();
        let error = sqlx::query(
            "insert into prompt_use_receipt(session_id,occurrence_id,prompt_id) values($1,$2,$3)",
        )
        .bind(session)
        .bind(Uuid::new_v4())
        .bind(foreign)
        .execute(&pool)
        .await
        .unwrap_err();
        assert_eq!(
            error.as_database_error().unwrap().code().as_deref(),
            Some("23514")
        );
        let foreign_use = [PromptUse {
            prompt_id: foreign,
            occurrence_id: Uuid::new_v4(),
        }];
        assert!(
            record_insertions(&pool, "alice", team, session, &foreign_use)
                .await
                .is_err()
        );
        sqlx::query("delete from prompt where prompt_id=$1")
            .bind(prompt)
            .execute(&pool)
            .await
            .unwrap();
        record_insertions(&pool, "alice", team, session, &uses)
            .await
            .unwrap();
        sqlx::query("delete from session_metadata where session_id=$1")
            .bind(session)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("select count(*) from prompt_use_receipt")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("select usage_count from prompt_usage where prompt_id=$1")
                .bind(prompt)
                .fetch_one(&pool)
                .await
                .unwrap(),
            2
        );
    }
}
