// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use super::{access::Access, *};
use crate::{
    authorization,
    error::{AppError, AppResult},
    roles::SpacePermission,
};
use sqlx::types::Json;
use std::collections::HashSet;

#[derive(sqlx::FromRow)]
struct CaseRow {
    id: Uuid,
    name: String,
    method: Json<MethodDefinition>,
    method_source: Json<MethodReference>,
    current_review_id: Uuid,
    created_by: String,
    created_at: DateTime<Utc>,
}

pub(super) async fn methods(a: &mut Access) -> AppResult<Vec<MethodSource>> {
    let spaces = a.method_spaces().await?;
    let rows: Vec<(Uuid, Uuid, Uuid, String, String)> = sqlx::query_as(
        "select p.space_id,p.page_id,r.revision_id,p.title,r.content_md from wiki_page p
         join wiki_revision r on r.revision_id=p.current_revision_id
         where p.space_id=any($1) and p.kind='page' and r.status='published'
         and r.content_md like '%x-fred-method:%' order by p.title,p.page_id limit 101",
    )
    .bind(&spaces)
    .fetch_all(&mut *a.tx)
    .await?;
    if rows.len() > 100 {
        return Err(invalid(
            "Method catalogue exceeds 100 candidate pages; narrow the space catalogue.",
        ));
    }
    Ok(rows
        .into_iter()
        .filter_map(|(space_id, page_id, revision_id, title, content)| {
            let method: MethodDefinition = serde_json::from_value(
                crate::wiki::procedure_extension(&content, "x-fred-method")?,
            )
            .ok()?;
            validate_method(&method).valid.then_some(MethodSource {
                space_id,
                page_id,
                revision_id,
                title,
                method,
            })
        })
        .collect())
}

pub(super) async fn cases(a: &mut Access, limit: i64) -> AppResult<Vec<CaseSummary>> {
    if !(1..=100).contains(&limit) {
        return Err(invalid("limit must be between 1 and 100"));
    }
    Ok(sqlx::query_as("select c.id,c.name,c.current_review_id,r.status,c.updated_at from business_process_case c join business_process_review r on r.id=c.current_review_id where c.space_id=$1 order by c.updated_at desc,c.id limit $2")
        .bind(a.space.id).bind(limit).fetch_all(&mut *a.tx).await?)
}

async fn documents(a: &mut Access, evidence: &[EvidenceRef]) -> AppResult<Vec<EvidenceDocument>> {
    let ids: Vec<Uuid> = evidence
        .iter()
        .filter_map(|e| Uuid::parse_str(&e.id).ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let sources = a.source_spaces().await?;
    // Catalogue-backed shared source documents only. No private attachment or
    // copied Wiki/marketplace file becomes shared merely by naming its UUID.
    let docs: Vec<EvidenceDocument> = sqlx::query_as("select c.id::text as id,c.space_id,c.name,c.sha256 as version
        from document_current c join document d on d.id=c.id join space s on s.id=c.space_id
        where c.id=any($1) and c.space_id=any($2) and c.deletion_id is null and s.deletion_id is null
          and c.session_id is null and c.purpose='source' for share of d,s")
        .bind(&ids).bind(&sources).fetch_all(&mut *a.tx).await?;
    Ok(docs
        .into_iter()
        .filter(|d| {
            evidence
                .iter()
                .any(|e| e.id == d.id && e.version == d.version)
        })
        .collect())
}

fn availability(result: &mut PreviewResult, input: &ReviewInput, docs: &[EvidenceDocument]) {
    for (index, e) in input.evidence.iter().enumerate() {
        if !docs.iter().any(|d| d.id == e.id && d.version == e.version) {
            let issue = Diagnostic {
                code: "evidence_unavailable".into(),
                path: format!("evidence[{index}]"),
                message: "The pinned shared document is unavailable or its content changed.".into(),
            };
            result.issues.push(issue.clone());
            result.approval_blockers.push(issue);
        }
    }
    if !result.approval_blockers.is_empty() {
        result
            .proposed_outcomes
            .retain(|v| *v != ProposedOutcome::Approved);
    }
}

pub(super) async fn detail(a: &mut Access, id: Uuid, lock: bool) -> AppResult<CaseDetail> {
    let row: CaseRow = sqlx::query_as(if lock {
        "select id,name,method,method_source,current_review_id,created_by,created_at from business_process_case where id=$1 and space_id=$2 for update"
    } else {
        "select id,name,method,method_source,current_review_id,created_by,created_at from business_process_case where id=$1 and space_id=$2 for share"
    }).bind(id).bind(a.space.id).fetch_one(&mut *a.tx).await?;
    let rows: Vec<Json<Review>> = sqlx::query_scalar("select jsonb_build_object(
        'id',r.id,'number',r.number,'status',r.status,'revision',r.revision,'input',r.input,'preview',r.preview,
        'reviewer_user_id',r.reviewer_user_id,'created_by',r.created_by,'created_at',r.created_at,'submitted_at',r.submitted_at,
        'decision',(select jsonb_build_object('actor_user_id',d.actor_user_id,'decided_at',d.decided_at,'outcome',d.outcome,'comment',d.comment)
            from business_process_decision d where d.review_id=r.id))
        from business_process_review r where r.case_id=$1 order by r.number desc limit 100")
        .bind(id).fetch_all(&mut *a.tx).await?;
    let mut reviews: Vec<Review> = rows.into_iter().map(|j| j.0).collect();
    let refs: Vec<EvidenceRef> = reviews
        .iter()
        .flat_map(|r| r.input.evidence.iter().cloned())
        .collect();
    let evidence_documents = documents(a, &refs).await?;
    for review in &mut reviews {
        if review.status == ReviewStatus::Preparing || review.status == ReviewStatus::Submitted {
            review.preview = review.input.preview(&row.method);
            availability(&mut review.preview, &review.input, &evidence_documents);
        }
    }
    Ok(CaseDetail {
        id: row.id,
        name: row.name,
        method: row.method.0,
        method_source: row.method_source.0,
        current_review_id: row.current_review_id,
        created_by: row.created_by,
        created_at: row.created_at,
        reviews,
        evidence_documents,
    })
}

pub(super) async fn create(a: &mut Access, request: CreateCase) -> AppResult<CaseDetail> {
    if a.space.kind != crate::domain::SpaceKind::Project {
        return Err(invalid(
            "Start a case from a project; methods can be authored in the team Wiki.",
        ));
    }
    if request.name.trim().is_empty() || request.name.chars().count() > 200 {
        return Err(invalid("A case name of 1..200 characters is required."));
    }
    let fingerprint = serde_json::to_value(&request).map_err(|e| AppError::Internal(e.into()))?;
    // Serialize only short case-creation transactions, including retries, per space.
    sqlx::query("select id from space where id=$1 for no key update")
        .bind(a.space.id)
        .execute(&mut *a.tx)
        .await?;
    let prior: Option<(Uuid,serde_json::Value,String)> = sqlx::query_as("select id,request,created_by from business_process_case where space_id=$1 and request_id=$2")
        .bind(a.space.id).bind(request.request_id).fetch_optional(&mut *a.tx).await?;
    if let Some((id, old, actor)) = prior {
        if old != fingerprint || actor != a.person {
            return Err(AppError::Conflict(
                "The request ID already belongs to a different creation request.".into(),
            ));
        }
        return detail(a, id, false).await;
    }
    let source = &request.method_source;
    if !a.method_spaces().await?.contains(&source.space_id) {
        return Err(AppError::NotFound);
    }
    let content: String = sqlx::query_scalar("select r.content_md from wiki_page p join wiki_revision r on r.revision_id=p.current_revision_id
        where p.space_id=$1 and p.page_id=$2 and r.revision_id=$3 and p.kind='page' and r.status='published' for share of p,r")
        .bind(source.space_id).bind(source.page_id).bind(source.revision_id).fetch_optional(&mut *a.tx).await?
        .ok_or_else(||AppError::Conflict("The selected published method changed or is unavailable; select it again.".into()))?;
    let method: MethodDefinition = serde_json::from_value(
        crate::wiki::procedure_extension(&content, "x-fred-method")
            .ok_or_else(|| invalid("The source must be a procedure with x-fred-method."))?,
    )
    .map_err(|_| invalid("Invalid method definition."))?;
    if !validate_method(&method).valid {
        return Err(invalid("The published method is invalid."));
    }
    let id = Uuid::new_v4();
    let review_id = Uuid::new_v4();
    let input = ReviewInput {
        subject: request.subject,
        evidence: vec![],
        criteria_inventory: None,
        analysis: None,
    };
    let preview = input.preview(&method);
    if !preview.input_valid {
        return Err(invalid("The review subject is invalid."));
    }
    sqlx::query("insert into business_process_case(id,space_id,request_id,request,name,method,method_source,current_review_id,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(id).bind(a.space.id).bind(request.request_id).bind(fingerprint).bind(request.name.trim())
        .bind(Json(&method)).bind(Json(source)).bind(review_id).bind(&a.person).execute(&mut *a.tx).await?;
    insert_review(a, id, review_id, 1, &input, &preview).await?;
    detail(a, id, false).await
}

async fn insert_review(
    a: &mut Access,
    case_id: Uuid,
    id: Uuid,
    number: i32,
    input: &ReviewInput,
    preview: &PreviewResult,
) -> AppResult<()> {
    sqlx::query("insert into business_process_review(id,case_id,number,status,input,preview,created_by) values($1,$2,$3,'preparing',$4,$5,$6)")
        .bind(id).bind(case_id).bind(number).bind(Json(input)).bind(Json(preview)).bind(&a.person).execute(&mut *a.tx).await?;
    Ok(())
}

fn current(case: &CaseDetail, id: Uuid, expected: i32) -> AppResult<&Review> {
    let review = case
        .reviews
        .iter()
        .find(|r| r.id == id && case.current_review_id == id)
        .ok_or(AppError::NotFound)?;
    if review.revision != expected {
        return Err(AppError::Conflict(
            "This review changed; reload the case before retrying.".into(),
        ));
    }
    Ok(review)
}

async fn touch(a: &mut Access, id: Uuid) -> AppResult<CaseDetail> {
    sqlx::query("update business_process_case set updated_at=clock_timestamp() where id=$1")
        .bind(id)
        .execute(&mut *a.tx)
        .await?;
    detail(a, id, false).await
}

pub(super) async fn update(
    a: &mut Access,
    case_id: Uuid,
    review_id: Uuid,
    request: UpdateReview,
) -> AppResult<CaseDetail> {
    let case = detail(a, case_id, true).await?;
    let review = current(&case, review_id, request.expected_revision)?;
    if review.status != ReviewStatus::Preparing {
        return Err(AppError::Conflict(
            "Only a preparing review can be edited. Start a new review.".into(),
        ));
    }
    let input = &request.input;
    let result = input.preview(&case.method);
    if !result.input_valid {
        return Err(invalid("Invalid review input; inspect the preview errors."));
    }
    let docs = documents(a, &input.evidence).await?;
    for e in &input.evidence {
        // Retaining an already adopted reference grants no source-document read
        // authority. People recheck availability with their own rights at review.
        if a.delegated && review.input.evidence.contains(e) {
            continue;
        }
        docs.iter().find(|d|d.id==e.id && d.version==e.version)
            .ok_or_else(||invalid("Evidence must reference an available shared source document and its catalogue SHA-256."))?;
    }
    sqlx::query(
        "update business_process_review set input=$2,preview=$3,revision=revision+1 where id=$1",
    )
    .bind(review_id)
    .bind(Json(input))
    .bind(Json(&result))
    .execute(&mut *a.tx)
    .await?;
    touch(a, case_id).await
}

pub(super) async fn start(
    a: &mut Access,
    case_id: Uuid,
    request: StartReview,
) -> AppResult<CaseDetail> {
    let case = detail(a, case_id, true).await?;
    let review = current(&case, request.expected_review_id, request.expected_revision)?;
    if review.number >= 100 {
        return Err(invalid("A case supports at most 100 reviews."));
    }
    if matches!(
        review.status,
        ReviewStatus::Preparing | ReviewStatus::Submitted
    ) {
        sqlx::query(
            "update business_process_review set status='abandoned',revision=revision+1 where id=$1",
        )
        .bind(review.id)
        .execute(&mut *a.tx)
        .await?;
    }
    let mut input = review.input.clone();
    input.analysis = None;
    let preview = input.preview(&case.method);
    let id = Uuid::new_v4();
    insert_review(a, case_id, id, review.number + 1, &input, &preview).await?;
    sqlx::query("update business_process_case set current_review_id=$2 where id=$1")
        .bind(case_id)
        .bind(id)
        .execute(&mut *a.tx)
        .await?;
    touch(a, case_id).await
}

pub(super) async fn submit(
    a: &mut Access,
    case_id: Uuid,
    review_id: Uuid,
    request: SubmitReview,
) -> AppResult<CaseDetail> {
    if a.delegated {
        return Err(AppError::Forbidden);
    }
    let case = detail(a, case_id, true).await?;
    let review = current(&case, review_id, request.expected_revision)?;
    if review.status != ReviewStatus::Preparing {
        return Err(AppError::Conflict(
            "Only a preparing review can be submitted.".into(),
        ));
    }
    if !review.preview.input_valid
        || review.preview.stage != ReviewStage::HumanReview
        || review
            .preview
            .issues
            .iter()
            .any(|issue| issue.code == "evidence_unavailable")
    {
        return Err(invalid(
            "Complete the evidence, criteria and analysis before submitting the review.",
        ));
    }
    let facts =
        authorization::load_facts(&mut *a.tx, &request.reviewer_user_id, a.space.id).await?;
    authorization::decide(&facts, SpacePermission::Read)?;
    sqlx::query("update business_process_review set status='submitted',reviewer_user_id=$2,submitted_at=clock_timestamp(),preview=$3,revision=revision+1 where id=$1")
        .bind(review_id).bind(&request.reviewer_user_id).bind(Json(&review.preview)).execute(&mut *a.tx).await?;
    touch(a, case_id).await
}

pub(super) async fn decide(
    a: &mut Access,
    case_id: Uuid,
    review_id: Uuid,
    request: DecideReview,
) -> AppResult<CaseDetail> {
    if a.delegated {
        return Err(AppError::Forbidden);
    }
    if request.comment.chars().count() > 10000 {
        return Err(invalid("Decision comment exceeds 10000 characters."));
    }
    let case = detail(a, case_id, true).await?;
    let review = current(&case, review_id, request.expected_revision)?;
    if review.status != ReviewStatus::Submitted {
        return Err(AppError::Conflict(
            "Only a submitted review can receive a decision.".into(),
        ));
    }
    if review.reviewer_user_id.as_deref() != Some(&a.person) {
        return Err(AppError::Forbidden);
    }
    if request.outcome == ProposedOutcome::Approved
        && (!review.preview.input_valid || !review.preview.approval_blockers.is_empty())
    {
        return Err(invalid(
            "Approval is blocked by the current review or unavailable evidence.",
        ));
    }
    let outcome = match request.outcome {
        ProposedOutcome::Approved => "approved",
        ProposedOutcome::ChangesRequested => "changes_requested",
        ProposedOutcome::Rejected => "rejected",
    };
    let snapshot = serde_json::json!({"method":case.method,"method_source":case.method_source,"input":review.input,"preview":review.preview});
    sqlx::query("insert into business_process_decision(review_id,actor_user_id,outcome,comment,snapshot) values($1,$2,$3,$4,$5)")
        .bind(review_id).bind(&a.person).bind(outcome).bind(request.comment).bind(snapshot).execute(&mut *a.tx).await?;
    sqlx::query(
        "update business_process_review set status='decided',revision=revision+1 where id=$1",
    )
    .bind(review_id)
    .execute(&mut *a.tx)
    .await?;
    touch(a, case_id).await
}
